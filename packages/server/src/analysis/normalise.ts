/**
 * The cache key's first half (spec §1): lowercase, collapse whitespace, strip
 * punctuation, hash.
 *
 * This is what makes "Leberkässemmel", "leberkässemmel!" and "  Leberkässemmel "
 * one cache entry rather than three. The normalised form is never stored or
 * shown — only its hash goes into `analyses.input_hash`, and the model always
 * reads the raw text, because prose is what the prompt is written for.
 */

import { createHash } from 'node:crypto';

/**
 * Punctuation goes, letters and digits stay — and "letters" is `\p{L}`, not
 * `a-z`. A regex that stripped anything non-ASCII would turn "Weißwurst" into
 * "w wurst" and put two different foods on the same key, which for a German
 * food log is not an edge case.
 */
export function normaliseText(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** sha256 of the normalised text, hex. Stored in `analyses.input_hash`. */
export function hashText(text: string): string {
  return createHash('sha256').update(normaliseText(text), 'utf8').digest('hex');
}
