/**
 * Row → JSON. The one rule that matters: `password_hash` is not on `PublicUser`,
 * so no route can leak it by forgetting to strip it.
 */

import type { UserRow } from '../repositories/users.ts';
import type { LogDate, Locale } from '../repositories/types.ts';
import type { ResolvedDay, ResolvedDayEntry } from '../resolve-day.ts';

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

/**
 * A day, as the Today screen reads it.
 *
 * `totals` is the rounded display triple and nothing else. `combineDay` also
 * returns the unrounded mean and σ, but those are aggregation inputs — a client
 * that needs to combine days gets them from `/api/stats` (Stage 8) rather than
 * reassembling a period out of day responses.
 */
export interface ApiDay {
  date: LogDate;
  entries: ResolvedDayEntry[];
  totals: { total: number; min: number; max: number };
  macros: {
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    /** kcal belonging to entries that actually carried macros… */
    covered_kcal: number;
    /** …against the kcal of every entry. Spec §2: hide the P/C/F line when the
     * first is a minority of the second, rather than printing a partial day's
     * macros as if they were the whole day's. */
    total_kcal: number;
  };
  /** NULL = no target, and therefore no progress ring (spec §1). */
  daily_target_kcal: number | null;
}

export function toApiDay(day: ResolvedDay, target: number | null): ApiDay {
  return {
    date: day.date,
    entries: day.entries,
    totals: { total: day.totals.total, min: day.totals.min, max: day.totals.max },
    macros: {
      protein_g: day.macros.proteinG,
      carbs_g: day.macros.carbsG,
      fat_g: day.macros.fatG,
      covered_kcal: day.macros.coveredKcal,
      total_kcal: day.macros.totalKcal,
    },
    daily_target_kcal: target,
  };
}
