/**
 * The client owns "today" (spec §3, plan → Decisions).
 *
 * This is the **only** place in the whole system that reads a clock and turns
 * it into a `log_date`. The server has no `today()` and never will: a UTC
 * container and a CEST phone disagree after 22:00 local, and the browser is the
 * one of the two that knows which day the person holding it is having.
 *
 * `todayLogDate` therefore reads the *local* calendar fields and never
 * `toISOString()`, which is UTC and would log a late dinner to tomorrow.
 * Everything else here is calendar arithmetic with no clock in it at all.
 */

import type { LogDate } from './api/types.ts';

const LOG_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The three getters `todayLogDate` needs. A `Date` satisfies it; so does a fake. */
export interface CivilClock {
  getFullYear(): number;
  /** 0-based, as `Date` has it. */
  getMonth(): number;
  getDate(): number;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** The date it is *here*, wherever the browser is. */
export function todayLogDate(now: CivilClock = new Date()): LogDate {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Midnight UTC on a `log_date`, for handing to `Intl`.
 *
 * Constructed in UTC and only ever formatted with `timeZone: 'UTC'`, so the
 * local zone cannot shift it. This is not timezone logic — it is a calendar
 * date wearing the one wrapper `Intl` accepts.
 */
export function toUtcDate(date: LogDate): Date {
  const match = LOG_DATE_RE.exec(date);
  if (match === null) throw new RangeError(`not a YYYY-MM-DD date: '${date}'`);

  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

/** The date `delta` days away. Leap years and month lengths come free. */
export function addLogDays(date: LogDate, delta: number): LogDate {
  const shifted = toUtcDate(date);
  shifted.setUTCDate(shifted.getUTCDate() + delta);

  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}
