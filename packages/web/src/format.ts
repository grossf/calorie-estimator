/**
 * Display formatting. **No arithmetic.**
 *
 * Every number here arrives already resolved and already combined — the API got
 * it from `@kcal/core`, which is the only place kcal math is allowed to happen
 * (CLAUDE.md). What this module decides is how many digits, which separator,
 * and whether a line is worth showing at all.
 *
 * The shapes come from spec §5: `≈2,050 kcal (1,870–2,230)` for the day, and
 * `P 32 · C 48 · F 24 g` muted underneath it. The en dash in the range and the
 * middle dots in the macro line are the spec's, not decoration.
 */

import { toUtcDate } from './dates.ts';
import { LOCALE_TAGS } from './strings.ts';
import type { ApiMacroTotals, ApiTriple, Locale, LogDate } from './api/types.ts';

/**
 * Below this share of the day's kcal, the macro line is describing a minority
 * of what was eaten and is hidden rather than shown as if it were the whole day
 * (spec §2). The share is `covered_kcal / total_kcal` — both from the macro
 * sum. It is deliberately **not** measured against `totals.total`, which is the
 * PERT mean and a different number (Stage 2's log).
 */
export const MACRO_COVERAGE_MIN = 0.5;

const EN_DASH = '–';
const MIDDLE_DOT = '·';

function numberFormat(locale: Locale, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  return new Intl.NumberFormat(LOCALE_TAGS[locale], options);
}

/** A whole number of kcal, grouped the way the locale groups thousands. */
export function formatKcal(value: number, locale: Locale): string {
  return numberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(value));
}

/**
 * The day figure: `≈2,050 kcal (1,870–2,230)`.
 *
 * The parenthetical is dropped only when there is genuinely no band — a day
 * made entirely of point estimates. `(420–420)` is noise, not honesty.
 */
export function formatDayTotal(totals: ApiTriple, locale: Locale): string {
  const total = `≈${formatKcal(totals.total, locale)} kcal`;
  if (totals.min === totals.max) return total;

  return `${total} (${formatKcal(totals.min, locale)}${EN_DASH}${formatKcal(totals.max, locale)})`;
}

export interface FormattedRange {
  likely: string;
  /** Null for a point estimate — a typed number carries no uncertainty. */
  spread: string | null;
}

/** One entry's numbers, split so the band can be styled quieter than the centre. */
export function formatKcalRange(
  range: { min: number; likely: number; max: number },
  locale: Locale,
): FormattedRange {
  return {
    likely: formatKcal(range.likely, locale),
    spread:
      range.min === range.max
        ? null
        : `${formatKcal(range.min, locale)}${EN_DASH}${formatKcal(range.max, locale)}`,
  };
}

/** `P 32 · C 48 · F 24 g` — likely values only, never ranges (spec §5). */
export function formatMacroLine(
  macros: Pick<ApiMacroTotals, 'protein_g' | 'carbs_g' | 'fat_g'>,
  locale: Locale,
): string {
  const grams = (value: number): string =>
    numberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(value));

  return [
    `P ${grams(macros.protein_g)}`,
    `C ${grams(macros.carbs_g)}`,
    `F ${grams(macros.fat_g)} g`,
  ].join(` ${MIDDLE_DOT} `);
}

/** Whether the macro line describes enough of the day to be worth printing. */
export function shouldShowMacros(macros: ApiMacroTotals): boolean {
  if (macros.total_kcal <= 0) return false;
  return macros.covered_kcal / macros.total_kcal >= MACRO_COVERAGE_MIN;
}

/** `× 2`, or nothing at all for a single portion. */
export function formatPortion(portion: number, locale: Locale): string | null {
  if (portion === 1) return null;
  return `× ${numberFormat(locale, { maximumFractionDigits: 2 }).format(portion)}`;
}

/**
 * `Do., 20. August 2026`. Formatted in UTC against a UTC-constructed date, so
 * the machine's zone cannot move the heading off the day being shown.
 */
export function formatDateHeading(date: LogDate, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_TAGS[locale], {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(toUtcDate(date));
}
