/**
 * `GET /api/days/:date` and `POST /api/days/:date/copy-from`.
 *
 * The date is always a path parameter and is never defaulted. There is no
 * "today" on this server — the browser computes it and sends it (spec §3), and
 * a route that fell back to a clock would put a UTC container and a CEST phone
 * on different days after 22:00 local, which is the exact bug the rule exists
 * to prevent.
 */

import type { FastifyInstance } from 'fastify';

import { assertLogDate } from './entries.ts';
import { requireUser } from '../app.ts';
import { LOG_DATE_PATTERN } from '../dates.ts';
import { toApiDay } from '../serialize.ts';
import { copyDay } from '../../entries-service.ts';
import { resolveDay } from '../../resolve-day.ts';

const dateParamsSchema = {
  type: 'object',
  required: ['date'],
  properties: { date: { type: 'string', pattern: LOG_DATE_PATTERN } },
} as const;

const copyFromSchema = {
  type: 'object',
  required: ['source_date'],
  additionalProperties: false,
  properties: { source_date: { type: 'string', pattern: LOG_DATE_PATTERN } },
} as const;

export function dayRoutes(app: FastifyInstance): void {
  app.get<{ Params: { date: string } }>(
    '/days/:date',
    { preHandler: app.authenticate, schema: { params: dateParamsSchema } },
    (request) => {
      const user = requireUser(request);
      assertLogDate(request.params.date);

      return toApiDay(resolveDay(app.db, user.id, request.params.date), user.daily_target_kcal);
    },
  );

  app.post<{ Params: { date: string }; Body: { source_date: string } }>(
    '/days/:date/copy-from',
    {
      preHandler: app.authenticate,
      schema: { params: dateParamsSchema, body: copyFromSchema },
    },
    (request) => {
      const user = requireUser(request);
      const { date } = request.params;
      const { source_date: source } = request.body;

      assertLogDate(date);
      assertLogDate(source);

      // Appends, never replaces. An empty source day is a no-op rather than an
      // error — "repeat a day" that finds nothing to repeat is not a failure.
      copyDay(app.db, user.id, date, source);

      return toApiDay(resolveDay(app.db, user.id, date), user.daily_target_kcal);
    },
  );
}
