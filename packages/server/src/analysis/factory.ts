/**
 * Which client the server runs on, decided from the environment.
 *
 * The default is the **real** one, and a missing `ANTHROPIC_API_KEY` is a boot
 * failure rather than a quiet fall back to the stub. That asymmetry is the
 * whole point of this file: a stub that silently stands in for Claude does not
 * fail, it writes hand-written fixture numbers into a real food log, where they
 * are indistinguishable from estimates. The failure mode of throwing is an app
 * that will not start; the failure mode of falling back is a history you cannot
 * trust and no way to tell which rows are affected.
 *
 * `KCAL_ANALYSIS=stub` is the explicit opt-in for local development.
 */

import { ClaudeClient, DEFAULT_MODEL } from './claude-client.ts';
import type { AnalysisClient } from './client.ts';
import { StubClient } from './stub-client.ts';

export type AnalysisClientKind = 'claude' | 'stub';

export function createAnalysisClient(env: NodeJS.ProcessEnv = process.env): AnalysisClient {
  const kind = env.KCAL_ANALYSIS ?? 'claude';

  if (kind === 'stub') {
    return new StubClient({ model: env.CLAUDE_MODEL ?? DEFAULT_MODEL });
  }

  if (kind !== 'claude') {
    throw new Error(`KCAL_ANALYSIS must be 'claude' or 'stub', got '${kind}'.`);
  }

  const apiKey = env.ANTHROPIC_API_KEY;
  if (apiKey === undefined || apiKey === '') {
    throw new Error(
      'ANTHROPIC_API_KEY is required to analyse food descriptions. ' +
        "Set it, or set KCAL_ANALYSIS=stub to run against hand-written fixtures — but note that stub estimates are indistinguishable from real ones once they are logged.",
    );
  }

  return new ClaudeClient({ apiKey, model: env.CLAUDE_MODEL });
}
