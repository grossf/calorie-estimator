/**
 * Row → JSON. The one rule that matters: `password_hash` is not on `PublicUser`,
 * so no route can leak it by forgetting to strip it.
 */

import type { UserRow } from '../repositories/users.ts';
import type { Locale } from '../repositories/types.ts';

export interface PublicUser {
  id: number;
  username: string;
  display_name: string | null;
  /** SQLite stores 0/1; the API speaks booleans. */
  is_admin: boolean;
  locale: Locale;
  /** NULL = no target, and therefore no progress UI (spec §1). */
  daily_target_kcal: number | null;
  created_at: string;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    is_admin: row.is_admin === 1,
    locale: row.locale,
    daily_target_kcal: row.daily_target_kcal,
    created_at: row.created_at,
  };
}
