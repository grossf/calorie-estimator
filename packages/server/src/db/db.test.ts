/**
 * Connection + migration runner. The two things every later stage silently
 * depends on: the PRAGMAs are applied on *every* connection, and the schema
 * version is advanced exactly once per migration file.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openDatabase } from './connect.ts';
import { MIGRATIONS_DIR, migrate, schemaVersion } from './migrate.ts';
import { createTempDb, type TempDb } from '../testing/temp-db.ts';

let temp: TempDb | null = null;

afterEach(() => {
  temp?.cleanup();
  temp = null;
});

const pragma = (db: ReturnType<typeof openDatabase>, name: string): unknown =>
  db.pragma(name, { simple: true });

describe('openDatabase', () => {
  it('applies WAL and foreign_keys on every connection, not just the first', () => {
    temp = createTempDb();

    // better-sqlite3 does not do this for you, and foreign_keys is per-connection.
    expect(pragma(temp.db, 'journal_mode')).toBe('wal');
    expect(pragma(temp.db, 'foreign_keys')).toBe(1);

    const second = temp.reopen();
    expect(pragma(second, 'journal_mode')).toBe('wal');
    expect(pragma(second, 'foreign_keys')).toBe(1);
  });

  it('enforces foreign keys rather than merely reporting them on', () => {
    temp = createTempDb();
    expect(() =>
      temp!.db
        .prepare(
          `INSERT INTO entries (user_id, log_date, source_type, kcal_min, kcal_likely, kcal_max,
                                created_at, updated_at)
           VALUES (999, '2026-08-20', 'manual', 100, 100, 100, 'now', 'now')`,
        )
        .run(),
    ).toThrow(/FOREIGN KEY/i);
  });
});

describe('migrate', () => {
  it('takes a fresh database to the highest numbered migration', () => {
    temp = createTempDb({ migrate: false });
    expect(schemaVersion(temp.db)).toBe(0);

    const result = migrate(temp.db);

    expect(result.from).toBe(0);
    expect(result.to).toBe(1);
    expect(result.applied).toEqual(['001_init.sql']);
    expect(schemaVersion(temp.db)).toBe(1);
  });

  it('creates every table the spec names', () => {
    temp = createTempDb();
    const names = temp.db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
      .all()
      .map((row) => (row as { name: string }).name)
      .filter((name) => !name.startsWith('sqlite_'));

    expect(names).toEqual([
      'analyses',
      'analysis_runs',
      'corrections',
      'entries',
      'meals',
      'users',
    ]);
  });

  it('is a no-op on an already-migrated database', () => {
    temp = createTempDb();
    const result = migrate(temp.db);
    expect(result.applied).toEqual([]);
    expect(result.from).toBe(1);
    expect(result.to).toBe(1);
  });

  it('rolls back a failing migration and leaves user_version untouched', () => {
    temp = createTempDb({ migrate: false });
    const dir = mkdtempSync(join(tmpdir(), 'kcal-migrations-'));
    try {
      writeFileSync(join(dir, '001_ok.sql'), 'CREATE TABLE ok (id INTEGER PRIMARY KEY);');
      writeFileSync(join(dir, '002_broken.sql'), 'CREATE TABLE nope (id INTEGER); SELECT bad_fn();');

      expect(() => migrate(temp!.db, dir)).toThrow();

      // 001 committed, 002 rolled back whole — not half a schema.
      expect(schemaVersion(temp.db)).toBe(1);
      const tables = temp.db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
        .all()
        .map((row) => (row as { name: string }).name);
      expect(tables).toContain('ok');
      expect(tables).not.toContain('nope');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ships its migrations inside the package', () => {
    expect(MIGRATIONS_DIR).toMatch(/migrations$/);
  });
});
