/**
 * `POST /api/analyze` — spec §3's two-step flow, step one.
 *
 * This route persists `analysis_runs` and `analyses` and creates **no entries**.
 * That is deliberate: analyze returns proposals, the review modal makes them
 * editable, and `POST /api/entries` commits them. It is the natural moment to
 * fix "that was one sandwich, not two" before it becomes history, and it means a
 * call that goes sideways leaves junk analyses rather than junk entries.
 *
 * Abandoning the modal is therefore fine — the analyses stay, cache-warm, and
 * cost nothing the next time the same thing is typed.
 */

import type { FastifyInstance } from 'fastify';

import { assertLogDate } from './entries.ts';
import { requireUser } from '../app.ts';
import { LOG_DATE_PATTERN } from '../dates.ts';
import { ApiError } from '../errors.ts';
import { toApiAnalyzeResult } from '../serialize.ts';
import { analyzeText, type AnalyzeInput } from '../../analysis-service.ts';
import { AnalysisUnavailableError } from '../../analysis/client.ts';

/**
 * Long enough for a whole day's dump, short enough that nobody pastes a novel
 * into a call that spends money. A bound nobody specified; see spec §9, which
 * lists request size limits as something exposure would force a real answer on.
 */
const MAX_TEXT_LENGTH = 4000;

const analyzeSchema = {
  type: 'object',
  required: ['text', 'mode'],
  additionalProperties: false,
  properties: {
    text: { type: 'string', minLength: 1, maxLength: MAX_TEXT_LENGTH },
    // 'meal' is not offered here — a meal's description is analysed through
    // /api/meals, not by a client asking for the mode directly.
    mode: { type: 'string', enum: ['single', 'batch'] },
    // Spec §3 lists it. Nothing on this route uses it, because analyze creates
    // no entries and the server has no concept of a date beyond what an entry
    // carries. Validated anyway, so a client sending a broken one finds out here
    // rather than at confirm.
    date: { type: 'string', pattern: LOG_DATE_PATTERN },
  },
} as const;

interface AnalyzeBody extends AnalyzeInput {
  date?: string;
}

export function analyzeRoutes(app: FastifyInstance): void {
  app.post<{ Body: AnalyzeBody }>(
    '/analyze',
    { preHandler: app.authenticate, schema: { body: analyzeSchema } },
    async (request) => {
      const user = requireUser(request);
      const { text, mode, date } = request.body;

      if (date !== undefined) assertLogDate(date);
      // `minLength` counts characters, including the ones that are only spaces.
      if (text.trim() === '') throw ApiError.badRequest('There is nothing to analyse.');

      try {
        return toApiAnalyzeResult(await analyzeText(app.db, app.analysis, user, { text, mode }));
      } catch (error) {
        // Neither the client's mistake nor a bug here: the text is still good
        // and the right move is to retry, so it must not read as a 500.
        if (error instanceof AnalysisUnavailableError) throw ApiError.upstream(error.message);
        throw error;
      }
    },
  );
}
