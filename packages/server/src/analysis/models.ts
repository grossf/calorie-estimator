/**
 * What each model will accept, keyed on model ID.
 *
 * This table exists because `CLAUDE_MODEL` is meant to be swapped (spec §4) and
 * the parameters are **not** portable across generations. `temperature: 0` is
 * what carries principle 3 on Haiku 4.5; send that same field to Sonnet 5 and
 * the request 400s, so an unconditional parameter list turns a model swap into
 * an outage. Equally, `output_config.effort` errors *on Haiku 4.5* even though
 * `output_config.format` on the same object is required there.
 *
 * The rule for adding a row: state what the model accepts, not what we happen
 * to send. `buildRequest` decides what to send from these facts.
 */

export interface ModelCapabilities {
  /**
   * Sampling parameters (`temperature`, `top_p`, `top_k`) are accepted. Removed
   * on 4.7 and later, where a non-default value returns a 400.
   */
  temperature: boolean;
  /** `output_config.effort` is accepted. Errors on Haiku 4.5 and Sonnet 4.5. */
  effort: boolean;
  /**
   * Omitting `thinking` still runs thinking. True on the Claude 5 family, and
   * notably **false** on Opus 4.7/4.8, which are the exception in the other
   * direction. Where this is true, effort has to be set explicitly or every
   * estimate pays for reasoning this task has no use for.
   */
  thinkingOnByDefault: boolean;
}

/**
 * An unknown model gets the intersection of everything: send only what cannot
 * 400. A wrong guess in the permissive direction takes the app down on a model
 * swap; a wrong guess here costs determinism on a model nobody has configured
 * yet, and shows up as a missing `temperature` rather than a 400.
 */
export const UNKNOWN_MODEL_CAPABILITIES: ModelCapabilities = {
  temperature: false,
  effort: false,
  thinkingOnByDefault: false,
};

export const MODEL_CAPABILITIES: Readonly<Record<string, ModelCapabilities>> = {
  // The spec's default. Temperature works and is what makes the same input give
  // the same number; effort errors.
  'claude-haiku-4-5': { temperature: true, effort: false, thinkingOnByDefault: false },

  // 4.6 generation: sampling still accepted, effort available, thinking opt-in.
  'claude-sonnet-4-6': { temperature: true, effort: true, thinkingOnByDefault: false },
  'claude-opus-4-6': { temperature: true, effort: true, thinkingOnByDefault: false },

  // 4.7+: sampling parameters removed outright.
  'claude-opus-4-7': { temperature: false, effort: true, thinkingOnByDefault: false },
  'claude-opus-4-8': { temperature: false, effort: true, thinkingOnByDefault: false },

  // Claude 5: no sampling, and thinking runs unless effort says otherwise.
  'claude-sonnet-5': { temperature: false, effort: true, thinkingOnByDefault: true },
  'claude-opus-5': { temperature: false, effort: true, thinkingOnByDefault: true },
  'claude-fable-5': { temperature: false, effort: true, thinkingOnByDefault: true },
};

export function capabilitiesFor(model: string): ModelCapabilities {
  return MODEL_CAPABILITIES[model] ?? UNKNOWN_MODEL_CAPABILITIES;
}

/**
 * Whether determinism still rests on the sampler for this model.
 *
 * Where this is false the analyses cache is the *only* thing holding principle
 * 3 — identical inputs still return identical stored numbers, but genuinely new
 * inputs no longer come back reproducibly. Spec §4 says to record that in
 * `docs/log.md` if the model is ever switched; this is the predicate that tells
 * you it happened.
 */
export function hasSamplerDeterminism(model: string): boolean {
  return capabilitiesFor(model).temperature;
}
