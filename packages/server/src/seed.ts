/**
 * A fixture user with three days spanning all three entry types.
 *
 * `seedDatabase` is exported so `seed.test.ts` can assert the hand calculation
 * below against a temp database — the plan's verify step for this stage is
 * "print a resolved day whose total matches a hand calculation", and a number
 * that is checked by a test is worth more than a number that is eyeballed.
 *
 * Run: npm run seed
 */

import { pathToFileURL } from 'node:url';

import type { Database } from 'better-sqlite3';

import { openDatabase, resolveDatabasePath } from './db/connect.ts';
import { migrate } from './db/migrate.ts';
import { createAnalysis, createAnalysisRun, type AnalysisRow } from './repositories/analyses.ts';
import { createEntry } from './repositories/entries.ts';
import { createMeal, type MealRow } from './repositories/meals.ts';
import { createUser, getUserByUsername, type UserRow } from './repositories/users.ts';

export const SEED_USERNAME = 'felix';
export const SEED_DAYS = ['2026-08-20', '2026-08-21', '2026-08-22'] as const;

const MODEL = 'claude-haiku-4-5';
const PROMPT_VERSION = 'v1.0';

/**
 * Stage 3 introduces Argon2id. Until then the seed user has a hash that no
 * verifier will ever accept, which is the intended state: seeded data is for
 * reading, not for logging in with.
 */
const PLACEHOLDER_HASH = '!no-password-until-stage-3';

interface Item {
  item_text: string;
  label: string;
  kcal: [min: number, likely: number, max: number];
  macros: [protein: number, carbs: number, fat: number] | null;
  slot_guess: 'breakfast' | 'lunch' | 'dinner' | 'snack';
  confidence: 'high' | 'medium' | 'low';
}

const ITEMS = {
  semmel: {
    item_text: 'Leberkässemmel vom Metzger',
    label: 'Leberkässemmel',
    kcal: [480, 570, 700],
    macros: [24, 45, 32],
    slot_guess: 'lunch',
    confidence: 'high',
  },
  kaffee: {
    item_text: 'Kaffee mit Milch',
    label: 'Kaffee mit Milch',
    kcal: [20, 30, 45],
    macros: [1.5, 2, 1.5],
    slot_guess: 'breakfast',
    confidence: 'high',
  },
  schnitzel: {
    item_text: 'Schnitzel mit Pommes im Gasthaus',
    label: 'Schnitzel mit Pommes',
    kcal: [950, 1200, 1450],
    macros: [55, 110, 60],
    slot_guess: 'dinner',
    confidence: 'medium',
  },
  porridge: {
    item_text: 'Porridge mit Banane und Erdnussmus',
    label: 'Porridge mit Banane',
    kcal: [320, 400, 500],
    macros: [12, 60, 9],
    slot_guess: 'breakfast',
    confidence: 'medium',
  },
} satisfies Record<string, Item>;

function analyse(db: Database, userId: number, item: Item): AnalysisRow {
  const run = createAnalysisRun(db, {
    user_id: userId,
    input_text: item.item_text,
    mode: 'single',
    model: MODEL,
    prompt_version: PROMPT_VERSION,
    input_tokens: 1500,
    output_tokens: 150,
    latency_ms: 900,
  });

  return createAnalysis(db, {
    run_id: run.id,
    user_id: userId,
    item_text: item.item_text,
    label: item.label,
    slot_guess: item.slot_guess,
    kcal_min: item.kcal[0],
    kcal_likely: item.kcal[1],
    kcal_max: item.kcal[2],
    protein_g: item.macros?.[0] ?? null,
    carbs_g: item.macros?.[1] ?? null,
    fat_g: item.macros?.[2] ?? null,
    detail_score: 60,
    confidence: item.confidence,
    clarifying_factors: ['Portionsgröße'],
    assumptions: ['eine normale Portion für einen Erwachsenen'],
    input_hash: null,
    prompt_version: PROMPT_VERSION,
    model: MODEL,
  });
}

/** Wipe just this user's rows, in foreign-key order, so seeding is repeatable. */
function clearUser(db: Database, userId: number): void {
  for (const sql of [
    'DELETE FROM corrections WHERE user_id = ?',
    'DELETE FROM entries WHERE user_id = ?',
    'DELETE FROM meals WHERE user_id = ?',
    'DELETE FROM analyses WHERE user_id = ?',
    'DELETE FROM analysis_runs WHERE user_id = ?',
  ]) {
    db.prepare(sql).run(userId);
  }
}

export interface SeedResult {
  user: UserRow;
  meals: { porridge: MealRow; bier: MealRow };
  days: readonly string[];
}

export function seedDatabase(db: Database, username: string = SEED_USERNAME): SeedResult {
  return db.transaction((): SeedResult => {
    const existing = getUserByUsername(db, username);
    if (existing) clearUser(db, existing.id);

    const user =
      existing ??
      createUser(db, {
        username,
        password_hash: PLACEHOLDER_HASH,
        display_name: 'Felix',
        is_admin: true,
        locale: 'de',
        daily_target_kcal: 2400,
      });

    const semmel = analyse(db, user.id, ITEMS.semmel);
    const kaffee = analyse(db, user.id, ITEMS.kaffee);
    const schnitzel = analyse(db, user.id, ITEMS.schnitzel);
    const porridgeBase = analyse(db, user.id, ITEMS.porridge);

    const porridge = createMeal(db, {
      user_id: user.id,
      name: 'Porridge',
      description: 'Porridge mit Banane und Erdnussmus',
      portion_label: '1 Schüssel',
      base_analysis_id: porridgeBase.id,
    });
    const bier = createMeal(db, {
      user_id: user.id,
      name: 'Feierabendbier',
      description: 'Glas Bier 0,5 l',
      portion_label: '0,5 l',
      manual_kcal: 215,
    });

    // --- 2026-08-20 — one of each source type. The hand calculation:
    //   meal   Porridge  x1   320/ 400/ 500   mean  403.3333  sd  70.3125
    //   analyzed Semmel  x1   480/ 570/ 700   mean  576.6667  sd  85.9375
    //   analyzed Schnitzel x1 950/1200/1450   mean 1200.0000  sd 195.3125
    //   manual  Nüsse         350 point       mean  350.0000  sd   0
    //   meal    Bier     x2   430 point       mean  430.0000  sd   0
    //   total mean 2960;  sd sqrt(50476.0742) * 1.3 = 292.0694
    //   => 2960 kcal (2668-3252),  P 91 · C 215 · F 101 g over 2170 of 2950 kcal
    //      (2950 is the sum of likely values; 2960 is the PERT mean.)
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[0],
      slot: 'breakfast',
      position: 0,
      source_type: 'meal',
      meal_id: porridge.id,
    });
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[0],
      slot: 'lunch',
      position: 0,
      source_type: 'analyzed',
      analysis_id: semmel.id,
    });
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[0],
      slot: 'dinner',
      position: 0,
      source_type: 'analyzed',
      analysis_id: schnitzel.id,
    });
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[0],
      slot: 'snack',
      position: 0,
      source_type: 'manual',
      kcal_min: 350,
      kcal_likely: 350,
      kcal_max: 350,
      note: 'Handvoll Nüsse',
    });
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[0],
      slot: 'snack',
      position: 1,
      source_type: 'meal',
      meal_id: bier.id,
      portion: 2,
    });

    // --- 2026-08-21 — a fractional portion and a slotless entry.
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[1],
      slot: 'breakfast',
      position: 0,
      source_type: 'meal',
      meal_id: porridge.id,
      portion: 1.5,
    });
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[1],
      slot: 'breakfast',
      position: 1,
      source_type: 'analyzed',
      analysis_id: kaffee.id,
    });
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[1],
      slot: null,
      position: 0,
      source_type: 'manual',
      kcal_min: 620,
      kcal_likely: 620,
      kcal_max: 620,
      note: 'Pizza vom Lieferdienst',
    });

    // --- 2026-08-22 — a pinned meal entry: it holds its own numbers against a
    //     later edit of the Porridge meal, which is the mechanism spec §1 turns
    //     on with a non-NULL kcal_likely.
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[2],
      slot: 'breakfast',
      position: 0,
      source_type: 'meal',
      meal_id: porridge.id,
      kcal_min: 320,
      kcal_likely: 400,
      kcal_max: 500,
      note: 'gewogen, bleibt so',
    });
    createEntry(db, {
      user_id: user.id,
      log_date: SEED_DAYS[2],
      slot: 'lunch',
      position: 0,
      source_type: 'analyzed',
      analysis_id: semmel.id,
      portion: 2,
    });

    return { user, meals: { porridge, bier }, days: SEED_DAYS };
  })();
}

function main(): void {
  const path = resolveDatabasePath();
  const db = openDatabase(path);
  try {
    const migration = migrate(db);
    if (migration.applied.length > 0) {
      console.log(`migrated ${path} to user_version ${migration.to}`);
    }

    const result = seedDatabase(db);
    console.log(`seeded user '${result.user.username}' (id ${result.user.id}) in ${path}`);
    console.log(`days: ${result.days.join(', ')}`);
    console.log(`try:  npm run show-day ${result.days[0]}`);
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
