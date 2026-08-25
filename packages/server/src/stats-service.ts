/**
 * What `GET /api/stats` reports: a row per day, a trailing rolling average, the
 * weekday pattern, and the period against the one before it.
 *
 * There is no kcal arithmetic in this file. Every average comes from
 * `@kcal/core`'s `averageDays` and every delta from `periodDelta`; what happens
 * here is grouping dates and deciding *which* days go into which average. That
 * split is the whole reason the stats screen and the day view cannot drift
 * apart — and it is why a gap survives all the way to the response as `null`
 * rather than being quietly filled with a zero somewhere in the middle.
 */

import {
  averageDays,
  periodDelta,
  rollingAverage,
  type DayStat,
  type DayTotal,
  type PeriodDelta,
} from '@kcal/core';
import type { Database } from 'better-sqlite3';

import { addDays, daysBetween, eachLogDate, weekdayIndex } from './http/dates.ts';
import type { LogDate } from './repositories/types.ts';
import { resolveDays, type ResolvedDay } from './resolve-day.ts';

/** Spec §5's primary chart: a 7-day rolling average line over the daily totals. */
export const ROLLING_WINDOW_DAYS = 7;

/**
 * The longest range a single call will answer. Invented — nothing in the spec
 * bounds it — but the response carries one row per day whether or not anything
 * was logged, so an unbounded range is an unbounded response. A year covers
 * every v1 view (spec §5 tops out at a month) with room to spare.
 */
export const MAX_RANGE_DAYS = 366;

export interface StatsDay {
  date: LogDate;
  /** 0 = Monday … 6 = Sunday. */
  weekday: number;
  entry_count: number;
  /** Null when nothing was logged. A logged day summing to 0 kcal is not null. */
  day: ResolvedDay | null;
  /** Trailing 7-day average ending on this date, or null if the window is empty. */
  rolling: DayTotal | null;
}

export interface WeekdayBucket {
  weekday: number;
  /** Days in the range that fell on this weekday **and** were logged. */
  logged_day_count: number;
  average: DayTotal | null;
}

export interface PeriodAverage {
  from: LogDate;
  to: LogDate;
  day_count: number;
  logged_day_count: number;
  average: DayTotal | null;
}

export interface PeriodSummary extends PeriodAverage {
  /** The same length of time immediately before `from`. */
  previous: PeriodAverage;
  /** Null when either period has no logged days — a gap is not a change. */
  delta: PeriodDelta | null;
}

export interface Stats {
  from: LogDate;
  to: LogDate;
  days: StatsDay[];
  /** Always seven buckets, Monday first, empty ones included. */
  weekdays: WeekdayBucket[];
  period: PeriodSummary;
}

/** A day's mean/σ pair, or null if it was never logged. */
type StatLookup = (date: LogDate) => DayStat | null;

function summarise(
  from: LogDate,
  to: LogDate,
  statOf: StatLookup,
): PeriodAverage {
  const dates = eachLogDate(from, to);
  const stats = dates.map(statOf);

  return {
    from,
    to,
    day_count: dates.length,
    logged_day_count: stats.filter((stat) => stat !== null).length,
    average: averageDays(stats),
  };
}

/**
 * Load and aggregate a range.
 *
 * Reads further back than `from` on purpose, twice over: the rolling average on
 * the first day of the window is a *trailing* seven days and would otherwise be
 * an average of one, and the period comparison needs the preceding period of
 * the same length. Both are loaded in the same pass; the extra days are used
 * for arithmetic and never returned as rows.
 */
export function computeStats(db: Database, userId: number, from: LogDate, to: LogDate): Stats {
  const dates = eachLogDate(from, to);
  const dayCount = dates.length;

  const previousFrom = addDays(from, -dayCount);
  const rollingFrom = addDays(from, -(ROLLING_WINDOW_DAYS - 1));
  const loadFrom = daysBetween(previousFrom, rollingFrom) < 0 ? rollingFrom : previousFrom;

  const resolved = resolveDays(db, userId, loadFrom, to);
  const statOf: StatLookup = (date) => resolved.get(date)?.totals ?? null;

  // One rolling series over [rollingFrom, to], then the head — which exists only
  // to give the first requested day a full window — is dropped.
  const rolling = rollingAverage(eachLogDate(rollingFrom, to).map(statOf), ROLLING_WINDOW_DAYS);
  const rollingForRange = rolling.slice(rolling.length - dayCount);

  const days: StatsDay[] = dates.map((date, i) => {
    const day = resolved.get(date) ?? null;
    return {
      date,
      weekday: weekdayIndex(date),
      entry_count: day?.entries.length ?? 0,
      day,
      rolling: rollingForRange[i] ?? null,
    };
  });

  const weekdays: WeekdayBucket[] = [0, 1, 2, 3, 4, 5, 6].map((weekday) => {
    const stats = dates.filter((date) => weekdayIndex(date) === weekday).map(statOf);
    return {
      weekday,
      logged_day_count: stats.filter((stat) => stat !== null).length,
      average: averageDays(stats),
    };
  });

  const current = summarise(from, to, statOf);
  const previous = summarise(previousFrom, addDays(from, -1), statOf);

  return {
    from,
    to,
    days,
    weekdays,
    period: {
      ...current,
      previous,
      delta: periodDelta(current.average, previous.average),
    },
  };
}
