/**
 * `POST /api/entries`, `PATCH /api/entries/:id`, `DELETE /api/entries/:id`.
 *
 * `source_type` is a closed set on purpose: manual entries since Stage 4, meal
 * references since Stage 5, analyzed entries — the bulk-confirm of an analyze
 * run — since Stage 6. An entry the server cannot resolve is an entry that
 * cannot be created.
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
  createEntries,
  deleteEntryForUser,
  patchEntry,
  type EntryUpdate,
  type NewEntryInput,
} from '../../entries-service.ts';
import { resolveEntryRow, resolveEntryRows } from '../../resolve-day.ts';
import { SLOTS } from '../../repositories/types.ts';

/** Nobody eats a million calories, and nobody eats a negative number of them. */
const KCAL = { type: 'integer', minimum: 0, maximum: 1_000_000 } as const;
const NULLABLE_KCAL = { type: ['integer', 'null'], minimum: 0, maximum: 1_000_000 } as const;
const SLOT = { type: ['string', 'null'], enum: [...SLOTS, null] } as const;
const LOG_DATE = { type: 'string', pattern: LOG_DATE_PATTERN } as const;

const NOTE = { type: ['string', 'null'], maxLength: 500 } as const;
const PORTION = { type: 'number', exclusiveMinimum: 0, maximum: 100 } as const;

const manualEntrySchema = {
  type: 'object',
  required: ['log_date', 'source_type', 'kcal_likely'],
  additionalProperties: false,
  properties: {
    log_date: LOG_DATE,
    slot: SLOT,
    source_type: { const: 'manual' },
    kcal_min: KCAL,
    kcal_likely: KCAL,
    kcal_max: KCAL,
    note: NOTE,
  },
} as const;

/**
 * A meal entry stores no kcal — that is what makes a meal edit reach it later,
 * so accepting one here would silently create a pinned entry. Pinning is an
 * explicit `PATCH {pinned: true}` instead.
 */
const mealEntrySchema = {
  type: 'object',
  required: ['log_date', 'source_type', 'meal_id'],
  additionalProperties: false,
  properties: {
    log_date: LOG_DATE,
    slot: SLOT,
    source_type: { const: 'meal' },
    meal_id: { type: 'integer', minimum: 1 },
    portion: PORTION,
    note: NOTE,
  },
} as const;

/**
 * A confirmed analyze proposal. This branch *does* take kcal, unlike the meal
 * one: the review modal is where a number gets fixed before it enters history,
 * and the service writes the correction that edit owes. Sending the number back
 * unchanged is not an edit and leaves the entry tracking its analysis.
 */
const analyzedEntrySchema = {
  type: 'object',
  required: ['log_date', 'source_type', 'analysis_id'],
  additionalProperties: false,
  properties: {
    log_date: LOG_DATE,
    slot: SLOT,
    source_type: { const: 'analyzed' },
    analysis_id: { type: 'integer', minimum: 1 },
    portion: PORTION,
    kcal_min: KCAL,
    kcal_likely: KCAL,
    kcal_max: KCAL,
    note: NOTE,
  },
} as const;

// Discriminated by a `const` on each branch, so exactly one can ever match and
// each entry type's fields stay off the others.
const newEntrySchema = { oneOf: [manualEntrySchema, mealEntrySchema, analyzedEntrySchema] } as const;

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
    portion: PORTION,
    // An explicit null on `kcal_likely` clears the override — that is how a
    // pinned entry is released back to its meal or its analysis.
    kcal_min: NULLABLE_KCAL,
    kcal_likely: NULLABLE_KCAL,
    kcal_max: NULLABLE_KCAL,
    // The same freeze and release, said as the button says it. Unlike a kcal
    // edit it writes no correction row — see `applyPinPatch`.
    pinned: { type: 'boolean' },
    note: NOTE,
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

/** One entry or many; the response mirrors whichever the client sent. */
type PostEntriesBody = NewEntryInput | NewEntryInput[];

export function entryRoutes(app: FastifyInstance): void {
  app.post<{ Body: PostEntriesBody }>(
    '/entries',
    { preHandler: app.authenticate, schema: { body: postEntriesSchema } },
    (request, reply) => {
      const user = requireUser(request);
      const body: PostEntriesBody = request.body;
      const bulk = Array.isArray(body);
      const inputs: NewEntryInput[] = bulk ? body : [body];

      for (const input of inputs) assertLogDate(input.log_date);

      let rows;
      try {
        rows = createEntries(app.db, user.id, inputs);
      } catch (error) {
        if (error instanceof EntryRuleError) throw ApiError.badRequest(error.message);
        throw error;
      }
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
