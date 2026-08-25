/**
 * The real thing: spec §4's call, behind the same `AnalysisClient` interface
 * the stub satisfies.
 *
 * Request building is a pure function on purpose. The failure this stage is
 * ordered around is not a bad estimate, it is a *400* — a parameter that Haiku
 * 4.5 requires and Sonnet 5 rejects, discovered after `CLAUDE_MODEL` was
 * swapped in production. `buildRequest` is therefore testable without a key,
 * and `models.ts` holds the facts it decides from.
 *
 * Nothing here validates an estimate. The response goes to `validate.ts` and
 * then to `analysis-service.ts`; this module's only judgement about content is
 * whether a response is *usable at all*.
 */

import Anthropic from '@anthropic-ai/sdk';

import {
  AnalysisUnavailableError,
  type AnalysisClient,
  type AnalysisRequest,
  type AnalysisResult,
  type RawAnalysisItem,
} from './client.ts';
import { capabilitiesFor } from './models.ts';
import { loadSystemPrompt } from './prompt.ts';
import { ANALYSIS_OUTPUT_SCHEMA } from './schema.ts';

/** Spec §4: the undated ID. The API rejects appended date suffixes. */
export const DEFAULT_MODEL = 'claude-haiku-4-5';

/** Bump on every prompt edit (spec §8). Must match a file in `prompts/`. */
export const DEFAULT_PROMPT_VERSION = 'v1.0';

/**
 * 4000, not 2000. A full-day batch dump of eight items at ~150 output tokens
 * each runs close to 2000, and a truncated structured output is a *broken*
 * response, not a short one — see the `stop_reason` check below.
 */
export const ANALYSIS_MAX_TOKENS = 4000;

/**
 * Invented, not specified. Long enough for a batch dump on a slow evening,
 * short enough that a hung request fails while someone is still looking at the
 * review modal. The SDK's own default is ten minutes, which is not a latency
 * anyone will wait through with a phone in their hand.
 */
export const REQUEST_TIMEOUT_MS = 60_000;

/**
 * The one seam tests inject at. Typed with the SDK's own params and response so
 * a fake cannot drift from the shape the API actually returns.
 */
export interface MessagesTransport {
  create(body: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
}

export interface BuildRequestOptions {
  model: string;
  systemPrompt: string;
  request: AnalysisRequest;
}

/**
 * Build the request for one analysis.
 *
 * Two things are load-bearing beyond the obvious:
 *
 * - **Parameters come from a capability lookup**, never unconditionally. See
 *   `models.ts` for why each field is gated the way it is.
 * - **`mode` is not sent.** It decides caching, not wording. Batch items are
 *   stored under their own `item_text` hash and served back to later *single*
 *   requests (spec §1), so a prompt that differed by mode would hand out
 *   answers produced under an instruction the asking request never used.
 */
export function buildRequest(
  options: BuildRequestOptions,
): Anthropic.MessageCreateParamsNonStreaming {
  const { model, systemPrompt, request } = options;
  const capabilities = capabilitiesFor(model);

  const body: Anthropic.MessageCreateParamsNonStreaming = {
    model,
    max_tokens: ANALYSIS_MAX_TOKENS,
    system: [
      {
        type: 'text',
        text: systemPrompt,
        // Spec §4. Note this is currently inert on Haiku 4.5, whose minimum
        // cacheable prefix is 4096 tokens against a v1.0 prompt of roughly 840
        // — it will not error, it simply will not cache until the anchor list
        // grows (spec §8 expects it to double). Marked anyway: the marker is
        // free, and the day the prompt crosses the threshold this starts
        // billing cached input at 10%.
        cache_control: { type: 'ephemeral' },
      },
    ],
    // Grammar-constrained to spec §4's schema: no parsing, no retry loop.
    output_config: { format: { type: 'json_schema', schema: ANALYSIS_OUTPUT_SCHEMA } },
    messages: [{ role: 'user', content: userContent(request) }],
  };

  // On Haiku 4.5 this is what carries principle 3; on 4.7+ it is a 400.
  if (capabilities.temperature) body.temperature = 0;

  // Only where thinking would otherwise run unasked. `effort` is not offered on
  // Haiku 4.5 at all, and lowering it is the documented way to avoid reasoning
  // cost — disabling thinking outright has its own failure modes.
  if (capabilities.effort && capabilities.thinkingOnByDefault) {
    body.output_config = { ...body.output_config, effort: 'low' };
  }

  return body;
}

/**
 * The user turn: the raw text, with the locale as spec §1's "prompt hint".
 *
 * The text is never normalised — normalisation is the cache key's business, and
 * the prompt is written for prose. The locale line is a guess about form, not
 * about content: nothing in the spec fixes the wording of the user message.
 */
function userContent(request: AnalysisRequest): string {
  return `User locale: ${request.locale}\n\n${request.text}`;
}

export interface ClaudeClientOptions {
  apiKey?: string;
  model?: string;
  promptVersion?: string;
  /** Defaults to `prompts/<promptVersion>.md`. Injected in tests. */
  systemPrompt?: string;
  /** Defaults to a real SDK client. Injected in tests. */
  transport?: MessagesTransport;
}

export class ClaudeClient implements AnalysisClient {
  readonly model: string;
  readonly promptVersion: string;

  private readonly systemPrompt: string;
  private readonly transport: MessagesTransport;

  constructor(options: ClaudeClientOptions = {}) {
    this.model = options.model ?? DEFAULT_MODEL;
    this.promptVersion = options.promptVersion ?? DEFAULT_PROMPT_VERSION;
    this.systemPrompt = options.systemPrompt ?? loadSystemPrompt(this.promptVersion);
    this.transport =
      options.transport ??
      new Anthropic({ apiKey: options.apiKey, timeout: REQUEST_TIMEOUT_MS }).messages;
  }

  async analyze(request: AnalysisRequest): Promise<AnalysisResult> {
    const body = buildRequest({
      model: this.model,
      systemPrompt: this.systemPrompt,
      request,
    });

    const startedAt = Date.now();

    let response: Anthropic.Message;
    try {
      response = await this.transport.create(body);
    } catch (cause) {
      // A network failure or an API error is not a bug here and not the user's
      // mistake — their text is still good and retrying is the right move, so
      // this surfaces as a 502 rather than a 500.
      throw new AnalysisUnavailableError(
        `Claude request failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }

    const latency = Date.now() - startedAt;

    // Spec §4: check this explicitly and do not attempt to parse the partial.
    // Grammar-constrained output that ran out of tokens is invalid JSON at
    // best and a plausible-looking half-day at worst.
    if (response.stop_reason === 'max_tokens') {
      throw new AnalysisUnavailableError(
        `Claude stopped at max_tokens (${ANALYSIS_MAX_TOKENS}); the response is truncated, not short.`,
      );
    }

    if (response.stop_reason === 'refusal') {
      throw new AnalysisUnavailableError(
        'Claude declined to answer. The text was not analysed; nothing has been logged.',
      );
    }

    return {
      items: parseItems(response),
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      cache_read_tokens: response.usage.cache_read_input_tokens,
      latency_ms: latency,
      raw_response: JSON.stringify(response),
    };
  }
}

/**
 * Pull the items out of a grammar-constrained response.
 *
 * An **empty** `items` array is passed through rather than rejected: spec §4
 * says an empty result becomes a manual proposal carrying the raw text, because
 * "a vague log is a valid log" and an error here is the app refusing to record
 * that you ate. A **missing or non-array** `items` is a different thing — the
 * grammar guarantees the key, so its absence means the response is not what it
 * claims to be.
 */
function parseItems(response: Anthropic.Message): RawAnalysisItem[] {
  const text = response.content.find((block) => block.type === 'text')?.text;

  if (text === undefined) {
    throw new AnalysisUnavailableError(
      `Claude returned no text block (stop_reason: ${String(response.stop_reason)}).`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new AnalysisUnavailableError('Claude returned a response that is not valid JSON.', {
      cause,
    });
  }

  const items = (parsed as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) {
    throw new AnalysisUnavailableError('Claude returned a response with no items array.');
  }

  return items as RawAnalysisItem[];
}
