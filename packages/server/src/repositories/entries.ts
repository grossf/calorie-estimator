/**
 * Entries — the only thing a day sums over.
 *
 * Ordering is `position` within `(user_id, log_date, slot)`, with NULL-slot
 * entries rendered last as one unsorted group; the CASE below is that rule.
 * `log_date` is a stored string and is never derived from a clock.
 */

import type { Database } from 'better-sqlite3';

import { buildPatch, nowIso, type LogDate, type Slot, type SourceType } from './types.ts';

export interface EntryRow {
  id: number;
  user_id: number;
  log_date: LogDate;
  slot: Slot | null;
  position: number;
  source_type: SourceType;
  analysis_id: number | null;
  meal_id: number | null;
  portion: number;
  kcal_min: number | null;
  kcal_likely: number | null;
  kcal_max: number | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface NewEntry {
  user_id: number;
  log_date: LogDate;
  slot?: Slot | null;
  position?: number;
  source_type: SourceType;
  analysis_id?: number | null;
  meal_id?: number | null;
  portion?: number;
  kcal_min?: number | null;
  kcal_likely?: number | null;
  kcal_max?: number | null;
  note?: string | null;
}

export interface EntryPatch {
  log_date?: LogDate;
  slot?: Slot | null;
  position?: number;
  portion?: number;
  kcal_min?: number | null;
  kcal_likely?: number | null;
  kcal_max?: number | null;
  note?: string | null;
}

/** breakfast, lunch, dinner, snack, then the slotless group. */
const SLOT_ORDER = `CASE slot
    WHEN 'breakfast' THEN 0
    WHEN 'lunch'     THEN 1
    WHEN 'dinner'    THEN 2
    WHEN 'snack'     THEN 3
    ELSE 4
  END`;

export function createEntry(db: Database, entry: NewEntry): EntryRow {
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO entries (user_id, log_date, slot, position, source_type,
                            analysis_id, meal_id, portion,
                            kcal_min, kcal_likely, kcal_max, note, created_at, updated_at)
       VALUES (@user_id, @log_date, @slot, @position, @source_type,
               @analysis_id, @meal_id, @portion,
               @kcal_min, @kcal_likely, @kcal_max, @note, @created_at, @updated_at)`,
    )
    .run({
      user_id: entry.user_id,
      log_date: entry.log_date,
      slot: entry.slot ?? null,
      position: entry.position ?? 0,
      source_type: entry.source_type,
      analysis_id: entry.analysis_id ?? null,
      meal_id: entry.meal_id ?? null,
      portion: entry.portion ?? 1,
      kcal_min: entry.kcal_min ?? null,
      kcal_likely: entry.kcal_likely ?? null,
      kcal_max: entry.kcal_max ?? null,
      note: entry.note ?? null,
      created_at: now,
      updated_at: now,
    });

  return getEntry(db, Number(info.lastInsertRowid))!;
}

export function getEntry(db: Database, id: number): EntryRow | undefined {
  return db.prepare('SELECT * FROM entries WHERE id = ?').get(id) as EntryRow | undefined;
}

export function listEntriesByDay(db: Database, userId: number, date: LogDate): EntryRow[] {
  return db
    .prepare(
      `SELECT * FROM entries
       WHERE user_id = ? AND log_date = ?
       ORDER BY ${SLOT_ORDER}, position, id`,
    )
    .all(userId, date) as EntryRow[];
}

/**
 * Every entry for a user, optionally bounded by `log_date`. Both bounds are
 * inclusive and either may be left open — the export takes a whole history when
 * no range is given, and `log_date` is a stored string, so the comparison is
 * lexicographic and needs no date parsing.
 */
export function listEntries(
  db: Database,
  userId: number,
  bounds: { from?: LogDate | null; to?: LogDate | null } = {},
): EntryRow[] {
  const conditions = ['user_id = @user_id'];
  if (bounds.from != null) conditions.push('log_date >= @from');
  if (bounds.to != null) conditions.push('log_date <= @to');

  return db
    .prepare(
      `SELECT * FROM entries
       WHERE ${conditions.join(' AND ')}
       ORDER BY log_date, ${SLOT_ORDER}, position, id`,
    )
    .all({ user_id: userId, from: bounds.from ?? null, to: bounds.to ?? null }) as EntryRow[];
}

export function listEntriesByRange(
  db: Database,
  userId: number,
  from: LogDate,
  to: LogDate,
): EntryRow[] {
  return listEntries(db, userId, { from, to });
}

export function updateEntry(db: Database, id: number, patch: EntryPatch): EntryRow | undefined {
  const built = buildPatch({ ...patch, updated_at: nowIso() } as Record<string, unknown>, [
    'log_date',
    'slot',
    'position',
    'portion',
    'kcal_min',
    'kcal_likely',
    'kcal_max',
    'note',
    'updated_at',
  ]);
  if (built == null) return getEntry(db, id);

  db.prepare(`UPDATE entries SET ${built.clause} WHERE id = @id`).run({ ...built.params, id });
  return getEntry(db, id);
}

export function deleteEntry(db: Database, id: number): boolean {
  return db.prepare('DELETE FROM entries WHERE id = ?').run(id).changes > 0;
}

/** Highest `position` in a slot, so an append lands after everything else. */
export function nextPosition(
  db: Database,
  userId: number,
  date: LogDate,
  slot: Slot | null,
): number {
  const row = db
    .prepare(
      `SELECT MAX(position) AS max_position FROM entries
       WHERE user_id = ? AND log_date = ? AND slot IS ?`,
    )
    .get(userId, date, slot) as { max_position: number | null };
  return (row.max_position ?? -1) + 1;
}
