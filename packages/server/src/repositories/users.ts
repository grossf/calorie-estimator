import type { Database } from 'better-sqlite3';

import { buildPatch, nowIso, type Locale } from './types.ts';

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  display_name: string | null;
  /** 0 | 1 — SQLite has no boolean. */
  is_admin: number;
  locale: Locale;
  daily_target_kcal: number | null;
  created_at: string;
}

export interface NewUser {
  username: string;
  password_hash: string;
  display_name?: string | null;
  is_admin?: boolean;
  locale?: Locale;
  daily_target_kcal?: number | null;
}

export interface UserPatch {
  password_hash?: string;
  display_name?: string | null;
  is_admin?: boolean;
  locale?: Locale;
  daily_target_kcal?: number | null;
}

export function createUser(db: Database, user: NewUser): UserRow {
  const info = db
    .prepare(
      `INSERT INTO users (username, password_hash, display_name, is_admin, locale,
                          daily_target_kcal, created_at)
       VALUES (@username, @password_hash, @display_name, @is_admin, @locale,
               @daily_target_kcal, @created_at)`,
    )
    .run({
      username: user.username,
      password_hash: user.password_hash,
      display_name: user.display_name ?? null,
      is_admin: user.is_admin ? 1 : 0,
      locale: user.locale ?? 'de',
      daily_target_kcal: user.daily_target_kcal ?? null,
      created_at: nowIso(),
    });

  return getUser(db, Number(info.lastInsertRowid))!;
}

export function getUser(db: Database, id: number): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}

export function getUserByUsername(db: Database, username: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
}

export function listUsers(db: Database): UserRow[] {
  return db.prepare('SELECT * FROM users ORDER BY id').all() as UserRow[];
}

/** First boot creates the admin only when this is 0 (spec §1). */
export function countUsers(db: Database): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
}

export function updateUser(db: Database, id: number, patch: UserPatch): UserRow | undefined {
  const normalised = {
    ...patch,
    ...(patch.is_admin === undefined ? {} : { is_admin: patch.is_admin ? 1 : 0 }),
  };

  const built = buildPatch(normalised as Record<string, unknown>, [
    'password_hash',
    'display_name',
    'is_admin',
    'locale',
    'daily_target_kcal',
  ]);
  if (built == null) return getUser(db, id);

  db.prepare(`UPDATE users SET ${built.clause} WHERE id = @id`).run({ ...built.params, id });
  return getUser(db, id);
}

/**
 * Whether anything references this user. Stage 14's `DELETE /api/admin/users/:id`
 * turns a `true` here into a 409 rather than orphaning rows.
 */
export function userHasData(db: Database, id: number): boolean {
  const row = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM entries       WHERE user_id = @id)
            + (SELECT COUNT(*) FROM meals         WHERE user_id = @id)
            + (SELECT COUNT(*) FROM analyses      WHERE user_id = @id)
            + (SELECT COUNT(*) FROM analysis_runs WHERE user_id = @id)
            + (SELECT COUNT(*) FROM corrections   WHERE user_id = @id) AS n`,
    )
    .get({ id }) as { n: number };
  return row.n > 0;
}

export function deleteUser(db: Database, id: number): boolean {
  return db.prepare('DELETE FROM users WHERE id = ?').run(id).changes > 0;
}
