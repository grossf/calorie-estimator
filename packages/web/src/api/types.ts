/**
 * The wire types, taken from the server rather than re-declared here.
 *
 * These are **type-only** re-exports: `verbatimModuleSyntax` erases them, so
 * nothing from `@kcal/server` — least of all better-sqlite3 — reaches the
 * browser bundle. The point is that a change to a response shape breaks
 * `npm run typecheck` instead of drifting into a runtime surprise, and that the
 * seam is one file if the two ever need to be decoupled.
 */

export type {
  ApiDay,
  ApiMacroTotals,
  ApiTriple,
  EntryUpdate,
  ErrorCode,
  ErrorEnvelope,
  LogDate,
  Locale,
  ManualEntryInput,
  NewEntryInput,
  PublicUser,
  ResolvedDayEntry,
  Slot,
  SourceType,
} from '@kcal/server';
