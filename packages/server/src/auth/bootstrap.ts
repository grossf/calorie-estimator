/**
 * First boot: "if no users exist, create one from `ADMIN_USER` / `ADMIN_PASSWORD`
 * env vars. No public registration." (spec §1)
 *
 * Keyed on the users table being *empty*, not on a marker file or a flag, so it
 * is idempotent across restarts and container rebuilds. Once any user exists —
 * including one an admin created by hand — this does nothing, and in particular
 * it never resets an existing admin's password from the environment.
 */

import type { Database } from 'better-sqlite3';

import { hashPassword } from './password.ts';
import { countUsers, createUser, type UserRow } from '../repositories/users.ts';

export interface FirstBootResult {
  created: boolean;
  user?: UserRow;
}

export async function ensureFirstBootAdmin(
  db: Database,
  env: NodeJS.ProcessEnv = process.env,
): Promise<FirstBootResult> {
  if (countUsers(db) > 0) return { created: false };

  const username = env.ADMIN_USER?.trim();
  const password = env.ADMIN_PASSWORD;

  // There is no registration and no password reset flow. An empty database and
  // no credentials is an app nobody can ever log into, so say so at boot rather
  // than serving 401s to a confused owner.
  if (!username || !password) {
    throw new Error(
      'No users exist and ADMIN_USER / ADMIN_PASSWORD are not both set. ' +
        'Set them to create the first admin (spec §1).',
    );
  }

  const user = createUser(db, {
    username,
    password_hash: await hashPassword(password),
    display_name: username,
    is_admin: true,
  });

  return { created: true, user };
}
