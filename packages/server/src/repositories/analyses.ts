/**
 * `analysis_runs` (one per API call) and `analyses` (one per food item).
 *
 * The cache key is `(user_id, input_hash, prompt_version, model)` and lives
 * entirely on `analyses` — `prompt_version` and `model` are denormalised off
 * the run for exactly that reason. `model` is in the key because CLAUDE_MODEL
 * is meant to be swapped: without it, a swap silently returns the previous
 * model's answers, so the comparison you swapped in order to make is against
 * stale data.
 */

import type { Database } from 'better-sqlite3';

import {
  fromJsonArray,
  nowIso,
  toJsonArray,
  type AnalysisMode,
  type Confidence,
  type SlotGuess,
} from './types.ts';

interface AnalysisRunColumns {
  id: number;
  user_id: number;
  input_text: string;
  mode: AnalysisMode;
  model: string;
  prompt_version: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  latency_ms: number | null;
  raw_response: string | null;
  cache_hit: number;
  created_at: string;
}

export type AnalysisRunRow = AnalysisRunColumns;

export interface NewAnalysisRun {
  user_id: number;
  input_text: string;
  mode: AnalysisMode;
  model: string;
  prompt_version: string;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_tokens?: number | null;
  latency_ms?: number | null;
  raw_response?: string | null;
  cache_hit?: boolean;
}

/**
 * A row of `analyses`, except that the two JSON array columns come back parsed
 * — they are always arrays of strings and every caller wants them that way.
 */
export interface AnalysisRow {
  id: number;
  run_id: number;
  user_id: number;
  item_text: string;
  label: string;
  slot_guess: SlotGuess | null;
  kcal_min: number;
  kcal_likely: number;
  kcal_max: number;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  detail_score: number | null;
  confidence: Confidence;
  clarifying_factors: string[];
  assumptions: string[];
  input_hash: string | null;
  prompt_version: string;
  model: string;
  created_at: string;
}

export interface NewAnalysis {
  run_id: number;
  user_id: number;
  item_text: string;
  label: string;
  slot_guess?: SlotGuess | null;
  kcal_min: number;
  kcal_likely: number;
  kcal_max: number;
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
  detail_score?: number | null;
  confidence: Confidence;
  clarifying_factors?: readonly string[] | null;
  assumptions?: readonly string[] | null;
  input_hash?: string | null;
  prompt_version: string;
  model: string;
}

export interface CacheKey {
  user_id: number;
  input_hash: string;
  prompt_version: string;
  model: string;
}

type RawAnalysisRow = Omit<AnalysisRow, 'clarifying_factors' | 'assumptions'> & {
  clarifying_factors: string | null;
  assumptions: string | null;
};

function hydrate(row: RawAnalysisRow | undefined): AnalysisRow | undefined {
  if (row == null) return undefined;
  return {
    ...row,
    clarifying_factors: fromJsonArray(row.clarifying_factors),
    assumptions: fromJsonArray(row.assumptions),
  };
}

export function createAnalysisRun(db: Database, run: NewAnalysisRun): AnalysisRunRow {
  const info = db
    .prepare(
      `INSERT INTO analysis_runs (user_id, input_text, mode, model, prompt_version,
                                  input_tokens, output_tokens, cache_read_tokens, latency_ms,
                                  raw_response, cache_hit, created_at)
       VALUES (@user_id, @input_text, @mode, @model, @prompt_version,
               @input_tokens, @output_tokens, @cache_read_tokens, @latency_ms,
               @raw_response, @cache_hit, @created_at)`,
    )
    .run({
      user_id: run.user_id,
      input_text: run.input_text,
      mode: run.mode,
      model: run.model,
      prompt_version: run.prompt_version,
      input_tokens: run.input_tokens ?? null,
      output_tokens: run.output_tokens ?? null,
      cache_read_tokens: run.cache_read_tokens ?? null,
      latency_ms: run.latency_ms ?? null,
      raw_response: run.raw_response ?? null,
      cache_hit: run.cache_hit ? 1 : 0,
      created_at: nowIso(),
    });

  return getAnalysisRun(db, Number(info.lastInsertRowid))!;
}

export function getAnalysisRun(db: Database, id: number): AnalysisRunRow | undefined {
  return db.prepare('SELECT * FROM analysis_runs WHERE id = ?').get(id) as
    | AnalysisRunRow
    | undefined;
}

export function createAnalysis(db: Database, analysis: NewAnalysis): AnalysisRow {
  const info = db
    .prepare(
      `INSERT INTO analyses (run_id, user_id, item_text, label, slot_guess,
                             kcal_min, kcal_likely, kcal_max,
                             protein_g, carbs_g, fat_g, detail_score, confidence,
                             clarifying_factors, assumptions, input_hash,
                             prompt_version, model, created_at)
       VALUES (@run_id, @user_id, @item_text, @label, @slot_guess,
               @kcal_min, @kcal_likely, @kcal_max,
               @protein_g, @carbs_g, @fat_g, @detail_score, @confidence,
               @clarifying_factors, @assumptions, @input_hash,
               @prompt_version, @model, @created_at)`,
    )
    .run({
      run_id: analysis.run_id,
      user_id: analysis.user_id,
      item_text: analysis.item_text,
      label: analysis.label,
      slot_guess: analysis.slot_guess ?? null,
      kcal_min: analysis.kcal_min,
      kcal_likely: analysis.kcal_likely,
      kcal_max: analysis.kcal_max,
      protein_g: analysis.protein_g ?? null,
      carbs_g: analysis.carbs_g ?? null,
      fat_g: analysis.fat_g ?? null,
      detail_score: analysis.detail_score ?? null,
      confidence: analysis.confidence,
      clarifying_factors: toJsonArray(analysis.clarifying_factors),
      assumptions: toJsonArray(analysis.assumptions),
      input_hash: analysis.input_hash ?? null,
      prompt_version: analysis.prompt_version,
      model: analysis.model,
      created_at: nowIso(),
    });

  return getAnalysis(db, Number(info.lastInsertRowid))!;
}

export function getAnalysis(db: Database, id: number): AnalysisRow | undefined {
  return hydrate(
    db.prepare('SELECT * FROM analyses WHERE id = ?').get(id) as RawAnalysisRow | undefined,
  );
}

export function getAnalysesByIds(db: Database, ids: readonly number[]): AnalysisRow[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT * FROM analyses WHERE id IN (${placeholders})`)
    .all(...ids) as RawAnalysisRow[];
  return rows.map((row) => hydrate(row)!);
}

/** Every analysis a user owns, for the export. Ordered by id, which is chronological. */
export function listAnalyses(db: Database, userId: number): AnalysisRow[] {
  const rows = db
    .prepare('SELECT * FROM analyses WHERE user_id = ? ORDER BY id')
    .all(userId) as RawAnalysisRow[];
  return rows.map((row) => hydrate(row)!);
}

export function listAnalysesByRun(db: Database, runId: number): AnalysisRow[] {
  const rows = db
    .prepare('SELECT * FROM analyses WHERE run_id = ? ORDER BY id')
    .all(runId) as RawAnalysisRow[];
  return rows.map((row) => hydrate(row)!);
}

/** The whole point of `idx_analyses_hash`. Most recent wins if there are several. */
export function findCachedAnalysis(db: Database, key: CacheKey): AnalysisRow | undefined {
  return hydrate(
    db
      .prepare(
        `SELECT * FROM analyses
         WHERE user_id = @user_id AND input_hash = @input_hash
           AND prompt_version = @prompt_version AND model = @model
         ORDER BY id DESC LIMIT 1`,
      )
      .get(key) as RawAnalysisRow | undefined,
  );
}

/**
 * Every analysis a cache hit should return, which is not the same as "every row
 * with this hash".
 *
 * One input can segment into several items — "Leberkässemmel und ein Kaffee" is
 * two — and they all carry the hash of the input that produced them. Returning
 * the newest row alone would serve back half a breakfast; returning every
 * matching row ever would serve the same items twice after a re-analysis. So:
 * find the most recent matching run, then take that run's items.
 */
export function findCachedAnalyses(db: Database, key: CacheKey): AnalysisRow[] {
  const rows = db
    .prepare(
      `SELECT * FROM analyses
       WHERE user_id = @user_id AND input_hash = @input_hash
         AND prompt_version = @prompt_version AND model = @model
         AND run_id = (
           SELECT run_id FROM analyses
           WHERE user_id = @user_id AND input_hash = @input_hash
             AND prompt_version = @prompt_version AND model = @model
           ORDER BY id DESC LIMIT 1
         )
       ORDER BY id`,
    )
    .all(key) as RawAnalysisRow[];

  return rows.map((row) => hydrate(row)!);
}
