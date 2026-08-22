/**
 * Opening a database. Two PRAGMAs and a path, but both PRAGMAs matter:
 *
 * - `journal_mode = WAL` is persisted in the file, so re-setting it is cheap.
 * - `foreign_keys = ON` is **per connection** and defaults to OFF. better-sqlite3
 *   does not apply it for you, which is why every connection in this codebase
 *   goes through this function rather than through `new Database(...)`.
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import Database from 'better-sqlite3';

export const DEFAULT_DB_PATH = 'data/app.db';

/**
 * `KCAL_DB_PATH` wins, then spec §6's `DATABASE_URL` (`sqlite:////data/app.db`),
 * then a relative `data/app.db` for local work.
 */
export function resolveDatabasePath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.KCAL_DB_PATH?.trim();
  if (explicit) return explicit;

  const url = env.DATABASE_URL?.trim();
  if (url) {
    if (!url.startsWith('sqlite:')) {
      throw new Error(`DATABASE_URL must be a sqlite: URL, got '${url}'`);
    }
    // sqlite:////data/app.db -> /data/app.db ; sqlite:app.db -> app.db
    const path = url.replace(/^sqlite:(\/\/\/)?/, '');
    if (path) return path;
  }

  return DEFAULT_DB_PATH;
}

export function openDatabase(path: string): Database.Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });

  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}
