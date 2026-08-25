/**
 * Display formatting. No arithmetic lives here — the numbers arrive resolved
 * from the API, which got them from `@kcal/core`. What is tested is the shape
 * spec §5 prescribes: `≈2,050 kcal (1,870–2,230)` with the macros muted below.
 */

import { describe, expect, it } from 'vitest';

import {
  MACRO_COVERAGE_MIN,
  formatDateHeading,
  formatDayTotal,
  formatKcal,
  formatKcalRange,
  formatMacroLine,
  formatPortion,
  shouldShowMacros,
} from './format.ts';
import { makeDay } from './testing/fixtures.ts';

describe('formatKcal', () => {
  it('groups thousands the way the locale does', () => {
    expect(formatKcal(2050, 'de')).toBe('2.050');
    expect(formatKcal(2050, 'en')).toBe('2,050');
  });

  it('rounds to whole kcal', () => {
    expect(formatKcal(2050.4, 'en')).toBe('2,050');
    expect(formatKcal(2050.6, 'en')).toBe('2,051');
  });
});

describe('formatDayTotal', () => {
  it('is the shape spec §5 prescribes', () => {
    expect(formatDayTotal({ total: 2050, min: 1870, max: 2230 }, 'en')).toBe(
      '≈2,050 kcal (1,870–2,230)',
    );
  });

  it('follows the locale into the grouping separator', () => {
    expect(formatDayTotal({ total: 2050, min: 1870, max: 2230 }, 'de')).toBe(
      '≈2.050 kcal (1.870–2.230)',
    );
  });

  it('drops the parenthetical when the day has no band at all', () => {
    expect(formatDayTotal({ total: 420, min: 420, max: 420 }, 'en')).toBe('≈420 kcal');
  });

  it('renders an empty day as zero rather than as nothing', () => {
    expect(formatDayTotal({ total: 0, min: 0, max: 0 }, 'en')).toBe('≈0 kcal');
  });
});

describe('formatKcalRange', () => {
  it('splits the likely value from its band so they can be styled apart', () => {
    expect(formatKcalRange({ min: 480, likely: 570, max: 700 }, 'de')).toEqual({
      likely: '570',
      spread: '480–700',
    });
  });

  it('has no band for a point estimate', () => {
    expect(formatKcalRange({ min: 420, likely: 420, max: 420 }, 'de')).toEqual({
      likely: '420',
      spread: null,
    });
  });
});

describe('formatMacroLine', () => {
  it('is one muted line of likely values, no ranges', () => {
    expect(formatMacroLine({ protein_g: 32, carbs_g: 48, fat_g: 24 }, 'en')).toBe(
      'P 32 · C 48 · F 24 g',
    );
  });

  it('rounds to whole grams', () => {
    expect(formatMacroLine({ protein_g: 31.6, carbs_g: 47.4, fat_g: 23.5 }, 'en')).toBe(
      'P 32 · C 47 · F 24 g',
    );
  });
});

describe('shouldShowMacros', () => {
  it('shows the line when the macros describe the bulk of the day', () => {
    expect(shouldShowMacros(makeDay().macros)).toBe(true);
  });

  it('hides it when they describe a minority of the day (spec §2)', () => {
    const macros = makeDay({}).macros;
    expect(shouldShowMacros({ ...macros, covered_kcal: 400, total_kcal: 2050 })).toBe(false);
  });

  it('is decided against the macro-sum kcal, not the PERT day total', () => {
    // Stage 2's log: `macros.total_kcal` is the sum of the likely values and is
    // not the same number as `totals.total`. Coverage is a share of the former.
    const macros = { protein_g: 1, carbs_g: 1, fat_g: 1, covered_kcal: 1000, total_kcal: 1000 };
    expect(shouldShowMacros(macros)).toBe(true);
  });

  it('hides the line on a day with nothing in it', () => {
    expect(
      shouldShowMacros({ protein_g: 0, carbs_g: 0, fat_g: 0, covered_kcal: 0, total_kcal: 0 }),
    ).toBe(false);
  });

  it('uses the named threshold', () => {
    const total = 1000;
    const justUnder = { protein_g: 1, carbs_g: 1, fat_g: 1, covered_kcal: total * MACRO_COVERAGE_MIN - 1, total_kcal: total };
    const exactly = { ...justUnder, covered_kcal: total * MACRO_COVERAGE_MIN };

    expect(shouldShowMacros(justUnder)).toBe(false);
    expect(shouldShowMacros(exactly)).toBe(true);
  });
});

describe('formatPortion', () => {
  it('says nothing about a single portion', () => {
    expect(formatPortion(1, 'de')).toBe(null);
  });

  it('names any other portion', () => {
    expect(formatPortion(2, 'de')).toBe('× 2');
    expect(formatPortion(0.5, 'de')).toBe('× 0,5');
    expect(formatPortion(0.5, 'en')).toBe('× 0.5');
  });
});

describe('formatDateHeading', () => {
  it('names the weekday, the day, the month and the year', () => {
    const de = formatDateHeading('2026-08-20', 'de');
    expect(de).toContain('20');
    expect(de).toContain('August');
    expect(de).toContain('2026');
  });

  it('follows the locale', () => {
    expect(formatDateHeading('2026-08-20', 'en')).toMatch(/^Thu/);
    expect(formatDateHeading('2026-08-20', 'de')).toMatch(/^Do/);
  });

  it('does not shift the date across a timezone', () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = 'Pacific/Kiritimati';
      expect(formatDateHeading('2026-08-20', 'en')).toMatch(/^Thu/);
      process.env.TZ = 'Pacific/Niue';
      expect(formatDateHeading('2026-08-20', 'en')).toMatch(/^Thu/);
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
});
