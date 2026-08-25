/**
 * The kcal module. Pure functions, no imports outside the standard library.
 *
 * Everything that turns food into numbers lives here — spec §1's resolution
 * order and spec §2's PERT arithmetic. Nothing else in the system is allowed to
 * do kcal math, which is the only reason the stats screen and the API can be
 * trusted to agree.
 */

import type {
  AnalysisBase,
  DayStat,
  DayTotal,
  EntryInput,
  KcalRange,
  MacroContribution,
  MacroTotals,
  Macros,
  MealBase,
  PeriodDelta,
  ResolutionContext,
  ResolvedEntry,
  SourceType,
} from './types.ts';

/**
 * A p10..p90 span is 2 × 1.2816 σ. NOT the classic PERT divisor of 6, which
 * assumes near-absolute bounds — §4's prompt asks the model for percentiles,
 * and /6 understates every item's σ by 2.34×.
 */
export const RANGE_TO_SD_DIVISOR = 2.56;

/**
 * Entries err in the same direction: if you underestimate portions you do it
 * all day. Independent-error summation understates real uncertainty, so the
 * combined σ is inflated. A deliberate fudge, and the only one.
 */
export const CORRELATION_FACTOR = 1.3;

const SOURCE_TYPES: readonly SourceType[] = ['analyzed', 'meal', 'manual'];

/** Thrown instead of returning zeros. A missing number must never look like 0 kcal. */
export class UnresolvableEntryError extends Error {
  readonly entry: EntryInput;

  constructor(message: string, entry: EntryInput) {
    super(message);
    this.name = 'UnresolvableEntryError';
    this.entry = entry;
  }
}

// ---------------------------------------------------------------------------
// range helpers
// ---------------------------------------------------------------------------

/** Multiply a range by a portion multiplier. Does not round. */
export function scale(range: KcalRange, factor: number): KcalRange {
  return {
    min: range.min * factor,
    likely: range.likely * factor,
    max: range.max * factor,
  };
}

/**
 * Whole kcal. Exported because `scale` deliberately does not round, so every
 * caller that wants a storable or displayable triple needs this immediately
 * afterwards — including `@kcal/web`'s optimistic updates, which would
 * otherwise have to write the `Math.round` themselves and put kcal arithmetic
 * back outside this module (CLAUDE.md).
 */
export function roundRange(range: KcalRange): KcalRange {
  return {
    min: Math.round(range.min),
    likely: Math.round(range.likely),
    max: Math.round(range.max),
  };
}

/**
 * Grammar constraints don't cover semantics and neither do CHECK constraints:
 * sort the three values rather than trusting their order (spec §4).
 */
function sortRange(range: KcalRange): KcalRange {
  const [min, likely, max] = [range.min, range.likely, range.max].sort((a, b) => a - b) as [
    number,
    number,
    number,
  ];
  return { min, likely, max };
}

function scaleMacros(macros: Macros | null | undefined, factor: number): Macros | null {
  if (macros == null) return null;
  return {
    proteinG: macros.proteinG == null ? null : macros.proteinG * factor,
    carbsG: macros.carbsG == null ? null : macros.carbsG * factor,
    fatG: macros.fatG == null ? null : macros.fatG * factor,
  };
}

// ---------------------------------------------------------------------------
// PERT
// ---------------------------------------------------------------------------

/** The PERT mean and σ for one item. */
export function pert(range: KcalRange): DayStat {
  return {
    mean: (range.min + 4 * range.likely + range.max) / 6,
    sd: (range.max - range.min) / RANGE_TO_SD_DIVISOR,
  };
}

// ---------------------------------------------------------------------------
// resolution
// ---------------------------------------------------------------------------

/** The entry's own kcal columns, or null when it has none. */
function readOverride(entry: EntryInput): KcalRange | null {
  if (entry.kcalLikely == null) return null;
  const likely = entry.kcalLikely;
  return sortRange({
    min: entry.kcalMin ?? likely,
    likely,
    max: entry.kcalMax ?? likely,
  });
}

interface SourceBase {
  /** Values for ONE portion. */
  kcal: KcalRange;
  macros: Macros | null;
}

/** A meal's base values: `manual_kcal` wins over `base_analysis_id` if both are set. */
function mealBase(
  entry: EntryInput,
  meal: MealBase,
  context: ResolutionContext,
): SourceBase {
  if (meal.manualKcal != null) {
    const k = meal.manualKcal;
    // A known meal typed as one number is a point estimate, and carries no macros.
    return { kcal: { min: k, likely: k, max: k }, macros: null };
  }

  if (meal.baseAnalysisId == null) {
    throw new UnresolvableEntryError(
      `meal ${meal.id} has neither manual_kcal nor base_analysis_id`,
      entry,
    );
  }

  const analysis = context.analyses?.get(meal.baseAnalysisId);
  if (analysis == null) {
    throw new UnresolvableEntryError(
      `meal ${meal.id} references analysis ${meal.baseAnalysisId}, which is not in the resolution context`,
      entry,
    );
  }
  return analysisBase(analysis);
}

function analysisBase(analysis: AnalysisBase): SourceBase {
  return { kcal: analysis.kcal, macros: analysis.macros ?? null };
}

/** One portion's worth of the entry's source, or null for a manual entry. */
function lookupSource(entry: EntryInput, context: ResolutionContext): SourceBase | null {
  switch (entry.sourceType) {
    case 'manual':
      return null;

    case 'meal': {
      if (entry.mealId == null) {
        throw new UnresolvableEntryError("entry has source_type 'meal' but no meal_id", entry);
      }
      const meal = context.meals?.get(entry.mealId);
      if (meal == null) {
        throw new UnresolvableEntryError(
          `meal ${entry.mealId} is not in the resolution context`,
          entry,
        );
      }
      return mealBase(entry, meal, context);
    }

    case 'analyzed': {
      if (entry.analysisId == null) {
        throw new UnresolvableEntryError(
          "entry has source_type 'analyzed' but no analysis_id",
          entry,
        );
      }
      const analysis = context.analyses?.get(entry.analysisId);
      if (analysis == null) {
        throw new UnresolvableEntryError(
          `analysis ${entry.analysisId} is not in the resolution context`,
          entry,
        );
      }
      return analysisBase(analysis);
    }
  }
}

/**
 * Spec §1's resolution order, implemented once.
 *
 * ```
 * override        -> used verbatim; portion is NOT applied
 * source_type=meal     -> meal base × portion
 * source_type=analyzed -> analysis  × portion
 * otherwise            -> throw
 * ```
 *
 * Macros ride along: scaled by portion normally, or by the override ratio
 * against the *one-portion* base when a kcal override is set — the override is
 * a final total, so applying portion on top of it would double-count. The
 * source rows are never mutated; this is display scaling only.
 */
export function resolveEntry(entry: EntryInput, context: ResolutionContext = {}): ResolvedEntry {
  if (!SOURCE_TYPES.includes(entry.sourceType)) {
    throw new UnresolvableEntryError(`unknown source_type '${entry.sourceType}'`, entry);
  }

  const override = readOverride(entry);

  if (override != null) {
    // The override wins even if the source has since gone missing, so this
    // lookup is allowed to fail — it only exists to scale the macros.
    let source: SourceBase | null;
    try {
      source = lookupSource(entry, context);
    } catch {
      source = null;
    }

    const baseLikely = source?.kcal.likely ?? 0;
    const macros =
      source != null && baseLikely > 0
        ? scaleMacros(source.macros, override.likely / baseLikely)
        : null;

    return { ...roundRange(override), macros, overridden: true };
  }

  const source = lookupSource(entry, context);
  if (source == null) {
    // 'manual' with no kcal_likely. The CHECK constraint forbids writing this.
    throw new UnresolvableEntryError("entry has source_type 'manual' but no kcal_likely", entry);
  }

  const portion = entry.portion ?? 1;
  return {
    ...roundRange(scale(source.kcal, portion)),
    macros: scaleMacros(source.macros, portion),
    overridden: false,
  };
}

/**
 * Build the kcal triple to store when a user corrects an entry.
 *
 * A partial override — just a new likely — scales the existing min/max around
 * it, preserving relative width: correcting the centre is not a claim to have
 * removed the uncertainty. With no base to scale (a manual entry typed as one
 * number) the result is a point estimate, because reading 350 off a wrapper
 * genuinely is certain. Never returns a null bound beside a non-null likely.
 */
export function applyOverride(base: KcalRange | null, patch: Partial<KcalRange>): KcalRange {
  if (patch.likely == null) {
    throw new TypeError('applyOverride requires a likely value');
  }
  const likely = patch.likely;

  let min: number;
  let max: number;

  if (base != null && base.likely > 0) {
    const factor = likely / base.likely;
    min = base.min * factor;
    max = base.max * factor;
  } else {
    min = likely;
    max = likely;
  }

  if (patch.min != null) min = patch.min;
  if (patch.max != null) max = patch.max;

  return sortRange(roundRange({ min, likely, max }));
}

// ---------------------------------------------------------------------------
// aggregation
// ---------------------------------------------------------------------------

/**
 * Spec §2's day total. Means add; variances add and then the σ is inflated by
 * CORRELATION_FACTOR. Never sums mins to mins.
 */
export function combineDay(ranges: readonly KcalRange[]): DayTotal {
  let mean = 0;
  let variance = 0;

  for (const range of ranges) {
    const item = pert(range);
    mean += item.mean;
    variance += item.sd ** 2;
  }

  const sd = Math.sqrt(variance) * CORRELATION_FACTOR;
  return {
    mean,
    sd,
    total: Math.round(mean),
    min: Math.round(mean - sd),
    max: Math.round(mean + sd),
  };
}

/**
 * Average a set of days into one mean/σ pair, or null if none of them was
 * logged.
 *
 * Averages the σs rather than root-sum-squaring them: independent-error
 * averaging would shrink the band by √N, and a systematic estimation bias
 * persists across days rather than cancelling — which is the same reason
 * CORRELATION_FACTOR exists. Unlogged days are null and are skipped, never
 * averaged in as zero: a day you did not log is not a day you did not eat.
 *
 * This is the primitive under every average in the system — the rolling line,
 * the weekday buckets and the period summary all come through here, so they
 * cannot disagree about what averaging a range of days means.
 */
export function averageDays(days: readonly (DayStat | null)[]): DayTotal | null {
  let meanSum = 0;
  let sdSum = 0;
  let count = 0;

  for (const day of days) {
    if (day == null) continue;
    meanSum += day.mean;
    sdSum += day.sd;
    count++;
  }

  if (count === 0) return null;

  const mean = meanSum / count;
  const sd = sdSum / count;
  return {
    mean,
    sd,
    total: Math.round(mean),
    min: Math.round(mean - sd),
    max: Math.round(mean + sd),
  };
}

/**
 * Trailing rolling average over a series of days, one output per input day.
 *
 * Each window is `averageDays` over the trailing `window` entries, so gaps are
 * skipped and a window containing no logged day is itself null.
 */
export function rollingAverage(
  series: readonly (DayStat | null)[],
  window: number,
): (DayTotal | null)[] {
  if (!Number.isInteger(window) || window < 1) {
    throw new RangeError(`rollingAverage window must be a positive integer, got ${window}`);
  }

  return series.map((_, i) => averageDays(series.slice(Math.max(0, i - window + 1), i + 1)));
}

/**
 * A period's change against the previous one, comparing centres.
 *
 * Null when either side has no logged days: a period nobody logged is not a
 * drop to zero, and reporting it as one would be both wrong and the
 * judgemental affect spec §5 forbids. The σs are deliberately ignored —
 * "you averaged 200 kcal more" is a statement about the middle, and the two
 * periods' bands are already displayed beside it.
 */
export function periodDelta(
  current: DayStat | null,
  previous: DayStat | null,
): PeriodDelta | null {
  if (current == null || previous == null) return null;

  const kcal = current.mean - previous.mean;
  return { kcal, pct: previous.mean === 0 ? null : (kcal / previous.mean) * 100 };
}

/**
 * Macros sum plainly — no ranges. `coveredKcal` reports how much of the day the
 * sum actually describes, so a P/C/F line covering a minority of the day can be
 * hidden rather than shown misleadingly.
 */
export function sumMacros(entries: readonly MacroContribution[]): MacroTotals {
  const totals: MacroTotals = {
    proteinG: 0,
    carbsG: 0,
    fatG: 0,
    coveredKcal: 0,
    totalKcal: 0,
  };

  for (const entry of entries) {
    totals.totalKcal += entry.likely;
    if (entry.macros == null) continue;

    totals.proteinG += entry.macros.proteinG ?? 0;
    totals.carbsG += entry.macros.carbsG ?? 0;
    totals.fatG += entry.macros.fatG ?? 0;
    totals.coveredKcal += entry.likely;
  }

  return totals;
}
