/**
 * The vocabulary the schema's CHECK constraints enforce, as TypeScript.
 *
 * Repository rows are **snake_case**, matching the columns exactly. The
 * camelCase shapes `@kcal/core` wants are produced in exactly one place,
 * `resolve-day.ts` — keeping the two conventions apart is what makes it obvious
 * where a DB row stops being a row and starts being kcal.
 */

export type Slot = 'breakfast' | 'lunch' | 'dinner' | 'snack';
export type SlotGuess = Slot | 'unknown';
export type SourceType = 'analyzed' | 'meal' | 'manual';
export type Confidence = 'high' | 'medium' | 'low';
export type AnalysisMode = 'single' | 'batch' | 'meal';
export type Locale = 'de' | 'en';

/** 'YYYY-MM-DD'. Explicit, never derived from a clock. */
export type LogDate = string;

export const SLOTS: readonly Slot[] = ['breakfast', 'lunch', 'dinner', 'snack'];

/**
 * The enumerations above as values, for validating what a model returned. The
 * CHECK constraints say the same thing in SQL; a violation there is a 500,
 * which is the wrong answer for a field the grammar did not guarantee.
 */
export const SLOT_GUESSES: readonly SlotGuess[] = [...SLOTS, 'unknown'];
export const CONFIDENCES: readonly Confidence[] = ['high', 'medium', 'low'];

export function nowIso(): string {
  return new Date().toISOString();
}

/** JSON array columns (`clarifying_factors`, `assumptions`) go in as text. */
export function toJsonArray(value: readonly string[] | null | undefined): string | null {
  return value == null ? null : JSON.stringify(value);
}

export function fromJsonArray(value: string | null): string[] {
  if (value == null) return [];
  const parsed: unknown = JSON.parse(value);
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

/**
 * Build the `SET` clause of an UPDATE from the keys actually present on a
 * patch. `undefined` means "leave alone"; an explicit `null` means "set NULL",
 * which is how a target or a pin gets cleared.
 */
export function buildPatch<T extends object>(
  patch: T,
  allowed: readonly (keyof T & string)[],
): { clause: string; params: Record<string, unknown> } | null {
  const params: Record<string, unknown> = {};
  const assignments: string[] = [];

  for (const key of allowed) {
    if (!(key in patch) || patch[key] === undefined) continue;
    assignments.push(`${key} = @${key}`);
    params[key] = patch[key];
  }

  if (assignments.length === 0) return null;
  return { clause: assignments.join(', '), params };
}
