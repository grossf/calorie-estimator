/**
 * Temp-file databases for integration tests.
 *
 * Deliberately a real file rather than `:memory:` — WAL mode is a no-op on an
 * in-memory database, and "WAL is actually on" is one of the things Stage 2 is
 * supposed to prove.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Database } from 'better-sqlite3';

import { openDatabase } from '../db/connect.ts';
import { migrate } from '../db/migrate.ts';

export interface TempDb {
  db: Database;
  path: string;
  /** Open a second connection to the same file, through the same helper. */
  reopen(): Database;
  cleanup(): void;
}

export function createTempDb(options: { migrate?: boolean } = {}): TempDb {
  const dir = mkdtempSync(join(tmpdir(), 'kcal-test-'));
  const path = join(dir, 'test.db');
  const db = openDatabase(path);
  const extra: Database[] = [];

  if (options.migrate !== false) migrate(db);

  return {
    db,
    path,
    reopen() {
      const other = openDatabase(path);
      extra.push(other);
      return other;
    },
    cleanup() {
      for (const other of extra) other.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
