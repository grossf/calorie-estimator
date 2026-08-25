/**
 * The optimistic day: what the screen should show *before* the server answers.
 *
 * This is the first place in the frontend that does kcal arithmetic, and every
 * bit of it goes through `@kcal/core` — the same `combineDay`, `applyOverride`
 * and `scale` the server calls behind `/api/days` (CLAUDE.md: no inline kcal
 * math anywhere else, frontend included). Nothing here re-implements a rule;
 * what it decides is *which* numbers to hand core, exactly as the server's
 * `entries-service.ts` does.
 *
 * Two deliberate limits, both of them "ask the server instead of guessing":
 *
 * - **Some patches are not knowable here.** Unpinning, or clearing an override,
 *   restores a number that lives in an `analyses` or `meals` row the client has
 *   never seen. Those return `null` and run without a preview rather than
 *   inventing a value and flickering.
 * - **Macros are left to the refetch.** Scaling them after a kcal override
 *   means scaling against the *one-portion* base (Stage 1's log), which is
 *   again a row the client does not hold. The macro line is the quietest thing
 *   on the screen and correcting it one round trip later is invisible; a wrong
 *   number for the same beat would not be.
 *
 * Every mutation ends in a `GET /api/days/:date`, so everything below is a
 * transient display state that the server's answer replaces.
 */

import {
  applyOverride,
  combineDay,
  roundRange,
  scale,
  sumMacros,
  type KcalRange,
  type Macros,
} from '@kcal/core';

import type { ApiDay, EntryUpdate, ManualEntryInput, ResolvedDayEntry } from './api/types.ts';

/** An entry's three numbers, as core wants them. */
export function entryRange(entry: ResolvedDayEntry): KcalRange {
  return { min: entry.kcal_min, likely: entry.kcal_likely, max: entry.kcal_max };
}

/**
 * An entry's macros, or null when it carried none.
 *
 * On the wire the three fields are flat and nullable, so "had a macros object
 * whose fields were all NULL" and "had no macros at all" arrive identically.
 * They are treated as the same thing — uncovered — which matches every row the
 * system actually produces: §4's schema makes an analysis carry all three, and
 * manual entries and `manual_kcal` meals carry none.
 */
export function entryMacros(entry: ResolvedDayEntry): Macros | null {
  if (entry.protein_g === null && entry.carbs_g === null && entry.fat_g === null) return null;
  return { proteinG: entry.protein_g, carbsG: entry.carbs_g, fatG: entry.fat_g };
}

/** Re-total a day whose entry list has been changed underneath it. */
export function recomputeDay(day: ApiDay): ApiDay {
  const totals = combineDay(day.entries.map(entryRange));
  const macros = sumMacros(
    day.entries.map((entry) => ({ likely: entry.kcal_likely, macros: entryMacros(entry) })),
  );

  return {
    ...day,
    totals: { total: totals.total, min: totals.min, max: totals.max },
    macros: {
      protein_g: macros.proteinG,
      carbs_g: macros.carbsG,
      fat_g: macros.fatG,
      covered_kcal: macros.coveredKcal,
      total_kcal: macros.totalKcal,
    },
  };
}

export function removeEntry(day: ApiDay, id: number): ApiDay {
  return recomputeDay({ ...day, entries: day.entries.filter((entry) => entry.id !== id) });
}

export function appendEntry(day: ApiDay, entry: ResolvedDayEntry): ApiDay {
  return recomputeDay({ ...day, entries: [...day.entries, entry] });
}

export function replaceEntry(day: ApiDay, entry: ResolvedDayEntry): ApiDay {
  return recomputeDay({
    ...day,
    entries: day.entries.map((current) => (current.id === entry.id ? entry : current)),
  });
}

/** The next free position at the end of a `(date, slot)` group. */
function endOfSlot(day: ApiDay, slot: ResolvedDayEntry['slot']): number {
  const inSlot = day.entries.filter((entry) => entry.slot === slot);
  return inSlot.length;
}

/**
 * The row to show for a manual entry that has been submitted but not yet
 * acknowledged.
 *
 * A single typed number is a **point estimate** — reading 350 off a wrapper
 * genuinely is certain (spec §1) — and that rule is `applyOverride(null, …)`,
 * the same call the server makes, rather than three copies of the same number
 * written out here.
 *
 * The id is negative so it cannot collide with a real one: React keys off it,
 * and the refetch that replaces this row must not be able to match it.
 */
export function draftManualEntry(day: ApiDay, input: ManualEntryInput): ResolvedDayEntry {
  const kcal = applyOverride(null, {
    likely: input.kcal_likely,
    ...(input.kcal_min === undefined ? {} : { min: input.kcal_min }),
    ...(input.kcal_max === undefined ? {} : { max: input.kcal_max }),
  });
  const slot = input.slot ?? null;
  const lowestId = day.entries.reduce((lowest, entry) => Math.min(lowest, entry.id), 0);

  return {
    id: lowestId - 1,
    log_date: input.log_date,
    slot,
    position: endOfSlot(day, slot),
    source_type: 'manual',
    analysis_id: null,
    meal_id: null,
    portion: 1,
    note: input.note ?? null,
    label: null,
    kcal_min: kcal.min,
    kcal_likely: kcal.likely,
    kcal_max: kcal.max,
    protein_g: null,
    carbs_g: null,
    fat_g: null,
    overridden: true,
    pinned: false,
  };
}

/**
 * The entry as it will look once the patch lands, or **null** when that cannot
 * be known without the server.
 *
 * The kcal half mirrors `applyKcalPatch` and `applyPinPatch` on the server,
 * including the rule that a portion in the same patch is part of what the new
 * number describes — "it was two portions and 900 kcal" replaces the
 * two-portion estimate, so the base is taken at the new portion.
 *
 * One difference is unavoidable and harmless: the server scales the *analysis*
 * by the new portion, while this scales the already-rounded resolved value by
 * the ratio of the portions. On a fractional portion those can land a kcal
 * apart for the one beat before the refetch corrects it.
 */
export function optimisticEntry(
  entry: ResolvedDayEntry,
  update: EntryUpdate,
): ResolvedDayEntry | null {
  // Both restore a number from a row the client has never seen.
  if (update.kcal_likely === null) return null;
  if (update.pinned === false) return null;

  const portion = update.portion ?? entry.portion;
  const current = entryRange(entry);

  // An override is already final — portion is never applied to one (spec §1).
  const base =
    portion === entry.portion || entry.overridden
      ? current
      : roundRange(scale(current, portion / entry.portion));

  const touchesKcal =
    update.kcal_likely !== undefined ||
    update.kcal_min != null ||
    update.kcal_max != null;

  const kcal = touchesKcal
    ? applyOverride(base, {
        likely: update.kcal_likely ?? base.likely,
        ...(update.kcal_min == null ? {} : { min: update.kcal_min }),
        ...(update.kcal_max == null ? {} : { max: update.kcal_max }),
      })
    : base;

  const overridden = entry.overridden || touchesKcal || update.pinned === true;

  return {
    ...entry,
    ...(update.log_date === undefined ? {} : { log_date: update.log_date }),
    ...(update.slot === undefined ? {} : { slot: update.slot }),
    ...(update.note === undefined ? {} : { note: update.note }),
    portion,
    kcal_min: kcal.min,
    kcal_likely: kcal.likely,
    kcal_max: kcal.max,
    overridden,
    pinned: overridden && entry.source_type !== 'manual',
  };
}

/**
 * The whole day after a patch, or null when the patch is one to wait for.
 *
 * A `log_date` that names another day takes the entry off this one — that is
 * what "move a 1am snack to yesterday" looks like from here.
 */
export function optimisticPatch(day: ApiDay, id: number, update: EntryUpdate): ApiDay | null {
  const entry = day.entries.find((candidate) => candidate.id === id);
  if (entry === undefined) return null;

  if (update.log_date !== undefined && update.log_date !== day.date) {
    return removeEntry(day, id);
  }

  const next = optimisticEntry(entry, update);
  if (next === null) return null;

  // A slot change lands at the end of the slot it moves into, which is what the
  // server's `reposition` does with no explicit position.
  const moved = update.slot !== undefined && update.slot !== entry.slot;
  const placed = moved ? { ...next, position: endOfSlot(day, next.slot) } : next;

  return replaceEntry(day, placed);
}

/**
 * Swap an entry with its neighbour inside its own slot.
 *
 * Returns the previewed day and the **index** to send as `position` — the
 * server renumbers a group densely to 0..n-1 and hands that index straight
 * back, so there is no gap arithmetic on either side (Stage 4's log). Null when
 * the entry is already at that end of its group, or alone in it.
 */
export function reorderInSlot(
  day: ApiDay,
  id: number,
  delta: number,
): { day: ApiDay; position: number } | null {
  const entry = day.entries.find((candidate) => candidate.id === id);
  if (entry === undefined) return null;

  const group = day.entries
    .filter((candidate) => candidate.slot === entry.slot)
    .sort((a, b) => a.position - b.position || a.id - b.id);

  const from = group.findIndex((candidate) => candidate.id === id);
  const to = from + delta;
  if (to < 0 || to >= group.length) return null;

  const ordered = [...group];
  ordered.splice(to, 0, ...ordered.splice(from, 1));

  const positions = new Map(ordered.map((candidate, index) => [candidate.id, index]));
  const entries = day.entries.map((candidate) => {
    const position = positions.get(candidate.id);
    return position === undefined ? candidate : { ...candidate, position };
  });

  return { day: recomputeDay({ ...day, entries }), position: to };
}
