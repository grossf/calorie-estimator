/**
 * Grouping and ordering only. `position` orders within
 * `(user_id, log_date, slot)` and NULL-slot entries render last as an unsorted
 * group (plan → Decisions).
 */

import { describe, expect, it } from 'vitest';

import { entryTitle, groupBySlot } from './entries.ts';
import { makeEntry } from './testing/fixtures.ts';

describe('groupBySlot', () => {
  it('orders the slots the way a day runs', () => {
    const groups = groupBySlot([
      makeEntry({ slot: 'snack' }),
      makeEntry({ slot: 'dinner' }),
      makeEntry({ slot: 'breakfast' }),
      makeEntry({ slot: 'lunch' }),
    ]);

    expect(groups.map((group) => group.slot)).toEqual(['breakfast', 'lunch', 'dinner', 'snack']);
  });

  it('puts the unslotted entries last', () => {
    const groups = groupBySlot([
      makeEntry({ slot: null }),
      makeEntry({ slot: 'breakfast' }),
      makeEntry({ slot: null }),
    ]);

    expect(groups.map((group) => group.slot)).toEqual(['breakfast', null]);
    expect(groups[1]?.entries).toHaveLength(2);
  });

  it('omits slots with nothing in them', () => {
    const groups = groupBySlot([makeEntry({ slot: 'dinner' })]);
    expect(groups).toHaveLength(1);
  });

  it('is empty for a day with no entries', () => {
    expect(groupBySlot([])).toEqual([]);
  });

  it('orders within a slot by position', () => {
    const groups = groupBySlot([
      makeEntry({ id: 10, slot: 'lunch', position: 2 }),
      makeEntry({ id: 11, slot: 'lunch', position: 0 }),
      makeEntry({ id: 12, slot: 'lunch', position: 1 }),
    ]);

    expect(groups[0]?.entries.map((entry) => entry.id)).toEqual([11, 12, 10]);
  });

  it('falls back to id when two entries claim the same position', () => {
    const groups = groupBySlot([
      makeEntry({ id: 20, slot: 'lunch', position: 0 }),
      makeEntry({ id: 19, slot: 'lunch', position: 0 }),
    ]);

    expect(groups[0]?.entries.map((entry) => entry.id)).toEqual([19, 20]);
  });

  it('does not mutate the array it was handed', () => {
    const entries = [makeEntry({ slot: 'lunch', position: 1 }), makeEntry({ slot: 'lunch', position: 0 })];
    const before = entries.map((entry) => entry.id);

    groupBySlot(entries);

    expect(entries.map((entry) => entry.id)).toEqual(before);
  });
});

describe('entryTitle', () => {
  it('is the label when there is one', () => {
    expect(entryTitle(makeEntry({ label: 'Leberkässemmel', note: 'vom Metzger' }))).toBe(
      'Leberkässemmel',
    );
  });

  it('falls back to the note, because a manual entry has no label', () => {
    // Stage 4's log: `label` is always null for a manual entry, and a nameless
    // row is what Stage 9 renders if it does not fall back.
    expect(entryTitle(makeEntry({ source_type: 'manual', label: null, note: 'Riegel' }))).toBe(
      'Riegel',
    );
  });

  it('is null when there is nothing to show', () => {
    expect(entryTitle(makeEntry({ label: null, note: null }))).toBe(null);
    expect(entryTitle(makeEntry({ label: null, note: '   ' }))).toBe(null);
  });
});
