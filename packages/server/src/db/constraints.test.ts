/**
 * The CHECK constraints exist so that `UnresolvableEntryError` is unreachable
 * for anything this database produced. Each test below is one shape that would
 * have reached core's fall-through, or one that would have reached `pert()` as
 * a hole.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTempDb, type TempDb } from '../testing/temp-db.ts';
import { makeAnalysis, makeUser } from '../testing/fixtures.ts';

let temp: TempDb;
let userId: number;

beforeEach(() => {
  temp = createTempDb();
  userId = makeUser(temp.db).id;
});

afterEach(() => temp.cleanup());

/** Raw insert, bypassing the repositories — the point is the database's own guard. */
function insertEntry(columns: Record<string, unknown>): void {
  const base: Record<string, unknown> = {
    user_id: userId,
    log_date: '2026-08-20',
    slot: null,
    position: 0,
    source_type: 'manual',
    analysis_id: null,
    meal_id: null,
    portion: 1,
    kcal_min: 100,
    kcal_likely: 100,
    kcal_max: 100,
    note: null,
    created_at: 'now',
    updated_at: 'now',
    ...columns,
  };
  const names = Object.keys(base);
  temp.db
    .prepare(
      `INSERT INTO entries (${names.join(', ')}) VALUES (${names.map((n) => `@${n}`).join(', ')})`,
    )
    .run(base);
}

describe('entries CHECK constraints', () => {
  const rejected: Array<[name: string, columns: Record<string, unknown>]> = [
    [
      "'manual' without kcal_likely",
      { source_type: 'manual', kcal_min: null, kcal_likely: null, kcal_max: null },
    ],
    [
      "'analyzed' without analysis_id",
      { source_type: 'analyzed', analysis_id: null, kcal_min: null, kcal_likely: null, kcal_max: null },
    ],
    [
      "'meal' without meal_id",
      { source_type: 'meal', meal_id: null, kcal_min: null, kcal_likely: null, kcal_max: null },
    ],
    ['an unknown source_type', { source_type: 'imported' }],
    ['a likely with no bounds beside it', { kcal_min: null, kcal_max: null }],
    ['a half-filled override', { kcal_min: 90, kcal_max: null }],
    ['an out-of-order override', { kcal_min: 200, kcal_likely: 100, kcal_max: 300 }],
    ['a zero portion', { portion: 0 }],
    ['a negative portion', { portion: -1 }],
    ['an unknown slot', { slot: 'brunch' }],
    ['a malformed log_date', { log_date: '20-08-2026' }],
  ];

  for (const [name, columns] of rejected) {
    it(`rejects ${name}`, () => {
      expect(() => insertEntry(columns)).toThrow(/CHECK constraint failed/i);
    });
  }

  it('accepts a well-formed manual entry', () => {
    expect(() => insertEntry({})).not.toThrow();
  });

  it('accepts a NULL slot and a NULL override', () => {
    const analysis = makeAnalysis(temp.db, userId, [400, 550, 700]);
    expect(() =>
      insertEntry({
        source_type: 'analyzed',
        analysis_id: analysis.id,
        slot: null,
        kcal_min: null,
        kcal_likely: null,
        kcal_max: null,
      }),
    ).not.toThrow();
  });
});

describe('meals CHECK constraints', () => {
  it('rejects a meal that is neither analyzed nor manual', () => {
    expect(() =>
      temp.db
        .prepare(
          `INSERT INTO meals (user_id, name, description, created_at, updated_at)
           VALUES (?, 'Nothing', 'nothing at all', 'now', 'now')`,
        )
        .run(userId),
    ).toThrow(/CHECK constraint failed/i);
  });
});

describe('analyses CHECK constraints', () => {
  it('rejects an out-of-order kcal triple', () => {
    expect(() => makeAnalysis(temp.db, userId, [900, 550, 700])).toThrow(
      /CHECK constraint failed/i,
    );
  });

  it('rejects an unknown confidence', () => {
    expect(() =>
      makeAnalysis(temp.db, userId, [400, 550, 700], { confidence: 'certain' as 'high' }),
    ).toThrow(/CHECK constraint failed/i);
  });
});

describe('corrections', () => {
  it('survives the deletion of the entry it describes', () => {
    insertEntry({});
    const entryId = temp.db.prepare('SELECT id FROM entries').get() as { id: number };

    temp.db
      .prepare(
        `INSERT INTO corrections (entry_id, user_id, original_min, original_likely, original_max,
                                  corrected_likely, prompt_version, created_at)
         VALUES (?, ?, 400, 550, 700, 600, 'v1.0', 'now')`,
      )
      .run(entryId.id, userId);

    temp.db.prepare('DELETE FROM entries WHERE id = ?').run(entryId.id);

    const row = temp.db.prepare('SELECT * FROM corrections').get() as {
      entry_id: number | null;
      corrected_likely: number;
      original_likely: number;
    };
    // ON DELETE SET NULL, not CASCADE — this table is the calibration signal.
    expect(row.entry_id).toBeNull();
    expect(row.original_likely).toBe(550);
    expect(row.corrected_likely).toBe(600);
  });
});
