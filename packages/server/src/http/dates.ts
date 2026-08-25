/**
 * `log_date` validation, and nothing else.
 *
 * There is deliberately no `today()` here and there never will be: the client
 * owns "today" and sends it explicitly (spec §3). The server's only interest in
 * a date is whether the string it was handed is a real calendar date.
 *
 * Written arithmetically rather than via `Date`, because parsing a date string
 * into a `Date` reintroduces exactly the timezone question the whole design
 * exists to avoid — `new Date('2026-08-20')` is midnight UTC, which is the
 * previous day in half the world.
 */

import type { LogDate } from '../repositories/types.ts';

/** For JSON Schema. Shape only; `2026-02-30` still gets past it. */
export const LOG_DATE_PATTERN = '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$';

const LOG_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** True for a real 'YYYY-MM-DD' calendar date. */
export function isValidLogDate(value: string): boolean {
  const match = LOG_DATE_RE.exec(value);
  if (match === null) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= daysInMonth(year, month);
}

// ---------------------------------------------------------------------------
// calendar arithmetic
// ---------------------------------------------------------------------------

/**
 * Days since 1970-01-01, by Howard Hinnant's `days_from_civil`. Integer
 * arithmetic on the three fields of a date string and nothing else — no `Date`,
 * no clock, no timezone, and therefore no way for a container in UTC and a
 * phone in CEST to disagree about which day 2026-08-20 is.
 *
 * The era trick handles the 400-year leap cycle without a special case: shift
 * the year so March starts it, and February's odd length lands at the end of
 * the year where it does no damage.
 */
function toEpochDay(date: LogDate): number {
  const match = LOG_DATE_RE.exec(date);
  if (match === null) throw new RangeError(`not a YYYY-MM-DD date: '${date}'`);

  const month = Number(match[2]);
  const day = Number(match[3]);
  const year = Number(match[1]) - (month <= 2 ? 1 : 0);

  const era = Math.floor(year / 400);
  const yearOfEra = year - era * 400; // [0, 399]
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;

  return era * 146097 + dayOfEra - 719468;
}

/** The inverse of `toEpochDay`. */
function fromEpochDay(epochDay: number): LogDate {
  const shifted = epochDay + 719468;
  const era = Math.floor(shifted / 146097);
  const dayOfEra = shifted - era * 146097; // [0, 146096]
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) /
      365,
  ); // [0, 399]
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthIndex = Math.floor((5 * dayOfYear + 2) / 153); // [0, 11], March-based

  const day = dayOfYear - Math.floor((153 * monthIndex + 2) / 5) + 1;
  const month = monthIndex + (monthIndex < 10 ? 3 : -9);
  const year = era * 400 + yearOfEra + (month <= 2 ? 1 : 0);

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** A date shifted by whole days. Negative goes backwards. */
export function addDays(date: LogDate, days: number): LogDate {
  return fromEpochDay(toEpochDay(date) + days);
}

/** Signed whole days from `from` to `to`. Same date → 0. */
export function daysBetween(from: LogDate, to: LogDate): number {
  return toEpochDay(to) - toEpochDay(from);
}

/**
 * Day of the week, **Monday-first**: 0 = Monday … 6 = Sunday.
 *
 * Monday-first because the users are German and the weekday chart is read as a
 * week, not as a Sunday-first American calendar. 1970-01-01 was a Thursday,
 * which is the +3.
 */
export function weekdayIndex(date: LogDate): number {
  return (((toEpochDay(date) + 3) % 7) + 7) % 7;
}

/**
 * Every date from `from` to `to`, inclusive at both ends. Empty when the range
 * runs backwards — a caller that wants that rejected checks first, because an
 * empty list is also the honest answer for "no days in this range".
 */
export function eachLogDate(from: LogDate, to: LogDate): LogDate[] {
  const span = daysBetween(from, to);
  if (span < 0) return [];

  const dates: LogDate[] = [];
  for (let i = 0; i <= span; i++) dates.push(addDays(from, i));
  return dates;
}
