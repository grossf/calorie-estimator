/**
 * Grouping and ordering for the day list. No kcal touched.
 *
 * `position` orders within `(user_id, log_date, slot)` and entries with no slot
 * render last as their own group (plan → Decisions). The server hands them back
 * ordered already; sorting here keeps the screen right regardless of what a
 * later optimistic update (Stage 10) does to the array in the meantime.
 */

import { SLOT_ORDER } from './strings.ts';
import type { ResolvedDayEntry, Slot } from './api/types.ts';

export interface EntryGroup {
  /** Null is the unslotted group, and it is always last. */
  slot: Slot | null;
  entries: ResolvedDayEntry[];
}

function byPositionThenId(a: ResolvedDayEntry, b: ResolvedDayEntry): number {
  return a.position - b.position || a.id - b.id;
}

/** The day's entries as the slots they belong to. Empty slots are omitted. */
export function groupBySlot(entries: readonly ResolvedDayEntry[]): EntryGroup[] {
  const groups: EntryGroup[] = [];

  for (const slot of [...SLOT_ORDER, null]) {
    const inSlot = entries.filter((entry) => entry.slot === slot);
    if (inSlot.length === 0) continue;
    groups.push({ slot, entries: [...inSlot].sort(byPositionThenId) });
  }

  return groups;
}

/**
 * What to call an entry.
 *
 * A manual entry has no `label` — it never went through an analysis and has no
 * meal behind it — so the note is the only name it has (Stage 4's log). Null
 * when there is nothing at all, which the caller renders as a placeholder
 * rather than as an empty row.
 */
export function entryTitle(entry: ResolvedDayEntry): string | null {
  const label = entry.label?.trim();
  if (label !== undefined && label !== '') return label;

  const note = entry.note?.trim();
  return note === undefined || note === '' ? null : note;
}
