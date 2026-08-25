/**
 * Plain-object shapes the kcal math operates on.
 *
 * These are deliberately *not* database rows. `@kcal/server` maps rows into
 * these in one place (`resolveDay`), which is what keeps kcal arithmetic out of
 * the rest of the system. Field names are camelCase; the DB's snake_case
 * columns are named in the comments so the mapping is obvious.
 */

/** The three numbers every entry type resolves to. */
export interface KcalRange {
  min: number;
  likely: number;
  max: number;
}

/** Macros are optional per field: the schema allows NULL, the prompt does not. */
export interface Macros {
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
}

/** An `analyses` row, reduced to what resolution needs. */
export interface AnalysisBase {
  id: number;
  /** kcal_min / kcal_likely / kcal_max, for ONE portion. */
  kcal: KcalRange;
  macros?: Macros | null;
}

/** A `meals` row, reduced to what resolution needs. Base values are one portion. */
export interface MealBase {
  id: number;
  baseAnalysisId?: number | null;
  /** Wins over `baseAnalysisId` when both are set. Resolves as a point estimate. */
  manualKcal?: number | null;
}

export type SourceType = 'analyzed' | 'meal' | 'manual';

/** An `entries` row, reduced to what resolution needs. */
export interface EntryInput {
  id?: number;
  sourceType: SourceType;
  analysisId?: number | null;
  mealId?: number | null;
  /** Multiplier. Defaults to 1. Never applied to an override. */
  portion?: number | null;
  /** The override columns. A non-null `kcalLikely` short-circuits resolution. */
  kcalMin?: number | null;
  kcalLikely?: number | null;
  kcalMax?: number | null;
}

/**
 * Everything `resolveEntry` needs to look up. Built once per request from the
 * rows a day (or a stats range) touches — resolution itself does no I/O.
 */
export interface ResolutionContext {
  analyses?: ReadonlyMap<number, AnalysisBase>;
  meals?: ReadonlyMap<number, MealBase>;
}

export interface ResolvedEntry extends KcalRange {
  /** Scaled by portion, or by the override ratio. Null when the source has none. */
  macros: Macros | null;
  /** True when the entry carried its own kcal — a manual entry or a pinned one. */
  overridden: boolean;
}

/** The mean/σ pair a day contributes to a rolling average. */
export interface DayStat {
  mean: number;
  /** Already multiplied by CORRELATION_FACTOR. */
  sd: number;
}

/** A day's stat pair plus the rounded triple that gets displayed. */
export interface DayTotal extends DayStat {
  total: number;
  min: number;
  max: number;
}

export interface MacroTotals {
  proteinG: number;
  carbsG: number;
  fatG: number;
  /** kcal belonging to entries that actually carried macros. */
  coveredKcal: number;
  /** kcal of every entry, macros or not. Compare the two to decide on hiding. */
  totalKcal: number;
}

/** What `sumMacros` needs from each entry: its likely kcal and its macros. */
export interface MacroContribution {
  likely: number;
  macros: Macros | null;
}

/**
 * A period's change against the one before it. `pct` is null when the previous
 * period averaged zero — there is no percentage against nothing, and printing
 * one would be inventing a number.
 */
export interface PeriodDelta {
  /** Change in the mean, in kcal. Negative when the period came in lower. */
  kcal: number;
  /** The same change as a percentage of the previous period, or null. */
  pct: number | null;
}
