/**
 * Small builders so tests can say "a user with an analysis" in one line.
 * Everything goes through the repositories, so the fixtures exercise the same
 * inserts the app will.
 */

import type { Database } from 'better-sqlite3';

import { createAnalysis, createAnalysisRun, type AnalysisRow } from '../repositories/analyses.ts';
import { createUser, type UserRow } from '../repositories/users.ts';

export function makeUser(db: Database, username = 'tester'): UserRow {
  return createUser(db, { username, password_hash: `hash-of-${username}` });
}

/** An analysis (and the run it belongs to) with the given one-portion kcal. */
export function makeAnalysis(
  db: Database,
  userId: number,
  kcal: [min: number, likely: number, max: number],
  overrides: Partial<Parameters<typeof createAnalysis>[1]> = {},
): AnalysisRow {
  const run = createAnalysisRun(db, {
    user_id: userId,
    input_text: overrides.item_text ?? 'fixture',
    mode: 'single',
    model: 'claude-haiku-4-5',
    prompt_version: 'v1.0',
  });

  return createAnalysis(db, {
    run_id: run.id,
    user_id: userId,
    item_text: 'fixture',
    label: 'Fixture',
    kcal_min: kcal[0],
    kcal_likely: kcal[1],
    kcal_max: kcal[2],
    confidence: 'medium',
    prompt_version: run.prompt_version,
    model: run.model,
    ...overrides,
  });
}
