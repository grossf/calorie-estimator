/**
 * The system prompt, loaded from `prompts/<version>.md` in the repo.
 *
 * Spec §8 asks for each version's full text to live under `prompts/` rather
 * than only in code, so that a `prompt_version` recorded against a stored
 * analysis can actually be read back three months later. The file **is** the
 * prompt — no front matter, no markdown wrapper, nothing to strip — because any
 * parsing rule between the file and the request is a way for the two to drift.
 *
 * Two normalisations happen on load, both of them about the prompt cache:
 * CRLF becomes LF, and trailing whitespace goes. Caching is a byte-exact prefix
 * match, so a Windows checkout and a Linux container must not produce two
 * different system blocks for the same `prompt_version`.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Repo root's `prompts/`, or `KCAL_PROMPTS_DIR` — the image built in Stage 15
 * will not have the source tree's layout.
 */
export function promptsDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.KCAL_PROMPTS_DIR;
  if (override !== undefined && override !== '') return resolve(override);

  // src/analysis/ -> src/ -> server/ -> packages/ -> repo root
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', '..', '..', 'prompts');
}

const cache = new Map<string, string>();

/**
 * Read and cache one prompt version. Throws rather than falling back to an
 * empty or default prompt: an estimator running on a silently-missing system
 * prompt would still return numbers, and they would be wrong in a way nothing
 * downstream could detect.
 */
export function loadSystemPrompt(version: string, env: NodeJS.ProcessEnv = process.env): string {
  const cached = cache.get(version);
  if (cached !== undefined) return cached;

  const path = join(promptsDir(env), `${version}.md`);

  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (cause) {
    throw new Error(
      `No prompt file for version ${version} at ${path}. ` +
        'Prompt versions are checked into prompts/ (spec §8).',
      { cause },
    );
  }

  const prompt = raw.replace(/\r\n/g, '\n').trimEnd();
  if (prompt === '') throw new Error(`Prompt file for version ${version} at ${path} is empty.`);

  cache.set(version, prompt);
  return prompt;
}
