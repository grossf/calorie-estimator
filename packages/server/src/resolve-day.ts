/**
 * The only place in the server where a database row becomes a calorie.
 *
 * Everything here is loading and mapping; all arithmetic is `@kcal/core`. If
 * you find yourself wanting to add or multiply a kcal figure below, it belongs
 * in core instead — that rule is what lets the stats screen and the API agree.
 */

import {
  combineDay,
  resolveEntry,
  sumMacros,
  type AnalysisBase,
  type DayTotal,
  type EntryInput,
  type KcalRange,
  type MacroContribution,
  type MacroTotals,
  type Macros,
  type MealBase,
  type ResolutionContext,
} from '@kcal/core';
import type { Database } from 'better-sqlite3';

import { getAnalysesByIds, type AnalysisRow } from './repositories/analyses.ts';
import {
  listEntriesByDay,
  listEntriesByRange,
  type EntryRow,
} from './repositories/entries.ts';
import { getMealsByIds, type MealRow } from './repositories/meals.ts';
import type { LogDate, Slot, SourceType } from './repositories/types.ts';

export interface ResolvedDayEntry {
  id: number;
  log_date: LogDate;
  slot: Slot | null;
  position: number;
  source_type: SourceType;
  analysis_id: number | null;
  meal_id: number | null;
  portion: number;
  note: string | null;
  /** Analysis label, meal name, or null for a bare manual entry. */
  label: string | null;
  kcal_min: number;
  kcal_likely: number;
  kcal_max: number;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  /** The entry carried its own kcal. */
  overridden: boolean;
  /** Overridden *and* still attached to a source — i.e. pinned against edits. */
  pinned: boolean;
}

export interface ResolvedDay {
  date: LogDate;
  entries: ResolvedDayEntry[];
  totals: DayTotal;
  macros: MacroTotals;
}

export function toEntryInput(row: EntryRow): EntryInput {
  return {
    id: row.id,
    sourceType: row.source_type,
    analysisId: row.analysis_id,
    mealId: row.meal_id,
    portion: row.portion,
    kcalMin: row.kcal_min,
    kcalLikely: row.kcal_likely,
    kcalMax: row.kcal_max,
  };
}

function toAnalysisBase(row: AnalysisRow): AnalysisBase {
  return {
    id: row.id,
    kcal: { min: row.kcal_min, likely: row.kcal_likely, max: row.kcal_max },
    macros: { proteinG: row.protein_g, carbsG: row.carbs_g, fatG: row.fat_g },
  };
}

function toMealBase(row: MealRow): MealBase {
  return { id: row.id, baseAnalysisId: row.base_analysis_id, manualKcal: row.manual_kcal };
}

function unique(ids: readonly (number | null | undefined)[]): number[] {
  return [...new Set(ids.filter((id): id is number => id != null))];
}

export interface LoadedContext {
  /** What `@kcal/core` resolves through. */
  context: ResolutionContext;
  /** The same rows unreduced, for display fields core has no opinion about. */
  analyses: Map<number, AnalysisRow>;
  meals: Map<number, MealRow>;
}

/**
 * Load every row a set of entries can resolve through: their meals, their
 * analyses, and the analyses those meals are based on. Two queries, no N+1.
 */
export function loadResolutionContext(db: Database, entries: readonly EntryRow[]): LoadedContext {
  const mealRows = getMealsByIds(db, unique(entries.map((entry) => entry.meal_id)));
  const analysisRows = getAnalysesByIds(
    db,
    unique([
      ...entries.map((entry) => entry.analysis_id),
      ...mealRows.map((meal) => meal.base_analysis_id),
    ]),
  );

  return {
    context: {
      analyses: new Map(analysisRows.map((row) => [row.id, toAnalysisBase(row)])),
      meals: new Map(mealRows.map((row) => [row.id, toMealBase(row)])),
    },
    analyses: new Map(analysisRows.map((row) => [row.id, row])),
    meals: new Map(mealRows.map((row) => [row.id, row])),
  };
}

/** A meal's estimate for ONE portion, as the meals list and its edit dialog show it. */
export interface ResolvedMeal {
  kcal: KcalRange;
  macros: Macros | null;
}

/**
 * Resolve a set of meals' base estimates in one query.
 *
 * A meal has no `portion` of its own — that lives on the entry — so this
 * resolves each one as a synthetic single-portion meal entry. Going through
 * `resolveEntry` rather than reading `manual_kcal` directly is what keeps the
 * "manual_kcal wins, and resolves as a point estimate" rule in exactly one
 * place, whether it is a day total or a meals list asking.
 */
export function resolveMealBases(
  db: Database,
  meals: readonly MealRow[],
): Map<number, ResolvedMeal> {
  const analysisRows = getAnalysesByIds(db, unique(meals.map((meal) => meal.base_analysis_id)));
  const context: ResolutionContext = {
    analyses: new Map(analysisRows.map((row) => [row.id, toAnalysisBase(row)])),
    meals: new Map(meals.map((meal) => [meal.id, toMealBase(meal)])),
  };

  return new Map(
    meals.map((meal) => {
      const resolved = resolveEntry({ sourceType: 'meal', mealId: meal.id, portion: 1 }, context);
      return [
        meal.id,
        {
          kcal: { min: resolved.min, likely: resolved.likely, max: resolved.max },
          macros: resolved.macros,
        },
      ];
    }),
  );
}

export function resolveMealBase(db: Database, meal: MealRow): ResolvedMeal {
  return resolveMealBases(db, [meal]).get(meal.id)!;
}

function labelFor(row: EntryRow, loaded: LoadedContext): string | null {
  switch (row.source_type) {
    case 'analyzed':
      return row.analysis_id == null ? null : (loaded.analyses.get(row.analysis_id)?.label ?? null);
    case 'meal':
      return row.meal_id == null ? null : (loaded.meals.get(row.meal_id)?.name ?? null);
    case 'manual':
      return null;
  }
}

/**
 * The API shape plus the macro object core produced. `sumMacros` distinguishes
 * "no macros at all" from "macros that happen to be zero", and that distinction
 * does not survive the flattening into three nullable columns — so the day
 * arithmetic reads it from here rather than from the serialised entry.
 */
interface ResolvedRow {
  entry: ResolvedDayEntry;
  macros: Macros | null;
}

function toResolvedRow(row: EntryRow, loaded: LoadedContext): ResolvedRow {
  const resolved = resolveEntry(toEntryInput(row), loaded.context);

  const entry: ResolvedDayEntry = {
    id: row.id,
    log_date: row.log_date,
    slot: row.slot,
    position: row.position,
    source_type: row.source_type,
    analysis_id: row.analysis_id,
    meal_id: row.meal_id,
    portion: row.portion,
    note: row.note,
    label: labelFor(row, loaded),
    kcal_min: resolved.min,
    kcal_likely: resolved.likely,
    kcal_max: resolved.max,
    protein_g: resolved.macros?.proteinG ?? null,
    carbs_g: resolved.macros?.carbsG ?? null,
    fat_g: resolved.macros?.fatG ?? null,
    overridden: resolved.overridden,
    pinned: resolved.overridden && row.source_type !== 'manual',
  };

  return { entry, macros: resolved.macros };
}

function resolveRows(db: Database, rows: readonly EntryRow[]): ResolvedRow[] {
  const loaded = loadResolutionContext(db, rows);
  return rows.map((row) => toResolvedRow(row, loaded));
}

/**
 * Resolve an arbitrary set of entry rows — not necessarily one day's worth.
 * `POST` and `PATCH` answer with the rows they touched, and those can span
 * dates, so the loading is shared but the day arithmetic is not.
 */
export function resolveEntryRows(db: Database, rows: readonly EntryRow[]): ResolvedDayEntry[] {
  return resolveRows(db, rows).map((resolved) => resolved.entry);
}

/** One row, for the single-entry responses. */
export function resolveEntryRow(db: Database, row: EntryRow): ResolvedDayEntry {
  return resolveEntryRows(db, [row])[0]!;
}

/** One day's worth of already-resolved rows, combined. The only caller of `combineDay`. */
function combineResolvedRows(date: LogDate, resolved: readonly ResolvedRow[]): ResolvedDay {
  const ranges: KcalRange[] = resolved.map(({ entry }) => ({
    min: entry.kcal_min,
    likely: entry.kcal_likely,
    max: entry.kcal_max,
  }));
  const contributions: MacroContribution[] = resolved.map(({ entry, macros }) => ({
    likely: entry.kcal_likely,
    macros,
  }));

  return {
    date,
    entries: resolved.map(({ entry }) => entry),
    totals: combineDay(ranges),
    macros: sumMacros(contributions),
  };
}

export function resolveDay(db: Database, userId: number, date: LogDate): ResolvedDay {
  return combineResolvedRows(date, resolveRows(db, listEntriesByDay(db, userId, date)));
}

/**
 * Every **logged** day in a range, resolved in one pass.
 *
 * A day with no entries is absent from the map rather than present as a zero:
 * stats fills those gaps with null (spec §2), and the only way to keep that
 * honest is for "no row" and "a day totalling nothing" to stay distinguishable
 * all the way through. A logged day whose entries happen to sum to 0 kcal is
 * still in here, which is exactly the distinction.
 *
 * Two queries for the whole range, not two per day — the resolution context is
 * loaded once across every row a month touches.
 */
export function resolveDays(
  db: Database,
  userId: number,
  from: LogDate,
  to: LogDate,
): Map<LogDate, ResolvedDay> {
  const rows = listEntriesByRange(db, userId, from, to);
  const loaded = loadResolutionContext(db, rows);

  const byDate = new Map<LogDate, ResolvedRow[]>();
  for (const row of rows) {
    const day = byDate.get(row.log_date) ?? [];
    day.push(toResolvedRow(row, loaded));
    byDate.set(row.log_date, day);
  }

  return new Map(
    [...byDate].map(([date, resolved]) => [date, combineResolvedRows(date, resolved)]),
  );
}
