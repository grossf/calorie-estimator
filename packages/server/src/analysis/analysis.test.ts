/**
 * Stage 6, the parts that need no HTTP: normalisation, the cache key it feeds,
 * the validator, and the stub client.
 *
 * The validator is the reason this file exists. Grammar-constrained output
 * still carries no semantics (spec §4), so every one of its branches is a
 * silent-wrong-number path: an unsorted triple would reach `pert()` with a
 * negative width, a segmentation failure would enter history as a 12,000 kcal
 * lunch, and an empty `items` array would look like "you ate nothing".
 */

import { describe, expect, it } from 'vitest';

import type { RawAnalysisItem } from './client.ts';
import { hashText, normaliseText } from './normalise.ts';
import { STUB_FIXTURES, StubClient } from './stub-client.ts';
import { MAX_PLAUSIBLE_KCAL, validateItems } from './validate.ts';

/** A well-formed item, so each test can vary exactly one thing. */
function item(overrides: Partial<RawAnalysisItem> = {}): RawAnalysisItem {
  return {
    item_text: 'Leberkässemmel',
    label: 'Leberkässemmel',
    slot_guess: 'lunch',
    kcal_min: 500,
    kcal_likely: 590,
    kcal_max: 700,
    protein_g: 24,
    carbs_g: 45,
    fat_g: 32,
    detail_score: 70,
    confidence: 'high',
    clarifying_factors: [],
    assumptions: ['eine Semmel'],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// normalisation
// ---------------------------------------------------------------------------

describe('normaliseText', () => {
  it.each([
    ['Leberkässemmel', 'leberkässemmel'],
    ['  Leberkässemmel  ', 'leberkässemmel'],
    ['Leberkässemmel!!!', 'leberkässemmel'],
    ['Leberkässemmel\tund   ein\nKaffee', 'leberkässemmel und ein kaffee'],
    ['2 Brötchen, mit Butter.', '2 brötchen mit butter'],
  ])('normalises %j to %j', (input, expected) => {
    expect(normaliseText(input)).toBe(expected);
  });

  it('keeps umlauts and eszett — they are letters, not punctuation', () => {
    expect(normaliseText('Weißwurst mit süßem Senf')).toBe('weißwurst mit süßem senf');
  });

  it('does not collapse two different foods into one string', () => {
    expect(normaliseText('Bier')).not.toBe(normaliseText('Wein'));
  });
});

describe('hashText', () => {
  it('is a sha256 hex digest', () => {
    expect(hashText('Leberkässemmel')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hashes the normalised form, so casing and punctuation do not miss the cache', () => {
    expect(hashText('  LEBERKÄSSEMMEL! ')).toBe(hashText('leberkässemmel'));
  });

  it('separates genuinely different inputs', () => {
    expect(hashText('Bier')).not.toBe(hashText('Wein'));
  });
});

// ---------------------------------------------------------------------------
// validator
// ---------------------------------------------------------------------------

describe('validateItems', () => {
  it('passes a well-formed item through unchanged', () => {
    const [proposal] = validateItems([item()], 'Leberkässemmel');

    expect(proposal).toMatchObject({
      kind: 'analysis',
      label: 'Leberkässemmel',
      kcal_min: 500,
      kcal_likely: 590,
      kcal_max: 700,
      confidence: 'high',
    });
  });

  it('sorts min/likely/max when the model returns them out of order', () => {
    const [proposal] = validateItems(
      [item({ kcal_min: 700, kcal_likely: 500, kcal_max: 590 })],
      'x',
    );

    expect(proposal).toMatchObject({ kcal_min: 500, kcal_likely: 590, kcal_max: 700 });
  });

  it('rounds fractional kcal — the columns are INTEGER', () => {
    const [proposal] = validateItems(
      [item({ kcal_min: 499.4, kcal_likely: 590.5, kcal_max: 700.6 })],
      'x',
    );

    expect(proposal).toMatchObject({ kcal_min: 499, kcal_likely: 591, kcal_max: 701 });
  });

  it('clamps a negative bound to zero', () => {
    const [proposal] = validateItems([item({ kcal_min: -40, kcal_likely: 10, kcal_max: 60 })], 'x');

    expect(proposal).toMatchObject({ kcal_min: 0, kcal_likely: 10, kcal_max: 60 });
  });

  it('replaces an implausible item with a flagged manual proposal carrying its raw text', () => {
    const proposals = validateItems(
      [
        item({
          item_text: 'Abendessen komplett',
          label: 'Abendessen komplett',
          kcal_likely: 12_000,
          kcal_max: 14_000,
        }),
      ],
      'Abendessen komplett',
    );

    expect(proposals).toEqual([
      {
        kind: 'manual',
        flag: 'implausible_kcal',
        item_text: 'Abendessen komplett',
        label: 'Abendessen komplett',
      },
    ]);
  });

  it('keeps the siblings of an implausible item', () => {
    const proposals = validateItems(
      [
        item({ label: 'Kaffee', kcal_min: 2, kcal_likely: 12, kcal_max: 60 }),
        item({ kcal_likely: 9000, kcal_max: 9000 }),
      ],
      'x',
    );

    expect(proposals.map((proposal) => proposal.kind)).toEqual(['analysis', 'manual']);
    expect(proposals[0]).toMatchObject({ label: 'Kaffee', kcal_likely: 12 });
  });

  it('keeps an item exactly at the plausibility ceiling — the rule is strictly greater', () => {
    const [proposal] = validateItems(
      [item({ kcal_min: 4000, kcal_likely: MAX_PLAUSIBLE_KCAL, kcal_max: 6000 })],
      'x',
    );

    expect(proposal).toMatchObject({ kind: 'analysis', kcal_likely: MAX_PLAUSIBLE_KCAL });
  });

  it('turns an empty items array into one manual proposal from the raw text', () => {
    expect(validateItems([], '  irgendwas Undeutliches  ')).toEqual([
      {
        kind: 'manual',
        flag: 'no_items',
        item_text: 'irgendwas Undeutliches',
        label: 'irgendwas Undeutliches',
      },
    ]);
  });

  it('falls back to unknown for a slot outside the enum', () => {
    const [proposal] = validateItems(
      [item({ slot_guess: 'brunch' as RawAnalysisItem['slot_guess'] })],
      'x',
    );

    expect(proposal).toMatchObject({ slot_guess: 'unknown' });
  });

  it('falls back to low for a confidence outside the enum', () => {
    const [proposal] = validateItems(
      [item({ confidence: 'certain' as RawAnalysisItem['confidence'] })],
      'x',
    );

    expect(proposal).toMatchObject({ confidence: 'low' });
  });

  it('clamps detail_score to 0..100', () => {
    expect(validateItems([item({ detail_score: 250 })], 'x')[0]).toMatchObject({
      detail_score: 100,
    });
    expect(validateItems([item({ detail_score: -3 })], 'x')[0]).toMatchObject({ detail_score: 0 });
  });

  it('drops a non-finite macro rather than writing NaN into the row', () => {
    const [proposal] = validateItems([item({ protein_g: Number.NaN })], 'x');

    expect(proposal).toMatchObject({ protein_g: null, carbs_g: 45 });
  });

  it('falls back to the item text when the label is empty', () => {
    const [proposal] = validateItems([item({ label: '   ', item_text: 'ein Kaffee' })], 'x');

    expect(proposal).toMatchObject({ label: 'ein Kaffee' });
  });

  it('keeps clarifying_factors and assumptions as arrays of strings', () => {
    const [proposal] = validateItems(
      [item({ clarifying_factors: ['Brotgröße', 'Menge Senf'], assumptions: [] })],
      'x',
    );

    expect(proposal).toMatchObject({
      clarifying_factors: ['Brotgröße', 'Menge Senf'],
      assumptions: [],
    });
  });
});

// ---------------------------------------------------------------------------
// stub client
// ---------------------------------------------------------------------------

describe('StubClient', () => {
  it('resolves a hand-written fixture', async () => {
    const client = new StubClient();
    const result = await client.analyze({ text: 'Leberkässemmel', mode: 'single', locale: 'de' });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.label).toBe('Leberkässemmel');
  });

  it('matches fixtures on the normalised input', async () => {
    const client = new StubClient();
    const a = await client.analyze({ text: 'Leberkässemmel', mode: 'single', locale: 'de' });
    const b = await client.analyze({ text: '  LEBERKÄSSEMMEL!  ', mode: 'single', locale: 'de' });

    expect(b.items).toEqual(a.items);
  });

  it('segments a multi-item fixture', async () => {
    const client = new StubClient();
    const result = await client.analyze({
      text: 'Leberkässemmel und ein Kaffee',
      mode: 'single',
      locale: 'de',
    });

    expect(result.items.map((entry) => entry.label)).toEqual(['Leberkässemmel', 'Kaffee']);
  });

  it('keeps a composed dish as one item', async () => {
    const client = new StubClient();
    const result = await client.analyze({ text: 'Döner mit allem', mode: 'single', locale: 'de' });

    expect(result.items).toHaveLength(1);
  });

  it('counts its calls, which is how the cache tests prove a miss', async () => {
    const client = new StubClient();
    expect(client.calls).toBe(0);

    await client.analyze({ text: 'Leberkässemmel', mode: 'single', locale: 'de' });
    await client.analyze({ text: 'Leberkässemmel', mode: 'single', locale: 'de' });

    expect(client.calls).toBe(2);
  });

  it('answers an unfixtured input deterministically rather than throwing', async () => {
    const client = new StubClient();
    const request = { text: 'Sülze mit Bratkartoffeln', mode: 'single', locale: 'de' } as const;
    const a = await client.analyze(request);
    const b = await client.analyze(request);

    expect(a.items).toEqual(b.items);
    expect(a.items[0]!.confidence).toBe('low');
  });

  it('accepts extra fixtures, so a test can hand it a deliberately broken item', async () => {
    const client = new StubClient({
      fixtures: { kaputt: [item({ kcal_likely: 99_000, kcal_max: 99_000 })] },
    });
    const result = await client.analyze({ text: 'kaputt', mode: 'single', locale: 'de' });

    expect(result.items[0]!.kcal_likely).toBe(99_000);
  });

  it('every default fixture survives validation', () => {
    for (const [key, items] of Object.entries(STUB_FIXTURES)) {
      const proposals = validateItems(items, key);
      expect(proposals.every((proposal) => proposal.kind === 'analysis')).toBe(true);
    }
  });
});
