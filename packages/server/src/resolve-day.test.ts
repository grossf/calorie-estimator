/**
 * `resolveDay` is the only place DB rows become kcal. These tests are the
 * database half of Stage 1's resolution tests: the arithmetic is already
 * proven, what is proven here is that the right rows reach it.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { findCachedAnalysis } from './repositories/analyses.ts';
import { createEntry, listEntriesByDay, updateEntry } from './repositories/entries.ts';
import { archiveMeal, createMeal, listMeals, updateMeal } from './repositories/meals.ts';
import type { Slot } from './repositories/types.ts';
import { getUserByUsername, updateUser } from './repositories/users.ts';
import { resolveDay } from './resolve-day.ts';
import { makeAnalysis, makeUser } from './testing/fixtures.ts';
import { createTempDb, type TempDb } from './testing/temp-db.ts';

let temp: TempDb;
let userId: number;

beforeEach(() => {
  temp = createTempDb();
  userId = makeUser(temp.db).id;
});

afterEach(() => temp.cleanup());

const DAY = '2026-08-20';

describe('resolveDay', () => {
  it('returns a zeroed day rather than throwing when nothing is logged', () => {
    const day = resolveDay(temp.db, userId, DAY);
    expect(day.entries).toEqual([]);
    expect(day.totals.total).toBe(0);
    expect(day.totals.min).toBe(0);
    expect(day.totals.max).toBe(0);
    expect(day.macros.totalKcal).toBe(0);
  });

  it('matches the hand calculation for a day spanning all three entry types', () => {
    const analysis = makeAnalysis(temp.db, userId, [400, 550, 700], {
      label: 'Leberkässemmel',
      protein_g: 20,
      carbs_g: 50,
      fat_g: 25,
    });
    const meal = createMeal(temp.db, {
      user_id: userId,
      name: 'Feierabendbier',
      description: 'Glas Bier 0.5 l',
      manual_kcal: 600,
    });

    createEntry(temp.db, {
      user_id: userId,
      log_date: DAY,
      slot: 'lunch',
      source_type: 'analyzed',
      analysis_id: analysis.id,
    });
    createEntry(temp.db, {
      user_id: userId,
      log_date: DAY,
      slot: 'breakfast',
      source_type: 'manual',
      kcal_min: 350,
      kcal_likely: 350,
      kcal_max: 350,
      note: 'Kaffee und Brötchen',
    });
    createEntry(temp.db, {
      user_id: userId,
      log_date: DAY,
      slot: 'dinner',
      source_type: 'meal',
      meal_id: meal.id,
      portion: 2,
    });

    const day = resolveDay(temp.db, userId, DAY);

    // By hand, per spec §2:
    //   analyzed  400/550/700 -> mean 550, sd 300/2.56 = 117.1875
    //   manual    350/350/350 -> mean 350, sd 0
    //   meal x2   1200 point  -> mean 1200, sd 0
    //   total mean 2100, sd sqrt(117.1875^2) * 1.3 = 152.34375
    expect(day.totals.total).toBe(2100);
    expect(day.totals.min).toBe(1948);
    expect(day.totals.max).toBe(2252);
    expect(day.totals.sd).toBeCloseTo(152.34375, 6);

    // Only the analyzed entry carries macros, so the P/C/F line describes 550
    // of 2100 kcal and the UI is expected to hide it.
    expect(day.macros).toMatchObject({
      proteinG: 20,
      carbsG: 50,
      fatG: 25,
      coveredKcal: 550,
      totalKcal: 2100,
    });
  });

  it('orders by slot then position, with NULL-slot entries last', () => {
    const mk = (slot: Slot | null, position: number, likely: number) =>
      createEntry(temp.db, {
        user_id: userId,
        log_date: DAY,
        slot,
        position,
        source_type: 'manual',
        kcal_min: likely,
        kcal_likely: likely,
        kcal_max: likely,
        note: `${slot}-${position}`,
      });

    mk(null, 0, 10);
    mk('dinner', 0, 40);
    mk('breakfast', 1, 20);
    mk('breakfast', 0, 30);

    expect(resolveDay(temp.db, userId, DAY).entries.map((e) => e.note)).toEqual([
      'breakfast-0',
      'breakfast-1',
      'dinner-0',
      'null-0',
    ]);
  });

  it('keeps one user out of another user’s day', () => {
    const other = makeUser(temp.db, 'someone-else').id;
    createEntry(temp.db, {
      user_id: other,
      log_date: DAY,
      source_type: 'manual',
      kcal_min: 900,
      kcal_likely: 900,
      kcal_max: 900,
    });

    expect(resolveDay(temp.db, userId, DAY).entries).toEqual([]);
    expect(resolveDay(temp.db, other, DAY).totals.total).toBe(900);
  });

  it('applies portion to an analyzed entry, not just a meal one', () => {
    const analysis = makeAnalysis(temp.db, userId, [400, 550, 700]);
    createEntry(temp.db, {
      user_id: userId,
      log_date: DAY,
      source_type: 'analyzed',
      analysis_id: analysis.id,
      portion: 2,
    });

    const [entry] = resolveDay(temp.db, userId, DAY).entries;
    expect(entry).toMatchObject({ kcal_min: 800, kcal_likely: 1100, kcal_max: 1400 });
  });

  it('resolves an archived meal from history', () => {
    const base = makeAnalysis(temp.db, userId, [300, 400, 500]);
    const meal = createMeal(temp.db, {
      user_id: userId,
      name: 'Alte Bowl',
      description: 'bowl',
      base_analysis_id: base.id,
    });
    createEntry(temp.db, {
      user_id: userId,
      log_date: DAY,
      source_type: 'meal',
      meal_id: meal.id,
    });

    archiveMeal(temp.db, meal.id);

    expect(listMeals(temp.db, userId)).toHaveLength(0);
    expect(listMeals(temp.db, userId, { includeArchived: true })).toHaveLength(1);
    expect(resolveDay(temp.db, userId, DAY).totals.total).toBe(400);
  });
});

describe('meal propagation', () => {
  const DAYS = ['2026-08-18', '2026-08-19', '2026-08-20'] as const;

  function setup() {
    const base = makeAnalysis(temp.db, userId, [300, 400, 500], { label: 'Porridge' });
    const meal = createMeal(temp.db, {
      user_id: userId,
      name: 'Porridge',
      description: 'Porridge mit Banane',
      base_analysis_id: base.id,
    });

    const ids = DAYS.map(
      (day, i) =>
        createEntry(temp.db, {
          user_id: userId,
          log_date: day,
          slot: 'breakfast',
          source_type: 'meal',
          meal_id: meal.id,
          portion: i === 1 ? 2 : 1,
        }).id,
    );

    // Pin the third day: copy the resolved values into the override columns.
    const pinned = resolveDay(temp.db, userId, DAYS[2]).entries[0]!;
    updateEntry(temp.db, ids[2]!, {
      kcal_min: pinned.kcal_min,
      kcal_likely: pinned.kcal_likely,
      kcal_max: pinned.kcal_max,
    });

    return { meal, ids };
  }

  const totals = () => DAYS.map((day) => resolveDay(temp.db, userId, day).totals.total);

  it('moves every non-pinned entry across dates and leaves pinned ones alone', () => {
    const { meal } = setup();
    expect(totals()).toEqual([400, 800, 400]);

    // A re-analysis repoints the meal at a new, bigger base.
    const rebased = makeAnalysis(temp.db, userId, [500, 700, 900], { label: 'Porridge' });
    updateMeal(temp.db, meal.id, { base_analysis_id: rebased.id });

    expect(totals()).toEqual([700, 1400, 400]);
  });

  it('leaves portion on the entry, untouched by the meal edit', () => {
    const { meal, ids } = setup();
    const rebased = makeAnalysis(temp.db, userId, [500, 700, 900]);
    updateMeal(temp.db, meal.id, { base_analysis_id: rebased.id });

    expect(listEntriesByDay(temp.db, userId, DAYS[1]).map((e) => e.portion)).toEqual([2]);
    expect(listEntriesByDay(temp.db, userId, DAYS[0]).map((e) => e.portion)).toEqual([1]);
    expect(ids).toHaveLength(3);
  });

  it('lets manual_kcal win over the base analysis, as a point estimate', () => {
    const { meal } = setup();
    updateMeal(temp.db, meal.id, { manual_kcal: 450 });

    expect(totals()).toEqual([450, 900, 400]);
    const [entry] = resolveDay(temp.db, userId, DAYS[0]).entries;
    expect(entry).toMatchObject({ kcal_min: 450, kcal_likely: 450, kcal_max: 450 });
  });

  it('marks a pinned entry as overridden and everything else as not', () => {
    setup();
    expect(resolveDay(temp.db, userId, DAYS[2]).entries[0]).toMatchObject({
      overridden: true,
      pinned: true,
    });
    expect(resolveDay(temp.db, userId, DAYS[0]).entries[0]).toMatchObject({
      overridden: false,
      pinned: false,
    });
  });
});

describe('repositories', () => {
  it('finds a cached analysis only on a full (hash, prompt_version, model) match', () => {
    makeAnalysis(temp.db, userId, [400, 550, 700], {
      input_hash: 'abc',
      prompt_version: 'v1.0',
      model: 'claude-haiku-4-5',
    });

    const key = {
      user_id: userId,
      input_hash: 'abc',
      prompt_version: 'v1.0',
      model: 'claude-haiku-4-5',
    };
    expect(findCachedAnalysis(temp.db, key)?.kcal_likely).toBe(550);
    expect(findCachedAnalysis(temp.db, { ...key, prompt_version: 'v1.1' })).toBeUndefined();
    expect(findCachedAnalysis(temp.db, { ...key, model: 'claude-sonnet-5' })).toBeUndefined();
    expect(findCachedAnalysis(temp.db, { ...key, user_id: userId + 1 })).toBeUndefined();
  });

  it('round-trips a user and patches only the fields given', () => {
    updateUser(temp.db, userId, { display_name: 'Felix', daily_target_kcal: 2400 });
    expect(getUserByUsername(temp.db, 'tester')).toMatchObject({
      username: 'tester',
      display_name: 'Felix',
      daily_target_kcal: 2400,
      locale: 'de',
      is_admin: 0,
    });

    updateUser(temp.db, userId, { locale: 'en' });
    expect(getUserByUsername(temp.db, 'tester')).toMatchObject({
      display_name: 'Felix',
      locale: 'en',
    });
  });

  it('parses the JSON array columns back into arrays', () => {
    const analysis = makeAnalysis(temp.db, userId, [400, 550, 700], {
      clarifying_factors: ['Brotgröße', 'Menge Sauce'],
      assumptions: ['eine normale Portion'],
    });
    expect(analysis.clarifying_factors).toEqual(['Brotgröße', 'Menge Sauce']);
    expect(analysis.assumptions).toEqual(['eine normale Portion']);
  });
});
