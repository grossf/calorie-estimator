/**
 * `POST /api/analyze`, minus the HTTP: cache, call, validate, persist.
 *
 * The order matters and is the whole design. A cache hit must happen *before*
 * the client is touched — that is what makes principle 3 ("the same input always
 * gives the same number") free rather than merely likely, and what makes a
 * repeat of "Leberkässemmel" cost nothing. Everything after the hit is about
 * making sure a wrong number cannot get written: the validator runs before the
 * insert, and both the run and its analyses go in as one transaction.
 *
 * Entries are deliberately not created here (spec §3). Analyze returns
 * proposals; the review modal edits them; `POST /api/entries` commits them. That
 * two-step is what gives you a moment to fix a segmentation error before it
 * enters your history.
 *
 * No kcal arithmetic. Sorting and rounding what the model returned lives in
 * `analysis/validate.ts`, and it is not the same thing as adding calories up.
 */

import type { Database } from 'better-sqlite3';

import type { AnalysisClient } from './analysis/client.ts';
import { hashText } from './analysis/normalise.ts';
import { validateItems, type ProposalFlag } from './analysis/validate.ts';
import {
  createAnalysis,
  createAnalysisRun,
  findCachedAnalyses,
  type AnalysisRow,
  type AnalysisRunRow,
} from './repositories/analyses.ts';
import type { AnalysisMode, Locale } from './repositories/types.ts';

/** Spec §3's body. `date` is accepted there and is not this module's business. */
export interface AnalyzeInput {
  text: string;
  mode: AnalysisMode;
}

/**
 * One proposed item. Exactly one of `analysis`/`flag` is set: a proposal either
 * has a stored estimate behind it or is a flagged one the user has to price
 * themselves.
 */
export interface AnalyzeProposal {
  analysis: AnalysisRow | null;
  flag: ProposalFlag | null;
  item_text: string;
  label: string;
}

export interface AnalyzeOutcome {
  run: AnalysisRunRow;
  proposals: AnalyzeProposal[];
  cacheHit: boolean;
}

export interface AnalyzeUser {
  id: number;
  locale: Locale;
}

/**
 * Which analyses a hit may be served from, and which hash a new one is stored
 * under.
 *
 * Only `single` and `meal` are cacheable. A batch dump cannot be looked up
 * before segmentation — by the time you know its items you have already paid
 * for the call (spec §1) — so batch always calls, and its items are stored
 * under **their own** `item_text` hash instead. That is not a consolation
 * prize: it is what makes tomorrow's single "Schnitzel mit Pommes" free.
 */
function isCacheable(mode: AnalysisMode): boolean {
  return mode !== 'batch';
}

export async function analyzeText(
  db: Database,
  client: AnalysisClient,
  user: AnalyzeUser,
  input: AnalyzeInput,
): Promise<AnalyzeOutcome> {
  const cacheable = isCacheable(input.mode);
  const inputHash = hashText(input.text);

  const key = {
    user_id: user.id,
    input_hash: inputHash,
    prompt_version: client.promptVersion,
    model: client.model,
  };

  if (cacheable) {
    const cached = findCachedAnalyses(db, key);
    if (cached.length > 0) {
      // A run row is still written, marked `cache_hit`, so usage stays auditable
      // — a free call is not an invisible one.
      const run = createAnalysisRun(db, {
        user_id: user.id,
        input_text: input.text,
        mode: input.mode,
        model: client.model,
        prompt_version: client.promptVersion,
        cache_hit: true,
      });

      return { run, cacheHit: true, proposals: cached.map(fromAnalysis) };
    }
  }

  const startedAt = Date.now();
  const result = await client.analyze({
    text: input.text,
    mode: input.mode,
    locale: user.locale,
  });
  const latency = result.latency_ms ?? Date.now() - startedAt;

  const validated = validateItems(result.items, input.text);

  return db.transaction((): AnalyzeOutcome => {
    const run = createAnalysisRun(db, {
      user_id: user.id,
      input_text: input.text,
      mode: input.mode,
      model: client.model,
      prompt_version: client.promptVersion,
      input_tokens: result.input_tokens,
      output_tokens: result.output_tokens,
      cache_read_tokens: result.cache_read_tokens,
      latency_ms: latency,
      raw_response: result.raw_response,
      cache_hit: false,
    });

    const proposals = validated.map((proposal): AnalyzeProposal => {
      if (proposal.kind === 'manual') {
        // Nothing is stored for a flagged item. It was never an estimate, and a
        // 12,000 kcal row would sit in the cache waiting to be served back.
        return {
          analysis: null,
          flag: proposal.flag,
          item_text: proposal.item_text,
          label: proposal.label,
        };
      }

      const { kind: _kind, ...columns } = proposal;
      const analysis = createAnalysis(db, {
        ...columns,
        run_id: run.id,
        user_id: user.id,
        input_hash: cacheable ? inputHash : hashText(proposal.item_text),
        prompt_version: client.promptVersion,
        model: client.model,
      });

      return fromAnalysis(analysis);
    });

    return { run, proposals, cacheHit: false };
  })();
}

function fromAnalysis(analysis: AnalysisRow): AnalyzeProposal {
  return { analysis, flag: null, item_text: analysis.item_text, label: analysis.label };
}
