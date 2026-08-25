/**
 * `npm run tune` — spec §8's loop, as one command.
 *
 * Runs every line of `fixtures/logs.txt` through the current prompt and prints
 * one row per input, scored on the three things §8 says to look at **in this
 * order**: segmentation (did it split the way you would have?), centre (is
 * `kcal_likely` systematically high or low?), and width (is the range honest?).
 * The column order is the fixing order — segmentation errors are instruction
 * problems, centre errors are usually a missing portion anchor, width errors
 * are calibration language. Fixing width first just moves the other two around.
 *
 * It also records every response into `fixtures/recordings/<version>.json`, in
 * the shape `StubClient` consumes, so the test corpus becomes real recordings
 * instead of the hand-written anchors Stage 6 shipped.
 *
 * **This is the only command in the repo that spends money.** It calls the API
 * once per line, with no cache in front of it — the analyses cache lives in the
 * database and this deliberately does not touch one, because tuning wants the
 * model's current answer, not the one recorded under an older prompt.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AnalysisUnavailableError,
  type AnalysisClient,
  type RawAnalysisItem,
} from './analysis/client.ts';
import { ClaudeClient, DEFAULT_PROMPT_VERSION } from './analysis/claude-client.ts';
import { hasSamplerDeterminism } from './analysis/models.ts';
import { StubClient, type AnalysisRecording } from './analysis/stub-client.ts';
import type { Locale } from './repositories/types.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

interface TuneRow {
  text: string;
  items: RawAnalysisItem[];
  latencyMs: number;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  error?: string;
}

/** `#` comments and blank lines out; everything else is a log, verbatim. */
export function parseLogs(contents: string): string[] {
  return contents
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/**
 * The three §8 questions, per input. Width is reported **relative to the
 * centre**, because a ±200 band means something different on a coffee than on a
 * Schnitzel, and an absolute number makes the small items look confident.
 */
function summarise(row: TuneRow): {
  items: number;
  likely: number;
  width: number;
  relative: string;
  confidence: string;
} {
  const likely = row.items.reduce((sum, item) => sum + item.kcal_likely, 0);
  const width = row.items.reduce((sum, item) => sum + (item.kcal_max - item.kcal_min), 0);

  return {
    items: row.items.length,
    likely,
    width,
    relative: likely > 0 ? `${Math.round((width / likely) * 100)}%` : '—',
    confidence: row.items.map((item) => item.confidence[0]?.toUpperCase() ?? '?').join('') || '—',
  };
}

function pad(value: string, width: number): string {
  return value.length >= width ? value.slice(0, width) : value.padEnd(width);
}

function padStart(value: string, width: number): string {
  return value.padStart(width);
}

function printTable(rows: TuneRow[]): void {
  const header =
    `${pad('input', 42)}  ${padStart('items', 5)}  ${padStart('likely', 7)}  ` +
    `${padStart('width', 6)}  ${padStart('rel', 5)}  ${pad('conf', 6)}  ` +
    `${padStart('ms', 6)}  ${padStart('cache_r', 7)}`;

  console.log(header);
  console.log('-'.repeat(header.length));

  for (const row of rows) {
    if (row.error !== undefined) {
      console.log(`${pad(row.text, 42)}  ${row.error}`);
      continue;
    }

    const s = summarise(row);
    console.log(
      `${pad(row.text, 42)}  ${padStart(String(s.items), 5)}  ${padStart(String(s.likely), 7)}  ` +
        `${padStart(String(s.width), 6)}  ${padStart(s.relative, 5)}  ${pad(s.confidence, 6)}  ` +
        `${padStart(String(row.latencyMs), 6)}  ${padStart(String(row.cacheReadTokens ?? 0), 7)}`,
    );
  }
}

/**
 * Segmentation is the first thing §8 asks about and the cheapest to eyeball, so
 * the labels get printed under the table rather than left to the item count.
 */
function printSegmentation(rows: TuneRow[]): void {
  console.log('\nsegmentation');
  console.log('-'.repeat(60));
  for (const row of rows) {
    if (row.error !== undefined) continue;
    const labels = row.items
      .map((item) => `${item.label} (${item.kcal_min}-${item.kcal_likely}-${item.kcal_max})`)
      .join(' | ');
    console.log(`${row.text}\n  ${labels === '' ? '(no items)' : labels}`);
  }
}

export async function tune(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const logsPath = env.KCAL_TUNE_LOGS ?? join(repoRoot, 'fixtures', 'logs.txt');
  const logs = parseLogs(readFileSync(logsPath, 'utf8'));

  if (logs.length === 0) {
    throw new Error(`No logs in ${logsPath}. Spec §8 wants 15-20 real ones.`);
  }

  const promptVersion = env.KCAL_PROMPT_VERSION ?? DEFAULT_PROMPT_VERSION;

  // A dry run against the stub, so the harness itself — table, columns,
  // recording file — can be checked without spending anything. It tunes
  // nothing: the numbers are Stage 6's hand-written fixtures, so the banner is
  // loud and no recordings are written. Recording stub output back into the
  // stub corpus would be circular and would quietly poison it.
  const dryRun = env.KCAL_ANALYSIS === 'stub';

  if (!dryRun && (env.ANTHROPIC_API_KEY === undefined || env.ANTHROPIC_API_KEY === '')) {
    throw new Error(
      'ANTHROPIC_API_KEY is required — tune is the one command that spends money. ' +
        'Set KCAL_ANALYSIS=stub for a dry run that exercises the harness against fixtures instead.',
    );
  }

  const client: AnalysisClient = dryRun
    ? new StubClient({ model: env.CLAUDE_MODEL, promptVersion })
    : new ClaudeClient({
        apiKey: env.ANTHROPIC_API_KEY,
        model: env.CLAUDE_MODEL,
        promptVersion,
      });

  const locale = (env.KCAL_TUNE_LOCALE ?? 'de') as Locale;

  if (dryRun) {
    console.log('='.repeat(78));
    console.log('DRY RUN — KCAL_ANALYSIS=stub. These numbers are hand-written fixtures, not');
    console.log('estimates. Nothing was sent anywhere, nothing was recorded, nothing is tuned.');
    console.log('='.repeat(78));
  }

  console.log(
    `model ${client.model} | prompt ${client.promptVersion} | ${logs.length} logs | locale ${locale}`,
  );
  if (!hasSamplerDeterminism(client.model)) {
    console.log(
      'note: this model does not accept temperature — repeat runs are no longer bit-identical (spec §4).',
    );
  }
  console.log('');

  const rows: TuneRow[] = [];

  // Sequential on purpose. Prompt caching is a prefix match against a *written*
  // entry, so parallel calls all race the same cold cache and every one of them
  // pays full price; one after another is also what makes the `cache_r` column
  // readable as "did the second call hit the first call's write?".
  for (const text of logs) {
    try {
      const result = await client.analyze({ text, mode: 'single', locale });
      rows.push({
        text,
        items: result.items,
        latencyMs: result.latency_ms ?? 0,
        inputTokens: result.input_tokens ?? null,
        cacheReadTokens: result.cache_read_tokens ?? null,
      });
    } catch (error) {
      const message = error instanceof AnalysisUnavailableError ? error.message : String(error);
      rows.push({ text, items: [], latencyMs: 0, inputTokens: null, cacheReadTokens: null, error: message });
    }
  }

  printTable(rows);
  printSegmentation(rows);

  const cacheReads = rows.reduce((sum, row) => sum + (row.cacheReadTokens ?? 0), 0);
  const failures = rows.filter((row) => row.error !== undefined).length;

  console.log('');
  console.log(`cache_read_input_tokens across the run: ${cacheReads}`);
  if (cacheReads === 0) {
    console.log(
      '  zero is expected on claude-haiku-4-5: its minimum cacheable prefix is 4096 tokens\n' +
        '  and the v1.0 prompt is roughly 840. The cache_control marker is inert until the\n' +
        '  anchor list grows past that — it is not an error, and nothing is billed for it.',
    );
  }
  if (failures > 0) console.log(`${failures} of ${rows.length} inputs failed.`);

  if (dryRun) {
    console.log('\ndry run: no recordings written.');
    return;
  }

  const recordings: AnalysisRecording[] = rows
    .filter((row) => row.error === undefined && row.items.length > 0)
    .map((row) => ({ text: row.text, items: row.items }));

  const outDir = join(repoRoot, 'fixtures', 'recordings');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, `${client.promptVersion}.json`);
  writeFileSync(outPath, `${JSON.stringify({ model: client.model, recordings }, null, 2)}\n`, 'utf8');

  console.log(`\nrecorded ${recordings.length} responses to ${outPath}`);
  console.log('feed them to StubClient with recordingsToFixtures() (see analysis/stub-client.ts).');
}

if (process.argv[1]?.endsWith('tune.ts') || process.argv[1]?.endsWith('tune.js')) {
  tune().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
