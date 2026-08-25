/**
 * Spec §4's output schema, verbatim, as a grammar for structured outputs.
 *
 * Passed as `output_config.format` so the response is grammar-constrained to
 * this shape — no parsing heuristics, no retry loop around a model that wrapped
 * its JSON in prose. Every object carries `additionalProperties: false`, which
 * the API requires.
 *
 * What the grammar does **not** give you is semantics: it guarantees an integer
 * in `kcal_min`, not that the integer is below `kcal_likely`, and the docs are
 * explicit that numeric range constraints are not reliably enforced. That is
 * why `validate.ts` exists and why nothing here tries to express a bound.
 */

export const ANALYSIS_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          item_text: { type: 'string' },
          label: { type: 'string' },
          slot_guess: {
            type: 'string',
            enum: ['breakfast', 'lunch', 'dinner', 'snack', 'unknown'],
          },
          kcal_min: { type: 'integer' },
          kcal_likely: { type: 'integer' },
          kcal_max: { type: 'integer' },
          protein_g: { type: 'number' },
          carbs_g: { type: 'number' },
          fat_g: { type: 'number' },
          detail_score: { type: 'integer' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          clarifying_factors: { type: 'array', items: { type: 'string' } },
          assumptions: { type: 'array', items: { type: 'string' } },
        },
        required: [
          'item_text',
          'label',
          'slot_guess',
          'kcal_min',
          'kcal_likely',
          'kcal_max',
          'protein_g',
          'carbs_g',
          'fat_g',
          'detail_score',
          'confidence',
          'clarifying_factors',
          'assumptions',
        ],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};
