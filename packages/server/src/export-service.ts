/**
 * What `GET /api/export` dumps: everything of the user's that spec §3 lists —
 * entries with resolved values, meals, analyses, corrections.
 *
 * The range filters **entries only**. A meal is not a thing that happened on a
 * date, and a correction's `created_at` is a timestamp rather than a `log_date`
 * — filtering on it would mean deciding which day a UTC instant belongs to,
 * which is precisely the timezone reasoning this system does not do anywhere.
 * Dumping the library whole also keeps a ranged export self-contained: every
 * `meal_id` and `analysis_id` an exported entry names is resolvable from inside
 * the same file.
 */

import type { Database } from 'better-sqlite3';

import { listAnalyses, type AnalysisRow } from './repositories/analyses.ts';
import { listCorrections, type CorrectionRow } from './repositories/corrections.ts';
import { listEntries } from './repositories/entries.ts';
import { listMeals, type MealRow } from './repositories/meals.ts';
import type { LogDate } from './repositories/types.ts';
import type { UserRow } from './repositories/users.ts';
import {
  resolveEntryRows,
  resolveMealBases,
  type ResolvedDayEntry,
  type ResolvedMeal,
} from './resolve-day.ts';

export interface ExportBounds {
  from?: LogDate | null;
  to?: LogDate | null;
}

export interface ExportedMeal {
  row: MealRow;
  /** The meal's one-portion estimate, resolved the same way the meals list does. */
  base: ResolvedMeal;
}

export interface ExportBundle {
  from: LogDate | null;
  to: LogDate | null;
  user: UserRow;
  entries: ResolvedDayEntry[];
  meals: ExportedMeal[];
  analyses: AnalysisRow[];
  corrections: CorrectionRow[];
}

/**
 * Archived meals are included and so are meals nothing references: an export is
 * a backup, and leaving out the archived half of the library would make a
 * restore lose history that entries still resolve through.
 */
export function buildExport(db: Database, user: UserRow, bounds: ExportBounds = {}): ExportBundle {
  const entryRows = listEntries(db, user.id, bounds);
  const mealRows = listMeals(db, user.id, { includeArchived: true });
  const bases = resolveMealBases(db, mealRows);

  return {
    from: bounds.from ?? null,
    to: bounds.to ?? null,
    user,
    entries: resolveEntryRows(db, entryRows),
    meals: mealRows.map((row) => ({ row, base: bases.get(row.id)! })),
    analyses: listAnalyses(db, user.id),
    corrections: listCorrections(db, user.id),
  };
}
