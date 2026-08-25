/**
 * The client owns "today" (spec §3, plan → Decisions). These are the tests for
 * the one place in the system that reads a clock and turns it into a date.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { addLogDays, toUtcDate, todayLogDate } from './dates.ts';

const ORIGINAL_TZ = process.env.TZ;

afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('todayLogDate', () => {
  it('reads the local calendar fields, zero-padded', () => {
    expect(todayLogDate(new Date(2026, 7, 3, 12, 0, 0))).toBe('2026-08-03');
    expect(todayLogDate(new Date(2026, 0, 1, 0, 0, 0))).toBe('2026-01-01');
    expect(todayLogDate(new Date(2026, 11, 31, 23, 59, 59))).toBe('2026-12-31');
  });

  it('is the local date, not the UTC one, east of UTC', () => {
    process.env.TZ = 'Pacific/Kiritimati'; // UTC+14
    const late = new Date('2026-08-20T23:30:00Z');

    expect(late.toISOString().slice(0, 10)).toBe('2026-08-20');
    expect(todayLogDate(late)).toBe('2026-08-21');
  });

  it('is the local date, not the UTC one, west of UTC', () => {
    process.env.TZ = 'Pacific/Niue'; // UTC-11
    const early = new Date('2026-08-20T05:00:00Z');

    expect(early.toISOString().slice(0, 10)).toBe('2026-08-20');
    expect(todayLogDate(early)).toBe('2026-08-19');
  });

  it('takes any object with the three civil getters, so a fake clock is enough', () => {
    const clock = { getFullYear: () => 2026, getMonth: () => 1, getDate: () => 9 };
    expect(todayLogDate(clock)).toBe('2026-02-09');
  });
});

describe('addLogDays', () => {
  it.each([
    ['2026-08-20', 1, '2026-08-21'],
    ['2026-08-20', -1, '2026-08-19'],
    ['2026-08-20', 0, '2026-08-20'],
    ['2026-08-31', 1, '2026-09-01'],
    ['2026-09-01', -1, '2026-08-31'],
    ['2026-12-31', 1, '2027-01-01'],
    ['2027-01-01', -1, '2026-12-31'],
    ['2028-02-28', 1, '2028-02-29'], // leap year
    ['2027-02-28', 1, '2027-03-01'], // not a leap year
    ['2100-02-28', 1, '2100-03-01'], // century, not a leap year
    ['2000-02-28', 1, '2000-02-29'], // divisible by 400, leap year
    ['2026-08-20', 7, '2026-08-27'],
    ['2026-08-20', -365, '2025-08-20'],
  ])('%s %+d -> %s', (date, delta, expected) => {
    expect(addLogDays(date, delta)).toBe(expected);
  });

  it('round-trips', () => {
    for (let delta = -400; delta <= 400; delta += 37) {
      expect(addLogDays(addLogDays('2026-08-20', delta), -delta)).toBe('2026-08-20');
    }
  });

  it('never depends on the machine timezone', () => {
    process.env.TZ = 'Pacific/Kiritimati';
    const east = addLogDays('2026-08-20', 1);
    process.env.TZ = 'Pacific/Niue';
    const west = addLogDays('2026-08-20', 1);

    expect(east).toBe('2026-08-21');
    expect(west).toBe('2026-08-21');
  });

  it('rejects anything that is not a YYYY-MM-DD date', () => {
    expect(() => addLogDays('20.08.2026', 1)).toThrow(RangeError);
    expect(() => addLogDays('2026-8-2', 1)).toThrow(RangeError);
    expect(() => addLogDays('', 1)).toThrow(RangeError);
  });
});

describe('toUtcDate', () => {
  it('puts the date at midnight UTC so Intl cannot shift it', () => {
    expect(toUtcDate('2026-08-20').toISOString()).toBe('2026-08-20T00:00:00.000Z');
  });

  it('is timezone-independent', () => {
    process.env.TZ = 'Pacific/Kiritimati';
    const east = toUtcDate('2026-08-20').toISOString();
    process.env.TZ = 'Pacific/Niue';
    const west = toUtcDate('2026-08-20').toISOString();

    expect(east).toBe(west);
  });
});
