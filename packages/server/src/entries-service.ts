/**
 * Everything an entry mutation has to get right beyond writing a row: the
 * partial-override rule, the correction rule, and the ordering rule.
 *
 * It sits between the routes and the repositories because none of it is
 * HTTP-shaped — the routes own schemas and status codes, this owns the
 * invariants. All three are `db.transaction`s: a move that renumbers two slots
 * must not be observable half-done.
 *
 * No kcal arithmetic happens here. `applyOverride` and `resolveEntry` are
 * `@kcal/core`'s (CLAUDE.md: no inline kcal math anywhere else); what this file
 * decides is *which* numbers to hand them.
 */

import { applyOverride, resolveEntry, type KcalRange } from '@kcal/core';
import type { Database } from 'better-sqlite3';

import { createCorrection } from './repositories/corrections.ts';
import {
  createEntry,
  deleteEntry,
  getEntry,
  listEntriesByDay,
  nextPosition,
  updateEntry,
  type EntryPatch,
  type EntryRow,
} from './repositories/entries.ts';
import { getAnalysis, type AnalysisRow } from './repositories/analyses.ts';
import { getMeal } from './repositories/meals.ts';
import type { LogDate, Slot } from './repositories/types.ts';
import { loadResolutionContext, toEntryInput } from './resolve-day.ts';

interface EntryInputBase {
  log_date: LogDate;
  slot?: Slot | null;
  note?: string | null;
}

/** A typed number. `portion` is absent on purpose — see `createEntries`. */
export interface ManualEntryInput extends EntryInputBase {
  source_type: 'manual';
  kcal_min?: number;
  kcal_likely: number;
  kcal_max?: number;
}

/** A reference to a meal, which is what makes a later meal edit reach it. */
export interface MealEntryInput extends EntryInputBase {
  source_type: 'meal';
  meal_id: number;
  portion?: number;
}

/**
 * A confirmed proposal from `POST /api/analyze`.
 *
 * Unlike a meal entry this one *may* carry kcal, because the review modal is
 * where a number gets fixed before it enters history, and that edit is the same
 * calibration signal as a later PATCH (plan → Decisions).
 */
export interface AnalyzedEntryInput extends EntryInputBase {
  source_type: 'analyzed';
  analysis_id: number;
  portion?: number;
  kcal_min?: number;
  kcal_likely?: number;
  kcal_max?: number;
}

/** What `POST /api/entries` accepts: all three entry types, as of Stage 6. */
export type NewEntryInput = ManualEntryInput | MealEntryInput | AnalyzedEntryInput;

export interface EntryUpdate {
  log_date?: LogDate;
  slot?: Slot | null;
  position?: number;
  portion?: number;
  kcal_min?: number | null;
  kcal_likely?: number | null;
  kcal_max?: number | null;
  /** Copy the resolved values into the override columns, or release them. */
  pinned?: boolean;
  note?: string | null;
}

/** Thrown for a patch the schema cannot express, e.g. unpinning a manual entry. */
export class EntryRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EntryRuleError';
  }
}

// ---------------------------------------------------------------------------
// ordering
// ---------------------------------------------------------------------------

/**
 * Renumber one `(user_id, log_date, slot)` group to 0..n-1, optionally moving
 * one entry to a given index first.
 *
 * Positions are dense and rewritten on every move rather than left sparse. It
 * costs a handful of writes on a day that has at most a dozen entries, and it
 * means the frontend's drag handler can send an index and get exactly that
 * index back instead of having to invent gap arithmetic.
 */
function renumberGroup(
  db: Database,
  userId: number,
  date: LogDate,
  slot: Slot | null,
  place?: { id: number; index: number },
): void {
  const siblings = listEntriesByDay(db, userId, date).filter((row) => row.slot === slot);

  let ordered = siblings.map((row) => row.id);
  if (place !== undefined) {
    ordered = ordered.filter((id) => id !== place.id);
    const index = Math.max(0, Math.min(place.index, ordered.length));
    ordered.splice(index, 0, place.id);
  }

  ordered.forEach((id, index) => {
    const current = siblings.find((row) => row.id === id);
    // Skip the no-ops: a renumber that changes nothing should not bump
    // `updated_at` on every sibling of the entry you actually moved.
    if (current !== undefined && current.position === index) return;
    updateEntry(db, id, { position: index });
  });
}

// ---------------------------------------------------------------------------
// resolution helpers
// ---------------------------------------------------------------------------

/** The analysis a row's estimate ultimately came from, if any. */
function backingAnalysis(db: Database, row: EntryRow): AnalysisRow | null {
  const loaded = loadResolutionContext(db, [row]);

  if (row.source_type === 'analyzed' && row.analysis_id != null) {
    return loaded.analyses.get(row.analysis_id) ?? null;
  }

  if (row.source_type === 'meal' && row.meal_id != null) {
    const meal = loaded.meals.get(row.meal_id);
    // `manual_kcal` wins over the base analysis and is a number the user typed,
    // so there is nothing to calibrate against.
    if (meal == null || meal.manual_kcal != null || meal.base_analysis_id == null) return null;
    return loaded.analyses.get(meal.base_analysis_id) ?? null;
  }

  return null;
}

/** What the row resolves to right now, override included. */
function currentRange(db: Database, row: EntryRow): KcalRange {
  const resolved = resolveEntry(toEntryInput(row), loadResolutionContext(db, [row]).context);
  return { min: resolved.min, likely: resolved.likely, max: resolved.max };
}

/**
 * What the row would resolve to with its override columns cleared — i.e. what
 * the estimate actually says. This is the number a correction records, which is
 * why it must ignore the existing override: correct the same entry twice and
 * the second row still has to measure Claude, not your own first correction.
 */
function naturalRange(db: Database, row: EntryRow): KcalRange | null {
  if (row.source_type === 'manual') return null;

  const resolved = resolveEntry(
    { ...toEntryInput(row), kcalMin: null, kcalLikely: null, kcalMax: null },
    loadResolutionContext(db, [row]).context,
  );
  return { min: resolved.min, likely: resolved.likely, max: resolved.max };
}

// ---------------------------------------------------------------------------
// operations
// ---------------------------------------------------------------------------

/**
 * The meal a `source_type: 'meal'` entry may reference.
 *
 * Archived meals are refused for *new* entries while existing ones keep
 * resolving through them: archiving is what DELETE does, so logging a fresh
 * entry against an archived meal would make the delete look like it had not
 * happened. As with meals themselves, "not yours" and "does not exist" give the
 * same message.
 */
function assertLoggableMeal(db: Database, userId: number, mealId: number): void {
  const meal = getMeal(db, mealId);
  if (meal === undefined || meal.user_id !== userId) {
    throw new EntryRuleError(`No meal ${mealId}.`);
  }
  if (meal.archived === 1) {
    throw new EntryRuleError(`Meal ${mealId} is archived. Restore it before logging it again.`);
  }
}

/**
 * The analysis a `source_type: 'analyzed'` entry may reference.
 *
 * Nothing in SQL says an analysis has to belong to the entry's owner —
 * `analyses.user_id` and `entries.user_id` are independent foreign keys — so an
 * unchecked confirm would let one user pull another's numbers, and their food,
 * into their own day view. Missing and not-yours give the same message: a
 * confirm is not a way to enumerate someone else's analysis ids.
 */
function assertOwnedAnalysis(db: Database, userId: number, analysisId: number): AnalysisRow {
  const analysis = getAnalysis(db, analysisId);
  if (analysis === undefined || analysis.user_id !== userId) {
    throw new EntryRuleError(`No analysis ${analysisId}.`);
  }
  return analysis;
}

/**
 * The kcal a review card may have been edited to before confirm.
 *
 * Three rules, in order:
 *
 * - **An unedited number is not an edit.** A client that echoes the proposal
 *   back unchanged must not pin the entry against a future re-analysis, and
 *   must not drop a zero-delta row into the calibration data. So the override
 *   is written only when the resulting triple actually differs.
 * - **Only a corrected centre is a correction.** Widening a range you already
 *   accepted says nothing about whether the estimate ran high or low — the same
 *   rule PATCH follows.
 * - **The correction records the portioned estimate.** "Two of them, and 1,500
 *   kcal" is a claim about what two of them cost; recording the one-portion
 *   figure would make the delta a function of the portion, which is noise in a
 *   signal that exists to measure the prompt.
 */
function applyConfirmEdit(
  db: Database,
  userId: number,
  row: EntryRow,
  analysis: AnalysisRow,
  input: AnalyzedEntryInput,
): EntryRow {
  if (
    input.kcal_likely === undefined &&
    input.kcal_min === undefined &&
    input.kcal_max === undefined
  ) {
    return row;
  }

  const base = currentRange(db, row);
  const kcal = applyOverride(base, {
    likely: input.kcal_likely ?? base.likely,
    ...(input.kcal_min === undefined ? {} : { min: input.kcal_min }),
    ...(input.kcal_max === undefined ? {} : { max: input.kcal_max }),
  });

  if (kcal.min === base.min && kcal.likely === base.likely && kcal.max === base.max) return row;

  updateEntry(db, row.id, {
    kcal_min: kcal.min,
    kcal_likely: kcal.likely,
    kcal_max: kcal.max,
  });

  if (input.kcal_likely !== undefined && input.kcal_likely !== base.likely) {
    createCorrection(db, {
      entry_id: row.id,
      user_id: userId,
      original_min: base.min,
      original_likely: base.likely,
      original_max: base.max,
      corrected_likely: input.kcal_likely,
      prompt_version: analysis.prompt_version,
    });
  }

  return getEntry(db, row.id)!;
}

/**
 * Create entries, appended to the end of their slot.
 *
 * A manual entry's single typed number is a point estimate (spec §1, "Partial
 * overrides"): reading 350 off a wrapper genuinely is certain, so
 * `min = likely = max` rather than an invented band, and there is no `portion`
 * to apply to a number that is already final.
 *
 * A meal entry stores no kcal at all. That is the whole propagation mechanism —
 * it resolves through the meal on every read, so an edit to the meal reaches it
 * retroactively, while its `portion` stays here and never propagates anywhere.
 */
export function createEntries(
  db: Database,
  userId: number,
  inputs: readonly NewEntryInput[],
): EntryRow[] {
  return db.transaction(() => {
    return inputs.map((input) => {
      const slot = input.slot ?? null;
      const common = {
        user_id: userId,
        log_date: input.log_date,
        slot,
        position: nextPosition(db, userId, input.log_date, slot),
        note: input.note ?? null,
      };

      if (input.source_type === 'meal') {
        assertLoggableMeal(db, userId, input.meal_id);
        return createEntry(db, {
          ...common,
          source_type: 'meal',
          meal_id: input.meal_id,
          portion: input.portion ?? 1,
        });
      }

      if (input.source_type === 'analyzed') {
        const analysis = assertOwnedAnalysis(db, userId, input.analysis_id);
        const row = createEntry(db, {
          ...common,
          source_type: 'analyzed',
          analysis_id: input.analysis_id,
          portion: input.portion ?? 1,
        });
        return applyConfirmEdit(db, userId, row, analysis, input);
      }

      const kcal = applyOverride(null, {
        likely: input.kcal_likely,
        ...(input.kcal_min === undefined ? {} : { min: input.kcal_min }),
        ...(input.kcal_max === undefined ? {} : { max: input.kcal_max }),
      });

      return createEntry(db, {
        ...common,
        source_type: 'manual',
        kcal_min: kcal.min,
        kcal_likely: kcal.likely,
        kcal_max: kcal.max,
      });
    });
  })();
}

/**
 * Apply a patch, returning the updated row or `null` when the entry does not
 * exist or is not this user's. Cross-user is deliberately indistinguishable
 * from missing — the route turns both into a 404, so probing for another user's
 * entry ids tells you nothing.
 */
export function patchEntry(
  db: Database,
  userId: number,
  entryId: number,
  update: EntryUpdate,
): EntryRow | null {
  const row = getEntry(db, entryId);
  if (row === undefined || row.user_id !== userId) return null;

  return db.transaction(() => {
    const patch: EntryPatch = {};

    if (update.log_date !== undefined) patch.log_date = update.log_date;
    if (update.slot !== undefined) patch.slot = update.slot;
    if (update.portion !== undefined) patch.portion = update.portion;
    if (update.note !== undefined) patch.note = update.note;

    if (update.pinned === undefined) {
      applyKcalPatch(db, userId, row, update, patch);
    } else {
      applyPinPatch(db, row, update, patch);
    }
    updateEntry(db, entryId, patch);

    reposition(db, userId, row, update);

    return getEntry(db, entryId)!;
  })();
}

/**
 * Pinning: freeze what the entry resolves to right now into its own columns, so
 * a later meal edit cannot move it. Unpinning clears them and lets the meal (or
 * the analysis) take over again.
 *
 * Deliberately **not** a correction. A correction says "your estimate was
 * wrong"; a pin says "this one time it was different, leave my history alone",
 * and folding the two together would put a delta of zero into the calibration
 * data on every pin.
 *
 * Pinning the already-pinned is a no-op rather than an error, because the
 * current resolution of a pinned entry *is* its override.
 */
function applyPinPatch(
  db: Database,
  row: EntryRow,
  update: EntryUpdate,
  patch: EntryPatch,
): void {
  if (
    update.kcal_likely !== undefined ||
    update.kcal_min !== undefined ||
    update.kcal_max !== undefined
  ) {
    throw new EntryRuleError(
      'Send either `pinned` or a kcal value, not both — a kcal override already pins the entry.',
    );
  }

  if (row.source_type === 'manual') {
    throw new EntryRuleError(
      'A manual entry cannot be pinned or unpinned — its numbers are already its own.',
    );
  }

  if (!update.pinned) {
    patch.kcal_min = null;
    patch.kcal_likely = null;
    patch.kcal_max = null;
    return;
  }

  const current = currentRange(db, { ...row, portion: update.portion ?? row.portion });
  patch.kcal_min = current.min;
  patch.kcal_likely = current.likely;
  patch.kcal_max = current.max;
}

/**
 * The override half of a patch, plus the correction it may owe.
 *
 * Three cases: an explicit null clears the override entirely; a `kcal_likely`
 * re-centres the range and preserves its relative width; bounds on their own
 * overlay the current likely. Nothing here decides *how* to scale — that is
 * `applyOverride` in core.
 */
function applyKcalPatch(
  db: Database,
  userId: number,
  row: EntryRow,
  update: EntryUpdate,
  patch: EntryPatch,
): void {
  const touchesKcal =
    update.kcal_likely !== undefined ||
    update.kcal_min !== undefined ||
    update.kcal_max !== undefined;
  if (!touchesKcal) return;

  if (update.kcal_likely === null) {
    if (row.source_type === 'manual') {
      throw new EntryRuleError(
        'A manual entry cannot have its kcal cleared — it has nothing to fall back to. Delete it instead.',
      );
    }
    patch.kcal_min = null;
    patch.kcal_likely = null;
    patch.kcal_max = null;
    return;
  }

  // A portion in the same patch is part of what the new number describes: "it
  // was two portions and 900 kcal" replaces the two-portion estimate, so the
  // baselines below are computed against the portion the entry is about to have.
  const effective: EntryRow = { ...row, portion: update.portion ?? row.portion };

  const base = currentRange(db, effective);
  const kcal = applyOverride(base, {
    likely: update.kcal_likely ?? base.likely,
    ...(update.kcal_min == null ? {} : { min: update.kcal_min }),
    ...(update.kcal_max == null ? {} : { max: update.kcal_max }),
  });

  patch.kcal_min = kcal.min;
  patch.kcal_likely = kcal.likely;
  patch.kcal_max = kcal.max;

  if (update.kcal_likely == null) return;

  // Only a corrected *centre* is a calibration signal. Widening a range you
  // already accepted says nothing about whether the estimate ran high or low.
  const analysis = backingAnalysis(db, effective);
  const natural = analysis === null ? null : naturalRange(db, effective);
  if (analysis === null || natural === null) return;

  createCorrection(db, {
    entry_id: row.id,
    user_id: userId,
    original_min: natural.min,
    original_likely: natural.likely,
    original_max: natural.max,
    corrected_likely: update.kcal_likely,
    prompt_version: analysis.prompt_version,
  });
}

/**
 * Ordering, after the row itself has moved. An explicit `position` is an index
 * within the destination group; a move to a different day or slot with no
 * position lands at the end. Either way the group the entry left is renumbered
 * so it does not keep a hole.
 */
function reposition(db: Database, userId: number, before: EntryRow, update: EntryUpdate): void {
  const date = update.log_date ?? before.log_date;
  const slot = update.slot === undefined ? before.slot : update.slot;
  const moved = date !== before.log_date || slot !== before.slot;

  if (update.position === undefined && !moved) return;

  const index = update.position ?? Number.MAX_SAFE_INTEGER;
  renumberGroup(db, userId, date, slot, { id: before.id, index });

  if (moved) renumberGroup(db, userId, before.log_date, before.slot);
}

export function deleteEntryForUser(db: Database, userId: number, entryId: number): boolean {
  const row = getEntry(db, entryId);
  if (row === undefined || row.user_id !== userId) return false;

  return db.transaction(() => {
    deleteEntry(db, entryId);
    renumberGroup(db, userId, row.log_date, row.slot);
    return true;
  })();
}

/**
 * "Repeat yesterday". Appends, never replaces (plan → Decisions), and copies
 * overrides verbatim: a pinned entry stays pinned in its new day, and a meal
 * reference stays a reference so it still tracks the meal.
 */
export function copyDay(
  db: Database,
  userId: number,
  target: LogDate,
  source: LogDate,
): EntryRow[] {
  const rows = listEntriesByDay(db, userId, source);

  return db.transaction(() => {
    return rows.map((row) =>
      createEntry(db, {
        user_id: userId,
        log_date: target,
        slot: row.slot,
        position: nextPosition(db, userId, target, row.slot),
        source_type: row.source_type,
        analysis_id: row.analysis_id,
        meal_id: row.meal_id,
        portion: row.portion,
        kcal_min: row.kcal_min,
        kcal_likely: row.kcal_likely,
        kcal_max: row.kcal_max,
        note: row.note,
      }),
    );
  })();
}
