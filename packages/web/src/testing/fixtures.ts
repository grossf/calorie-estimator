/**
 * Fixtures for the web tests.
 *
 * Deliberately typed against the server's own response types rather than
 * hand-rolled shapes: if `ApiDay` or `PublicUser` change, these stop compiling
 * under `npm run typecheck` instead of drifting quietly into a green suite.
 */

import type { ApiDay, PublicUser, ResolvedDayEntry, Slot } from '../api/types.ts';

export function makeUser(patch: Partial<PublicUser> = {}): PublicUser {
  return {
    id: 1,
    username: 'felix',
    display_name: 'Felix',
    is_admin: true,
    locale: 'de',
    daily_target_kcal: null,
    created_at: '2026-08-01T09:00:00.000Z',
    ...patch,
  };
}

let nextId = 1;

export function makeEntry(patch: Partial<ResolvedDayEntry> = {}): ResolvedDayEntry {
  const kcalLikely = patch.kcal_likely ?? 500;

  return {
    id: nextId++,
    log_date: '2026-08-20',
    slot: 'lunch' as Slot,
    position: 0,
    source_type: 'analyzed',
    analysis_id: 1,
    meal_id: null,
    portion: 1,
    note: null,
    label: 'Leberkässemmel',
    kcal_min: kcalLikely,
    kcal_likely: kcalLikely,
    kcal_max: kcalLikely,
    protein_g: null,
    carbs_g: null,
    fat_g: null,
    overridden: false,
    pinned: false,
    ...patch,
  };
}

export function makeDay(patch: Partial<ApiDay> = {}): ApiDay {
  return {
    date: '2026-08-20',
    entries: [],
    totals: { total: 2050, min: 1870, max: 2230 },
    macros: {
      protein_g: 32,
      carbs_g: 48,
      fat_g: 24,
      covered_kcal: 2050,
      total_kcal: 2050,
    },
    daily_target_kcal: null,
    ...patch,
  };
}
