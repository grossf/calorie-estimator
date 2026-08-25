/**
 * The optimistic day. Written before `day.ts` existed, because this is the one
 * part of Stage 10 that produces numbers rather than pixels.
 *
 * The contract that matters is the first test: a day the *server* computed must
 * survive a client recompute unchanged. If those two ever disagree, every
 * optimistic update in the app flickers to a wrong number and back.
 */

import { describe, expect, it } from 'vitest';

import {
  appendEntry,
  draftManualEntry,
  entryMacros,
  optimisticEntry,
  optimisticPatch,
  recomputeDay,
  removeEntry,
  reorderInSlot,
} from './day.ts';
import { makeDay, makeEntry } from './testing/fixtures.ts';
import type { ApiDay } from './api/types.ts';

/**
 * The seeded day from Stage 9's verification, numbers and all: five entries
 * spanning all three source types, totalling `2960 (2668–3252)` with macros
 * `P 91 · C 215 · F 101` over 2,170 of 2,950 kcal.
 *
 * Those totals came out of the server, i.e. out of `@kcal/core` behind the
 * `/api/days` route. Hard-coding them here rather than recomputing them is the
 * point — the test would prove nothing if both sides ran the same call.
 */
function seededDay(): ApiDay {
  return makeDay({
    date: '2026-08-20',
    entries: [
      makeEntry({
        slot: 'breakfast',
        label: 'Porridge',
        kcal_min: 320,
        kcal_likely: 400,
        kcal_max: 500,
        protein_g: 12,
        carbs_g: 60,
        fat_g: 8,
      }),
      makeEntry({
        slot: 'lunch',
        label: 'Leberkässemmel',
        kcal_min: 480,
        kcal_likely: 570,
        kcal_max: 700,
        protein_g: 25,
        carbs_g: 45,
        fat_g: 33,
      }),
      makeEntry({
        slot: 'dinner',
        label: 'Schnitzel mit Pommes',
        kcal_min: 950,
        kcal_likely: 1200,
        kcal_max: 1450,
        protein_g: 54,
        carbs_g: 110,
        fat_g: 60,
      }),
      makeEntry({
        slot: 'snack',
        source_type: 'manual',
        analysis_id: null,
        label: null,
        note: 'Handvoll Nüsse',
        kcal_min: 350,
        kcal_likely: 350,
        kcal_max: 350,
        overridden: true,
      }),
      makeEntry({
        slot: 'snack',
        position: 1,
        source_type: 'meal',
        analysis_id: null,
        meal_id: 1,
        portion: 2,
        label: 'Feierabendbier',
        kcal_min: 430,
        kcal_likely: 430,
        kcal_max: 430,
      }),
    ],
    totals: { total: 2960, min: 2668, max: 3252 },
    macros: { protein_g: 91, carbs_g: 215, fat_g: 101, covered_kcal: 2170, total_kcal: 2950 },
  });
}

describe('recomputeDay', () => {
  it('reproduces the totals the server sent for the same entries', () => {
    const day = seededDay();

    expect(recomputeDay(day).totals).toEqual({ total: 2960, min: 2668, max: 3252 });
  });

  it('reproduces the macro totals and their coverage', () => {
    const day = seededDay();

    expect(recomputeDay(day).macros).toEqual({
      protein_g: 91,
      carbs_g: 215,
      fat_g: 101,
      covered_kcal: 2170,
      total_kcal: 2950,
    });
  });

  it('never sums mins to mins — a two-item band is narrower than the two bands', () => {
    // 2 × (400/550/700). σ per item = 300 / 2.56 = 117.1875; day σ =
    // √(2 × 117.1875²) × 1.3 = 215.4467. Naive summation would print 800–1400.
    const day = makeDay({
      entries: [
        makeEntry({ kcal_min: 400, kcal_likely: 550, kcal_max: 700 }),
        makeEntry({ kcal_min: 400, kcal_likely: 550, kcal_max: 700 }),
      ],
    });

    expect(recomputeDay(day).totals).toEqual({ total: 1100, min: 885, max: 1315 });
  });

  it('gives an empty day zeros rather than crashing', () => {
    const day = makeDay({ entries: [] });

    expect(recomputeDay(day).totals).toEqual({ total: 0, min: 0, max: 0 });
    expect(recomputeDay(day).macros.total_kcal).toBe(0);
  });

  it('leaves the date and the target alone', () => {
    const day = makeDay({ date: '2026-08-20', daily_target_kcal: 2400 });

    expect(recomputeDay(day).date).toBe('2026-08-20');
    expect(recomputeDay(day).daily_target_kcal).toBe(2400);
  });
});

describe('entryMacros', () => {
  it('is null when the entry carried none, so it counts as uncovered', () => {
    expect(entryMacros(makeEntry({ protein_g: null, carbs_g: null, fat_g: null }))).toBe(null);
  });

  it('survives a partial set rather than dropping the entry from coverage', () => {
    expect(entryMacros(makeEntry({ protein_g: 12, carbs_g: null, fat_g: null }))).toEqual({
      proteinG: 12,
      carbsG: null,
      fatG: null,
    });
  });
});

describe('removeEntry', () => {
  it('drops the entry and recomputes the day around what is left', () => {
    const day = seededDay();
    const nuts = day.entries[3]!;

    const after = removeEntry(day, nuts.id);

    expect(after.entries).toHaveLength(4);
    // A point estimate contributes its 350 to the mean and nothing to the σ.
    expect(after.totals).toEqual({ total: 2610, min: 2318, max: 2902 });
  });

  it('leaves the day alone when the id is not on it', () => {
    const day = seededDay();

    expect(removeEntry(day, 9999).entries).toHaveLength(5);
  });
});

describe('appendEntry', () => {
  it('adds the entry and widens the day by its own mean', () => {
    const day = makeDay({ entries: [], totals: { total: 0, min: 0, max: 0 } });

    const after = appendEntry(day, makeEntry({ kcal_min: 400, kcal_likely: 550, kcal_max: 700 }));

    expect(after.entries).toHaveLength(1);
    expect(after.totals).toEqual({ total: 550, min: 398, max: 702 });
  });
});

describe('draftManualEntry', () => {
  it('is a point estimate, because a typed number carries no uncertainty', () => {
    const draft = draftManualEntry(makeDay({ entries: [] }), {
      log_date: '2026-08-20',
      source_type: 'manual',
      kcal_likely: 350,
      slot: 'snack',
      note: 'Riegel',
    });

    expect(draft).toMatchObject({
      kcal_min: 350,
      kcal_likely: 350,
      kcal_max: 350,
      slot: 'snack',
      note: 'Riegel',
      source_type: 'manual',
      overridden: true,
    });
  });

  it('takes an id no real entry can have, so the refetch cannot collide with it', () => {
    const day = seededDay();

    const draft = draftManualEntry(day, {
      log_date: '2026-08-20',
      source_type: 'manual',
      kcal_likely: 100,
    });

    expect(draft.id).toBeLessThan(0);
    expect(day.entries.some((entry) => entry.id === draft.id)).toBe(false);
  });

  it('lands at the end of its own slot', () => {
    const day = seededDay();

    const draft = draftManualEntry(day, {
      log_date: '2026-08-20',
      source_type: 'manual',
      kcal_likely: 100,
      slot: 'snack',
    });

    expect(draft.position).toBe(2);
  });
});

describe('optimisticEntry', () => {
  const analyzed = () =>
    makeEntry({
      source_type: 'analyzed',
      portion: 1,
      kcal_min: 480,
      kcal_likely: 570,
      kcal_max: 700,
      overridden: false,
      pinned: false,
    });

  it('moves a slot without touching the numbers', () => {
    const next = optimisticEntry(analyzed(), { slot: 'dinner' });

    expect(next).toMatchObject({ slot: 'dinner', kcal_likely: 570, kcal_min: 480, kcal_max: 700 });
  });

  it('scales an unpinned entry by the new portion', () => {
    const next = optimisticEntry(analyzed(), { portion: 2 });

    expect(next).toMatchObject({ portion: 2, kcal_min: 960, kcal_likely: 1140, kcal_max: 1400 });
  });

  it('scales down as well, and rounds like the server does', () => {
    const next = optimisticEntry(analyzed(), { portion: 0.5 });

    expect(next).toMatchObject({ kcal_min: 240, kcal_likely: 285, kcal_max: 350 });
  });

  it('leaves an overridden entry alone when the portion changes — a typed number is final', () => {
    const pinned = makeEntry({
      source_type: 'meal',
      meal_id: 1,
      portion: 1,
      kcal_min: 400,
      kcal_likely: 500,
      kcal_max: 700,
      overridden: true,
      pinned: true,
    });

    expect(optimisticEntry(pinned, { portion: 3 })).toMatchObject({
      portion: 3,
      kcal_min: 400,
      kcal_likely: 500,
      kcal_max: 700,
    });
  });

  it('scales min/max around a corrected likely, preserving relative width', () => {
    // 480/570/700 corrected to 700: factor 700/570, so 480 → 590 and 700 → 860.
    const next = optimisticEntry(analyzed(), { kcal_likely: 700 });

    expect(next).toMatchObject({ kcal_min: 589, kcal_likely: 700, kcal_max: 860 });
    expect(next?.overridden).toBe(true);
    expect(next?.pinned).toBe(true);
  });

  it('applies the correction at the portion the same patch sets', () => {
    // Two portions is 960/1140/1400; correcting that to 1200 scales around it.
    const next = optimisticEntry(analyzed(), { portion: 2, kcal_likely: 1200 });

    expect(next).toMatchObject({ portion: 2, kcal_likely: 1200, kcal_min: 1011, kcal_max: 1474 });
  });

  it('freezes the current resolution when pinned', () => {
    const next = optimisticEntry(analyzed(), { pinned: true });

    expect(next).toMatchObject({ kcal_min: 480, kcal_likely: 570, kcal_max: 700 });
    expect(next?.overridden).toBe(true);
    expect(next?.pinned).toBe(true);
  });

  it('refuses to guess what unpinning restores', () => {
    const pinned = makeEntry({ source_type: 'meal', meal_id: 1, overridden: true, pinned: true });

    expect(optimisticEntry(pinned, { pinned: false })).toBe(null);
  });

  it('refuses to guess what clearing an override restores', () => {
    const pinned = makeEntry({ source_type: 'meal', meal_id: 1, overridden: true, pinned: true });

    expect(optimisticEntry(pinned, { kcal_likely: null })).toBe(null);
  });

  it('leaves macros to the refetch — the client cannot scale them correctly', () => {
    const entry = makeEntry({ protein_g: 25, carbs_g: 45, fat_g: 33, overridden: false });

    expect(optimisticEntry(entry, { portion: 2 })).toMatchObject({
      protein_g: 25,
      carbs_g: 45,
      fat_g: 33,
    });
  });

  it('sets a note, and clears one', () => {
    expect(optimisticEntry(analyzed(), { note: 'ohne Senf' })?.note).toBe('ohne Senf');
    expect(optimisticEntry(makeEntry({ note: 'x' }), { note: null })?.note).toBe(null);
  });
});

describe('optimisticPatch', () => {
  it('recomputes the day around the changed entry', () => {
    const day = seededDay();
    const porridge = day.entries[0]!;

    const after = optimisticPatch(day, porridge.id, { kcal_likely: 800 });

    expect(after?.entries[0]).toMatchObject({ kcal_likely: 800 });
    expect(after?.totals.total).toBeGreaterThan(day.totals.total);
  });

  it('takes an entry off the day when it is moved to another one', () => {
    const day = seededDay();
    const porridge = day.entries[0]!;

    const after = optimisticPatch(day, porridge.id, { log_date: '2026-08-19' });

    expect(after?.entries).toHaveLength(4);
    expect(after?.totals.total).toBe(2557);
  });

  it('keeps an entry that was "moved" to the day it is already on', () => {
    const day = seededDay();

    const after = optimisticPatch(day, day.entries[0]!.id, { log_date: '2026-08-20' });

    expect(after?.entries).toHaveLength(5);
  });

  it('is null when the outcome is not knowable without the server', () => {
    const day = seededDay();

    expect(optimisticPatch(day, day.entries[4]!.id, { pinned: false })).toBe(null);
  });

  it('is null for an entry that is not on the day', () => {
    expect(optimisticPatch(seededDay(), 9999, { slot: 'lunch' })).toBe(null);
  });
});

describe('reorderInSlot', () => {
  function threeSnacks(): ApiDay {
    return makeDay({
      entries: [
        makeEntry({ slot: 'snack', position: 0, label: 'a' }),
        makeEntry({ slot: 'snack', position: 1, label: 'b' }),
        makeEntry({ slot: 'snack', position: 2, label: 'c' }),
        makeEntry({ slot: 'lunch', position: 0, label: 'l' }),
      ],
    });
  }

  it('moves an entry up within its own slot', () => {
    const day = threeSnacks();
    const moved = reorderInSlot(day, day.entries[1]!.id, -1);

    expect(moved?.position).toBe(0);
    const snacks = moved!.day.entries.filter((entry) => entry.slot === 'snack');
    expect(
      [...snacks].sort((a, b) => a.position - b.position).map((entry) => entry.label),
    ).toEqual(['b', 'a', 'c']);
  });

  it('moves an entry down within its own slot', () => {
    const day = threeSnacks();
    const moved = reorderInSlot(day, day.entries[1]!.id, 1);

    expect(moved?.position).toBe(2);
    const snacks = moved!.day.entries.filter((entry) => entry.slot === 'snack');
    expect(
      [...snacks].sort((a, b) => a.position - b.position).map((entry) => entry.label),
    ).toEqual(['a', 'c', 'b']);
  });

  it('renumbers the group densely, the way the server does', () => {
    const day = makeDay({
      entries: [
        makeEntry({ slot: 'snack', position: 4, label: 'a' }),
        makeEntry({ slot: 'snack', position: 9, label: 'b' }),
      ],
    });

    const moved = reorderInSlot(day, day.entries[1]!.id, -1);

    expect(moved!.day.entries.map((entry) => entry.position).sort()).toEqual([0, 1]);
  });

  it('will not move the first entry up or the last one down', () => {
    const day = threeSnacks();

    expect(reorderInSlot(day, day.entries[0]!.id, -1)).toBe(null);
    expect(reorderInSlot(day, day.entries[2]!.id, 1)).toBe(null);
  });

  it('does not reorder across slots', () => {
    const day = threeSnacks();

    // The lunch entry is alone in its slot, so it cannot move in either
    // direction — the snacks below it are a different group.
    expect(reorderInSlot(day, day.entries[3]!.id, -1)).toBe(null);
    expect(reorderInSlot(day, day.entries[3]!.id, 1)).toBe(null);
  });

  it('leaves the day total alone — order is not arithmetic', () => {
    const day = threeSnacks();
    const moved = reorderInSlot(day, day.entries[1]!.id, 1);

    expect(moved!.day.totals).toEqual(recomputeDay(day).totals);
  });
});
