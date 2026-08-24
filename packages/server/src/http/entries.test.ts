/**
 * Stage 4: the spine — days and entries, manual entries only. Everything here
 * runs through `app.inject()` against a temp-file database, so the routing,
 * schema validation, error envelope and session handling are the real ones.
 *
 * The things worth being paranoid about at this stage: a day total is never a
 * naive sum of mins, correcting an entry records what *Claude* said rather than
 * what the last correction said, moving an entry between days moves its
 * calories with it, and one user's day is invisible to another.
 */

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.ts';
import { SESSION_COOKIE, encodeSession } from './session.ts';
import { createEntry, getEntry } from '../repositories/entries.ts';
import { listCorrections } from '../repositories/corrections.ts';
import { createMeal } from '../repositories/meals.ts';
import { createUser, updateUser, type UserRow } from '../repositories/users.ts';
import { makeAnalysis } from '../testing/fixtures.ts';
import { createTempDb, type TempDb } from '../testing/temp-db.ts';

const SECRET = 'test-session-secret-at-least-32-characters-long';
const DAY = '2026-08-20';
const PREVIOUS_DAY = '2026-08-19';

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

/**
 * The cookie a browser would send. Signing it here rather than logging in keeps
 * these tests about entries — Stage 3 already proves the login path.
 */
function cookieFor(user: UserRow): Record<string, string> {
  const signed = app.signCookie(encodeSession(user.id));
  return { [SESSION_COOKIE]: signed };
}

function as(user: UserRow) {
  const cookies = cookieFor(user);
  return {
    get: (url: string) => app.inject({ method: 'GET', url, cookies }),
    post: (url: string, payload?: unknown) =>
      app.inject({ method: 'POST', url, cookies, payload: payload as object }),
    patch: (url: string, payload: unknown) =>
      app.inject({ method: 'PATCH', url, cookies, payload: payload as object }),
    delete: (url: string) => app.inject({ method: 'DELETE', url, cookies }),
  };
}

/** A manual entry, the only kind Stage 4's POST accepts. */
function manual(fields: Record<string, unknown>) {
  return { log_date: DAY, source_type: 'manual', ...fields };
}

async function addManual(user: UserRow, fields: Record<string, unknown>) {
  const response = await as(user).post('/api/entries', manual(fields));
  expect(response.statusCode).toBe(201);
  return response.json().entry;
}

async function day(user: UserRow, date = DAY) {
  const response = await as(user).get(`/api/days/${date}`);
  expect(response.statusCode).toBe(200);
  return response.json();
}

describe('GET /api/days/:date', () => {
  it('401s without a session', async () => {
    const response = await app.inject({ method: 'GET', url: `/api/days/${DAY}` });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthorized');
  });

  it('returns an empty day as zeros and no entries, not a 404', async () => {
    const body = await day(felix);

    expect(body).toMatchObject({
      date: DAY,
      entries: [],
      totals: { total: 0, min: 0, max: 0 },
      daily_target_kcal: 2400,
    });
  });

  it('reports the target as null when the user has not set one', async () => {
    expect((await day(mara)).daily_target_kcal).toBeNull();
  });

  it('follows the target when it changes', async () => {
    updateUser(temp.db, felix.id, { daily_target_kcal: null });

    expect((await day(felix)).daily_target_kcal).toBeNull();
  });

  it.each(['2026-13-45', '2026-02-30', 'today', '2026-8-20', '2026-08-20T00:00'])(
    'rejects %s as a date',
    async (date) => {
      const response = await as(felix).get(`/api/days/${date}`);

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('bad_request');
    },
  );

  it('accepts a leap day that exists', async () => {
    expect((await as(felix).get('/api/days/2028-02-29')).statusCode).toBe(200);
  });
});

describe('POST /api/entries', () => {
  it('creates a manual entry typed as one number as a point estimate', async () => {
    const entry = await addManual(felix, { kcal_likely: 350, slot: 'snack', note: 'Riegel' });

    expect(entry).toMatchObject({
      log_date: DAY,
      slot: 'snack',
      source_type: 'manual',
      kcal_min: 350,
      kcal_likely: 350,
      kcal_max: 350,
      note: 'Riegel',
      overridden: true,
      pinned: false,
    });
  });

  it('keeps an explicit range, sorted if it arrives out of order', async () => {
    const entry = await addManual(felix, { kcal_min: 500, kcal_likely: 350, kcal_max: 300 });

    expect(entry).toMatchObject({ kcal_min: 300, kcal_likely: 350, kcal_max: 500 });
  });

  it('accepts an array and appends within the slot in the order given', async () => {
    const response = await as(felix).post('/api/entries', [
      manual({ kcal_likely: 100, slot: 'breakfast' }),
      manual({ kcal_likely: 200, slot: 'breakfast' }),
      manual({ kcal_likely: 300, slot: 'breakfast' }),
    ]);

    expect(response.statusCode).toBe(201);
    expect(response.json().entries.map((e: { kcal_likely: number }) => e.kcal_likely)).toEqual([
      100, 200, 300,
    ]);
    expect((await day(felix)).entries.map((e: { position: number }) => e.position)).toEqual([
      0, 1, 2,
    ]);
  });

  it('positions each slot independently', async () => {
    await addManual(felix, { kcal_likely: 100, slot: 'breakfast' });
    await addManual(felix, { kcal_likely: 200, slot: 'lunch' });
    await addManual(felix, { kcal_likely: 300, slot: 'lunch' });

    expect((await day(felix)).entries.map((e: { position: number }) => e.position)).toEqual([
      0, 0, 1,
    ]);
  });

  it('creates a slotless entry, which sorts last', async () => {
    await addManual(felix, { kcal_likely: 100 });
    await addManual(felix, { kcal_likely: 200, slot: 'breakfast' });

    expect((await day(felix)).entries.map((e: { kcal_likely: number }) => e.kcal_likely)).toEqual([
      200, 100,
    ]);
  });

  it('rejects an array with a bad member without creating the good ones', async () => {
    const response = await as(felix).post('/api/entries', [
      manual({ kcal_likely: 100 }),
      manual({ kcal_likely: -5 }),
    ]);

    expect(response.statusCode).toBe(400);
    expect((await day(felix)).entries).toEqual([]);
  });

  it.each([
    ['a missing kcal_likely', manual({ note: 'nothing' })],
    ['a null kcal_likely', manual({ kcal_likely: null })],
    ['an unknown field', manual({ kcal_likely: 100, user_id: 2 })],
    ['a portion, which a manual entry ignores', manual({ kcal_likely: 100, portion: 2 })],
    ['an unknown slot', manual({ kcal_likely: 100, slot: 'brunch' })],
    ['a malformed log_date', manual({ kcal_likely: 100, log_date: '20-08-2026' })],
    ['an impossible log_date', manual({ kcal_likely: 100, log_date: '2026-02-30' })],
    ['an empty array', []],
  ])('rejects %s', async (_label, payload) => {
    const response = await as(felix).post('/api/entries', payload);

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('bad_request');
  });

  // 'meal' became valid in Stage 5 and has its own tests in `meals.test.ts`.
  // `analyzed` became a valid source_type in Stage 6; what stays rejected is an
  // analyzed entry with no analysis behind it, which is unresolvable. The
  // confirm path itself lives in `analyze.test.ts`.
  it('rejects source_type analyzed without an analysis_id', async () => {
    const response = await as(felix).post('/api/entries', {
      log_date: DAY,
      source_type: 'analyzed',
      kcal_likely: 100,
    });

    expect(response.statusCode).toBe(400);
  });

  it('401s without a session', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/entries',
      payload: manual({ kcal_likely: 100 }),
    });

    expect(response.statusCode).toBe(401);
  });
});

describe('day totals', () => {
  it('sums point estimates exactly, with no band', async () => {
    await addManual(felix, { kcal_likely: 500, slot: 'breakfast' });
    await addManual(felix, { kcal_likely: 700, slot: 'lunch' });
    await addManual(felix, { kcal_likely: 300, slot: 'snack' });

    expect((await day(felix)).totals).toEqual({ total: 1500, min: 1500, max: 1500 });
  });

  it('never sums mins to mins', async () => {
    // 500 point + (300/350/500).
    //   means    500 and (300 + 1400 + 500) / 6 = 366.667  -> 866.667 -> 867
    //   σ        0   and 200 / 2.56 = 78.125
    //   day σ    sqrt(78.125²) × 1.3 = 101.5625
    //   band     765.104 .. 968.229 -> 765 .. 968
    // A naive sum would print 800–1000, which is both narrower and wrong.
    await addManual(felix, { kcal_likely: 500, slot: 'breakfast' });
    await addManual(felix, { kcal_min: 300, kcal_likely: 350, kcal_max: 500, slot: 'lunch' });

    expect((await day(felix)).totals).toEqual({ total: 867, min: 765, max: 968 });
  });

  it('reports macro coverage as zero when nothing carries macros', async () => {
    await addManual(felix, { kcal_likely: 500 });

    expect((await day(felix)).macros).toEqual({
      protein_g: 0,
      carbs_g: 0,
      fat_g: 0,
      covered_kcal: 0,
      total_kcal: 500,
    });
  });

  it('counts an analysed entry towards macro coverage', async () => {
    const analysis = makeAnalysis(temp.db, felix.id, [200, 250, 300], {
      protein_g: 10,
      carbs_g: 20,
      fat_g: 5,
    });
    createEntry(temp.db, {
      user_id: felix.id,
      log_date: DAY,
      source_type: 'analyzed',
      analysis_id: analysis.id,
      portion: 2,
    });
    await addManual(felix, { kcal_likely: 500 });

    expect((await day(felix)).macros).toEqual({
      protein_g: 20,
      carbs_g: 40,
      fat_g: 10,
      covered_kcal: 500,
      total_kcal: 1000,
    });
  });
});

describe('PATCH /api/entries/:id', () => {
  it('keeps a point estimate a point estimate', async () => {
    const entry = await addManual(felix, { kcal_likely: 350 });

    const response = await as(felix).patch(`/api/entries/${entry.id}`, { kcal_likely: 400 });

    expect(response.statusCode).toBe(200);
    expect(response.json().entry).toMatchObject({
      kcal_min: 400,
      kcal_likely: 400,
      kcal_max: 400,
    });
  });

  it('scales min/max around the new likely, preserving relative width', async () => {
    // 300/400/600 corrected to 800: factor 2, so 600/800/1200.
    const entry = await addManual(felix, { kcal_min: 300, kcal_likely: 400, kcal_max: 600 });

    const response = await as(felix).patch(`/api/entries/${entry.id}`, { kcal_likely: 800 });

    expect(response.json().entry).toMatchObject({
      kcal_min: 600,
      kcal_likely: 800,
      kcal_max: 1200,
    });
  });

  it('lets an explicit bound overlay the scaled one', async () => {
    const entry = await addManual(felix, { kcal_min: 300, kcal_likely: 400, kcal_max: 600 });

    const response = await as(felix).patch(`/api/entries/${entry.id}`, {
      kcal_likely: 800,
      kcal_max: 900,
    });

    expect(response.json().entry).toMatchObject({
      kcal_min: 600,
      kcal_likely: 800,
      kcal_max: 900,
    });
  });

  it('scales an analysed entry around its portioned value', async () => {
    // Analysis 200/250/300 at portion 2 resolves to 400/500/600; correcting the
    // likely to 750 is a factor of 1.5 -> 600/750/900.
    const analysis = makeAnalysis(temp.db, felix.id, [200, 250, 300]);
    const row = createEntry(temp.db, {
      user_id: felix.id,
      log_date: DAY,
      source_type: 'analyzed',
      analysis_id: analysis.id,
      portion: 2,
    });

    const response = await as(felix).patch(`/api/entries/${row.id}`, { kcal_likely: 750 });

    expect(response.json().entry).toMatchObject({
      kcal_min: 600,
      kcal_likely: 750,
      kcal_max: 900,
      overridden: true,
      pinned: true,
    });
  });

  it('clears an override, returning an analysed entry to the analysis', async () => {
    const analysis = makeAnalysis(temp.db, felix.id, [200, 250, 300]);
    const row = createEntry(temp.db, {
      user_id: felix.id,
      log_date: DAY,
      source_type: 'analyzed',
      analysis_id: analysis.id,
      kcal_min: 600,
      kcal_likely: 750,
      kcal_max: 900,
    });

    const response = await as(felix).patch(`/api/entries/${row.id}`, { kcal_likely: null });

    expect(response.json().entry).toMatchObject({
      kcal_min: 200,
      kcal_likely: 250,
      kcal_max: 300,
      overridden: false,
      pinned: false,
    });
  });

  it('refuses to clear the override on a manual entry, which has nothing to fall back to', async () => {
    const entry = await addManual(felix, { kcal_likely: 350 });

    const response = await as(felix).patch(`/api/entries/${entry.id}`, { kcal_likely: null });

    expect(response.statusCode).toBe(400);
    expect(getEntry(temp.db, entry.id)!.kcal_likely).toBe(350);
  });

  it('changes the portion of an analysed entry', async () => {
    const analysis = makeAnalysis(temp.db, felix.id, [200, 250, 300]);
    const row = createEntry(temp.db, {
      user_id: felix.id,
      log_date: DAY,
      source_type: 'analyzed',
      analysis_id: analysis.id,
    });

    const response = await as(felix).patch(`/api/entries/${row.id}`, { portion: 0.5 });

    expect(response.json().entry).toMatchObject({ kcal_min: 100, kcal_likely: 125, kcal_max: 150 });
  });

  it('edits the slot and the note', async () => {
    const entry = await addManual(felix, { kcal_likely: 350, slot: 'snack' });

    const response = await as(felix).patch(`/api/entries/${entry.id}`, {
      slot: 'lunch',
      note: 'was actually lunch',
    });

    expect(response.json().entry).toMatchObject({ slot: 'lunch', note: 'was actually lunch' });
  });

  it('appends to the destination slot when the slot changes', async () => {
    await addManual(felix, { kcal_likely: 100, slot: 'lunch' });
    await addManual(felix, { kcal_likely: 200, slot: 'lunch' });
    const moved = await addManual(felix, { kcal_likely: 300, slot: 'breakfast' });

    await as(felix).patch(`/api/entries/${moved.id}`, { slot: 'lunch' });

    const entries = (await day(felix)).entries;
    expect(entries.map((e: { kcal_likely: number }) => e.kcal_likely)).toEqual([100, 200, 300]);
    expect(entries.map((e: { position: number }) => e.position)).toEqual([0, 1, 2]);
  });

  it.each([
    ['a portion of zero', { portion: 0 }],
    ['a negative portion', { portion: -1 }],
    ['a negative kcal', { kcal_likely: -10 }],
    ['an unknown field', { source_type: 'meal' }],
    ['an unknown slot', { slot: 'brunch' }],
    ['a malformed log_date', { log_date: 'yesterday' }],
    ['an empty body', {}],
  ])('rejects %s', async (_label, patch) => {
    const entry = await addManual(felix, { kcal_likely: 350 });

    const response = await as(felix).patch(`/api/entries/${entry.id}`, patch);

    expect(response.statusCode).toBe(400);
  });

  it('404s on an entry that does not exist', async () => {
    const response = await as(felix).patch('/api/entries/9999', { kcal_likely: 100 });

    expect(response.statusCode).toBe(404);
  });
});

describe('reordering', () => {
  it('moves an entry to a position and renumbers its slot', async () => {
    const first = await addManual(felix, { kcal_likely: 100, slot: 'lunch' });
    await addManual(felix, { kcal_likely: 200, slot: 'lunch' });
    await addManual(felix, { kcal_likely: 300, slot: 'lunch' });

    await as(felix).patch(`/api/entries/${first.id}`, { position: 2 });

    const entries = (await day(felix)).entries;
    expect(entries.map((e: { kcal_likely: number }) => e.kcal_likely)).toEqual([200, 300, 100]);
    expect(entries.map((e: { position: number }) => e.position)).toEqual([0, 1, 2]);
  });

  it('clamps a position past the end of the slot', async () => {
    const first = await addManual(felix, { kcal_likely: 100, slot: 'lunch' });
    await addManual(felix, { kcal_likely: 200, slot: 'lunch' });

    await as(felix).patch(`/api/entries/${first.id}`, { position: 99 });

    expect(
      (await day(felix)).entries.map((e: { kcal_likely: number }) => e.kcal_likely),
    ).toEqual([200, 100]);
  });

  it('does not disturb another slot', async () => {
    const breakfast = await addManual(felix, { kcal_likely: 50, slot: 'breakfast' });
    const first = await addManual(felix, { kcal_likely: 100, slot: 'lunch' });
    await addManual(felix, { kcal_likely: 200, slot: 'lunch' });

    await as(felix).patch(`/api/entries/${first.id}`, { position: 1 });

    expect(getEntry(temp.db, breakfast.id)!.position).toBe(0);
  });
});

describe('moving an entry to another day', () => {
  it('takes its calories with it and closes the gap it left', async () => {
    await addManual(felix, { kcal_likely: 100, slot: 'lunch' });
    const lateSnack = await addManual(felix, { kcal_likely: 250, slot: 'lunch' });
    await addManual(felix, { kcal_likely: 400, slot: 'lunch' });

    const response = await as(felix).patch(`/api/entries/${lateSnack.id}`, {
      log_date: PREVIOUS_DAY,
    });

    expect(response.json().entry).toMatchObject({ log_date: PREVIOUS_DAY, position: 0 });
    expect((await day(felix)).totals.total).toBe(500);
    expect((await day(felix, PREVIOUS_DAY)).totals.total).toBe(250);
    expect((await day(felix)).entries.map((e: { position: number }) => e.position)).toEqual([0, 1]);
  });

  it('appends after whatever is already on the destination day', async () => {
    await as(felix).post('/api/entries', manual({ kcal_likely: 100, log_date: PREVIOUS_DAY }));
    const moved = await addManual(felix, { kcal_likely: 200 });

    await as(felix).patch(`/api/entries/${moved.id}`, { log_date: PREVIOUS_DAY });

    expect(
      (await day(felix, PREVIOUS_DAY)).entries.map((e: { kcal_likely: number }) => e.kcal_likely),
    ).toEqual([100, 200]);
  });
});

describe('corrections', () => {
  function analysedEntry(portion = 1) {
    const analysis = makeAnalysis(temp.db, felix.id, [200, 250, 300], { prompt_version: 'v1.0' });
    return createEntry(temp.db, {
      user_id: felix.id,
      log_date: DAY,
      source_type: 'analyzed',
      analysis_id: analysis.id,
      portion,
    });
  }

  it('records what Claude said when an analysed entry is corrected', async () => {
    const row = analysedEntry();

    await as(felix).patch(`/api/entries/${row.id}`, { kcal_likely: 400 });

    expect(listCorrections(temp.db, felix.id)).toMatchObject([
      {
        entry_id: row.id,
        user_id: felix.id,
        original_min: 200,
        original_likely: 250,
        original_max: 300,
        corrected_likely: 400,
        prompt_version: 'v1.0',
      },
    ]);
  });

  it('records the portioned estimate, which is the number the user was looking at', async () => {
    const row = analysedEntry(2);

    await as(felix).patch(`/api/entries/${row.id}`, { kcal_likely: 700 });

    expect(listCorrections(temp.db, felix.id)[0]).toMatchObject({
      original_min: 400,
      original_likely: 500,
      original_max: 600,
      corrected_likely: 700,
    });
  });

  it('still measures Claude on the second correction, not the first one', async () => {
    const row = analysedEntry();

    await as(felix).patch(`/api/entries/${row.id}`, { kcal_likely: 400 });
    await as(felix).patch(`/api/entries/${row.id}`, { kcal_likely: 320 });

    const corrections = listCorrections(temp.db, felix.id);
    expect(corrections).toHaveLength(2);
    expect(corrections[1]).toMatchObject({
      original_min: 200,
      original_likely: 250,
      original_max: 300,
      corrected_likely: 320,
    });
  });

  it('records nothing for a manual entry — there was no estimate to correct', async () => {
    const entry = await addManual(felix, { kcal_likely: 350 });

    await as(felix).patch(`/api/entries/${entry.id}`, { kcal_likely: 400 });

    expect(listCorrections(temp.db, felix.id)).toEqual([]);
  });

  it('records nothing when only the slot or the portion changes', async () => {
    const row = analysedEntry();

    await as(felix).patch(`/api/entries/${row.id}`, { slot: 'lunch', portion: 3 });

    expect(listCorrections(temp.db, felix.id)).toEqual([]);
  });

  it('records nothing for a meal with a manual kcal, which Claude never saw', async () => {
    const meal = createMeal(temp.db, {
      user_id: felix.id,
      name: 'Porridge',
      description: 'Haferflocken mit Milch',
      manual_kcal: 420,
    });
    const row = createEntry(temp.db, {
      user_id: felix.id,
      log_date: DAY,
      source_type: 'meal',
      meal_id: meal.id,
    });

    await as(felix).patch(`/api/entries/${row.id}`, { kcal_likely: 500 });

    expect(listCorrections(temp.db, felix.id)).toEqual([]);
  });

  it('records the meal base analysis when the meal has one', async () => {
    const analysis = makeAnalysis(temp.db, felix.id, [400, 500, 700]);
    const meal = createMeal(temp.db, {
      user_id: felix.id,
      name: 'Leberkässemmel',
      description: 'Leberkässemmel mit Senf',
      base_analysis_id: analysis.id,
    });
    const row = createEntry(temp.db, {
      user_id: felix.id,
      log_date: DAY,
      source_type: 'meal',
      meal_id: meal.id,
    });

    await as(felix).patch(`/api/entries/${row.id}`, { kcal_likely: 600 });

    expect(listCorrections(temp.db, felix.id)[0]).toMatchObject({
      original_min: 400,
      original_likely: 500,
      original_max: 700,
      corrected_likely: 600,
    });
  });

  it('survives deleting the entry it describes', async () => {
    const row = analysedEntry();
    await as(felix).patch(`/api/entries/${row.id}`, { kcal_likely: 400 });

    await as(felix).delete(`/api/entries/${row.id}`);

    expect(listCorrections(temp.db, felix.id)).toMatchObject([
      { entry_id: null, corrected_likely: 400 },
    ]);
  });
});

describe('DELETE /api/entries/:id', () => {
  it('removes the entry and its calories', async () => {
    const entry = await addManual(felix, { kcal_likely: 350 });
    await addManual(felix, { kcal_likely: 150 });

    const response = await as(felix).delete(`/api/entries/${entry.id}`);

    expect(response.statusCode).toBe(200);
    expect((await day(felix)).totals.total).toBe(150);
  });

  it('404s twice over on the same entry', async () => {
    const entry = await addManual(felix, { kcal_likely: 350 });

    expect((await as(felix).delete(`/api/entries/${entry.id}`)).statusCode).toBe(200);
    expect((await as(felix).delete(`/api/entries/${entry.id}`)).statusCode).toBe(404);
  });
});

describe('POST /api/days/:date/copy-from', () => {
  it('appends the source day rather than replacing the target', async () => {
    await as(felix).post('/api/entries', [
      manual({ kcal_likely: 500, slot: 'breakfast', log_date: PREVIOUS_DAY }),
      manual({ kcal_likely: 700, slot: 'lunch', log_date: PREVIOUS_DAY }),
    ]);
    await addManual(felix, { kcal_likely: 100, slot: 'breakfast' });

    const response = await as(felix).post(`/api/days/${DAY}/copy-from`, {
      source_date: PREVIOUS_DAY,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().totals.total).toBe(1300);
    expect(
      response.json().entries.map((e: { kcal_likely: number; position: number }) => [
        e.kcal_likely,
        e.position,
      ]),
    ).toEqual([
      [100, 0],
      [500, 1],
      [700, 0],
    ]);
    // The source day is untouched.
    expect((await day(felix, PREVIOUS_DAY)).totals.total).toBe(1200);
  });

  it('copies slot, note and the override verbatim', async () => {
    await as(felix).post(
      '/api/entries',
      manual({
        log_date: PREVIOUS_DAY,
        slot: 'dinner',
        kcal_min: 300,
        kcal_likely: 400,
        kcal_max: 600,
        note: 'Reste',
      }),
    );

    await as(felix).post(`/api/days/${DAY}/copy-from`, { source_date: PREVIOUS_DAY });

    expect((await day(felix)).entries[0]).toMatchObject({
      log_date: DAY,
      slot: 'dinner',
      kcal_min: 300,
      kcal_likely: 400,
      kcal_max: 600,
      note: 'Reste',
    });
  });

  it('copies an analysed entry as a reference, keeping its portion', async () => {
    const analysis = makeAnalysis(temp.db, felix.id, [200, 250, 300]);
    createEntry(temp.db, {
      user_id: felix.id,
      log_date: PREVIOUS_DAY,
      source_type: 'analyzed',
      analysis_id: analysis.id,
      portion: 2,
    });

    await as(felix).post(`/api/days/${DAY}/copy-from`, { source_date: PREVIOUS_DAY });

    expect((await day(felix)).entries[0]).toMatchObject({
      source_type: 'analyzed',
      analysis_id: analysis.id,
      portion: 2,
      kcal_likely: 500,
    });
  });

  it('copies an empty day as a no-op rather than an error', async () => {
    const response = await as(felix).post(`/api/days/${DAY}/copy-from`, {
      source_date: PREVIOUS_DAY,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().entries).toEqual([]);
  });

  it('stacks when run twice', async () => {
    await as(felix).post('/api/entries', manual({ kcal_likely: 500, log_date: PREVIOUS_DAY }));

    await as(felix).post(`/api/days/${DAY}/copy-from`, { source_date: PREVIOUS_DAY });
    await as(felix).post(`/api/days/${DAY}/copy-from`, { source_date: PREVIOUS_DAY });

    expect((await day(felix)).totals.total).toBe(1000);
  });

  it.each([
    ['a missing source_date', {}],
    ['an impossible source_date', { source_date: '2026-02-30' }],
    ['an unknown field', { source_date: PREVIOUS_DAY, replace: true }],
  ])('rejects %s', async (_label, payload) => {
    const response = await as(felix).post(`/api/days/${DAY}/copy-from`, payload);

    expect(response.statusCode).toBe(400);
  });
});

describe('cross-user isolation', () => {
  it('does not show one user another user’s day', async () => {
    await addManual(mara, { kcal_likely: 900 });

    expect((await day(felix)).entries).toEqual([]);
    expect((await day(mara)).totals.total).toBe(900);
  });

  it('404s rather than 403s on another user’s entry, so its existence stays hidden', async () => {
    const hers = await addManual(mara, { kcal_likely: 900 });

    const patched = await as(felix).patch(`/api/entries/${hers.id}`, { kcal_likely: 1 });
    const deleted = await as(felix).delete(`/api/entries/${hers.id}`);

    expect(patched.statusCode).toBe(404);
    expect(deleted.statusCode).toBe(404);
    expect(getEntry(temp.db, hers.id)!.kcal_likely).toBe(900);
  });

  it('copies only from the caller’s own days', async () => {
    await as(mara).post('/api/entries', manual({ kcal_likely: 900, log_date: PREVIOUS_DAY }));

    await as(felix).post(`/api/days/${DAY}/copy-from`, { source_date: PREVIOUS_DAY });

    expect((await day(felix)).entries).toEqual([]);
  });

  it('writes no correction against another user', async () => {
    const hers = await addManual(mara, { kcal_likely: 900 });

    await as(felix).patch(`/api/entries/${hers.id}`, { kcal_likely: 100 });

    expect(listCorrections(temp.db, felix.id)).toEqual([]);
  });
});
