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
