/**
 * Migrations on `PRAGMA user_version`, from day one (plan.md → Decisions).
 *
 * Numbered SQL files, applied in order, each one inside its own transaction
 * together with the `user_version` bump — SQLite journals both, so a migration
 * that fails half way leaves neither half a schema nor a version claiming work
 * that was rolled back.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Database } from 'better-sqlite3';

/** `packages/server/migrations`, from either `src/db/` or the built `dist/db/`. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

export interface MigrationResult {
  from: number;
  to: number;
  applied: string[];
}

export function schemaVersion(db: Database): number {
  return db.pragma('user_version', { simple: true }) as number;
}

interface Migration {
  file: string;
  version: number;
}

function listMigrations(dir: string): Migration[] {
  const migrations = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .map((file) => {
      const match = /^(\d+)_/.exec(file);
      if (!match) {
        throw new Error(`migration '${file}' must be named NNN_description.sql`);
      }
      return { file, version: Number(match[1]) };
    })
    .sort((a, b) => a.version - b.version);

  for (let i = 1; i < migrations.length; i++) {
    if (migrations[i]!.version === migrations[i - 1]!.version) {
      throw new Error(
        `duplicate migration number ${migrations[i]!.version}: ` +
          `'${migrations[i - 1]!.file}' and '${migrations[i]!.file}'`,
      );
    }
  }

  return migrations;
}

export function migrate(db: Database, dir: string = MIGRATIONS_DIR): MigrationResult {
  const from = schemaVersion(db);
  const applied: string[] = [];
  let version = from;

  for (const migration of listMigrations(dir)) {
    if (migration.version <= version) continue;

    const sql = readFileSync(join(dir, migration.file), 'utf8');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.pragma(`user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`migration '${migration.file}' failed`, { cause: error });
    }

    version = migration.version;
    applied.push(migration.file);
  }

  return { from, to: version, applied };
}
