/**
 * The seam between "we need an estimate" and "Claude is on the other end".
 *
 * Stage 6 ships only the stub. Stage 7 adds a `ClaudeClient` implementing this
 * same interface, and nothing above it changes — which is the point of writing
 * the pipeline against an interface a hand-written fixture can satisfy.
 *
 * `model` and `promptVersion` are properties rather than results of a call
 * because the cache key needs them *before* deciding whether to call at all
 * (spec §1). Swapping `CLAUDE_MODEL` must miss the cache rather than silently
 * serving the previous model's answers back as the new model's.
 */

import type { AnalysisMode, Confidence, Locale, SlotGuess } from '../repositories/types.ts';

/**
 * One item as the model returned it, matching spec §4's output schema exactly.
 * Deliberately un-validated: the grammar constrains shape, not semantics, so
 * everything here is still suspect until `validateItems` has seen it.
 */
export interface RawAnalysisItem {
  item_text: string;
  label: string;
  slot_guess: SlotGuess;
  kcal_min: number;
  kcal_likely: number;
  kcal_max: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  detail_score: number;
  confidence: Confidence;
  clarifying_factors: string[];
  assumptions: string[];
}

export interface AnalysisRequest {
  /** The raw thing the user typed. Never normalised — the model reads prose. */
  text: string;
  mode: AnalysisMode;
  /** The user's `locale`, which spec §4 uses as a prompt hint. */
  locale: Locale;
}

/** What a call cost and what it produced. Every field but `items` is for the run row. */
export interface AnalysisResult {
  items: RawAnalysisItem[];
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_tokens?: number | null;
  latency_ms?: number | null;
  raw_response?: string | null;
}

export interface AnalysisClient {
  readonly model: string;
  readonly promptVersion: string;
  analyze(request: AnalysisRequest): Promise<AnalysisResult>;
}

/**
 * The call did not produce a usable answer — no network, or a `stop_reason` of
 * `max_tokens`, which is a broken structured output rather than a short one
 * (spec §4). Surfaced as a 502: it is neither the client's mistake nor a bug
 * here, and the user's text is worth keeping so they can retry.
 */
export class AnalysisUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AnalysisUnavailableError';
  }
}
