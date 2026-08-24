/**
 * Stage 5: the meal library and the entries that reference it.
 *
 * The thing this stage exists to prove is the propagation contract from spec
 * §1: editing a meal's base estimate moves every non-pinned entry that
 * references it, retroactively and across dates, while `portion` stays on the
 * entry and a pinned entry holds its numbers. Everything else here — CRUD,
 * archiving, `/impact` — is in service of making that safe to do on purpose.
 *
 * As in Stage 4, everything runs through `app.inject()` against a temp-file
 * database, so routing, schema validation and the error envelope are the real
 * ones.
 */

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.ts';
import { SESSION_COOKIE, encodeSession } from './session.ts';
import { listCorrections } from '../repositories/corrections.ts';
import { getMeal } from '../repositories/meals.ts';
import { createUser, type UserRow } from '../repositories/users.ts';
import { makeAnalysis } from '../testing/fixtures.ts';
import { createTempDb, type TempDb } from '../testing/temp-db.ts';

const SECRET = 'test-session-secret-at-least-32-characters-long';

/** Three consecutive days, so "across dates" means something. */
const DAY1 = '2026-08-18';
const DAY2 = '2026-08-19';
const DAY3 = '2026-08-20';

let temp: TempDb;
let app: FastifyInstance;
let felix: UserRow;
let mara: UserRow;

beforeEach(async () => {
  temp = createTempDb();
  app = buildApp({ db: temp.db, sessionSecret: SECRET, logger: false });
  await app.ready();

  felix = createUser(temp.db, { username: 'felix', password_hash: 'x', daily_target_kcal: 2400 });
  mara = createUser(temp.db, { username: 'mara', password_hash: 'x' });
});

afterEach(async () => {
  await app.close();
  temp.cleanup();
});

function as(user: UserRow) {
  const cookies = { [SESSION_COOKIE]: app.signCookie(encodeSession(user.id)) };
  return {
    get: (url: string) => app.inject({ method: 'GET', url, cookies }),
    post: (url: string, payload?: unknown) =>
      app.inject({ method: 'POST', url, cookies, payload: payload as object }),
    patch: (url: string, payload: unknown) =>
      app.inject({ method: 'PATCH', url, cookies, payload: payload as object }),
    delete: (url: string) => app.inject({ method: 'DELETE', url, cookies }),
  };
}

interface ApiMealShape {
  id: number;
  name: string;
  archived: boolean;
  manual_kcal: number | null;
  base_analysis_id: number | null;
  kcal: { min: number; likely: number; max: number };
}

interface ApiEntryShape {
  id: number;
  meal_id: number | null;
  portion: number;
  label: string | null;
  kcal_min: number;
  kcal_likely: number;
  kcal_max: number;
  pinned: boolean;
  overridden: boolean;
}

async function addMeal(user: UserRow, fields: Record<string, unknown>): Promise<ApiMealShape> {
  const response = await as(user).post('/api/meals', {
    name: 'Leberkässemmel',
    description: 'Leberkässemmel mit Senf',
    ...fields,
  });
  expect(response.statusCode).toBe(201);
  return response.json().meal as ApiMealShape;
}

async function logMeal(
  user: UserRow,
  mealId: number,
  date: string,
  fields: Record<string, unknown> = {},
): Promise<ApiEntryShape> {
  const response = await as(user).post('/api/entries', {
    log_date: date,
    source_type: 'meal',
    meal_id: mealId,
    ...fields,
  });
  expect(response.statusCode).toBe(201);
  return response.json().entry as ApiEntryShape;
}

async function day(user: UserRow, date: string) {
  const response = await as(user).get(`/api/days/${date}`);
  expect(response.statusCode).toBe(200);
  return response.json() as {
    entries: ApiEntryShape[];
    totals: { total: number; min: number; max: number };
  };
}

/** The estimate every propagation test starts from: one portion, 400/500/700. */
function baseAnalysis() {
  return makeAnalysis(temp.db, felix.id, [400, 500, 700], { label: 'Leberkässemmel' });
}

// ---------------------------------------------------------------------------
// POST /api/meals
// ---------------------------------------------------------------------------

describe('POST /api/meals', () => {
  it('401s without a session', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/meals',
      payload: { name: 'X', description: 'x', manual_kcal: 100 },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthorized');
  });

  it('creates a manual_kcal meal without an API call, resolving as a point estimate', async () => {
    const meal = await addMeal(felix, { name: 'Porridge', manual_kcal: 420 });

    expect(meal).toMatchObject({
      name: 'Porridge',
      manual_kcal: 420,
      base_analysis_id: null,
      archived: false,
      kcal: { min: 420, likely: 420, max: 420 },
    });
  });

  it('creates a meal from an existing analysis, carrying its range', async () => {
    const analysis = baseAnalysis();

    const meal = await addMeal(felix, { base_analysis_id: analysis.id });

    expect(meal).toMatchObject({
      base_analysis_id: analysis.id,
      manual_kcal: null,
      kcal: { min: 400, likely: 500, max: 700 },
    });
  });

  it('lets manual_kcal win when both are set', async () => {
    const analysis = baseAnalysis();

    const meal = await addMeal(felix, { base_analysis_id: analysis.id, manual_kcal: 620 });

    expect(meal.kcal).toEqual({ min: 620, likely: 620, max: 620 });
  });

  it('stores portion_label as free text', async () => {
    const meal = await addMeal(felix, { manual_kcal: 420, portion_label: '1 Semmel' });

    expect((await as(felix).get(`/api/meals/${meal.id}`)).json().meal.portion_label).toBe(
      '1 Semmel',
    );
  });

  it('rejects a meal that could never resolve', async () => {
    const response = await as(felix).post('/api/meals', { name: 'Nichts', description: 'nichts' });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('bad_request');
  });

  it('rejects an analysis belonging to another user as a base', async () => {
    const analysis = makeAnalysis(temp.db, mara.id, [400, 500, 700]);

    const response = await as(felix).post('/api/meals', {
      name: 'Fremd',
      description: 'fremd',
      base_analysis_id: analysis.id,
    });

    expect(response.statusCode).toBe(400);
  });

  it.each([
    ['an unknown field', { name: 'X', description: 'x', manual_kcal: 100, user_id: 2 }],
    ['a missing name', { description: 'x', manual_kcal: 100 }],
    ['a missing description', { name: 'X', manual_kcal: 100 }],
    ['an empty name', { name: '', description: 'x', manual_kcal: 100 }],
    ['a negative manual_kcal', { name: 'X', description: 'x', manual_kcal: -1 }],
    ['a base_analysis_id that does not exist', { name: 'X', description: 'x', base_analysis_id: 9 }],
    ['reanalyze, which arrives in a later stage', { name: 'X', description: 'x', reanalyze: true }],
  ])('rejects %s', async (_label, payload) => {
    const response = await as(felix).post('/api/meals', payload);

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('bad_request');
  });
});

// ---------------------------------------------------------------------------
// GET /api/meals
// ---------------------------------------------------------------------------

describe('GET /api/meals', () => {
  it('lists the meals of the requesting user by name, case-insensitively', async () => {
    await addMeal(felix, { name: 'zwiebelkuchen', manual_kcal: 500 });
    await addMeal(felix, { name: 'Apfel', manual_kcal: 80 });
    await addMeal(felix, { name: 'Müsli', manual_kcal: 350 });

    const meals = (await as(felix).get('/api/meals')).json().meals as ApiMealShape[];

    expect(meals.map((meal) => meal.name)).toEqual(['Apfel', 'Müsli', 'zwiebelkuchen']);
  });

  it('never shows the meals of another user', async () => {
    await addMeal(felix, { manual_kcal: 500 });

    expect((await as(mara).get('/api/meals')).json().meals).toEqual([]);
  });

  it('hides archived meals by default and shows them on request', async () => {
    const kept = await addMeal(felix, { name: 'Aktiv', manual_kcal: 500 });
    const gone = await addMeal(felix, { name: 'Archiviert', manual_kcal: 300 });
    await as(felix).delete(`/api/meals/${gone.id}`);

    const active = (await as(felix).get('/api/meals')).json().meals as ApiMealShape[];
    const all = (await as(felix).get('/api/meals?include_archived=true')).json()
      .meals as ApiMealShape[];

    expect(active.map((meal) => meal.id)).toEqual([kept.id]);
    expect(all.map((meal) => meal.id)).toEqual([kept.id, gone.id]);
    expect(all.map((meal) => meal.archived)).toEqual([false, true]);
  });

  it('rejects a non-boolean include_archived', async () => {
    expect((await as(felix).get('/api/meals?include_archived=yes')).statusCode).toBe(400);
  });
});

describe('GET /api/meals/:id', () => {
  it('404s on a meal of another user rather than admitting it exists', async () => {
    const meal = await addMeal(felix, { manual_kcal: 500 });

    const response = await as(mara).get(`/api/meals/${meal.id}`);

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('not_found');
  });

  it('404s on a meal that does not exist', async () => {
    expect((await as(felix).get('/api/meals/999')).statusCode).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// PATCH / DELETE
// ---------------------------------------------------------------------------

describe('PATCH /api/meals/:id', () => {
  it('renames without touching the estimate', async () => {
    const meal = await addMeal(felix, { manual_kcal: 620 });

    const response = await as(felix).patch(`/api/meals/${meal.id}`, { name: 'Leberkäs' });

    expect(response.statusCode).toBe(200);
    expect(response.json().meal).toMatchObject({
      name: 'Leberkäs',
      kcal: { min: 620, likely: 620, max: 620 },
    });
  });

  it('swaps the base analysis for another belonging to the same user', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });
    const better = makeAnalysis(temp.db, felix.id, [500, 600, 800]);

    const response = await as(felix).patch(`/api/meals/${meal.id}`, {
      base_analysis_id: better.id,
    });

    expect(response.json().meal.kcal).toEqual({ min: 500, likely: 600, max: 800 });
  });

  it('clears the base analysis when a manual_kcal replaces it', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });

    const response = await as(felix).patch(`/api/meals/${meal.id}`, {
      base_analysis_id: null,
      manual_kcal: 550,
    });

    expect(response.json().meal).toMatchObject({
      base_analysis_id: null,
      kcal: { min: 550, likely: 550, max: 550 },
    });
  });

  it('refuses a patch that would leave the meal unresolvable', async () => {
    const meal = await addMeal(felix, { manual_kcal: 620 });

    const response = await as(felix).patch(`/api/meals/${meal.id}`, { manual_kcal: null });

    expect(response.statusCode).toBe(400);
    expect(getMeal(temp.db, meal.id)?.manual_kcal).toBe(620);
  });

  it('un-archives', async () => {
    const meal = await addMeal(felix, { manual_kcal: 620 });
    await as(felix).delete(`/api/meals/${meal.id}`);

    const response = await as(felix).patch(`/api/meals/${meal.id}`, { archived: false });

    expect(response.json().meal.archived).toBe(false);
  });

  it('rejects a base analysis belonging to another user', async () => {
    const meal = await addMeal(felix, { manual_kcal: 620 });
    const foreign = makeAnalysis(temp.db, mara.id, [400, 500, 700]);

    const response = await as(felix).patch(`/api/meals/${meal.id}`, {
      base_analysis_id: foreign.id,
    });

    expect(response.statusCode).toBe(400);
  });

  it.each([
    ['an unknown field', { calories: 500 }],
    ['reanalyze, which arrives in a later stage', { reanalyze: true }],
    ['an empty body', {}],
  ])('rejects %s', async (_label, patch) => {
    const meal = await addMeal(felix, { manual_kcal: 620 });

    const response = await as(felix).patch(`/api/meals/${meal.id}`, patch);

    expect(response.statusCode).toBe(400);
  });

  it('404s on a meal of another user', async () => {
    const meal = await addMeal(felix, { manual_kcal: 620 });

    expect((await as(mara).patch(`/api/meals/${meal.id}`, { name: 'X' })).statusCode).toBe(404);
  });
});

describe('DELETE /api/meals/:id', () => {
  it('archives rather than deleting, because history references the row', async () => {
    const meal = await addMeal(felix, { manual_kcal: 620 });

    const response = await as(felix).delete(`/api/meals/${meal.id}`);

    expect(response.statusCode).toBe(200);
    expect(response.json().meal.archived).toBe(true);
    expect(getMeal(temp.db, meal.id)).toBeDefined();
  });

  it('leaves an archived meal resolvable from history', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });
    await logMeal(felix, meal.id, DAY1, { portion: 2 });

    await as(felix).delete(`/api/meals/${meal.id}`);

    const [entry] = (await day(felix, DAY1)).entries;
    expect(entry).toMatchObject({
      label: 'Leberkässemmel',
      kcal_min: 800,
      kcal_likely: 1000,
      kcal_max: 1400,
    });
  });

  it('still propagates an edit to an archived meal', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });
    await logMeal(felix, meal.id, DAY1);
    await as(felix).delete(`/api/meals/${meal.id}`);

    await as(felix).patch(`/api/meals/${meal.id}`, { manual_kcal: 550 });

    expect((await day(felix, DAY1)).entries[0]).toMatchObject({ kcal_likely: 550 });
  });

  it('404s on a meal of another user', async () => {
    const meal = await addMeal(felix, { manual_kcal: 620 });

    expect((await as(mara).delete(`/api/meals/${meal.id}`)).statusCode).toBe(404);
    expect(getMeal(temp.db, meal.id)?.archived).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// meal entries
// ---------------------------------------------------------------------------

describe('POST /api/entries with source_type meal', () => {
  it('resolves through the meal and carries its name as the label', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });

    const entry = await logMeal(felix, meal.id, DAY1, { slot: 'lunch' });

    expect(entry).toMatchObject({
      meal_id: meal.id,
      portion: 1,
      label: 'Leberkässemmel',
      kcal_min: 400,
      kcal_likely: 500,
      kcal_max: 700,
      overridden: false,
      pinned: false,
    });
  });

  it('multiplies the meal base by portion', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });

    const entry = await logMeal(felix, meal.id, DAY1, { portion: 2 });

    expect(entry).toMatchObject({ kcal_min: 800, kcal_likely: 1000, kcal_max: 1400 });
  });

  it('multiplies a manual_kcal meal, which stays a point estimate', async () => {
    const meal = await addMeal(felix, { manual_kcal: 420 });

    const entry = await logMeal(felix, meal.id, DAY1, { portion: 1.5 });

    expect(entry).toMatchObject({ kcal_min: 630, kcal_likely: 630, kcal_max: 630 });
  });

  it('refuses to log a meal that has been archived', async () => {
    const meal = await addMeal(felix, { manual_kcal: 420 });
    await as(felix).delete(`/api/meals/${meal.id}`);

    const response = await as(felix).post('/api/entries', {
      log_date: DAY1,
      source_type: 'meal',
      meal_id: meal.id,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('bad_request');
  });

  it('refuses to log a meal belonging to another user', async () => {
    const meal = await addMeal(felix, { manual_kcal: 420 });

    const response = await as(mara).post('/api/entries', {
      log_date: DAY1,
      source_type: 'meal',
      meal_id: meal.id,
    });

    expect(response.statusCode).toBe(400);
  });

  it.each([
    ['a missing meal_id', { log_date: DAY1, source_type: 'meal' }],
    ['a kcal on a meal entry', { log_date: DAY1, source_type: 'meal', meal_id: 1, kcal_likely: 5 }],
    ['a portion of zero', { log_date: DAY1, source_type: 'meal', meal_id: 1, portion: 0 }],
    ['a meal that does not exist', { log_date: DAY1, source_type: 'meal', meal_id: 999 }],
  ])('rejects %s', async (_label, payload) => {
    const response = await as(felix).post('/api/entries', payload);

    expect(response.statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// propagation — the reason this stage exists
// ---------------------------------------------------------------------------

describe('meal propagation', () => {
  /**
   * The plan's verify step: one meal on three dates with different portions,
   * one of them pinned. Edit the base; two days move, the pinned one holds.
   */
  async function threeDays() {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });
    const first = await logMeal(felix, meal.id, DAY1);
    const second = await logMeal(felix, meal.id, DAY2, { portion: 2 });
    const pinned = await logMeal(felix, meal.id, DAY3);

    const response = await as(felix).patch(`/api/entries/${pinned.id}`, { pinned: true });
    expect(response.statusCode).toBe(200);

    return { meal, first, second, pinned };
  }

  it('moves every non-pinned entry across dates and holds the pinned one', async () => {
    const { meal } = await threeDays();
    const better = makeAnalysis(temp.db, felix.id, [500, 600, 800]);

    await as(felix).patch(`/api/meals/${meal.id}`, { base_analysis_id: better.id });

    expect((await day(felix, DAY1)).entries[0]).toMatchObject({
      kcal_min: 500,
      kcal_likely: 600,
      kcal_max: 800,
    });
    expect((await day(felix, DAY2)).entries[0]).toMatchObject({
      kcal_min: 1000,
      kcal_likely: 1200,
      kcal_max: 1600,
    });
    expect((await day(felix, DAY3)).entries[0]).toMatchObject({
      kcal_min: 400,
      kcal_likely: 500,
      kcal_max: 700,
    });
  });

  it('moves the day totals with them, and not the pinned day', async () => {
    const { meal } = await threeDays();

    expect((await day(felix, DAY1)).totals).toEqual({ total: 517, min: 364, max: 669 });
    expect((await day(felix, DAY2)).totals).toEqual({ total: 1033, min: 729, max: 1338 });

    const better = makeAnalysis(temp.db, felix.id, [500, 600, 800]);
    await as(felix).patch(`/api/meals/${meal.id}`, { base_analysis_id: better.id });

    expect((await day(felix, DAY1)).totals).toEqual({ total: 617, min: 464, max: 769 });
    expect((await day(felix, DAY2)).totals).toEqual({ total: 1233, min: 929, max: 1538 });
    expect((await day(felix, DAY3)).totals).toEqual({ total: 517, min: 364, max: 669 });
  });

  it('keeps portion on the entry — an edit never mass-edits it', async () => {
    const { meal, second } = await threeDays();

    await as(felix).patch(`/api/meals/${meal.id}`, { manual_kcal: 300 });

    const [entry] = (await day(felix, DAY2)).entries;
    expect(entry.id).toBe(second.id);
    expect(entry.portion).toBe(2);
    expect(entry.kcal_likely).toBe(600);
  });

  it('propagates a manual_kcal edit too', async () => {
    const meal = await addMeal(felix, { manual_kcal: 420 });
    await logMeal(felix, meal.id, DAY1, { portion: 2 });

    await as(felix).patch(`/api/meals/${meal.id}`, { manual_kcal: 500 });

    expect((await day(felix, DAY1)).entries[0]).toMatchObject({
      kcal_min: 1000,
      kcal_likely: 1000,
      kcal_max: 1000,
    });
  });

  it('writes no correction rows — an edit is not a calibration signal', async () => {
    const { meal } = await threeDays();

    await as(felix).patch(`/api/meals/${meal.id}`, { manual_kcal: 300 });

    expect(listCorrections(temp.db, felix.id)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// pinning
// ---------------------------------------------------------------------------

describe('pinning an entry', () => {
  it('copies the resolved values into the override columns, portion included', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });
    const entry = await logMeal(felix, meal.id, DAY1, { portion: 2 });

    const response = await as(felix).patch(`/api/entries/${entry.id}`, { pinned: true });

    expect(response.json().entry).toMatchObject({
      kcal_min: 800,
      kcal_likely: 1000,
      kcal_max: 1400,
      pinned: true,
      overridden: true,
    });
  });

  it('writes no correction — pinning is not a correction', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });
    const entry = await logMeal(felix, meal.id, DAY1);

    await as(felix).patch(`/api/entries/${entry.id}`, { pinned: true });

    expect(listCorrections(temp.db, felix.id)).toEqual([]);
  });

  it('releases the entry back to its meal when unpinned', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });
    const entry = await logMeal(felix, meal.id, DAY1);
    await as(felix).patch(`/api/entries/${entry.id}`, { pinned: true });
    await as(felix).patch(`/api/meals/${meal.id}`, { manual_kcal: 900 });

    const response = await as(felix).patch(`/api/entries/${entry.id}`, { pinned: false });

    expect(response.json().entry).toMatchObject({
      kcal_likely: 900,
      pinned: false,
      overridden: false,
    });
  });

  it('is idempotent', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });
    const entry = await logMeal(felix, meal.id, DAY1);

    await as(felix).patch(`/api/entries/${entry.id}`, { pinned: true });
    const response = await as(felix).patch(`/api/entries/${entry.id}`, { pinned: true });

    expect(response.json().entry).toMatchObject({ kcal_likely: 500, pinned: true });
  });

  it('rejects pinning a manual entry, which has nothing to pin against', async () => {
    const created = await as(felix).post('/api/entries', {
      log_date: DAY1,
      source_type: 'manual',
      kcal_likely: 350,
    });

    const response = await as(felix).patch(`/api/entries/${created.json().entry.id}`, {
      pinned: true,
    });

    expect(response.statusCode).toBe(400);
  });

  it('rejects a pin combined with a kcal, which would be two answers at once', async () => {
    const meal = await addMeal(felix, { manual_kcal: 420 });
    const entry = await logMeal(felix, meal.id, DAY1);

    const response = await as(felix).patch(`/api/entries/${entry.id}`, {
      pinned: true,
      kcal_likely: 500,
    });

    expect(response.statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// GET /api/meals/:id/impact
// ---------------------------------------------------------------------------

describe('GET /api/meals/:id/impact', () => {
  it('reports nothing for a meal that has never been logged', async () => {
    const meal = await addMeal(felix, { manual_kcal: 420 });

    const response = await as(felix).get(`/api/meals/${meal.id}/impact`);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ affected_count: 0, pinned_count: 0, date_range: null });
  });

  it('counts affected and pinned entries separately, over the affected span', async () => {
    const meal = await addMeal(felix, { base_analysis_id: baseAnalysis().id });
    await logMeal(felix, meal.id, DAY1);
    await logMeal(felix, meal.id, DAY2, { portion: 2 });
    const pinned = await logMeal(felix, meal.id, DAY3);
    await as(felix).patch(`/api/entries/${pinned.id}`, { pinned: true });

    expect((await as(felix).get(`/api/meals/${meal.id}/impact`)).json()).toEqual({
      affected_count: 2,
      pinned_count: 1,
      // DAY3 is pinned, so it is outside the span the dialog quotes.
      date_range: { from: DAY1, to: DAY2 },
    });
  });

  it('reports a null range when every entry is pinned', async () => {
    const meal = await addMeal(felix, { manual_kcal: 420 });
    const entry = await logMeal(felix, meal.id, DAY1);
    await as(felix).patch(`/api/entries/${entry.id}`, { pinned: true });

    expect((await as(felix).get(`/api/meals/${meal.id}/impact`)).json()).toEqual({
      affected_count: 0,
      pinned_count: 1,
      date_range: null,
    });
  });

  it('404s on a meal of another user', async () => {
    const meal = await addMeal(felix, { manual_kcal: 420 });

    expect((await as(mara).get(`/api/meals/${meal.id}/impact`)).statusCode).toBe(404);
  });
});
