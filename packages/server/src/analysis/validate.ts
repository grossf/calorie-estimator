/**
 * Belt and braces between the model and the database (spec §4).
 *
 * Structured outputs constrain *shape*: the grammar guarantees an integer in
 * `kcal_min`, not that it is below `kcal_likely`, and numeric range constraints
 * are not reliably enforced at all. Every branch below is therefore a path by
 * which a wrong number would otherwise enter history silently — which is the
 * one failure mode this whole project is ordered around.
 *
 * Nothing here computes kcal. Sorting three numbers and rounding them is not
 * kcal arithmetic; it is making them writable at all.
 */

import type { RawAnalysisItem } from './client.ts';
import { CONFIDENCES, SLOT_GUESSES, type Confidence, type SlotGuess } from '../repositories/types.ts';

/**
 * Above this, an item is a segmentation failure rather than a large lunch —
 * "Abendessen" that swallowed the whole day. Spec §4 says reject and surface
 * the raw text; the rule is strictly greater, so a genuine 5,000 kcal blowout
 * still logs as an estimate.
 */
export const MAX_PLAUSIBLE_KCAL = 5000;

/** A label has to render; a paragraph in the entry list does not. */
const MAX_LABEL_LENGTH = 120;

export type ProposalFlag = 'implausible_kcal' | 'no_items';

/** An item that survived: everything an `analyses` row needs. */
export interface ValidatedItem {
  kind: 'analysis';
  item_text: string;
  label: string;
  slot_guess: SlotGuess;
  kcal_min: number;
  kcal_likely: number;
  kcal_max: number;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  detail_score: number;
  confidence: Confidence;
  clarifying_factors: string[];
  assumptions: string[];
}

/**
 * An item that did not survive, reduced to the text the user has to look at.
 *
 * It carries **no kcal on purpose**. The numbers that got it flagged are junk,
 * and pre-filling the review card with junk invites confirming it; a
 * segmentation failure has to be retyped, which is exactly the moment spec §3's
 * two-step flow exists to create. No `analyses` row is written for one of
 * these — it never was an estimate.
 */
export interface FlaggedItem {
  kind: 'manual';
  flag: ProposalFlag;
  item_text: string;
  label: string;
}

export type ValidatedProposal = ValidatedItem | FlaggedItem;

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function macro(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

function truncate(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= MAX_LABEL_LENGTH ? trimmed : `${trimmed.slice(0, MAX_LABEL_LENGTH - 1)}…`;
}

/**
 * Turn the model's items into rows that can be written, or into flagged
 * proposals that cannot.
 *
 * `rawText` is the user's original input, used only when `items` came back
 * empty — spec §4 says return it as a single manual proposal rather than an
 * error, because "a vague log is a valid log" and an error here would be the
 * app refusing to record that you ate.
 */
export function validateItems(
  items: readonly RawAnalysisItem[],
  rawText: string,
): ValidatedProposal[] {
  if (items.length === 0) {
    return [
      { kind: 'manual', flag: 'no_items', item_text: rawText.trim(), label: truncate(rawText) },
    ];
  }

  return items.map((item) => {
    // Sort rather than reject: the three numbers are individually plausible,
    // it is only their order that the grammar failed to guarantee.
    const [kcalMin, kcalLikely, kcalMax] = [item.kcal_min, item.kcal_likely, item.kcal_max]
      .map((value) => clampInt(value, 0, Number.MAX_SAFE_INTEGER))
      .sort((a, b) => a - b) as [number, number, number];

    const itemText = item.item_text.trim() === '' ? rawText.trim() : item.item_text.trim();
    const label = item.label.trim() === '' ? truncate(itemText) : truncate(item.label);

    if (kcalLikely > MAX_PLAUSIBLE_KCAL) {
      return { kind: 'manual', flag: 'implausible_kcal', item_text: itemText, label };
    }

    return {
      kind: 'analysis',
      item_text: itemText,
      label,
      slot_guess: SLOT_GUESSES.includes(item.slot_guess) ? item.slot_guess : 'unknown',
      kcal_min: kcalMin,
      kcal_likely: kcalLikely,
      kcal_max: kcalMax,
      protein_g: macro(item.protein_g),
      carbs_g: macro(item.carbs_g),
      fat_g: macro(item.fat_g),
      detail_score: clampInt(item.detail_score, 0, 100),
      // An unrecognised confidence falls to 'low', not 'medium': confidence is
      // a claim about calibration, and one we cannot read is one we do not have.
      confidence: CONFIDENCES.includes(item.confidence) ? item.confidence : 'low',
      clarifying_factors: [...item.clarifying_factors].map(String),
      assumptions: [...item.assumptions].map(String),
    };
  });
}
