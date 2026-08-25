/**
 * `GET /api/stats` and `GET /api/export`.
 *
 * Both take their range as explicit dates and neither has a default: there is
 * no "today" on this server (spec §3), so "the last 30 days" is a range the
 * client computes and sends. A handler that filled in a missing `to` from a
 * clock would put a UTC container and a CEST phone on different months.
 */

import type { FastifyInstance } from 'fastify';

import { requireUser } from '../app.ts';
import { LOG_DATE_PATTERN, daysBetween, isValidLogDate } from '../dates.ts';
import { ApiError } from '../errors.ts';
import { toApiExport, toApiStats } from '../serialize.ts';
import { buildExport } from '../../export-service.ts';
import { nowIso } from '../../repositories/types.ts';
import { MAX_RANGE_DAYS, computeStats } from '../../stats-service.ts';

const LOG_DATE = { type: 'string', pattern: LOG_DATE_PATTERN } as const;

/**
 * `from` and `to` are both required. Spec §3 also lists a `granularity`
 * parameter; it is deliberately not accepted, and `additionalProperties: false`
 * means asking for one is a 400 rather than a silent daily answer. Everything
 * spec §5 draws in v1 — the daily chart, the 7-day line, the weekday pattern —
 * is built from daily rows, so week and month buckets have no caller yet, and
 * answering `granularity=month` with days would be worse than refusing.
 */
const statsQuerySchema = {
  type: 'object',
  required: ['from', 'to'],
  additionalProperties: false,
  properties: { from: LOG_DATE, to: LOG_DATE },
} as const;

/**
 * Everything here is optional: an export with no range is the whole history,
 * which is the common case for a backup. `format` exists because spec §3 names
 * it; JSON is the only one implemented, so anything else is a 400 rather than a
 * surprise.
 */
const exportQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { from: LOG_DATE, to: LOG_DATE, format: { type: 'string', enum: ['json'] } },
} as const;

/** The pattern only checks shape — `2026-02-30` gets past it. */
function assertLogDate(date: string): void {
  if (!isValidLogDate(date)) throw ApiError.badRequest(`'${date}' is not a calendar date.`);
}

function assertOrdered(from: string, to: string): void {
  if (daysBetween(from, to) < 0) {
    throw ApiError.badRequest(`Range runs backwards: ${from} is after ${to}.`);
  }
}

export function statsRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { from: string; to: string } }>(
    '/stats',
    { preHandler: app.authenticate, schema: { querystring: statsQuerySchema } },
    (request) => {
      const user = requireUser(request);
      const { from, to } = request.query;

      assertLogDate(from);
      assertLogDate(to);
      assertOrdered(from, to);

      const span = daysBetween(from, to) + 1;
      if (span > MAX_RANGE_DAYS) {
        throw ApiError.badRequest(
          `Range is ${span} days; the maximum is ${MAX_RANGE_DAYS}. Ask for a shorter window.`,
        );
      }

      return toApiStats(computeStats(app.db, user.id, from, to), user.daily_target_kcal);
    },
  );

  app.get<{ Querystring: { from?: string; to?: string; format?: string } }>(
    '/export',
    { preHandler: app.authenticate, schema: { querystring: exportQuerySchema } },
    (request) => {
      const user = requireUser(request);
      const { from, to } = request.query;

      if (from !== undefined) assertLogDate(from);
      if (to !== undefined) assertLogDate(to);
      if (from !== undefined && to !== undefined) assertOrdered(from, to);

      return toApiExport(buildExport(app.db, user, { from, to }), nowIso());
    },
  );
}
