/**
 * A hand-written stand-in for Claude, so Stages 1–6 never spend money and the
 * test suite never touches the network (CLAUDE.md: "use a stubbed Claude client
 * until the stage that explicitly builds the real one").
 *
 * The fixtures are derived from spec §4's German portion anchors and from its
 * segmentation rules — "Leberkässemmel und ein Kaffee" is two items, "Döner mit
 * allem" is one. Stage 7's `npm run tune` replaces this corpus with real
 * recordings; the shape it produces is already the shape it will produce then.
 *
 * `calls` exists for one assertion: a cache hit must reach zero clients. A stub
 * that is deterministic anyway would let a broken cache pass a
 * "same numbers twice" test, so the counter is the check that actually binds.
 */

import type { AnalysisClient, AnalysisRequest, AnalysisResult, RawAnalysisItem } from './client.ts';
import { normaliseText } from './normalise.ts';

export const STUB_MODEL = 'claude-haiku-4-5';
export const STUB_PROMPT_VERSION = 'v1.0';

function item(fields: Partial<RawAnalysisItem> & Pick<RawAnalysisItem, 'item_text' | 'label'>): RawAnalysisItem {
  return {
    slot_guess: 'unknown',
    kcal_min: 0,
    kcal_likely: 0,
    kcal_max: 0,
    protein_g: 0,
    carbs_g: 0,
    fat_g: 0,
    detail_score: 50,
    confidence: 'medium',
    clarifying_factors: [],
    assumptions: [],
    ...fields,
  };
}

const SEMMEL = item({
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
  assumptions: ['eine Semmel, normale Scheibe Leberkäse'],
});

const KAFFEE = item({
  item_text: 'ein Kaffee',
  label: 'Kaffee',
  slot_guess: 'unknown',
  kcal_min: 2,
  kcal_likely: 12,
  kcal_max: 60,
  protein_g: 0.6,
  carbs_g: 1.2,
  fat_g: 0.6,
  detail_score: 35,
  confidence: 'medium',
  clarifying_factors: ['Milch', 'Zucker'],
  assumptions: ['schwarz oder mit einem Schuss Milch'],
});

/**
 * Keys are **normalised** input (see `normaliseText`), which is the same key the
 * cache uses — so a fixture hit and a cache hit answer the same question about
 * what "the same input" means.
 */
export const STUB_FIXTURES: Readonly<Record<string, RawAnalysisItem[]>> = {
  leberkässemmel: [SEMMEL],
  'leberkässemmel und ein kaffee': [SEMMEL, KAFFEE],

  // Composed dish described as a unit: ONE item, not meat + bread + sauce.
  'döner mit allem': [
    item({
      item_text: 'Döner mit allem',
      label: 'Döner',
      slot_guess: 'dinner',
      kcal_min: 650,
      kcal_likely: 820,
      kcal_max: 1000,
      protein_g: 45,
      carbs_g: 70,
      fat_g: 38,
      detail_score: 60,
      confidence: 'medium',
      clarifying_factors: ['Menge Sauce', 'Fleischmenge'],
      assumptions: ['komplett mit Sauce und Salat'],
    }),
  ],

  'currywurst mit pommes': [
    item({
      item_text: 'Currywurst mit Pommes',
      label: 'Currywurst mit Pommes',
      slot_guess: 'lunch',
      kcal_min: 800,
      kcal_likely: 950,
      kcal_max: 1100,
      protein_g: 28,
      carbs_g: 90,
      fat_g: 52,
      detail_score: 65,
      confidence: 'high',
      assumptions: ['Imbissportion Pommes'],
    }),
  ],

  // The "some chips" case from the prompt: wide range, low confidence, no refusal.
  'eine handvoll chips': [
    item({
      item_text: 'eine Handvoll Chips',
      label: 'Chips',
      slot_guess: 'snack',
      kcal_min: 120,
      kcal_likely: 175,
      kcal_max: 260,
      protein_g: 2,
      carbs_g: 16,
      fat_g: 11,
      detail_score: 25,
      confidence: 'low',
      clarifying_factors: ['Menge'],
      assumptions: ['25-35 g'],
    }),
  ],

  // A whole-day dump, segmented — what `mode: 'batch'` is for.
  'morgens zwei brötchen mit butter mittags schnitzel mit pommes abends noch ein bier': [
    item({
      item_text: 'zwei Brötchen mit Butter',
      label: 'Brötchen mit Butter',
      slot_guess: 'breakfast',
      kcal_min: 340,
      kcal_likely: 400,
      kcal_max: 470,
      protein_g: 10,
      carbs_g: 58,
      fat_g: 14,
      detail_score: 70,
      confidence: 'high',
      assumptions: ['je 50 g Semmel, dünn gebuttert'],
    }),
    item({
      item_text: 'Schnitzel mit Pommes',
      label: 'Schnitzel mit Pommes',
      slot_guess: 'lunch',
      kcal_min: 1000,
      kcal_likely: 1200,
      kcal_max: 1400,
      protein_g: 52,
      carbs_g: 105,
      fat_g: 62,
      detail_score: 55,
      confidence: 'medium',
      clarifying_factors: ['Portionsgröße'],
      assumptions: ['Gasthausportion'],
    }),
    item({
      item_text: 'ein Bier',
      label: 'Glas Bier',
      slot_guess: 'dinner',
      kcal_min: 190,
      kcal_likely: 215,
      kcal_max: 250,
      protein_g: 1.8,
      carbs_g: 16,
      fat_g: 0,
      detail_score: 50,
      confidence: 'high',
      assumptions: ['0,5 l'],
    }),
  ],
};

export interface StubClientOptions {
  /** Merged over the default corpus; keys are normalised on the way in. */
  fixtures?: Record<string, RawAnalysisItem[]>;
  model?: string;
  promptVersion?: string;
}

/**
 * One input and what the real model said about it — what `npm run tune` writes
 * out, and the format `fixtures/recordings/<prompt_version>.json` holds.
 */
export interface AnalysisRecording {
  text: string;
  items: RawAnalysisItem[];
}

/**
 * Turn tune's recordings into a corpus the stub can answer from.
 *
 * This is how the hand-written fixtures above get replaced by real recordings
 * without the stub learning to read files or the tests learning to depend on
 * one. Keys are normalised by the constructor, so a recording of
 * "  Currywurst mit Pommes.  " also answers tomorrow's sloppier re-typing.
 */
export function recordingsToFixtures(
  recordings: readonly AnalysisRecording[],
): Record<string, RawAnalysisItem[]> {
  return Object.fromEntries(recordings.map((recording) => [recording.text, recording.items]));
}

export class StubClient implements AnalysisClient {
  readonly model: string;
  readonly promptVersion: string;
  /** Incremented on every call that actually reaches the stub. */
  calls = 0;

  private readonly fixtures: Map<string, RawAnalysisItem[]>;

  constructor(options: StubClientOptions = {}) {
    this.model = options.model ?? STUB_MODEL;
    this.promptVersion = options.promptVersion ?? STUB_PROMPT_VERSION;
    this.fixtures = new Map(
      Object.entries({ ...STUB_FIXTURES, ...options.fixtures }).map(([key, items]) => [
        normaliseText(key),
        items,
      ]),
    );
  }

  analyze(request: AnalysisRequest): Promise<AnalysisResult> {
    this.calls += 1;

    const items = structuredClone(
      this.fixtures.get(normaliseText(request.text)) ?? [fallback(request.text)],
    );

    return Promise.resolve({
      items,
      raw_response: JSON.stringify({ items }),
      input_tokens: null,
      output_tokens: null,
      cache_read_tokens: null,
    });
  }
}

/**
 * An unfixtured input still gets an estimate, because the prompt's first rule is
 * "always produce an estimate; never refuse". Deliberately wide and
 * low-confidence — the honest answer for something nobody wrote a fixture for.
 */
function fallback(text: string): RawAnalysisItem {
  return item({
    item_text: text.trim(),
    label: text.trim(),
    slot_guess: 'unknown',
    kcal_min: 250,
    kcal_likely: 450,
    kcal_max: 750,
    protein_g: 20,
    carbs_g: 45,
    fat_g: 18,
    detail_score: 20,
    confidence: 'low',
    clarifying_factors: ['Portionsgröße'],
    assumptions: ['eine normale Portion für eine erwachsene Person'],
  });
}
