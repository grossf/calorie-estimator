/**
 * `POST /api/entries`, `PATCH /api/entries/:id`, `DELETE /api/entries/:id`.
 *
 * Stage 4 is manual entries only — `source_type` is a one-value enum here on
 * purpose. Meal references arrive in Stage 5 and the bulk-confirm of an analyze
 * run in Stage 6; until then, an entry the server cannot resolve is an entry
 * that cannot be created.
 *
 * Everything past validation lives in `entries-service.ts`. These handlers own
 * schemas and status codes and nothing else.
 */

import type { FastifyInstance } from 'fastify';

import { requireUser } from '../app.ts';
import { LOG_DATE_PATTERN, isValidLogDate } from '../dates.ts';
import { ApiError } from '../errors.ts';
import {
  EntryRuleError,
  createManualEntries,
  deleteEntryForUser,
  patchEntry,
  type EntryUpdate,
  type ManualEntryInput,
} from '../../entries-service.ts';
import { resolveEntryRow, resolveEntryRows } from '../../resolve-day.ts';
import { SLOTS } from '../../repositories/types.ts';

/** Nobody eats a million calories, and nobody eats a negative number of them. */
const KCAL = { type: 'integer', minimum: 0, maximum: 1_000_000 } as const;
const NULLABLE_KCAL = { type: ['integer', 'null'], minimum: 0, maximum: 1_000_000 } as const;
const SLOT = { type: ['string', 'null'], enum: [...SLOTS, null] } as const;
const LOG_DATE = { type: 'string', pattern: LOG_DATE_PATTERN } as const;

const newEntrySchema = {
  type: 'object',
  required: ['log_date', 'source_type', 'kcal_likely'],
  additionalProperties: false,
  properties: {
    log_date: LOG_DATE,
    slot: SLOT,
    // Stages 5 and 6 widen this. Until then the enum is the thing keeping an
    // unresolvable entry out of the table.
    source_type: { type: 'string', enum: ['manual'] },
    kcal_min: KCAL,
    kcal_likely: KCAL,
    kcal_max: KCAL,
    note: { type: ['string', 'null'], maxLength: 500 },
  },
} as const;

const postEntriesSchema = {
  oneOf: [newEntrySchema, { type: 'array', minItems: 1, maxItems: 50, items: newEntrySchema }],
} as const;

const patchEntrySchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    log_date: LOG_DATE,
    slot: SLOT,
    position: { type: 'integer', minimum: 0 },
    portion: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
    // An explicit null on `kcal_likely` clears the override — that is how a
    // pinned entry is released back to its meal or its analysis.
    kcal_min: NULLABLE_KCAL,
    kcal_likely: NULLABLE_KCAL,
    kcal_max: NULLABLE_KCAL,
    note: { type: ['string', 'null'], maxLength: 500 },
  },
} as const;

// A string, not an integer: type coercion is off (see `buildApp`), so a path
// parameter arrives as what it is and the route converts it.
const idParamsSchema = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[1-9][0-9]{0,15}$' } },
} as const;

/**
 * The pattern above only checks the shape: `2026-02-30` matches it and is not a
 * day. Nothing here asks what day it is — the client owns "today" (spec §3).
 */
export function assertLogDate(value: string): void {
  if (!isValidLogDate(value)) {
    throw ApiError.badRequest(`${value} is not a calendar date. Expected YYYY-MM-DD.`);
  }
}

interface NewEntryBody extends ManualEntryInput {
  source_type: 'manual';
}

/** One entry or many; the response mirrors whichever the client sent. */
type PostEntriesBody = NewEntryBody | NewEntryBody[];

export function entryRoutes(app: FastifyInstance): void {
  app.post<{ Body: PostEntriesBody }>(
    '/entries',
    { preHandler: app.authenticate, schema: { body: postEntriesSchema } },
    (request, reply) => {
      const user = requireUser(request);
      const body: PostEntriesBody = request.body;
      const bulk = Array.isArray(body);
      const inputs: NewEntryBody[] = bulk ? body : [body];

      for (const input of inputs) assertLogDate(input.log_date);

      const rows = createManualEntries(app.db, user.id, inputs);
      const entries = resolveEntryRows(app.db, rows);

      void reply.status(201);
      return bulk ? { entries } : { entry: entries[0] };
    },
  );

  app.patch<{ Params: { id: string }; Body: EntryUpdate }>(
    '/entries/:id',
    {
      preHandler: app.authenticate,
      schema: { params: idParamsSchema, body: patchEntrySchema },
    },
    (request) => {
      const user = requireUser(request);
      if (request.body.log_date !== undefined) assertLogDate(request.body.log_date);

      let row;
      try {
        row = patchEntry(app.db, user.id, Number(request.params.id), request.body);
      } catch (error) {
        if (error instanceof EntryRuleError) throw ApiError.badRequest(error.message);
        throw error;
      }

      // Missing and not-yours are the same answer: probing ids must not reveal
      // that another user has an entry there.
      if (row === null) throw ApiError.notFound('No such entry.');
      return { entry: resolveEntryRow(app.db, row) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/entries/:id',
    { preHandler: app.authenticate, schema: { params: idParamsSchema } },
    (request) => {
      const user = requireUser(request);
      if (!deleteEntryForUser(app.db, user.id, Number(request.params.id))) {
        throw ApiError.notFound('No such entry.');
      }
      return { ok: true };
    },
  );
}
