/**
 * The calibration signal. `original_*` always records **the analysis's**
 * numbers, never the previously-corrected ones — correct the same entry twice
 * and the second row must still measure Claude, not your own first correction.
 *
 * `entry_id` is nullable and deletes to NULL: deleting an entry must not
 * destroy the data this table exists to collect.
 */

import type { Database } from 'better-sqlite3';

import { nowIso } from './types.ts';

export interface CorrectionRow {
  id: number;
  entry_id: number | null;
  user_id: number;
  original_min: number | null;
  original_likely: number | null;
  original_max: number | null;
  corrected_likely: number;
  prompt_version: string | null;
  created_at: string;
}

export interface NewCorrection {
  entry_id?: number | null;
  user_id: number;
  original_min?: number | null;
  original_likely?: number | null;
  original_max?: number | null;
  corrected_likely: number;
  prompt_version?: string | null;
}

export function createCorrection(db: Database, correction: NewCorrection): CorrectionRow {
  const info = db
    .prepare(
      `INSERT INTO corrections (entry_id, user_id, original_min, original_likely, original_max,
                                corrected_likely, prompt_version, created_at)
       VALUES (@entry_id, @user_id, @original_min, @original_likely, @original_max,
               @corrected_likely, @prompt_version, @created_at)`,
    )
    .run({
      entry_id: correction.entry_id ?? null,
      user_id: correction.user_id,
      original_min: correction.original_min ?? null,
      original_likely: correction.original_likely ?? null,
      original_max: correction.original_max ?? null,
      corrected_likely: correction.corrected_likely,
      prompt_version: correction.prompt_version ?? null,
      created_at: nowIso(),
    });

  return db.prepare('SELECT * FROM corrections WHERE id = ?').get(Number(info.lastInsertRowid)) as
    CorrectionRow;
}

export function listCorrections(db: Database, userId: number): CorrectionRow[] {
  return db
    .prepare('SELECT * FROM corrections WHERE user_id = ? ORDER BY created_at, id')
    .all(userId) as CorrectionRow[];
}
