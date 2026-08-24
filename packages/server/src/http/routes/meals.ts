/**
 * `/api/meals` — the reusable half of the data model (spec §3).
 *
 * Two shapes of meal exist. A `manual_kcal` meal is a number you already know
 * and needs no API call, which is why this stage can ship the whole library
 * before the analysis pipeline exists. A meal with a `base_analysis_id` carries
 * a real range, and editing that base is what moves history.
 *
 * Spec §3's `POST /api/meals` also describes analysing the description on
 * create, and `PATCH` a `reanalyze` flag. Both need the Claude client, so
 * neither is here yet; `base_analysis_id` is the seam they will write through,
 * and until then it is also how a client attaches an analysis it already has.
 */

import type { FastifyInstance } from 'fastify';

import { requireUser } from '../app.ts';
import { ApiError } from '../errors.ts';
import { toApiMeal, toApiMealImpact } from '../serialize.ts';
import {
  MealRuleError,
  archiveMealForUser,
  createMealForUser,
  getMealForUser,
  listMealsForUser,
  mealImpactForUser,
  patchMealForUser,
  type MealUpdate,
  type NewMealInput,
} from '../../meals-service.ts';
import type { MealRow } from '../../repositories/meals.ts';
import { resolveMealBase, resolveMealBases } from '../../resolve-day.ts';

const NAME = { type: 'string', minLength: 1, maxLength: 120 } as const;
const DESCRIPTION = { type: 'string', minLength: 1, maxLength: 2000 } as const;
const PORTION_LABEL = { type: ['string', 'null'], maxLength: 80 } as const;
const MANUAL_KCAL = { type: ['integer', 'null'], minimum: 0, maximum: 1_000_000 } as const;
const ANALYSIS_ID = { type: ['integer', 'null'], minimum: 1 } as const;

const newMealSchema = {
  type: 'object',
  required: ['name', 'description'],
  additionalProperties: false,
  properties: {
    name: NAME,
    description: DESCRIPTION,
    portion_label: PORTION_LABEL,
    // Neither is required by the schema; requiring *at least one* is a rule the
    // service owns, so that the message says why rather than naming a field.
    base_analysis_id: ANALYSIS_ID,
    manual_kcal: MANUAL_KCAL,
  },
} as const;

const patchMealSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: NAME,
    description: DESCRIPTION,
    portion_label: PORTION_LABEL,
    base_analysis_id: ANALYSIS_ID,
    manual_kcal: MANUAL_KCAL,
    archived: { type: 'boolean' },
  },
} as const;

const idParamsSchema = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[1-9][0-9]{0,15}$' } },
} as const;

// Type coercion is off (see `buildApp`), so a query parameter arrives as the
// string it is. An enum beats a truthiness check: `?include_archived=false`
// must not read as "yes".
const listQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { include_archived: { type: 'string', enum: ['true', 'false'] } },
} as const;

export function mealRoutes(app: FastifyInstance): void {
  /** A meal plus its resolved base, which is the only shape this file returns. */
  const serialize = (meal: MealRow) => toApiMeal(meal, resolveMealBase(app.db, meal));

  const rules = <T>(run: () => T): T => {
    try {
      return run();
    } catch (error) {
      if (error instanceof MealRuleError) throw ApiError.badRequest(error.message);
      throw error;
    }
  };

  app.get<{ Querystring: { include_archived?: string } }>(
    '/meals',
    { preHandler: app.authenticate, schema: { querystring: listQuerySchema } },
    (request) => {
      const user = requireUser(request);
      const meals = listMealsForUser(app.db, user.id, {
        includeArchived: request.query.include_archived === 'true',
      });

      // One query for every base analysis rather than one per meal.
      const bases = resolveMealBases(app.db, meals);
      return { meals: meals.map((meal) => toApiMeal(meal, bases.get(meal.id)!)) };
    },
  );

  app.post<{ Body: NewMealInput }>(
    '/meals',
    { preHandler: app.authenticate, schema: { body: newMealSchema } },
    (request, reply) => {
      const user = requireUser(request);
      const meal = rules(() => createMealForUser(app.db, user.id, request.body));

      void reply.status(201);
      return { meal: serialize(meal) };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/meals/:id',
    { preHandler: app.authenticate, schema: { params: idParamsSchema } },
    (request) => {
      const user = requireUser(request);
      const meal = getMealForUser(app.db, user.id, Number(request.params.id));
      if (meal === null) throw ApiError.notFound('No such meal.');

      return { meal: serialize(meal) };
    },
  );

  /**
   * The impact of an edit, for the confirmation dialog. Deliberately a separate
   * read: PATCH does not warn, it applies, and the client is expected to have
   * asked first.
   */
  app.get<{ Params: { id: string } }>(
    '/meals/:id/impact',
    { preHandler: app.authenticate, schema: { params: idParamsSchema } },
    (request) => {
      const user = requireUser(request);
      const impact = mealImpactForUser(app.db, user.id, Number(request.params.id));
      if (impact === null) throw ApiError.notFound('No such meal.');

      return toApiMealImpact(impact);
    },
  );

  app.patch<{ Params: { id: string }; Body: MealUpdate }>(
    '/meals/:id',
    { preHandler: app.authenticate, schema: { params: idParamsSchema, body: patchMealSchema } },
    (request) => {
      const user = requireUser(request);
      const meal = rules(() =>
        patchMealForUser(app.db, user.id, Number(request.params.id), request.body),
      );
      // Missing and not-yours are the same answer, as everywhere else.
      if (meal === null) throw ApiError.notFound('No such meal.');

      return { meal: serialize(meal) };
    },
  );

  /** Archives. The row survives because entries in history reference it. */
  app.delete<{ Params: { id: string } }>(
    '/meals/:id',
    { preHandler: app.authenticate, schema: { params: idParamsSchema } },
    (request) => {
      const user = requireUser(request);
      const meal = archiveMealForUser(app.db, user.id, Number(request.params.id));
      if (meal === null) throw ApiError.notFound('No such meal.');

      return { meal: serialize(meal) };
    },
  );
}
