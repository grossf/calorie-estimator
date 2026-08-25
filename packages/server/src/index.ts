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
  AnalysisUnavailableError,
  type AnalysisClient,
  type AnalysisRequest,
  type AnalysisResult,
  type RawAnalysisItem,
} from './analysis/client.ts';
export {
  ANALYSIS_MAX_TOKENS,
  ClaudeClient,
  DEFAULT_MODEL,
  DEFAULT_PROMPT_VERSION,
  REQUEST_TIMEOUT_MS,
  buildRequest,
  type BuildRequestOptions,
  type ClaudeClientOptions,
  type MessagesTransport,
} from './analysis/claude-client.ts';
export { createAnalysisClient, type AnalysisClientKind } from './analysis/factory.ts';
export {
  MODEL_CAPABILITIES,
  UNKNOWN_MODEL_CAPABILITIES,
  capabilitiesFor,
  hasSamplerDeterminism,
  type ModelCapabilities,
} from './analysis/models.ts';
export { hashText, normaliseText } from './analysis/normalise.ts';
export { loadSystemPrompt, promptsDir } from './analysis/prompt.ts';
export { ANALYSIS_OUTPUT_SCHEMA } from './analysis/schema.ts';
export {
  STUB_FIXTURES,
  STUB_MODEL,
  STUB_PROMPT_VERSION,
  StubClient,
  recordingsToFixtures,
  type AnalysisRecording,
  type StubClientOptions,
} from './analysis/stub-client.ts';
export {
  MAX_PLAUSIBLE_KCAL,
  validateItems,
  type FlaggedItem,
  type ProposalFlag,
  type ValidatedItem,
  type ValidatedProposal,
} from './analysis/validate.ts';
export {
  analyzeText,
  type AnalyzeInput,
  type AnalyzeOutcome,
  type AnalyzeProposal,
} from './analysis-service.ts';

export { ensureFirstBootAdmin, type FirstBootResult } from './auth/bootstrap.ts';
export { hashPassword, verifyPassword } from './auth/password.ts';

export { buildApp, requireUser, type AppOptions } from './http/app.ts';
export {
  LOG_DATE_PATTERN,
  addDays,
  daysBetween,
  eachLogDate,
  isValidLogDate,
  weekdayIndex,
} from './http/dates.ts';
export { ApiError, type ErrorCode, type ErrorEnvelope } from './http/errors.ts';
export {
  toApiAnalyzeResult,
  toApiDay,
  toApiExport,
  toApiMeal,
  toApiMealImpact,
  toApiProposal,
  toApiStats,
  toPublicUser,
  type ApiAnalyzeResult,
  type ApiDay,
  type ApiExport,
  type ApiExportedAnalysis,
  type ApiMacroTotals,
  type ApiMeal,
  type ApiMealImpact,
  type ApiPeriodAverage,
  type ApiProposal,
  type ApiStats,
  type ApiStatsDay,
  type ApiTriple,
  type ApiWeekdayBucket,
  type PublicUser,
} from './http/serialize.ts';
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
  resolveDays,
  resolveEntryRow,
  resolveEntryRows,
  resolveMealBase,
  resolveMealBases,
  toEntryInput,
  type LoadedContext,
  type ResolvedDay,
  type ResolvedDayEntry,
  type ResolvedMeal,
} from './resolve-day.ts';

export {
  EntryRuleError,
  copyDay,
  createEntries,
  deleteEntryForUser,
  patchEntry,
  type AnalyzedEntryInput,
  type EntryUpdate,
  type ManualEntryInput,
  type MealEntryInput,
  type NewEntryInput,
} from './entries-service.ts';

export {
  MealRuleError,
  archiveMealForUser,
  createMealForUser,
  getMealForUser,
  listMealsForUser,
  mealImpactForUser,
  patchMealForUser,
  type MealUpdate,
  type NewMealInput,
} from './meals-service.ts';

export {
  MAX_RANGE_DAYS,
  ROLLING_WINDOW_DAYS,
  computeStats,
  type PeriodAverage,
  type PeriodSummary,
  type Stats,
  type StatsDay,
  type WeekdayBucket,
} from './stats-service.ts';

export {
  buildExport,
  type ExportBounds,
  type ExportBundle,
  type ExportedMeal,
} from './export-service.ts';
