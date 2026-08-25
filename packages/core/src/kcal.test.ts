import { describe, expect, it } from 'vitest';

import {
  CORRELATION_FACTOR,
  RANGE_TO_SD_DIVISOR,
  UnresolvableEntryError,
  applyOverride,
  averageDays,
  combineDay,
  periodDelta,
  pert,
  resolveEntry,
  rollingAverage,
  scale,
  sumMacros,
} from './kcal.ts';
import type {
  AnalysisBase,
  DayStat,
  EntryInput,
  KcalRange,
  MealBase,
  ResolutionContext,
} from './types.ts';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const range = (min: number, likely: number, max: number): KcalRange => ({ min, likely, max });

function ctx(opts: { analyses?: AnalysisBase[]; meals?: MealBase[] }): ResolutionContext {
  return {
    analyses: new Map((opts.analyses ?? []).map((a) => [a.id, a])),
    meals: new Map((opts.meals ?? []).map((m) => [m.id, m])),
  };
}

/** Deterministic PRNG so the property tests are reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomRange(rnd: () => number): KcalRange {
  const likely = Math.round(rnd() * 1200) + 20;
  const min = Math.max(0, Math.round(likely * (0.5 + rnd() * 0.4)));
  const max = Math.round(likely * (1.05 + rnd() * 0.6));
  return { min, likely, max };
}

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------

describe('constants', () => {
  it('are the values CLAUDE.md fixes, and are separate knobs', () => {
    expect(RANGE_TO_SD_DIVISOR).toBe(2.56);
    expect(CORRELATION_FACTOR).toBe(1.3);
  });
});

// ---------------------------------------------------------------------------
// pert
// ---------------------------------------------------------------------------

describe('pert', () => {
  const cases: Array<{ name: string; input: KcalRange; mean: number; sd: number }> = [
    {
      name: 'the worked single item from spec section 2',
      input: range(400, 550, 700),
      // (400 + 4*550 + 700) / 6 = 3300 / 6
      mean: 550,
      // (700 - 400) / 2.56
      sd: 117.1875,
    },
    {
      name: 'a skewed range keeps the mean off-centre',
      input: range(300, 400, 900),
      // (300 + 1600 + 900) / 6 = 2800 / 6
      mean: 2800 / 6,
      sd: 600 / 2.56,
    },
    {
      name: 'a point estimate has zero sd',
      input: range(350, 350, 350),
      mean: 350,
      sd: 0,
    },
    {
      name: 'a zero-kcal item is not a special case',
      input: range(0, 0, 0),
      mean: 0,
      sd: 0,
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const got = pert(c.input);
      expect(got.mean).toBeCloseTo(c.mean, 10);
      expect(got.sd).toBeCloseTo(c.sd, 10);
    });
  }

  it('uses the p10/p90 divisor, not the classic /6', () => {
    // The whole point of decision 2: /6 would give 50 here.
    expect(pert(range(400, 550, 700)).sd).not.toBeCloseTo(50, 6);
  });
});

// ---------------------------------------------------------------------------
// scale
// ---------------------------------------------------------------------------

describe('scale', () => {
  it('multiplies all three bounds', () => {
    expect(scale(range(400, 550, 700), 2)).toEqual(range(800, 1100, 1400));
  });

  it('does not round - rounding belongs to the caller', () => {
    expect(scale(range(100, 155, 200), 0.5)).toEqual(range(50, 77.5, 100));
  });

  it('scaling by 0 collapses to a zero point estimate', () => {
    expect(scale(range(400, 550, 700), 0)).toEqual(range(0, 0, 0));
  });
});

// ---------------------------------------------------------------------------
// resolveEntry - every branch of the resolution order
// ---------------------------------------------------------------------------

describe('resolveEntry', () => {
  const analysis: AnalysisBase = {
    id: 1,
    kcal: range(400, 500, 700),
    macros: { proteinG: 20, carbsG: 50, fatG: 15 },
  };
  const analysedMeal: MealBase = { id: 10, baseAnalysisId: 1 };
  const manualMeal: MealBase = { id: 11, manualKcal: 350 };
  const bothMeal: MealBase = { id: 12, baseAnalysisId: 1, manualKcal: 350 };

  const base = ctx({ analyses: [analysis], meals: [analysedMeal, manualMeal, bothMeal] });

  it('override wins over everything, and portion is NOT applied to it', () => {
    const entry: EntryInput = {
      sourceType: 'meal',
      mealId: 10,
      portion: 3,
      kcalMin: 500,
      kcalLikely: 600,
      kcalMax: 800,
    };
    const got = resolveEntry(entry, base);
    expect(got).toMatchObject({ min: 500, likely: 600, max: 800, overridden: true });
  });

  it('a manual entry is just an override with no source to fall back to', () => {
    const entry: EntryInput = {
      sourceType: 'manual',
      kcalMin: 350,
      kcalLikely: 350,
      kcalMax: 350,
    };
    expect(resolveEntry(entry, base)).toMatchObject({
      min: 350,
      likely: 350,
      max: 350,
      macros: null,
      overridden: true,
    });
  });

  it('a meal entry resolves through the meal base x portion', () => {
    const entry: EntryInput = { sourceType: 'meal', mealId: 10, portion: 2 };
    expect(resolveEntry(entry, base)).toMatchObject({
      min: 800,
      likely: 1000,
      max: 1400,
      overridden: false,
    });
  });

  it('a meal entry defaults to portion 1', () => {
    const entry: EntryInput = { sourceType: 'meal', mealId: 10 };
    expect(resolveEntry(entry, base)).toMatchObject({ min: 400, likely: 500, max: 700 });
  });

  it('manual_kcal resolves as a point estimate and carries no macros', () => {
    const entry: EntryInput = { sourceType: 'meal', mealId: 11, portion: 2 };
    expect(resolveEntry(entry, base)).toMatchObject({
      min: 700,
      likely: 700,
      max: 700,
      macros: null,
    });
  });

  it('manual_kcal wins when a meal has both', () => {
    const entry: EntryInput = { sourceType: 'meal', mealId: 12 };
    expect(resolveEntry(entry, base)).toMatchObject({ min: 350, likely: 350, max: 350 });
  });

  it('an analyzed entry is multiplied by portion too (decision 4)', () => {
    const entry: EntryInput = { sourceType: 'analyzed', analysisId: 1, portion: 2 };
    expect(resolveEntry(entry, base)).toMatchObject({ min: 800, likely: 1000, max: 1400 });
  });

  it('rounds fractional portions to whole kcal', () => {
    const entry: EntryInput = { sourceType: 'analyzed', analysisId: 1, portion: 0.5 };
    // 400/500/700 x 0.5 = 200 / 250 / 350
    expect(resolveEntry(entry, base)).toMatchObject({ min: 200, likely: 250, max: 350 });
  });

  it('scales macros by portion', () => {
    const entry: EntryInput = { sourceType: 'analyzed', analysisId: 1, portion: 2 };
    expect(resolveEntry(entry, base).macros).toEqual({ proteinG: 40, carbsG: 100, fatG: 30 });
  });

  it('scales macros proportionally after a kcal override, against the one-portion base', () => {
    const entry: EntryInput = {
      sourceType: 'analyzed',
      analysisId: 1,
      portion: 2,
      kcalMin: 600,
      kcalLikely: 750,
      kcalMax: 1050,
    };
    // 750 / 500 = 1.5 - the override is a total, so portion is ignored here too.
    expect(resolveEntry(entry, base).macros).toEqual({ proteinG: 30, carbsG: 75, fatG: 22.5 });
  });

  describe('pinning', () => {
    it('a pinned meal entry ignores a changed meal base', () => {
      const pinned: EntryInput = {
        sourceType: 'meal',
        mealId: 10,
        portion: 1,
        kcalMin: 400,
        kcalLikely: 500,
        kcalMax: 700,
      };
      const loose: EntryInput = { sourceType: 'meal', mealId: 10, portion: 1 };

      const edited = ctx({
        analyses: [{ ...analysis, kcal: range(700, 900, 1200) }],
        meals: [analysedMeal],
      });

      expect(resolveEntry(loose, base)).toMatchObject({ likely: 500 });
      expect(resolveEntry(loose, edited)).toMatchObject({ likely: 900 });

      expect(resolveEntry(pinned, base)).toMatchObject({ likely: 500 });
      expect(resolveEntry(pinned, edited)).toMatchObject({ likely: 500 });
    });

    it('portion survives a meal edit and is never mass-edited', () => {
      const entry: EntryInput = { sourceType: 'meal', mealId: 10, portion: 1.5 };
      const edited = ctx({
        analyses: [{ ...analysis, kcal: range(700, 900, 1200) }],
        meals: [analysedMeal],
      });
      // 900 x 1.5 - the portion is still the entry's, not the meal's.
      expect(resolveEntry(entry, edited)).toMatchObject({ min: 1050, likely: 1350, max: 1800 });
    });
  });

  describe('fall-through never returns zeros', () => {
    const bad: Array<{ name: string; entry: EntryInput; context?: ResolutionContext }> = [
      {
        name: 'analyzed entry with no analysis_id',
        entry: { sourceType: 'analyzed' },
      },
      {
        name: 'analyzed entry whose analysis is not in the context',
        entry: { sourceType: 'analyzed', analysisId: 999 },
      },
      {
        name: 'meal entry with no meal_id',
        entry: { sourceType: 'meal' },
      },
      {
        name: 'meal entry whose meal is not in the context',
        entry: { sourceType: 'meal', mealId: 999 },
      },
      {
        name: 'meal whose base analysis is missing',
        entry: { sourceType: 'meal', mealId: 20 },
        context: ctx({ meals: [{ id: 20, baseAnalysisId: 77 }] }),
      },
      {
        name: 'meal with neither manual_kcal nor a base analysis',
        entry: { sourceType: 'meal', mealId: 21 },
        context: ctx({ meals: [{ id: 21 }] }),
      },
      {
        name: 'manual entry with no kcal_likely',
        entry: { sourceType: 'manual' },
      },
      {
        name: 'an unknown source_type',
        entry: { sourceType: 'guessed' as EntryInput['sourceType'] },
      },
    ];

    for (const c of bad) {
      it(`throws for: ${c.name}`, () => {
        expect(() => resolveEntry(c.entry, c.context ?? base)).toThrow(UnresolvableEntryError);
      });
    }

    it('never resolves to a silent zero', () => {
      try {
        resolveEntry({ sourceType: 'analyzed', analysisId: 999 }, base);
        expect.unreachable('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(UnresolvableEntryError);
      }
    });
  });

  it('tolerates a legacy override with only kcal_likely stored', () => {
    // The CHECK constraints make this unwritable, but resolution must not crash
    // on it if it ever appears.
    const entry: EntryInput = { sourceType: 'manual', kcalLikely: 420 };
    expect(resolveEntry(entry, base)).toMatchObject({ min: 420, likely: 420, max: 420 });
  });
});

// ---------------------------------------------------------------------------
// applyOverride - the writer-side half of the override rules
// ---------------------------------------------------------------------------

describe('applyOverride', () => {
  it('scales min/max around the new likely, preserving relative width', () => {
    const got = applyOverride(range(400, 500, 700), { likely: 600 });
    expect(got).toEqual(range(480, 600, 840));
    // relative width preserved exactly
    expect(got.min / got.likely).toBeCloseTo(400 / 500, 10);
    expect(got.max / got.likely).toBeCloseTo(700 / 500, 10);
  });

  it('correcting downward narrows in absolute terms but not relative terms', () => {
    const got = applyOverride(range(400, 500, 700), { likely: 250 });
    expect(got).toEqual(range(200, 250, 350));
  });

  it('a manual single number is a point estimate', () => {
    expect(applyOverride(null, { likely: 350 })).toEqual(range(350, 350, 350));
    expect(pert(applyOverride(null, { likely: 350 })).sd).toBe(0);
  });

  it('a full triple is taken verbatim', () => {
    expect(applyOverride(range(400, 500, 700), { min: 100, likely: 200, max: 900 })).toEqual(
      range(100, 200, 900),
    );
  });

  it('sorts an out-of-order triple rather than trusting it', () => {
    expect(applyOverride(null, { min: 900, likely: 200, max: 100 })).toEqual(range(100, 200, 900));
  });

  it('an explicit bound overlays the scaled one', () => {
    // likely 600 scales to 480..840, then the explicit max wins.
    expect(applyOverride(range(400, 500, 700), { likely: 600, max: 1000 })).toEqual(
      range(480, 600, 1000),
    );
  });

  it('degenerate base (likely 0) falls back to a point estimate', () => {
    expect(applyOverride(range(0, 0, 0), { likely: 500 })).toEqual(range(500, 500, 500));
  });

  it('never leaves a bound null beside a non-null likely', () => {
    const got = applyOverride(null, { likely: 500 });
    expect(Number.isFinite(got.min)).toBe(true);
    expect(Number.isFinite(got.max)).toBe(true);
  });

  it('rounds to whole kcal', () => {
    const got = applyOverride(range(90, 100, 130), { likely: 155 });
    expect(Number.isInteger(got.min)).toBe(true);
    expect(Number.isInteger(got.max)).toBe(true);
  });

  it('requires a likely', () => {
    expect(() => applyOverride(range(400, 500, 700), {})).toThrow();
  });
});

// ---------------------------------------------------------------------------
// combineDay
// ---------------------------------------------------------------------------

describe('combineDay', () => {
  it('the worked five-item example from spec section 2', () => {
    const day = combineDay(Array.from({ length: 5 }, () => range(400, 550, 700)));

    expect(day.total).toBe(2750);

    // Hand calculation:
    //   mean per item = 550                    -> total 2750
    //   sd per item   = 300 / 2.56 = 117.1875
    //   variance sum  = 5 * 117.1875^2 = 68664.550781...
    //   sd            = sqrt(5) * 117.1875 * 1.3 = 340.65098095...
    // Spec section 2 agrees. It used to print 2410-3090, computed with the
    // unrounded 2.5631 divisor; 2.56 is the constant and the spec was restated
    // to match, because 0.4 kcal of sigma is not worth a third significant
    // digit on a knob that sits next to an admitted fudge factor.
    expect(day.mean).toBeCloseTo(2750, 10);
    expect(day.sd).toBeCloseTo(Math.sqrt(5) * 117.1875 * CORRELATION_FACTOR, 10);
    expect(day.sd).toBeCloseTo(340.65098095, 6);
    expect(day.min).toBe(2409);
    expect(day.max).toBe(3091);
  });

  it('the day band is wider than any single item band (the /6 failure)', () => {
    const items = Array.from({ length: 5 }, () => range(400, 550, 700));
    const day = combineDay(items);
    const itemBand = 700 - 400;
    expect(day.max - day.min).toBeGreaterThan(itemBand);
    // and sits between independent-error and fully-correlated summation
    const independent = Math.sqrt(5 * (300 / RANGE_TO_SD_DIVISOR) ** 2);
    const correlated = 5 * (300 / RANGE_TO_SD_DIVISOR);
    expect(day.sd).toBeGreaterThan(independent);
    expect(day.sd).toBeLessThan(correlated);
  });

  it('an empty day is (0, 0, 0), not a crash', () => {
    expect(combineDay([])).toMatchObject({ total: 0, min: 0, max: 0, mean: 0, sd: 0 });
  });

  it('a single item still gets the correlation factor', () => {
    const day = combineDay([range(400, 550, 700)]);
    expect(day.sd).toBeCloseTo(117.1875 * CORRELATION_FACTOR, 10);
    expect(day).toMatchObject({ total: 550, min: 398, max: 702 });
  });

  it('a day of point estimates has no band', () => {
    const day = combineDay([range(350, 350, 350), range(200, 200, 200)]);
    expect(day).toMatchObject({ total: 550, min: 550, max: 550, sd: 0 });
  });

  describe('properties', () => {
    const rnd = mulberry32(0x5eed);
    const days: KcalRange[][] = Array.from({ length: 200 }, () =>
      Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => randomRange(rnd)),
    );

    it('total mean is the sum of item means', () => {
      for (const items of days) {
        const expected = items.reduce((acc, r) => acc + pert(r).mean, 0);
        expect(combineDay(items).mean).toBeCloseTo(expected, 8);
      }
    });

    it('adding an entry never narrows the band', () => {
      const extra = randomRange(mulberry32(7));
      for (const items of days) {
        const before = combineDay(items);
        const after = combineDay([...items, extra]);
        expect(after.sd).toBeGreaterThanOrEqual(before.sd - 1e-9);
      }
    });

    it('is permutation-invariant', () => {
      const shuffleRnd = mulberry32(99);
      for (const items of days) {
        const shuffled = [...items];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(shuffleRnd() * (i + 1));
          const a = shuffled[i]!;
          const b = shuffled[j]!;
          shuffled[i] = b;
          shuffled[j] = a;
        }
        const a = combineDay(items);
        const b = combineDay(shuffled);
        expect(b.mean).toBeCloseTo(a.mean, 8);
        expect(b.sd).toBeCloseTo(a.sd, 8);
        expect(b.total).toBe(a.total);
      }
    });

    it('min <= total <= max always', () => {
      for (const items of days) {
        const day = combineDay(items);
        expect(day.min).toBeLessThanOrEqual(day.total);
        expect(day.total).toBeLessThanOrEqual(day.max);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// rollingAverage
// ---------------------------------------------------------------------------

describe('rollingAverage', () => {
  const series: Array<DayStat | null> = [
    { mean: 2000, sd: 100 },
    null,
    { mean: 2400, sd: 200 },
    { mean: 1600, sd: 300 },
  ];

  it('skips null days rather than averaging them in as zero', () => {
    const got = rollingAverage(series, 3);

    expect(got[0]).toMatchObject({ mean: 2000, sd: 100 });
    // window [d0, null] - the gap is skipped, not counted
    expect(got[1]).toMatchObject({ mean: 2000, sd: 100 });
    // window [d0, null, d2] -> mean (2000+2400)/2
    expect(got[2]).toMatchObject({ mean: 2200 });
    // window [null, d2, d3] -> mean (2400+1600)/2
    expect(got[3]).toMatchObject({ mean: 2000 });
  });

  it('averages the sigmas - it does not root-sum-square them', () => {
    const got = rollingAverage(series, 3);
    expect(got[2]!.sd).toBeCloseTo(150, 10); // (100 + 200) / 2
    expect(got[3]!.sd).toBeCloseTo(250, 10); // (200 + 300) / 2

    // what independent-error averaging would have produced, and must not
    expect(got[2]!.sd).not.toBeCloseTo(Math.sqrt(100 ** 2 + 200 ** 2) / 2, 3);
  });

  it('carries the display triple for each window', () => {
    const got = rollingAverage(series, 3);
    expect(got[2]).toMatchObject({ total: 2200, min: 2050, max: 2350 });
  });

  it('a window with no logged days is null, not zero', () => {
    const got = rollingAverage([null, null, null], 3);
    expect(got).toEqual([null, null, null]);
  });

  it('a full window of equal days reproduces that day', () => {
    const dense = rollingAverage(
      [
        { mean: 2000, sd: 100 },
        { mean: 2000, sd: 100 },
        { mean: 2000, sd: 100 },
      ],
      3,
    );
    expect(dense[2]).toMatchObject({ mean: 2000, sd: 100 });
  });

  it('returns one output per input day', () => {
    expect(rollingAverage(series, 7)).toHaveLength(series.length);
  });

  it('an empty series is an empty result', () => {
    expect(rollingAverage([], 7)).toEqual([]);
  });

  it('rejects a nonsense window', () => {
    expect(() => rollingAverage(series, 0)).toThrow();
    expect(() => rollingAverage(series, 1.5)).toThrow();
  });
});

// ---------------------------------------------------------------------------
// sumMacros
// ---------------------------------------------------------------------------

describe('sumMacros', () => {
  it('sums plainly and reports the kcal the sum actually covers', () => {
    const got = sumMacros([
      { likely: 500, macros: { proteinG: 20, carbsG: 50, fatG: 15 } },
      { likely: 300, macros: { proteinG: 12, carbsG: 30, fatG: 8 } },
      { likely: 200, macros: null },
    ]);

    expect(got).toEqual({
      proteinG: 32,
      carbsG: 80,
      fatG: 23,
      coveredKcal: 800,
      totalKcal: 1000,
    });
  });

  it('a day of manual entries covers nothing, so the UI can hide the line', () => {
    const got = sumMacros([
      { likely: 350, macros: null },
      { likely: 200, macros: null },
    ]);
    expect(got.coveredKcal).toBe(0);
    expect(got.totalKcal).toBe(550);
  });

  it('an empty day sums to zeros', () => {
    expect(sumMacros([])).toEqual({
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      coveredKcal: 0,
      totalKcal: 0,
    });
  });

  it('treats a missing individual macro as zero but still counts the entry as covered', () => {
    const got = sumMacros([{ likely: 500, macros: { proteinG: 20, carbsG: null, fatG: null } }]);
    expect(got).toMatchObject({ proteinG: 20, carbsG: 0, fatG: 0, coveredKcal: 500 });
  });
});

// ---------------------------------------------------------------------------
// averageDays
// ---------------------------------------------------------------------------

describe('averageDays', () => {
  it('averages the means and the sigmas, skipping gaps', () => {
    const got = averageDays([{ mean: 2000, sd: 100 }, null, { mean: 2400, sd: 200 }]);
    expect(got).toMatchObject({ mean: 2200, sd: 150, total: 2200, min: 2050, max: 2350 });
  });

  it('does not root-sum-square the sigmas', () => {
    const got = averageDays([
      { mean: 2000, sd: 100 },
      { mean: 2000, sd: 200 },
    ])!;
    expect(got.sd).toBeCloseTo(150, 10);
    expect(got.sd).not.toBeCloseTo(Math.sqrt(100 ** 2 + 200 ** 2) / 2, 3);
  });

  it('a period with no logged days is null, not zero', () => {
    expect(averageDays([null, null])).toBeNull();
    expect(averageDays([])).toBeNull();
  });

  it('a gap does not drag the average down', () => {
    const withGap = averageDays([{ mean: 2000, sd: 100 }, null])!;
    const without = averageDays([{ mean: 2000, sd: 100 }])!;
    expect(withGap.mean).toBe(without.mean);
  });

  it('is what rollingAverage computes over each window', () => {
    const series: Array<DayStat | null> = [
      { mean: 2000, sd: 100 },
      null,
      { mean: 2400, sd: 200 },
      { mean: 1600, sd: 300 },
    ];
    const rolled = rollingAverage(series, 3);
    expect(rolled[2]).toEqual(averageDays(series.slice(0, 3)));
    expect(rolled[3]).toEqual(averageDays(series.slice(1, 4)));
  });
});

// ---------------------------------------------------------------------------
// periodDelta
// ---------------------------------------------------------------------------

describe('periodDelta', () => {
  it('reports the change against the previous period', () => {
    const got = periodDelta({ mean: 2200, sd: 150 }, { mean: 2000, sd: 100 })!;
    expect(got.kcal).toBeCloseTo(200, 10);
    expect(got.pct).toBeCloseTo(10, 10);
  });

  it('is negative when the period came in lower', () => {
    const got = periodDelta({ mean: 1800, sd: 100 }, { mean: 2000, sd: 100 })!;
    expect(got.kcal).toBeCloseTo(-200, 10);
    expect(got.pct).toBeCloseTo(-10, 10);
  });

  it('is null when either side has no logged days - a gap is not a change', () => {
    expect(periodDelta({ mean: 2000, sd: 100 }, null)).toBeNull();
    expect(periodDelta(null, { mean: 2000, sd: 100 })).toBeNull();
    expect(periodDelta(null, null)).toBeNull();
  });

  it('leaves pct null rather than dividing by a zero baseline', () => {
    const got = periodDelta({ mean: 2000, sd: 100 }, { mean: 0, sd: 0 })!;
    expect(got.kcal).toBeCloseTo(2000, 10);
    expect(got.pct).toBeNull();
  });

  it('ignores the sigmas - it compares centres', () => {
    const a = periodDelta({ mean: 2200, sd: 10 }, { mean: 2000, sd: 900 })!;
    const b = periodDelta({ mean: 2200, sd: 900 }, { mean: 2000, sd: 10 })!;
    expect(a).toEqual(b);
  });
});
