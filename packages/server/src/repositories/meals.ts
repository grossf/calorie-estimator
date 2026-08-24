/**
 * Meals are reusable and per-user. `base_analysis_id` holds the estimate for
 * ONE portion — `portion` lives on the entry and never propagates.
 *
 * Editing a meal here is what makes estimates move retroactively: nothing is
 * copied onto the entries, so every non-pinned entry re-resolves through the
 * meal on its next read. Meals archive rather than delete, because history
 * references them.
 */

import type { Database } from 'better-sqlite3';

import { buildPatch, nowIso } from './types.ts';

export interface MealRow {
  id: number;
  user_id: number;
  name: string;
  description: string;
  portion_label: string | null;
  base_analysis_id: number | null;
  manual_kcal: number | null;
  archived: number;
  created_at: string;
  updated_at: string;
}

export interface NewMeal {
  user_id: number;
  name: string;
  description: string;
  portion_label?: string | null;
  base_analysis_id?: number | null;
  manual_kcal?: number | null;
}

export interface MealPatch {
  name?: string;
  description?: string;
  portion_label?: string | null;
  base_analysis_id?: number | null;
  manual_kcal?: number | null;
  archived?: boolean;
}

export function createMeal(db: Database, meal: NewMeal): MealRow {
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO meals (user_id, name, description, portion_label,
                          base_analysis_id, manual_kcal, created_at, updated_at)
       VALUES (@user_id, @name, @description, @portion_label,
               @base_analysis_id, @manual_kcal, @created_at, @updated_at)`,
    )
    .run({
      user_id: meal.user_id,
      name: meal.name,
      description: meal.description,
      portion_label: meal.portion_label ?? null,
      base_analysis_id: meal.base_analysis_id ?? null,
      manual_kcal: meal.manual_kcal ?? null,
      created_at: now,
      updated_at: now,
    });

  return getMeal(db, Number(info.lastInsertRowid))!;
}

export function getMeal(db: Database, id: number): MealRow | undefined {
  return db.prepare('SELECT * FROM meals WHERE id = ?').get(id) as MealRow | undefined;
}

export function getMealsByIds(db: Database, ids: readonly number[]): MealRow[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(', ');
  return db.prepare(`SELECT * FROM meals WHERE id IN (${placeholders})`).all(...ids) as MealRow[];
}

export function listMeals(
  db: Database,
  userId: number,
  options: { includeArchived?: boolean } = {},
): MealRow[] {
  const sql = options.includeArchived
    ? 'SELECT * FROM meals WHERE user_id = ? ORDER BY name COLLATE NOCASE'
    : 'SELECT * FROM meals WHERE user_id = ? AND archived = 0 ORDER BY name COLLATE NOCASE';
  return db.prepare(sql).all(userId) as MealRow[];
}

export function updateMeal(db: Database, id: number, patch: MealPatch): MealRow | undefined {
  const normalised: Record<string, unknown> = {
    ...patch,
    ...(patch.archived === undefined ? {} : { archived: patch.archived ? 1 : 0 }),
    updated_at: nowIso(),
  };

  const built = buildPatch(normalised, [
    'name',
    'description',
    'portion_label',
    'base_analysis_id',
    'manual_kcal',
    'archived',
    'updated_at',
  ]);
  if (built == null) return getMeal(db, id);

  db.prepare(`UPDATE meals SET ${built.clause} WHERE id = @id`).run({ ...built.params, id });
  return getMeal(db, id);
}

/** DELETE archives (spec §3) — entries in history reference these rows. */
export function archiveMeal(db: Database, id: number): MealRow | undefined {
  return updateMeal(db, id, { archived: true });
}

export interface MealImpact {
  affected_count: number;
  pinned_count: number;
  first_date: string | null;
  last_date: string | null;
}

/**
 * What `GET /api/meals/:id/impact` reports: how many entries an edit would
 * move, how many are pinned against it, and over what span.
 *
 * The span covers the **affected** entries only, not every entry referencing
 * the meal. The dialog quotes both in one sentence — "this changes 12 entries
 * across <range>, pinned entries are unaffected" — so a range that included
 * dates where nothing moves would be describing the wrong set.
 */
export function mealImpact(db: Database, userId: number, id: number): MealImpact {
  return db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kcal_likely IS NULL THEN 1 ELSE 0 END), 0) AS affected_count,
              COALESCE(SUM(CASE WHEN kcal_likely IS NULL THEN 0 ELSE 1 END), 0) AS pinned_count,
              MIN(CASE WHEN kcal_likely IS NULL THEN log_date END) AS first_date,
              MAX(CASE WHEN kcal_likely IS NULL THEN log_date END) AS last_date
       FROM entries WHERE user_id = ? AND meal_id = ?`,
    )
    .get(userId, id) as MealImpact;
}
