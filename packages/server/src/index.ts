/** Public surface of `@kcal/server` for Stage 3 onwards. */

export { DEFAULT_DB_PATH, openDatabase, resolveDatabasePath } from './db/connect.ts';
export { MIGRATIONS_DIR, migrate, schemaVersion, type MigrationResult } from './db/migrate.ts';

export * from './repositories/analyses.ts';
export * from './repositories/corrections.ts';
export * from './repositories/entries.ts';
export * from './repositories/meals.ts';
export * from './repositories/types.ts';
export * from './repositories/users.ts';

export {
  loadResolutionContext,
  resolveDay,
  type LoadedContext,
  type ResolvedDay,
  type ResolvedDayEntry,
} from './resolve-day.ts';
