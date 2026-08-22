/** Public surface of `@kcal/server` for Stage 3 onwards. */

export { DEFAULT_DB_PATH, openDatabase, resolveDatabasePath } from './db/connect.ts';
export { MIGRATIONS_DIR, migrate, schemaVersion, type MigrationResult } from './db/migrate.ts';

export * from './repositories/analyses.ts';
export * from './repositories/corrections.ts';
export * from './repositories/entries.ts';
export * from './repositories/meals.ts';
export * from './repositories/types.ts';
export * from './repositories/users.ts';

export { ensureFirstBootAdmin, type FirstBootResult } from './auth/bootstrap.ts';
export { hashPassword, verifyPassword } from './auth/password.ts';

export { buildApp, requireUser, type AppOptions } from './http/app.ts';
export { LOG_DATE_PATTERN, isValidLogDate } from './http/dates.ts';
export { ApiError, type ErrorCode, type ErrorEnvelope } from './http/errors.ts';
export { toApiDay, toPublicUser, type ApiDay, type PublicUser } from './http/serialize.ts';
export {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  decodeSession,
  encodeSession,
  type Session,
} from './http/session.ts';
export { main } from './main.ts';

export {
  loadResolutionContext,
  resolveDay,
  resolveEntryRow,
  resolveEntryRows,
  toEntryInput,
  type LoadedContext,
  type ResolvedDay,
  type ResolvedDayEntry,
} from './resolve-day.ts';

export {
  EntryRuleError,
  copyDay,
  createManualEntries,
  deleteEntryForUser,
  patchEntry,
  type EntryUpdate,
  type ManualEntryInput,
} from './entries-service.ts';
