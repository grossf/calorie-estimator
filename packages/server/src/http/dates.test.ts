/**
 * Calendar arithmetic, written before the implementation because it is the one
 * part of Stage 8 that can silently produce a wrong *day* rather than a wrong
 * number — and a stats range that is off by one at the edges, or a weekday
 * bucket that is off by one everywhere, is exactly the kind of error nobody
 * spots by eyeballing a chart.
 *
 * Every case here is a date string in and a date string out. Nothing in this
 * file reads a clock, and nothing constructs a `Date`.
 */

import { describe, expect, it } from 'vitest';

import { addDays, daysBetween, eachLogDate, isValidLogDate, weekdayIndex } from './dates.ts';

describe('addDays', () => {
  it.each([
    ['2026-08-20', 0, '2026-08-20'],
    ['2026-08-20', 1, '2026-08-21'],
    ['2026-08-20', -1, '2026-08-19'],
    ['2026-08-31', 1, '2026-09-01'],
    ['2026-09-01', -1, '2026-08-31'],
    ['2026-12-31', 1, '2027-01-01'],
    ['2027-01-01', -1, '2026-12-31'],
    ['2026-08-20', 7, '2026-08-27'],
    ['2026-08-20', -6, '2026-08-14'],
  ])('%s %+d -> %s', (date, days, expected) => {
    expect(addDays(date, days)).toBe(expected);
  });

  it('handles a leap day', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('handles a non-leap February', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2100-02-28', 1)).toBe('2100-03-01'); // 2100 is not a leap year
    expect(addDays('2000-02-28', 1)).toBe('2000-02-29'); // 2000 is
  });

  it('round-trips over a year of offsets', () => {
    for (let i = -400; i <= 400; i++) {
      expect(addDays(addDays('2026-08-20', i), -i)).toBe('2026-08-20');
    }
  });

  it('always produces a valid, zero-padded date', () => {
    let date = '2025-11-20';
    for (let i = 0; i < 500; i++) {
      date = addDays(date, 1);
      expect(isValidLogDate(date)).toBe(true);
      expect(date).toHaveLength(10);
    }
    expect(date).toBe('2027-04-04');
  });
});

describe('daysBetween', () => {
  it.each([
    ['2026-08-20', '2026-08-20', 0],
    ['2026-08-20', '2026-08-21', 1],
    ['2026-08-21', '2026-08-20', -1],
    ['2026-08-20', '2026-09-20', 31],
    ['2026-01-01', '2027-01-01', 365],
    ['2028-01-01', '2029-01-01', 366], // 2028 is a leap year
  ])('%s -> %s is %d days', (from, to, expected) => {
    expect(daysBetween(from, to)).toBe(expected);
  });

  it('agrees with addDays', () => {
    expect(daysBetween('2026-08-20', addDays('2026-08-20', 29))).toBe(29);
  });
});

describe('weekdayIndex', () => {
  // 2026-08-24 is a Monday.
  it.each([
    ['2026-08-24', 0],
    ['2026-08-25', 1],
    ['2026-08-26', 2],
    ['2026-08-27', 3],
    ['2026-08-28', 4],
    ['2026-08-29', 5],
    ['2026-08-30', 6],
    ['2026-08-31', 0],
  ])('%s -> %d', (date, expected) => {
    expect(weekdayIndex(date)).toBe(expected);
  });

  it('is Monday-first, so Sunday is last', () => {
    expect(weekdayIndex('2026-08-23')).toBe(6);
  });

  it('advances by one per day and wraps every seven', () => {
    let date = '2026-01-01';
    for (let i = 0; i < 400; i++) {
      const next = addDays(date, 1);
      expect(weekdayIndex(next)).toBe((weekdayIndex(date) + 1) % 7);
      date = next;
    }
  });

  it('does not shift across a leap day', () => {
    // 2028-02-28 is a Monday; the 29th exists, so the 1st of March is a Wednesday.
    expect(weekdayIndex('2028-02-28')).toBe(0);
    expect(weekdayIndex('2028-02-29')).toBe(1);
    expect(weekdayIndex('2028-03-01')).toBe(2);
  });
});

describe('eachLogDate', () => {
  it('is inclusive at both ends', () => {
    expect(eachLogDate('2026-08-20', '2026-08-23')).toEqual([
      '2026-08-20',
      '2026-08-21',
      '2026-08-22',
      '2026-08-23',
    ]);
  });

  it('a single day is one date', () => {
    expect(eachLogDate('2026-08-20', '2026-08-20')).toEqual(['2026-08-20']);
  });

  it('is empty when the range runs backwards', () => {
    expect(eachLogDate('2026-08-21', '2026-08-20')).toEqual([]);
  });

  it('crosses a month and a year boundary', () => {
    const dates = eachLogDate('2026-12-30', '2027-01-02');
    expect(dates).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });

  it('produces exactly daysBetween + 1 dates', () => {
    const dates = eachLogDate('2026-01-15', '2026-03-04');
    expect(dates).toHaveLength(daysBetween('2026-01-15', '2026-03-04') + 1);
  });
});
