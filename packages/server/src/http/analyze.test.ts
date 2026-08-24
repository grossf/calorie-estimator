/**
 * Stage 6: `POST /api/analyze` and the confirm path that turns its proposals
 * into entries.
 *
 * Two things this stage owes, and both are here:
 *
 *   1. **Determinism.** Principle 3 says the same input always gives the same
 *      number. The cache is what makes that true for free on a repeat, so the
 *      load-bearing assertion is not "the numbers matched" but "the client was
 *      never called a second time" — a stub that happens to be deterministic
 *      would pass the first and hide a broken cache.
 *   2. **The review modal's edit is a correction.** Fixing a number before
 *      confirm is the same calibration signal as a later PATCH (plan →
 *      Decisions), and it is the moment segmentation errors are most often
 *      caught.
 *
 * Everything runs through `app.inject()` against a temp-file database.
 */

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.ts';
import { SESSION_COOKIE, encodeSession } from './session.ts';
import { StubClient } from '../analysis/stub-client.ts';
import type { RawAnalysisItem } from '../analysis/client.ts';
import { getAnalysisRun, listAnalysesByRun } from '../repositories/analyses.ts';
import { listCorrections } from '../repositories/corrections.ts';
import { createUser, type UserRow } from '../repositories/users.ts';
import { createTempDb, type TempDb } from '../testing/temp-db.ts';

const SECRET = 'test-session-secret-at-least-32-characters-long';

const DAY = '2026-08-20';

/** The §4 anchor the fixtures are built around. */
const SEMMEL = 'Leberkässemmel';
const BATCH =
  'morgens zwei Brötchen mit Butter, mittags Schnitzel mit Pommes, abends noch ein Bier';

let temp: TempDb;
let app: FastifyInstance;
let client: StubClient;
let felix: UserRow;
let mara: UserRow;

/** A second app on the same database, e.g. after a model or prompt swap. */
const extraApps: FastifyInstance[] = [];

async function buildWith(analysisClient: StubClient): Promise<FastifyInstance> {
  const other = buildApp({ db: temp.db, sessionSecret: SECRET, logger: false, analysisClient });
  await other.ready();
  extraApps.push(other);
  return other;
}

beforeEach(async () => {
  temp = createTempDb();
  client = new StubClient();
  app = buildApp({ db: temp.db, sessionSecret: SECRET, logger: false, analysisClient: client });
  await app.ready();

  felix = createUser(temp.db, { username: 'felix', password_hash: 'x', daily_target_kcal: 2400 });
  mara = createUser(temp.db, { username: 'mara', password_hash: 'x' });
});

afterEach(async () => {
  for (const other of extraApps.splice(0)) await other.close();
  await app.close();
  temp.cleanup();
});

function as(user: UserRow, instance: FastifyInstance = app) {
  const cookies = { [SESSION_COOKIE]: instance.signCookie(encodeSession(user.id)) };
  return {
    get: (url: string) => instance.inject({ method: 'GET', url, cookies }),
    post: (url: string, payload?: unknown) =>
      instance.inject({ method: 'POST', url, cookies, payload: payload as object }),
    patch: (url: string, payload: unknown) =>
      instance.inject({ method: 'PATCH', url, cookies, payload: payload as object }),
  };
}

interface ApiProposalShape {
  analysis_id: number | null;
  item_text: string;
  label: string;
  slot_guess: string | null;
  kcal_min: number | null;
  kcal_likely: number | null;
  kcal_max: number | null;
  protein_g: number | null;
  confidence: string | null;
  clarifying_factors: string[];
  assumptions: string[];
  flagged: boolean;
  flag: string | null;
}

interface ApiAnalyzeShape {
  run_id: number;
  cache_hit: boolean;
  items: ApiProposalShape[];
}

interface ApiEntryShape {
  id: number;
  source_type: string;
  analysis_id: number | null;
  portion: number;
  label: string | null;
  kcal_min: number;
  kcal_likely: number;
  kcal_max: number;
  overridden: boolean;
  pinned: boolean;
}

async function analyze(
  user: UserRow,
  text: string,
  fields: Record<string, unknown> = {},
  instance: FastifyInstance = app,
): Promise<ApiAnalyzeShape> {
  const response = await as(user, instance).post('/api/analyze', {
    text,
    mode: 'single',
    ...fields,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as ApiAnalyzeShape;
}

async function confirm(user: UserRow, entries: unknown[]): Promise<ApiEntryShape[]> {
  const response = await as(user).post('/api/entries', entries);
  expect(response.statusCode).toBe(201);
  return response.json().entries as ApiEntryShape[];
}

async function day(user: UserRow, date: string) {
  const response = await as(user).get(`/api/days/${date}`);
  expect(response.statusCode).toBe(200);
  return response.json() as {
    entries: ApiEntryShape[];
    totals: { total: number; min: number; max: number };
  };
}

// ---------------------------------------------------------------------------
// POST /api/analyze
// ---------------------------------------------------------------------------

describe('POST /api/analyze', () => {
  it('401s without a session', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/analyze',
      payload: { text: SEMMEL, mode: 'single' },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthorized');
  });

  it('returns one proposal per item, each with the analysis it persisted', async () => {
    const result = await analyze(felix, SEMMEL);

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      label: 'Leberkässemmel',
      slot_guess: 'lunch',
      confidence: 'high',
      flagged: false,
      flag: null,
    });
    expect(result.items[0]!.analysis_id).toBeGreaterThan(0);
    expect(result.items[0]!.kcal_likely).toBeGreaterThan(0);
  });

  it('segments a multi-item input into several proposals', async () => {
    const result = await analyze(felix, 'Leberkässemmel und ein Kaffee');

    expect(result.items.map((entry) => entry.label)).toEqual(['Leberkässemmel', 'Kaffee']);
  });

  it('persists the run and its analyses, and creates no entries', async () => {
    const result = await analyze(felix, SEMMEL);

    const run = getAnalysisRun(temp.db, result.run_id)!;
    expect(run).toMatchObject({
      user_id: felix.id,
      input_text: SEMMEL,
      mode: 'single',
      model: client.model,
      prompt_version: client.promptVersion,
      cache_hit: 0,
    });
    expect(run.latency_ms).not.toBeNull();
    expect(run.raw_response).not.toBeNull();

    expect(listAnalysesByRun(temp.db, run.id)).toHaveLength(1);
    expect((await day(felix, DAY)).entries).toHaveLength(0);
  });

  it('rejects an unknown field and a missing mode', async () => {
    const unknown = await as(felix).post('/api/analyze', {
      text: SEMMEL,
      mode: 'single',
      slot: 'lunch',
    });
    expect(unknown.statusCode).toBe(400);

    const noMode = await as(felix).post('/api/analyze', { text: SEMMEL });
    expect(noMode.statusCode).toBe(400);
  });

  it('rejects an empty text', async () => {
    const response = await as(felix).post('/api/analyze', { text: '   ', mode: 'single' });

    expect(response.statusCode).toBe(400);
  });

  it('validates the optional date without using it for anything', async () => {
    const bad = await as(felix).post('/api/analyze', {
      text: SEMMEL,
      mode: 'single',
      date: '2026-02-30',
    });
    expect(bad.statusCode).toBe(400);

    const good = await as(felix).post('/api/analyze', { text: SEMMEL, mode: 'single', date: DAY });
    expect(good.statusCode).toBe(200);
    expect((await day(felix, DAY)).entries).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// the cache — principle 3
// ---------------------------------------------------------------------------

describe('the analyses cache', () => {
  it('makes a second identical analyze cost zero client calls', async () => {
    await analyze(felix, SEMMEL);
    expect(client.calls).toBe(1);

    const second = await analyze(felix, SEMMEL);
    expect(client.calls).toBe(1);
    expect(second.cache_hit).toBe(true);
  });

  it('returns byte-identical numbers on the second call', async () => {
    const first = await analyze(felix, SEMMEL);
    const second = await analyze(felix, SEMMEL);

    expect(JSON.stringify(second.items)).toBe(JSON.stringify(first.items));
  });

  it('reuses the existing analysis rows rather than writing new ones', async () => {
    const first = await analyze(felix, SEMMEL);
    const second = await analyze(felix, SEMMEL);

    expect(second.items[0]!.analysis_id).toBe(first.items[0]!.analysis_id);
    expect(second.run_id).not.toBe(first.run_id);
    expect(listAnalysesByRun(temp.db, second.run_id)).toHaveLength(0);
  });

  it('still writes a run row, marked cache_hit, so usage stays auditable', async () => {
    await analyze(felix, SEMMEL);
    const second = await analyze(felix, SEMMEL);

    expect(getAnalysisRun(temp.db, second.run_id)).toMatchObject({
      cache_hit: 1,
      input_tokens: null,
      output_tokens: null,
    });
  });

  it('hits on casing and punctuation, because the key is the normalised text', async () => {
    await analyze(felix, SEMMEL);
    const again = await analyze(felix, '  LEBERKÄSSEMMEL!  ');

    expect(client.calls).toBe(1);
    expect(again.cache_hit).toBe(true);
  });

  it('returns every item of a multi-item hit, not just the most recent row', async () => {
    const first = await analyze(felix, 'Leberkässemmel und ein Kaffee');
    const second = await analyze(felix, 'Leberkässemmel und ein Kaffee');

    expect(client.calls).toBe(1);
    expect(second.items.map((entry) => entry.analysis_id)).toEqual(
      first.items.map((entry) => entry.analysis_id),
    );
  });

  it('misses when the prompt version changes', async () => {
    await analyze(felix, SEMMEL);
    const bumped = await buildWith(new StubClient({ promptVersion: 'v1.1' }));

    const result = await analyze(felix, SEMMEL, {}, bumped);

    expect(result.cache_hit).toBe(false);
    expect(listAnalysesByRun(temp.db, result.run_id)).toHaveLength(1);
    expect(listAnalysesByRun(temp.db, result.run_id)[0]!.prompt_version).toBe('v1.1');
  });

  it('misses when the model changes', async () => {
    await analyze(felix, SEMMEL);
    const swapped = await buildWith(new StubClient({ model: 'claude-sonnet-5' }));

    const result = await analyze(felix, SEMMEL, {}, swapped);

    expect(result.cache_hit).toBe(false);
    expect(listAnalysesByRun(temp.db, result.run_id)[0]!.model).toBe('claude-sonnet-5');
  });

  it('is per user — mara does not read felix’s numbers', async () => {
    await analyze(felix, SEMMEL);
    const hers = await analyze(mara, SEMMEL);

    expect(client.calls).toBe(2);
    expect(hers.cache_hit).toBe(false);
    expect(hers.items[0]!.analysis_id).not.toBe(null);
  });

  it('never serves a batch dump from cache — segmentation is not known in advance', async () => {
    await analyze(felix, BATCH, { mode: 'batch' });
    const second = await analyze(felix, BATCH, { mode: 'batch' });

    expect(client.calls).toBe(2);
    expect(second.cache_hit).toBe(false);
  });

  it('but a batch warms the per-item cache for later single lookups', async () => {
    const batch = await analyze(felix, BATCH, { mode: 'batch' });
    expect(client.calls).toBe(1);

    const single = await analyze(felix, 'Schnitzel mit Pommes');

    expect(client.calls).toBe(1);
    expect(single.cache_hit).toBe(true);
    expect(single.items[0]!.analysis_id).toBe(
      batch.items.find((entry) => entry.item_text === 'Schnitzel mit Pommes')!.analysis_id,
    );
  });
});

// ---------------------------------------------------------------------------
// the validator, over HTTP
// ---------------------------------------------------------------------------

describe('validation of what the model returned', () => {
  function broken(items: RawAnalysisItem[]): StubClient {
    return new StubClient({ fixtures: { kaputt: items } });
  }

  const base: RawAnalysisItem = {
    item_text: 'Abendessen',
    label: 'Abendessen',
    slot_guess: 'dinner',
    kcal_min: 400,
    kcal_likely: 500,
    kcal_max: 600,
    protein_g: 20,
    carbs_g: 40,
    fat_g: 15,
    detail_score: 50,
    confidence: 'medium',
    clarifying_factors: [],
    assumptions: [],
  };

  it('sorts an out-of-order triple before it reaches the database', async () => {
    const other = await buildWith(
      broken([{ ...base, kcal_min: 900, kcal_likely: 400, kcal_max: 600 }]),
    );
    const result = await analyze(felix, 'kaputt', {}, other);

    expect(result.items[0]).toMatchObject({ kcal_min: 400, kcal_likely: 600, kcal_max: 900 });
  });

  it('flags an implausible item as a manual proposal with no analysis behind it', async () => {
    const other = await buildWith(
      broken([{ ...base, item_text: 'alles zusammen', kcal_likely: 12_000, kcal_max: 12_000 }]),
    );
    const result = await analyze(felix, 'kaputt', {}, other);

    expect(result.items[0]).toMatchObject({
      analysis_id: null,
      flagged: true,
      flag: 'implausible_kcal',
      item_text: 'alles zusammen',
      kcal_likely: null,
    });
    expect(listAnalysesByRun(temp.db, result.run_id)).toHaveLength(0);
  });

  it('keeps the siblings of a flagged item', async () => {
    const other = await buildWith(
      broken([base, { ...base, label: 'Riesenportion', kcal_likely: 12_000, kcal_max: 12_000 }]),
    );
    const result = await analyze(felix, 'kaputt', {}, other);

    expect(result.items.map((entry) => entry.flagged)).toEqual([false, true]);
    expect(listAnalysesByRun(temp.db, result.run_id)).toHaveLength(1);
  });

  it('turns an empty items array into one manual proposal carrying the raw text', async () => {
    const other = await buildWith(broken([]));
    const result = await analyze(felix, 'kaputt', {}, other);

    expect(result.items).toEqual([
      {
        analysis_id: null,
        item_text: 'kaputt',
        label: 'kaputt',
        slot_guess: null,
        kcal_min: null,
        kcal_likely: null,
        kcal_max: null,
        protein_g: null,
        carbs_g: null,
        fat_g: null,
        confidence: null,
        clarifying_factors: [],
        assumptions: [],
        flagged: true,
        flag: 'no_items',
      },
    ]);
  });
});

// ---------------------------------------------------------------------------
// confirm: proposals -> entries
// ---------------------------------------------------------------------------

describe('confirming proposals', () => {
  it('turns a batch dump of N proposals into N entries', async () => {
    const result = await analyze(felix, BATCH, { mode: 'batch' });
    expect(result.items).toHaveLength(3);

    const entries = await confirm(
      felix,
      result.items.map((proposal) => ({
        log_date: DAY,
        slot: proposal.slot_guess === 'unknown' ? null : proposal.slot_guess,
        source_type: 'analyzed',
        analysis_id: proposal.analysis_id,
      })),
    );

    expect(entries).toHaveLength(3);
    expect((await day(felix, DAY)).entries).toHaveLength(3);
  });

  it('totals the confirmed day through @kcal/core', async () => {
    const result = await analyze(felix, BATCH, { mode: 'batch' });
    await confirm(
      felix,
      result.items.map((proposal) => ({
        log_date: DAY,
        source_type: 'analyzed',
        analysis_id: proposal.analysis_id,
      })),
    );

    // 340/400/470 + 1000/1200/1400 + 190/215/250, PERT means summed and the
    // variances root-sum-squared then widened by CORRELATION_FACTOR.
    expect((await day(felix, DAY)).totals).toEqual({ total: 1818, min: 1603, max: 2034 });
  });

  it('labels an analyzed entry from its analysis', async () => {
    const result = await analyze(felix, SEMMEL);
    const [entry] = await confirm(felix, [
      { log_date: DAY, source_type: 'analyzed', analysis_id: result.items[0]!.analysis_id },
    ]);

    expect(entry).toMatchObject({
      source_type: 'analyzed',
      label: 'Leberkässemmel',
      overridden: false,
      pinned: false,
    });
  });

  it('multiplies the estimate by portion', async () => {
    const result = await analyze(felix, SEMMEL);
    const proposal = result.items[0]!;
    const [entry] = await confirm(felix, [
      { log_date: DAY, source_type: 'analyzed', analysis_id: proposal.analysis_id, portion: 2 },
    ]);

    expect(entry!.kcal_likely).toBe(proposal.kcal_likely! * 2);
    expect(entry!.overridden).toBe(false);
  });

  it('confirms a flagged proposal as a manual entry with a typed number', async () => {
    const [entry] = await confirm(felix, [
      { log_date: DAY, source_type: 'manual', kcal_likely: 900, note: 'alles zusammen' },
    ]);

    expect(entry).toMatchObject({ source_type: 'manual', kcal_likely: 900, kcal_min: 900 });
  });

  it('rejects an analyzed entry without an analysis_id', async () => {
    const response = await as(felix).post('/api/entries', {
      log_date: DAY,
      source_type: 'analyzed',
    });

    expect(response.statusCode).toBe(400);
  });

  it('rejects another user’s analysis, with the same message as a missing one', async () => {
    const result = await analyze(felix, SEMMEL);
    const id = result.items[0]!.analysis_id!;

    const response = await as(mara).post('/api/entries', {
      log_date: DAY,
      source_type: 'analyzed',
      analysis_id: id,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toBe(`No analysis ${id}.`);
    expect(await as(mara).post('/api/entries', {
      log_date: DAY,
      source_type: 'analyzed',
      analysis_id: 9999,
    }).then((r) => r.json().error.message)).toBe('No analysis 9999.');
  });
});

// ---------------------------------------------------------------------------
// corrections written at confirm time
// ---------------------------------------------------------------------------

describe('editing a number in the review modal', () => {
  it('overrides the entry and records a correction against the analysis', async () => {
    const result = await analyze(felix, SEMMEL);
    const proposal = result.items[0]!;

    const [entry] = await confirm(felix, [
      {
        log_date: DAY,
        source_type: 'analyzed',
        analysis_id: proposal.analysis_id,
        kcal_likely: 700,
      },
    ]);

    // 500/590/700 re-centred on 700 keeps its relative width.
    expect(entry).toMatchObject({ kcal_min: 593, kcal_likely: 700, kcal_max: 831 });
    expect(entry!.overridden).toBe(true);

    expect(listCorrections(temp.db, felix.id)).toMatchObject([
      {
        entry_id: entry!.id,
        original_min: 500,
        original_likely: 590,
        original_max: 700,
        corrected_likely: 700,
        prompt_version: 'v1.0',
      },
    ]);
  });

  it('records the portioned estimate, not the one-portion one', async () => {
    const result = await analyze(felix, SEMMEL);

    const [entry] = await confirm(felix, [
      {
        log_date: DAY,
        source_type: 'analyzed',
        analysis_id: result.items[0]!.analysis_id,
        portion: 2,
        kcal_likely: 1500,
      },
    ]);

    expect(entry).toMatchObject({ portion: 2, kcal_likely: 1500 });
    expect(listCorrections(temp.db, felix.id)).toMatchObject([
      { original_min: 1000, original_likely: 1180, original_max: 1400, corrected_likely: 1500 },
    ]);
  });

  it('treats an unedited number as no edit at all — no override, no correction', async () => {
    const result = await analyze(felix, SEMMEL);
    const proposal = result.items[0]!;

    const [entry] = await confirm(felix, [
      {
        log_date: DAY,
        source_type: 'analyzed',
        analysis_id: proposal.analysis_id,
        kcal_min: proposal.kcal_min,
        kcal_likely: proposal.kcal_likely,
        kcal_max: proposal.kcal_max,
      },
    ]);

    expect(entry!.overridden).toBe(false);
    expect(listCorrections(temp.db, felix.id)).toHaveLength(0);
  });

  it('widening the range alone is not a calibration signal', async () => {
    const result = await analyze(felix, SEMMEL);

    const [entry] = await confirm(felix, [
      {
        log_date: DAY,
        source_type: 'analyzed',
        analysis_id: result.items[0]!.analysis_id,
        kcal_min: 300,
        kcal_max: 900,
      },
    ]);

    expect(entry).toMatchObject({ kcal_min: 300, kcal_likely: 590, kcal_max: 900 });
    expect(entry!.overridden).toBe(true);
    expect(listCorrections(temp.db, felix.id)).toHaveLength(0);
  });

  it('a later PATCH still measures the analysis, not the confirm-time edit', async () => {
    const result = await analyze(felix, SEMMEL);
    const [entry] = await confirm(felix, [
      {
        log_date: DAY,
        source_type: 'analyzed',
        analysis_id: result.items[0]!.analysis_id,
        kcal_likely: 700,
      },
    ]);

    const patched = await as(felix).patch(`/api/entries/${entry!.id}`, { kcal_likely: 800 });
    expect(patched.statusCode).toBe(200);

    const corrections = listCorrections(temp.db, felix.id);
    expect(corrections).toHaveLength(2);
    expect(corrections[1]).toMatchObject({
      original_min: 500,
      original_likely: 590,
      original_max: 700,
      corrected_likely: 800,
    });
  });

  it('clearing the override releases the entry back to its analysis', async () => {
    const result = await analyze(felix, SEMMEL);
    const proposal = result.items[0]!;
    const [entry] = await confirm(felix, [
      {
        log_date: DAY,
        source_type: 'analyzed',
        analysis_id: proposal.analysis_id,
        kcal_likely: 700,
      },
    ]);

    const cleared = await as(felix).patch(`/api/entries/${entry!.id}`, { kcal_likely: null });

    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().entry).toMatchObject({
      overridden: false,
      kcal_likely: proposal.kcal_likely,
    });
  });
});
