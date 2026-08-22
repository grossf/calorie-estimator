export {
  CORRELATION_FACTOR,
  RANGE_TO_SD_DIVISOR,
  UnresolvableEntryError,
  applyOverride,
  combineDay,
  pert,
  resolveEntry,
  rollingAverage,
  scale,
  sumMacros,
} from './kcal.ts';

export type {
  AnalysisBase,
  DayStat,
  DayTotal,
  EntryInput,
  KcalRange,
  MacroContribution,
  MacroTotals,
  Macros,
  MealBase,
  ResolutionContext,
  ResolvedEntry,
  SourceType,
} from './types.ts';
