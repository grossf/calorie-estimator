/**
 * Row → JSON. The one rule that matters: `password_hash` is not on `PublicUser`,
 * so no route can leak it by forgetting to strip it.
 */

import type { DayTotal } from '@kcal/core';

import type { AnalyzeOutcome, AnalyzeProposal } from '../analysis-service.ts';
import type { ProposalFlag } from '../analysis/validate.ts';
import type { MealImpact } from '../repositories/meals.ts';
import type { MealRow } from '../repositories/meals.ts';
import type { UserRow } from '../repositories/users.ts';
import type { Confidence, LogDate, Locale, SlotGuess } from '../repositories/types.ts';
import type { ExportBundle } from '../export-service.ts';
import type { AnalysisRow } from '../repositories/analyses.ts';
import type { CorrectionRow } from '../repositories/corrections.ts';
import type { ResolvedDay, ResolvedDayEntry, ResolvedMeal } from '../resolve-day.ts';
import type { Stats, StatsDay } from '../stats-service.ts';

export interface PublicUser {
  id: number;
  username: string;
  display_name: string | null;
  /** SQLite stores 0/1; the API speaks booleans. */
  is_admin: boolean;
  locale: Locale;
  /** NULL = no target, and therefore no progress UI (spec §1). */
  daily_target_kcal: number | null;
  created_at: string;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    is_admin: row.is_admin === 1,
    locale: row.locale,
    daily_target_kcal: row.daily_target_kcal,
    created_at: row.created_at,
  };
}

/**
 * A day, as the Today screen reads it.
 *
 * `totals` is the rounded display triple and nothing else. `combineDay` also
 * returns the unrounded mean and σ, but those are aggregation inputs — a client
 * that needs to combine days gets them from `/api/stats` (Stage 8) rather than
 * reassembling a period out of day responses.
 */
export interface ApiDay {
  date: LogDate;
  entries: ResolvedDayEntry[];
  totals: { total: number; min: number; max: number };
  macros: {
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    /** kcal belonging to entries that actually carried macros… */
    covered_kcal: number;
    /** …against the kcal of every entry. Spec §2: hide the P/C/F line when the
     * first is a minority of the second, rather than printing a partial day's
     * macros as if they were the whole day's. */
    total_kcal: number;
  };
  /** NULL = no target, and therefore no progress ring (spec §1). */
  daily_target_kcal: number | null;
}

export function toApiDay(day: ResolvedDay, target: number | null): ApiDay {
  return {
    date: day.date,
    entries: day.entries,
    totals: { total: day.totals.total, min: day.totals.min, max: day.totals.max },
    macros: {
      protein_g: day.macros.proteinG,
      carbs_g: day.macros.carbsG,
      fat_g: day.macros.fatG,
      covered_kcal: day.macros.coveredKcal,
      total_kcal: day.macros.totalKcal,
    },
    daily_target_kcal: target,
  };
}

/**
 * A meal, with its estimate for ONE portion already resolved.
 *
 * `kcal` is derived, never stored — it is `manual_kcal` as a point estimate or
 * the base analysis's range, decided by `@kcal/core`. Serving it here is what
 * lets the meals screen show a number without doing the resolution itself.
 */
export interface ApiMeal {
  id: number;
  name: string;
  description: string;
  portion_label: string | null;
  base_analysis_id: number | null;
  manual_kcal: number | null;
  archived: boolean;
  kcal: { min: number; likely: number; max: number };
  macros: { protein_g: number | null; carbs_g: number | null; fat_g: number | null };
  created_at: string;
  updated_at: string;
}

export function toApiMeal(row: MealRow, base: ResolvedMeal): ApiMeal {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    portion_label: row.portion_label,
    base_analysis_id: row.base_analysis_id,
    manual_kcal: row.manual_kcal,
    archived: row.archived === 1,
    kcal: base.kcal,
    macros: {
      protein_g: base.macros?.proteinG ?? null,
      carbs_g: base.macros?.carbsG ?? null,
      fat_g: base.macros?.fatG ?? null,
    },
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * What the edit dialog quotes: *"This changes 12 entries across 2024-11-03 to
 * 2025-01-18. Pinned entries are unaffected."*
 *
 * `date_range` spans the affected entries only, and is null when there are
 * none — there is no range to name when nothing moves.
 */
export interface ApiMealImpact {
  affected_count: number;
  pinned_count: number;
  date_range: { from: LogDate; to: LogDate } | null;
}

/**
 * One proposed item from `POST /api/analyze`, as the review modal reads it.
 *
 * Spec §3's shape, plus `flagged`/`flag` and the item text. A flagged proposal
 * has **null kcal and no `analysis_id`**: it is a segmentation failure whose
 * numbers were junk, so there is nothing to pre-fill and nothing was stored.
 * The card has to be priced by hand or thrown away, which is the point.
 */
export interface ApiProposal {
  /** Null for a flagged proposal — no `analyses` row was written for it. */
  analysis_id: number | null;
  item_text: string;
  label: string;
  slot_guess: SlotGuess | null;
  kcal_min: number | null;
  kcal_likely: number | null;
  kcal_max: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  confidence: Confidence | null;
  clarifying_factors: string[];
  assumptions: string[];
  flagged: boolean;
  flag: ProposalFlag | null;
}

/**
 * `cache_hit` is not in spec §3's response shape. It is here because a call that
 * cost nothing and a call that cost money are worth telling apart from the
 * outside — the same reason the run row records it.
 */
export interface ApiAnalyzeResult {
  run_id: number;
  cache_hit: boolean;
  items: ApiProposal[];
}

export function toApiProposal(proposal: AnalyzeProposal): ApiProposal {
  const { analysis } = proposal;

  return {
    analysis_id: analysis?.id ?? null,
    item_text: proposal.item_text,
    label: proposal.label,
    slot_guess: analysis?.slot_guess ?? null,
    kcal_min: analysis?.kcal_min ?? null,
    kcal_likely: analysis?.kcal_likely ?? null,
    kcal_max: analysis?.kcal_max ?? null,
    protein_g: analysis?.protein_g ?? null,
    carbs_g: analysis?.carbs_g ?? null,
    fat_g: analysis?.fat_g ?? null,
    confidence: analysis?.confidence ?? null,
    clarifying_factors: analysis?.clarifying_factors ?? [],
    assumptions: analysis?.assumptions ?? [],
    flagged: proposal.flag !== null,
    flag: proposal.flag,
  };
}

export function toApiAnalyzeResult(outcome: AnalyzeOutcome): ApiAnalyzeResult {
  return {
    run_id: outcome.run.id,
    cache_hit: outcome.cacheHit,
    items: outcome.proposals.map(toApiProposal),
  };
}

export function toApiMealImpact(impact: MealImpact): ApiMealImpact {
  return {
    affected_count: impact.affected_count,
    pinned_count: impact.pinned_count,
    date_range:
      impact.first_date == null || impact.last_date == null
        ? null
        : { from: impact.first_date, to: impact.last_date },
  };
}

// ---------------------------------------------------------------------------
// stats
// ---------------------------------------------------------------------------

/** The rounded display triple, the same three numbers a day view shows. */
export interface ApiTriple {
  total: number;
  min: number;
  max: number;
}

function toApiTriple(total: DayTotal | null): ApiTriple | null {
  if (total === null) return null;
  return { total: total.total, min: total.min, max: total.max };
}

export interface ApiMacroTotals {
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  covered_kcal: number;
  total_kcal: number;
}

/**
 * One day on the chart.
 *
 * `totals` and `macros` are **null** for a day with no entries and never a row
 * of zeros — a day you did not log is not a day you did not eat, and a zero bar
 * says the opposite (spec §2, and the no-judgement rule in §5). A logged day
 * that genuinely sums to nothing is still a logged day and comes back as zeros.
 */
export interface ApiStatsDay {
  date: LogDate;
  /** 0 = Monday … 6 = Sunday. */
  weekday: number;
  entry_count: number;
  totals: ApiTriple | null;
  macros: ApiMacroTotals | null;
  /** Trailing 7-day average ending on this date — the line over the bars. */
  rolling_7: ApiTriple | null;
}

export interface ApiWeekdayBucket {
  weekday: number;
  logged_day_count: number;
  average: ApiTriple | null;
}

export interface ApiPeriodAverage {
  from: LogDate;
  to: LogDate;
  day_count: number;
  logged_day_count: number;
  average: ApiTriple | null;
}

export interface ApiStats {
  from: LogDate;
  to: LogDate;
  /** So the chart can draw the target line without a second call. */
  daily_target_kcal: number | null;
  days: ApiStatsDay[];
  weekdays: ApiWeekdayBucket[];
  period: ApiPeriodAverage & {
    previous: ApiPeriodAverage;
    delta: { kcal: number; pct: number | null } | null;
  };
}

function toApiStatsDay(day: StatsDay): ApiStatsDay {
  return {
    date: day.date,
    weekday: day.weekday,
    entry_count: day.entry_count,
    totals: day.day === null ? null : toApiTriple(day.day.totals),
    macros:
      day.day === null
        ? null
        : {
            protein_g: day.day.macros.proteinG,
            carbs_g: day.day.macros.carbsG,
            fat_g: day.day.macros.fatG,
            covered_kcal: day.day.macros.coveredKcal,
            total_kcal: day.day.macros.totalKcal,
          },
    rolling_7: toApiTriple(day.rolling),
  };
}

export function toApiStats(stats: Stats, target: number | null): ApiStats {
  const { period } = stats;

  return {
    from: stats.from,
    to: stats.to,
    daily_target_kcal: target,
    days: stats.days.map(toApiStatsDay),
    weekdays: stats.weekdays.map((bucket) => ({
      weekday: bucket.weekday,
      logged_day_count: bucket.logged_day_count,
      average: toApiTriple(bucket.average),
    })),
    period: {
      from: period.from,
      to: period.to,
      day_count: period.day_count,
      logged_day_count: period.logged_day_count,
      average: toApiTriple(period.average),
      previous: {
        from: period.previous.from,
        to: period.previous.to,
        day_count: period.previous.day_count,
        logged_day_count: period.previous.logged_day_count,
        average: toApiTriple(period.previous.average),
      },
      delta:
        period.delta === null
          ? null
          : {
              kcal: Math.round(period.delta.kcal),
              // One decimal: "3.4% more" is as fine a distinction as an
              // estimate good to ±30% can carry.
              pct: period.delta.pct === null ? null : Math.round(period.delta.pct * 10) / 10,
            },
    },
  };
}

// ---------------------------------------------------------------------------
// export
// ---------------------------------------------------------------------------

/**
 * An analysis as the export writes it: the stored row, with the two JSON array
 * columns already parsed back into arrays. Deliberately the whole row —
 * `detail_score`, `input_hash` and `prompt_version` are not displayed anywhere
 * in v1, and spec §0.1 principle 5 is "store more than you display", which is
 * only useful if the dump carries it too.
 */
export type ApiExportedAnalysis = AnalysisRow;

export interface ApiExport {
  format: 'json';
  /** When the dump was taken. An audit timestamp, not a `log_date`. */
  exported_at: string;
  from: LogDate | null;
  to: LogDate | null;
  user: PublicUser;
  entries: ResolvedDayEntry[];
  meals: ApiMeal[];
  analyses: ApiExportedAnalysis[];
  corrections: CorrectionRow[];
}

export function toApiExport(bundle: ExportBundle, exportedAt: string): ApiExport {
  return {
    format: 'json',
    exported_at: exportedAt,
    from: bundle.from,
    to: bundle.to,
    user: toPublicUser(bundle.user),
    entries: bundle.entries,
    meals: bundle.meals.map(({ row, base }) => toApiMeal(row, base)),
    analyses: bundle.analyses,
    corrections: bundle.corrections,
  };
}
