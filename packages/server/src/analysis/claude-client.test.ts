/**
 * Stage 7: the real client, tested without spending anything.
 *
 * Two halves, and the split is deliberate. **Request building is a pure
 * function** (`buildRequest`) because the thing most likely to break here is a
 * parameter that 400s on one model and is required on another — and a 400 is
 * not something you want to discover from production logs after swapping
 * `CLAUDE_MODEL`. **Response handling** runs against an injected transport, so
 * `stop_reason: 'max_tokens'` and a truncated body can be exercised as first
 * class cases rather than hoped about.
 *
 * Nothing in this file touches the network. If a test here ever needs an API
 * key, it has stopped being a unit test.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';

import { AnalysisUnavailableError, type AnalysisRequest, type RawAnalysisItem } from './client.ts';
import {
  ANALYSIS_MAX_TOKENS,
  ClaudeClient,
  DEFAULT_MODEL,
  DEFAULT_PROMPT_VERSION,
  buildRequest,
  type MessagesTransport,
} from './claude-client.ts';
import { createAnalysisClient } from './factory.ts';
import { capabilitiesFor } from './models.ts';
import { loadSystemPrompt, promptsDir } from './prompt.ts';
import { ANALYSIS_OUTPUT_SCHEMA } from './schema.ts';
import { StubClient, recordingsToFixtures } from './stub-client.ts';
import { parseLogs } from '../tune.ts';

const SYSTEM_PROMPT = loadSystemPrompt(DEFAULT_PROMPT_VERSION);

const REQUEST: AnalysisRequest = {
  text: 'Leberkässemmel und ein Kaffee',
  mode: 'single',
  locale: 'de',
};

function build(model: string, request: AnalysisRequest = REQUEST) {
  return buildRequest({ model, systemPrompt: SYSTEM_PROMPT, request });
}

/** One well-formed item, so a test can vary exactly one thing. */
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
    assumptions: [],
    ...overrides,
  };
}

/** A response shaped like the API's, so the client parses what it will parse. */
function message(overrides: Partial<Anthropic.Message> = {}): Anthropic.Message {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: DEFAULT_MODEL,
    content: [{ type: 'text', text: JSON.stringify({ items: [item()] }), citations: null }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: 900,
      output_tokens: 180,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation: null,
      inference_geo: null,
      output_tokens_details: null,
      server_tool_use: null,
      service_tier: null,
    },
    ...overrides,
  } as Anthropic.Message;
}

function transportReturning(response: Anthropic.Message): MessagesTransport & { calls: number } {
  const transport = {
    calls: 0,
    create: (_body: Anthropic.MessageCreateParamsNonStreaming) => {
      transport.calls += 1;
      return Promise.resolve(response);
    },
  };
  return transport;
}

function clientWith(response: Anthropic.Message, model = DEFAULT_MODEL): ClaudeClient {
  return new ClaudeClient({ model, systemPrompt: SYSTEM_PROMPT, transport: transportReturning(response) });
}

// ---------------------------------------------------------------------------
// the prompt lives in the repo, verbatim
// ---------------------------------------------------------------------------

describe('loadSystemPrompt', () => {
  it('loads v1.0 from prompts/', () => {
    expect(SYSTEM_PROMPT).toContain('You estimate the calorie and macronutrient content of food');
  });

  it('carries the German portion anchors — the main tuning surface (spec §8)', () => {
    expect(SYSTEM_PROMPT).toContain('GERMAN PORTION ANCHORS');
    expect(SYSTEM_PROMPT).toContain('Leberkässemmel');
  });

  it('keeps the percentile framing that RANGE_TO_SD_DIVISOR depends on', () => {
    expect(SYSTEM_PROMPT).toContain('10th and 90th percentile');
  });

  it('has no CRLF — a Windows checkout must not produce a different cache prefix', () => {
    expect(SYSTEM_PROMPT).not.toContain('\r');
  });

  it('has no markdown wrapper: the file is the prompt, byte for byte', () => {
    expect(SYSTEM_PROMPT.startsWith('You estimate')).toBe(true);
    expect(SYSTEM_PROMPT.trimEnd()).toBe(SYSTEM_PROMPT);
  });

  it('throws on an unknown version rather than sending an empty system prompt', () => {
    expect(() => loadSystemPrompt('v0.0-does-not-exist')).toThrow(/v0\.0-does-not-exist/);
  });
});

// ---------------------------------------------------------------------------
// capability lookup — the thing that stops a model swap from 400ing
// ---------------------------------------------------------------------------

describe('capabilitiesFor', () => {
  it.each([
    ['claude-haiku-4-5', true],
    ['claude-sonnet-4-6', true],
    ['claude-opus-4-6', true],
    ['claude-opus-4-7', false],
    ['claude-opus-4-8', false],
    ['claude-sonnet-5', false],
    ['claude-opus-5', false],
    ['claude-fable-5', false],
  ])('%s accepts temperature: %s', (model, accepted) => {
    expect(capabilitiesFor(model).temperature).toBe(accepted);
  });

  it('does not offer effort on Haiku 4.5 — output_config.effort errors there', () => {
    expect(capabilitiesFor('claude-haiku-4-5').effort).toBe(false);
  });

  it.each(['claude-sonnet-5', 'claude-opus-5', 'claude-fable-5'])(
    '%s runs thinking by default, so effort has to be set explicitly',
    (model) => {
      const capabilities = capabilitiesFor(model);
      expect(capabilities.thinkingOnByDefault).toBe(true);
      expect(capabilities.effort).toBe(true);
    },
  );

  it('is the other way round on Opus 4.7/4.8 — thinking is off unless asked', () => {
    expect(capabilitiesFor('claude-opus-4-8').thinkingOnByDefault).toBe(false);
  });

  it('assumes nothing about an unknown model: send only what cannot 400', () => {
    const capabilities = capabilitiesFor('claude-something-9');
    expect(capabilities.temperature).toBe(false);
    expect(capabilities.effort).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildRequest
// ---------------------------------------------------------------------------

describe('buildRequest', () => {
  it('sends temperature 0 on Haiku 4.5 — this is what carries principle 3', () => {
    expect(build('claude-haiku-4-5').temperature).toBe(0);
  });

  it.each(['claude-opus-4-7', 'claude-opus-4-8', 'claude-sonnet-5', 'claude-opus-5', 'claude-fable-5'])(
    'omits temperature entirely on %s rather than sending a value it rejects',
    (model) => {
      expect('temperature' in build(model)).toBe(false);
    },
  );

  it('omits temperature on an unknown model id', () => {
    expect('temperature' in build('claude-unreleased-7')).toBe(false);
  });

  it('does not send output_config.effort on Haiku 4.5 — it errors on this model', () => {
    const output = build('claude-haiku-4-5').output_config;
    expect(output).toBeDefined();
    expect(output && 'effort' in output).toBe(false);
  });

  it.each(['claude-sonnet-5', 'claude-opus-5', 'claude-fable-5'])(
    'sets effort low on %s, where thinking would otherwise run by default',
    (model) => {
      expect(build(model).output_config?.effort).toBe('low');
    },
  );

  it('never sends a thinking block — nothing here needs reasoning', () => {
    expect('thinking' in build('claude-opus-5')).toBe(false);
  });

  it('is max_tokens 4000, not 2000 — a full-day batch runs close to 2000', () => {
    expect(build(DEFAULT_MODEL).max_tokens).toBe(ANALYSIS_MAX_TOKENS);
    expect(ANALYSIS_MAX_TOKENS).toBe(4000);
  });

  it('marks the system block ephemeral for prompt caching', () => {
    const system = build(DEFAULT_MODEL).system;
    expect(Array.isArray(system)).toBe(true);
    const blocks = system as Anthropic.TextBlockParam[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('sends the repo prompt verbatim as the system block', () => {
    const blocks = build(DEFAULT_MODEL).system as Anthropic.TextBlockParam[];
    expect(blocks[0]?.text).toBe(SYSTEM_PROMPT);
  });

  it('constrains output to the §4 schema', () => {
    expect(build(DEFAULT_MODEL).output_config?.format).toEqual({
      type: 'json_schema',
      schema: ANALYSIS_OUTPUT_SCHEMA,
    });
  });

  it('puts the raw text in the user turn — the model reads prose, not the cache key', () => {
    const [first] = build(DEFAULT_MODEL).messages;
    expect(first?.role).toBe('user');
    expect(String(first?.content)).toContain('Leberkässemmel und ein Kaffee');
  });

  it('passes the locale through as the §1 prompt hint', () => {
    const content = String(build(DEFAULT_MODEL, { ...REQUEST, locale: 'en' }).messages[0]?.content);
    expect(content).toContain('en');
  });

  it('builds the same request for single and batch: a cached item must not depend on which mode recorded it', () => {
    expect(build(DEFAULT_MODEL, { ...REQUEST, mode: 'batch' })).toEqual(
      build(DEFAULT_MODEL, { ...REQUEST, mode: 'single' }),
    );
  });

  it('is byte-stable across calls, or the cache prefix breaks', () => {
    expect(JSON.stringify(build(DEFAULT_MODEL))).toBe(JSON.stringify(build(DEFAULT_MODEL)));
  });
});

describe('ANALYSIS_OUTPUT_SCHEMA', () => {
  it('sets additionalProperties: false on every object (spec §4)', () => {
    const objects: Record<string, unknown>[] = [];

    const walk = (node: unknown): void => {
      if (node === null || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      const record = node as Record<string, unknown>;
      if (record.type === 'object') objects.push(record);
      Object.values(record).forEach(walk);
    };

    walk(ANALYSIS_OUTPUT_SCHEMA);
    expect(objects.length).toBeGreaterThan(0);
    for (const object of objects) expect(object.additionalProperties).toBe(false);
  });

  it('requires every field the analyses table stores NOT NULL', () => {
    const items = (ANALYSIS_OUTPUT_SCHEMA.properties as Record<string, Record<string, unknown>>)
      .items;
    const required = (items.items as Record<string, unknown>).required;
    expect(required).toEqual([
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
    ]);
  });
});

// ---------------------------------------------------------------------------
// ClaudeClient — response handling
// ---------------------------------------------------------------------------

describe('ClaudeClient', () => {
  it('exposes model and promptVersion, which the cache key needs before calling', () => {
    const client = clientWith(message());
    expect(client.model).toBe(DEFAULT_MODEL);
    expect(client.promptVersion).toBe(DEFAULT_PROMPT_VERSION);
  });

  it('defaults to the undated claude-haiku-4-5 (spec §4)', () => {
    expect(DEFAULT_MODEL).toBe('claude-haiku-4-5');
  });

  it('returns the items the model produced', async () => {
    const result = await clientWith(message()).analyze(REQUEST);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.label).toBe('Leberkässemmel');
    expect(result.items[0]?.kcal_likely).toBe(590);
  });

  it('captures token usage for the run row', async () => {
    const response = message({
      usage: {
        ...message().usage,
        input_tokens: 912,
        output_tokens: 240,
        cache_read_input_tokens: 838,
      },
    });

    const result = await clientWith(response).analyze(REQUEST);
    expect(result.input_tokens).toBe(912);
    expect(result.output_tokens).toBe(240);
    expect(result.cache_read_tokens).toBe(838);
  });

  it('measures latency', async () => {
    const result = await clientWith(message()).analyze(REQUEST);
    expect(result.latency_ms).toBeGreaterThanOrEqual(0);
    expect(typeof result.latency_ms).toBe('number');
  });

  it('keeps the full response for debugging (spec §1 raw_response)', async () => {
    const result = await clientWith(message()).analyze(REQUEST);
    expect(JSON.parse(result.raw_response ?? '{}')).toMatchObject({ id: 'msg_test' });
  });

  it('sends one non-streaming request per analyze', async () => {
    const transport = transportReturning(message());
    const client = new ClaudeClient({ systemPrompt: SYSTEM_PROMPT, transport });
    await client.analyze(REQUEST);
    expect(transport.calls).toBe(1);
  });

  it('passes the built request through to the transport', async () => {
    const create = vi.fn().mockResolvedValue(message());
    const client = new ClaudeClient({ systemPrompt: SYSTEM_PROMPT, transport: { create } });
    await client.analyze(REQUEST);
    expect(create).toHaveBeenCalledWith(build(DEFAULT_MODEL));
  });

  it('refuses a truncated structured output rather than parsing the partial', async () => {
    const response = message({
      stop_reason: 'max_tokens',
      content: [{ type: 'text', text: '{"items":[{"label":"Leberkäs', citations: null }],
    });

    await expect(clientWith(response).analyze(REQUEST)).rejects.toThrow(AnalysisUnavailableError);
    await expect(clientWith(response).analyze(REQUEST)).rejects.toThrow(/max_tokens/);
  });

  it('refuses a truncated response even when the partial happens to parse', async () => {
    const response = message({ stop_reason: 'max_tokens' });
    await expect(clientWith(response).analyze(REQUEST)).rejects.toThrow(AnalysisUnavailableError);
  });

  it('surfaces a refusal rather than logging zero items', async () => {
    const response = message({ stop_reason: 'refusal', content: [] });
    await expect(clientWith(response).analyze(REQUEST)).rejects.toThrow(AnalysisUnavailableError);
  });

  it('rejects an unparseable body', async () => {
    const response = message({ content: [{ type: 'text', text: 'not json', citations: null }] });
    await expect(clientWith(response).analyze(REQUEST)).rejects.toThrow(AnalysisUnavailableError);
  });

  it('rejects a body with no items array', async () => {
    const response = message({
      content: [{ type: 'text', text: JSON.stringify({ foo: 1 }), citations: null }],
    });
    await expect(clientWith(response).analyze(REQUEST)).rejects.toThrow(AnalysisUnavailableError);
  });

  it('rejects a response carrying no text block at all', async () => {
    await expect(clientWith(message({ content: [] })).analyze(REQUEST)).rejects.toThrow(
      AnalysisUnavailableError,
    );
  });

  it('passes an empty items array through — spec §4 turns it into a manual proposal', async () => {
    const response = message({
      content: [{ type: 'text', text: JSON.stringify({ items: [] }), citations: null }],
    });
    const result = await clientWith(response).analyze(REQUEST);
    expect(result.items).toEqual([]);
  });

  it('wraps a transport failure as AnalysisUnavailableError, keeping the cause', async () => {
    const client = new ClaudeClient({
      systemPrompt: SYSTEM_PROMPT,
      transport: { create: () => Promise.reject(new Error('connection refused')) },
    });

    await expect(client.analyze(REQUEST)).rejects.toThrow(AnalysisUnavailableError);
    await expect(client.analyze(REQUEST)).rejects.toThrow(/connection refused/);
  });

  it('swapping CLAUDE_MODEL to claude-sonnet-5 builds a valid request rather than a 400', async () => {
    const create = vi.fn().mockResolvedValue(message());
    const client = new ClaudeClient({
      model: 'claude-sonnet-5',
      systemPrompt: SYSTEM_PROMPT,
      transport: { create },
    });

    await client.analyze(REQUEST);

    const body = create.mock.calls[0]?.[0] as Anthropic.MessageCreateParamsNonStreaming;
    expect(body.model).toBe('claude-sonnet-5');
    expect('temperature' in body).toBe(false);
    expect(body.output_config?.effort).toBe('low');
  });
});

// ---------------------------------------------------------------------------
// stub vs. real selection
// ---------------------------------------------------------------------------

describe('createAnalysisClient', () => {
  it('returns the stub when KCAL_ANALYSIS=stub, key or no key', () => {
    expect(createAnalysisClient({ KCAL_ANALYSIS: 'stub' })).toBeInstanceOf(StubClient);
    expect(
      createAnalysisClient({ KCAL_ANALYSIS: 'stub', ANTHROPIC_API_KEY: 'sk-ant-test' }),
    ).toBeInstanceOf(StubClient);
  });

  it('returns the real client when a key is present', () => {
    const client = createAnalysisClient({ ANTHROPIC_API_KEY: 'sk-ant-test' });
    expect(client).toBeInstanceOf(ClaudeClient);
    expect(client.model).toBe(DEFAULT_MODEL);
  });

  it('honours CLAUDE_MODEL', () => {
    const client = createAnalysisClient({
      ANTHROPIC_API_KEY: 'sk-ant-test',
      CLAUDE_MODEL: 'claude-sonnet-5',
    });
    expect(client.model).toBe('claude-sonnet-5');
  });

  it('throws without a key rather than silently serving stub numbers as real ones', () => {
    expect(() => createAnalysisClient({})).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('rejects an unknown KCAL_ANALYSIS value instead of guessing', () => {
    expect(() => createAnalysisClient({ KCAL_ANALYSIS: 'maybe' })).toThrow(/KCAL_ANALYSIS/);
  });
});

// ---------------------------------------------------------------------------
// the tuning harness
// ---------------------------------------------------------------------------

describe('parseLogs', () => {
  it('drops comments and blank lines, keeps the logs', () => {
    expect(
      parseLogs('# a comment\n\nLeberkässemmel\n   \n# another\nDöner mit allem\n'),
    ).toEqual(['Leberkässemmel', 'Döner mit allem']);
  });

  it('does not strip punctuation or case — the model reads what you typed', () => {
    expect(parseLogs('  Currywurst mit Pommes, und eine Cola!  ')).toEqual([
      'Currywurst mit Pommes, und eine Cola!',
    ]);
  });

  it('reads the checked-in fixtures file', () => {
    const logs = parseLogs(
      readFileSync(join(promptsDir(), '..', 'fixtures', 'logs.txt'), 'utf8'),
    );
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.every((log) => !log.startsWith('#'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// tune's recordings feed the stub corpus
// ---------------------------------------------------------------------------

describe('recordingsToFixtures', () => {
  it('turns recorded runs into a fixture corpus the stub can answer from', async () => {
    const recorded = item({ label: 'Aufgezeichnet', kcal_likely: 613 });
    const stub = new StubClient({
      fixtures: recordingsToFixtures([{ text: 'Leberkässemmel', items: [recorded] }]),
    });

    const result = await stub.analyze({ text: 'leberkässemmel!', mode: 'single', locale: 'de' });
    expect(result.items[0]?.label).toBe('Aufgezeichnet');
    expect(result.items[0]?.kcal_likely).toBe(613);
  });

  it('keys on normalised text, so a recording answers the sloppy re-typing too', async () => {
    const stub = new StubClient({
      fixtures: recordingsToFixtures([
        { text: '  Currywurst mit Pommes.  ', items: [item({ label: 'Currywurst' })] },
      ]),
    });

    const result = await stub.analyze({
      text: 'currywurst mit pommes',
      mode: 'single',
      locale: 'de',
    });
    expect(result.items[0]?.label).toBe('Currywurst');
  });
});
