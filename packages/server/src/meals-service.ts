/**
 * The rules a meal mutation has to get right beyond writing a row.
 *
 * There are only two, and both exist because a meal is a *shared* estimate:
 *
 * - **A meal must stay resolvable.** The schema's CHECK enforces
 *   `base_analysis_id IS NOT NULL OR manual_kcal IS NOT NULL`, but a constraint
 *   failure surfaces as a 500. A patch that would empty both is a client
 *   mistake worth a readable 400, so it is caught here, before the write.
 * - **A base analysis must belong to the same user.** Nothing in SQL says so —
 *   `analyses.user_id` and `meals.user_id` are independent foreign keys — and a
 *   meal pointing at someone else's analysis would leak their numbers into this
 *   user's history through a perfectly ordinary day view.
 *
 * Nothing here computes kcal. Editing a meal deliberately writes *nothing* onto
 * the entries that reference it: propagation is a property of resolution, and
 * copying values forward would be the one thing that breaks it.
 */

import type { Database } from 'better-sqlite3';

import { getAnalysis } from './repositories/analyses.ts';
import {
  archiveMeal,
  createMeal,
  getMeal,
  listMeals,
  mealImpact,
  updateMeal,
  type MealImpact,
  type MealRow,
} from './repositories/meals.ts';

export interface NewMealInput {
  name: string;
  description: string;
  portion_label?: string | null;
  base_analysis_id?: number | null;
  manual_kcal?: number | null;
}

export interface MealUpdate {
  name?: string;
  description?: string;
  portion_label?: string | null;
  base_analysis_id?: number | null;
  manual_kcal?: number | null;
  archived?: boolean;
}

/** Thrown for a meal the schema accepts but the rules above do not. */
export class MealRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MealRuleError';
  }
}

function assertOwnedAnalysis(db: Database, userId: number, analysisId: number | null): void {
  if (analysisId == null) return;

  const analysis = getAnalysis(db, analysisId);
  // Missing and not-yours give the same message on purpose: a meal create is
  // not a way to find out which analysis ids another user has.
  if (analysis === undefined || analysis.user_id !== userId) {
    throw new MealRuleError(`No analysis ${analysisId}.`);
  }
}

function assertResolvable(base: number | null, manual: number | null): void {
  if (base == null && manual == null) {
    throw new MealRuleError(
      'A meal needs either a base analysis or a manual_kcal — otherwise it can never be resolved.',
    );
  }
}

export function createMealForUser(db: Database, userId: number, input: NewMealInput): MealRow {
  const base = input.base_analysis_id ?? null;
  const manual = input.manual_kcal ?? null;

  assertResolvable(base, manual);
  assertOwnedAnalysis(db, userId, base);

  return createMeal(db, {
    user_id: userId,
    name: input.name,
    description: input.description,
    portion_label: input.portion_label ?? null,
    base_analysis_id: base,
    manual_kcal: manual,
  });
}

/** A meal, or `null` when it does not exist or is not this user's. */
export function getMealForUser(db: Database, userId: number, mealId: number): MealRow | null {
  const meal = getMeal(db, mealId);
  return meal === undefined || meal.user_id !== userId ? null : meal;
}

export function listMealsForUser(
  db: Database,
  userId: number,
  options: { includeArchived?: boolean } = {},
): MealRow[] {
  return listMeals(db, userId, options);
}

/**
 * Apply a patch, returning the updated meal or `null` when it is not this
 * user's. The resolvability check runs against the *post-patch* pair, so
 * `{base_analysis_id: null, manual_kcal: 550}` is fine and
 * `{manual_kcal: null}` on a meal with no base is not.
 */
export function patchMealForUser(
  db: Database,
  userId: number,
  mealId: number,
  update: MealUpdate,
): MealRow | null {
  const meal = getMealForUser(db, userId, mealId);
  if (meal === null) return null;

  const base =
    update.base_analysis_id === undefined ? meal.base_analysis_id : update.base_analysis_id;
  const manual = update.manual_kcal === undefined ? meal.manual_kcal : update.manual_kcal;

  assertResolvable(base, manual);
  if (update.base_analysis_id !== undefined) assertOwnedAnalysis(db, userId, base);

  return updateMeal(db, mealId, update) ?? null;
}

/**
 * DELETE archives (spec §3). Entries keep resolving through an archived meal —
 * the flag only decides whether it is offered for new ones.
 */
export function archiveMealForUser(db: Database, userId: number, mealId: number): MealRow | null {
  if (getMealForUser(db, userId, mealId) === null) return null;
  return archiveMeal(db, mealId) ?? null;
}

export function mealImpactForUser(
  db: Database,
  userId: number,
  mealId: number,
): MealImpact | null {
  if (getMealForUser(db, userId, mealId) === null) return null;
  return mealImpact(db, userId, mealId);
}
