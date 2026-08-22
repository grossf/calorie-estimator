/**
 * The plan's verify step for Stage 2 is "print a resolved day whose total
 * matches a hand calculation". The hand calculation is written out in seed.ts;
 * this is it, checked.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { listEntriesByDay } from './repositories/entries.ts';
import { resolveDay } from './resolve-day.ts';
import { SEED_DAYS, seedDatabase } from './seed.ts';
import { createTempDb, type TempDb } from './testing/temp-db.ts';

let temp: TempDb;

beforeEach(() => {
  temp = createTempDb();
});

afterEach(() => temp.cleanup());

describe('seed', () => {
  it('builds three days spanning all three entry types', () => {
    const { user, days } = seedDatabase(temp.db);
    expect(days).toEqual(SEED_DAYS);

    const sources = SEED_DAYS.flatMap((day) =>
      listEntriesByDay(temp.db, user.id, day).map((entry) => entry.source_type),
    );
    expect(new Set(sources)).toEqual(new Set(['analyzed', 'meal', 'manual']));
  });

  it('resolves 2026-08-20 to the hand-calculated total', () => {
    const { user } = seedDatabase(temp.db);
    const day = resolveDay(temp.db, user.id, SEED_DAYS[0]);

    //   meal   Porridge   x1   320/ 400/ 500   mean  403.3333  sd  70.3125
    //   analyzed Semmel   x1   480/ 570/ 700   mean  576.6667  sd  85.9375
    //   analyzed Schnitzel x1  950/1200/1450   mean 1200.0000  sd 195.3125
    //   manual   Nüsse         350 point       mean  350.0000  sd   0
    //   meal     Bier     x2   430 point       mean  430.0000  sd   0
    expect(day.entries.map((e) => e.kcal_likely)).toEqual([400, 570, 1200, 350, 430]);

    expect(day.totals.mean).toBeCloseTo(2960, 9);
    expect(day.totals.sd).toBeCloseTo(292.06945, 4);
    expect(day.totals.total).toBe(2960);
    expect(day.totals.min).toBe(2668);
    expect(day.totals.max).toBe(3252);

    expect(day.macros).toMatchObject({
      proteinG: 91,
      carbsG: 215,
      fatG: 101,
      coveredKcal: 2170,
      // Sum of the entries' likely values, NOT the PERT day mean of 2,960 —
      // macro coverage is a share of likely kcal, and the two figures differ
      // whenever an item's range is asymmetric.
      totalKcal: 2950,
    });
  });

  it('scales a fractional meal portion and puts the slotless entry last', () => {
    const { user } = seedDatabase(temp.db);
    const day = resolveDay(temp.db, user.id, SEED_DAYS[1]);

    expect(day.entries.map((e) => [e.slot, e.kcal_min, e.kcal_likely, e.kcal_max])).toEqual([
      ['breakfast', 480, 600, 750], // Porridge ×1.5
      ['breakfast', 20, 30, 45],
      [null, 620, 620, 620],
    ]);
  });

  it('is repeatable: a second seed replaces rather than duplicates', () => {
    const first = seedDatabase(temp.db);
    const second = seedDatabase(temp.db);

    expect(second.user.id).toBe(first.user.id);
    expect(listEntriesByDay(temp.db, second.user.id, SEED_DAYS[0])).toHaveLength(5);
    expect(resolveDay(temp.db, second.user.id, SEED_DAYS[0]).totals.total).toBe(2960);
  });
});
