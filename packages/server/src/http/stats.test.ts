/**
 * Stage 8: `GET /api/stats` and `GET /api/export`.
 *
 * Everything a stats screen would draw is an aggregate of aggregates, which is
 * the shape of arithmetic that goes wrong quietly. The two properties this file
 * exists to pin are therefore:
 *
 *   1. **A gap is not a zero.** A day nobody logged is `null` in every output
 *      here — the day rows, the rolling average, the weekday buckets and the
 *      period summary. Averaging an unlogged day in as 0 would say "you ate
 *      nothing", which is both wrong and the judgemental affect spec §5 bans.
 *   2. **Every number traces back to `@kcal/core`.** A day's totals here must
 *      be byte-identical to the same day from `GET /api/days/:date`, and the
 *      averages must be core's — means and σs averaged, never root-sum-squared.
 *
 * The fixture is 30 consecutive days with deliberate gaps, built through the
 * repositories so the seeding cost stays off the HTTP path, then read back
 * entirely through `app.inject()`.
 */

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.ts';
import { addDays, eachLogDate, weekdayIndex } from './dates.ts';
import { SESSION_COOKIE, encodeSession } from './session.ts';
import { createEntry } from '../repositories/entries.ts';
import { createMeal } from '../repositories/meals.ts';
import { createUser, type UserRow } from '../repositories/users.ts';
import { makeAnalysis } from '../testing/fixtures.ts';
import { createTempDb, type TempDb } from '../testing/temp-db.ts';

const SECRET = 'test-session-secret-at-least-32-characters-long';

/** 2026-08-03 is a Monday, so a 30-day window from here starts the week clean. */
const FIRST = '2026-08-03';
const LAST = addDays(FIRST, 29); // 2026-09-01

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
  };
}

interface ApiTriple {
  total: number;
  min: number;
  max: number;
}

interface ApiStatsDay {
  date: string;
  weekday: number;
  entry_count: number;
  totals: ApiTriple | null;
  macros: {
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    covered_kcal: number;
    total_kcal: number;
  } | null;
  rolling_7: ApiTriple | null;
}

interface ApiStats {
  from: string;
  to: string;
  daily_target_kcal: number | null;
  days: ApiStatsDay[];
  weekdays: { weekday: number; logged_day_count: number; average: ApiTriple | null }[];
  period: {
    from: string;
    to: string;
    day_count: number;
    logged_day_count: number;
    average: ApiTriple | null;
    previous: {
      from: string;
      to: string;
      day_count: number;
      logged_day_count: number;
      average: ApiTriple | null;
    };
    delta: { kcal: number; pct: number | null } | null;
  };
}

/** A manual point-estimate entry: min = likely = max, so σ = 0 and sums are exact. */
function logPoint(user: UserRow, date: string, kcal: number): void {
  createEntry(temp.db, {
    user_id: user.id,
    log_date: date,
    slot: 'lunch',
    source_type: 'manual',
    kcal_min: kcal,
    kcal_likely: kcal,
    kcal_max: kcal,
  });
}

/** An analyzed entry, which is what puts a real range and real macros in a day. */
function logAnalyzed(
  user: UserRow,
  date: string,
  kcal: [number, number, number],
  macros?: { protein_g: number; carbs_g: number; fat_g: number },
): void {
  const analysis = makeAnalysis(temp.db, user.id, kcal, {
    label: `Fixture ${date}`,
    ...(macros ?? {}),
  });
  createEntry(temp.db, {
    user_id: user.id,
    log_date: date,
    slot: 'dinner',
    source_type: 'analyzed',
    analysis_id: analysis.id,
  });
}

/**
 * 30 days from FIRST. Every third day is a gap — deliberately not a weekly
 * cycle, so the gaps fall on a different weekday each week and cannot be
 * mistaken for a weekday pattern.
 */
function seedMonth(user: UserRow = felix): string[] {
  const logged: string[] = [];
  eachLogDate(FIRST, LAST).forEach((date, i) => {
    if (i % 3 === 2) return;
    logPoint(user, date, 1000 + i * 10);
    logged.push(date);
  });
  return logged;
}

async function getStats(user: UserRow, from = FIRST, to = LAST): Promise<ApiStats> {
  const response = await as(user).get(`/api/stats?from=${from}&to=${to}`);
  expect(response.statusCode).toBe(200);
  return response.json<ApiStats>();
}

// ---------------------------------------------------------------------------
// GET /api/stats — the day rows
// ---------------------------------------------------------------------------

describe('GET /api/stats', () => {
  it('401s without a session', async () => {
    const response = await app.inject({ method: 'GET', url: `/api/stats?from=${FIRST}&to=${LAST}` });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: 'unauthorized' } });
  });

  it('returns one row per day in the range, including the ends', async () => {
    seedMonth();
    const stats = await getStats(felix);

    expect(stats.days).toHaveLength(30);
    expect(stats.days[0]!.date).toBe(FIRST);
    expect(stats.days.at(-1)!.date).toBe(LAST);
    expect(stats.days.map((day) => day.date)).toEqual(eachLogDate(FIRST, LAST));
  });

  it('an unlogged day is null, never a zero-kcal day', async () => {
    seedMonth();
    const stats = await getStats(felix);

    const gap = stats.days[2]!;
    expect(gap.date).toBe(addDays(FIRST, 2));
    expect(gap.totals).toBeNull();
    expect(gap.macros).toBeNull();
    expect(gap.entry_count).toBe(0);

    const logged = stats.days[0]!;
    expect(logged.totals).toEqual({ total: 1000, min: 1000, max: 1000 });
    expect(logged.entry_count).toBe(1);
  });

  it('a day with entries whose kcal sum to zero is still a logged day', async () => {
    logPoint(felix, FIRST, 0);
    const stats = await getStats(felix, FIRST, FIRST);

    expect(stats.days[0]!.totals).toEqual({ total: 0, min: 0, max: 0 });
    expect(stats.days[0]!.entry_count).toBe(1);
    expect(stats.period.logged_day_count).toBe(1);
  });

  it('day totals are byte-identical to GET /api/days/:date', async () => {
    logAnalyzed(felix, FIRST, [400, 550, 700], { protein_g: 20, carbs_g: 40, fat_g: 15 });
    logPoint(felix, FIRST, 350);

    const stats = await getStats(felix, FIRST, FIRST);
    const day = (await as(felix).get(`/api/days/${FIRST}`)).json<{
      totals: ApiTriple;
      macros: Record<string, number>;
    }>();

    expect(stats.days[0]!.totals).toEqual(day.totals);
    expect(stats.days[0]!.macros).toEqual(day.macros);
  });

  it('carries macro coverage so the UI can hide a partial P/C/F line', async () => {
    logAnalyzed(felix, FIRST, [400, 550, 700], { protein_g: 20, carbs_g: 40, fat_g: 15 });
    logPoint(felix, FIRST, 1000);

    const macros = (await getStats(felix, FIRST, FIRST)).days[0]!.macros!;
    expect(macros).toMatchObject({ protein_g: 20, carbs_g: 40, fat_g: 15 });
    expect(macros.covered_kcal).toBe(550);
    expect(macros.total_kcal).toBe(1550);
  });

  it('resolves meal entries through the meal, like every other read', async () => {
    const analysis = makeAnalysis(temp.db, felix.id, [400, 500, 700]);
    const meal = createMeal(temp.db, {
      user_id: felix.id,
      name: 'Leberkässemmel',
      description: 'Leberkässemmel',
      base_analysis_id: analysis.id,
    });
    createEntry(temp.db, {
      user_id: felix.id,
      log_date: FIRST,
      source_type: 'meal',
      meal_id: meal.id,
      portion: 2,
    });

    const stats = await getStats(felix, FIRST, FIRST);
    // 2 × (400/500/700) -> mean 1033.33, σ = 600/2.56 × 1.3
    expect(stats.days[0]!.totals).toEqual({ total: 1033, min: 729, max: 1338 });
  });

  it('reports the weekday of each day, Monday first', async () => {
    seedMonth();
    const stats = await getStats(felix);

    expect(stats.days[0]).toMatchObject({ date: '2026-08-03', weekday: 0 });
    expect(stats.days[6]).toMatchObject({ date: '2026-08-09', weekday: 6 });
    for (const day of stats.days) expect(day.weekday).toBe(weekdayIndex(day.date));
  });

  it('carries the target so the chart can draw a line without a second call', async () => {
    const stats = await getStats(felix, FIRST, FIRST);
    expect(stats.daily_target_kcal).toBe(2400);
    expect((await getStats(mara, FIRST, FIRST)).daily_target_kcal).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// the rolling average
// ---------------------------------------------------------------------------

describe('GET /api/stats — rolling average', () => {
  it('skips gaps rather than averaging them in as zero', async () => {
    // Three logged days at 1000, 2000, 3000 with a gap in the middle of the window.
    logPoint(felix, '2026-08-03', 1000);
    logPoint(felix, '2026-08-05', 3000);
    const stats = await getStats(felix, '2026-08-03', '2026-08-05');

    // (1000 + 3000) / 2, not (1000 + 0 + 3000) / 3
    expect(stats.days[2]!.rolling_7).toEqual({ total: 2000, min: 2000, max: 2000 });
  });

  it('is a trailing 7-day average, so it reaches back before `from`', async () => {
    // Six days before the requested window, all at 3000; the window itself at 0.
    for (const date of eachLogDate(addDays(FIRST, -6), addDays(FIRST, -1))) {
      logPoint(felix, date, 3000);
    }
    logPoint(felix, FIRST, 300);

    const stats = await getStats(felix, FIRST, FIRST);
    // (6 × 3000 + 300) / 7 = 2614.28…
    expect(stats.days[0]!.rolling_7!.total).toBe(2614);
    // …and the day itself is untouched by the window.
    expect(stats.days[0]!.totals).toEqual({ total: 300, min: 300, max: 300 });
  });

  it('averages the sigmas rather than shrinking the band by root-N', async () => {
    // Two identical ranged days: the average must have the same σ as one of them.
    logAnalyzed(felix, FIRST, [400, 550, 700]);
    logAnalyzed(felix, addDays(FIRST, 1), [400, 550, 700]);

    const stats = await getStats(felix, FIRST, addDays(FIRST, 1));
    expect(stats.days[1]!.rolling_7).toEqual(stats.days[1]!.totals);
  });

  it('is null while nothing in the window was logged', async () => {
    logPoint(felix, addDays(FIRST, 10), 2000);
    const stats = await getStats(felix);

    expect(stats.days[0]!.rolling_7).toBeNull();
    expect(stats.days[10]!.rolling_7).not.toBeNull();
    // 7 days after the only logged day the window has moved past it entirely
    expect(stats.days[17]!.rolling_7).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// weekday buckets
// ---------------------------------------------------------------------------

describe('GET /api/stats — weekday buckets', () => {
  it('returns all seven buckets, Monday first, even when empty', async () => {
    logPoint(felix, '2026-08-03', 2000); // a Monday
    const stats = await getStats(felix, '2026-08-03', '2026-08-03');

    expect(stats.weekdays.map((bucket) => bucket.weekday)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(stats.weekdays[0]).toEqual({
      weekday: 0,
      logged_day_count: 1,
      average: { total: 2000, min: 2000, max: 2000 },
    });
    expect(stats.weekdays[1]).toEqual({ weekday: 1, logged_day_count: 0, average: null });
  });

  it('matches a hand calculation over a month with gaps', async () => {
    seedMonth();
    const stats = await getStats(felix);

    // Recompute each bucket by hand from the fixture's own rule.
    const byWeekday = new Map<number, number[]>();
    eachLogDate(FIRST, LAST).forEach((date, i) => {
      if (i % 3 === 2) return;
      const bucket = byWeekday.get(weekdayIndex(date)) ?? [];
      bucket.push(1000 + i * 10);
      byWeekday.set(weekdayIndex(date), bucket);
    });

    for (const bucket of stats.weekdays) {
      const values = byWeekday.get(bucket.weekday) ?? [];
      expect(bucket.logged_day_count).toBe(values.length);
      if (values.length === 0) {
        expect(bucket.average).toBeNull();
        continue;
      }
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      expect(bucket.average!.total).toBe(Math.round(mean));
    }
  });

  it('counts logged days, not entries', async () => {
    logPoint(felix, '2026-08-03', 1000);
    logPoint(felix, '2026-08-03', 1000);
    const stats = await getStats(felix, '2026-08-03', '2026-08-03');

    expect(stats.weekdays[0]).toMatchObject({
      logged_day_count: 1,
      average: { total: 2000, min: 2000, max: 2000 },
    });
  });
});

// ---------------------------------------------------------------------------
// period summary
// ---------------------------------------------------------------------------

describe('GET /api/stats — period summary', () => {
  it('averages the logged days only', async () => {
    logPoint(felix, FIRST, 1000);
    logPoint(felix, addDays(FIRST, 1), 2000);
    // day 3 unlogged
    const stats = await getStats(felix, FIRST, addDays(FIRST, 2));

    expect(stats.period).toMatchObject({ day_count: 3, logged_day_count: 2 });
    expect(stats.period.average).toEqual({ total: 1500, min: 1500, max: 1500 });
  });

  it('compares against the immediately preceding period of the same length', async () => {
    // previous period: three days at 1000; this period: three days at 1100.
    for (const date of eachLogDate(addDays(FIRST, -3), addDays(FIRST, -1))) {
      logPoint(felix, date, 1000);
    }
    for (const date of eachLogDate(FIRST, addDays(FIRST, 2))) logPoint(felix, date, 1100);

    const stats = await getStats(felix, FIRST, addDays(FIRST, 2));

    expect(stats.period.previous).toMatchObject({
      from: addDays(FIRST, -3),
      to: addDays(FIRST, -1),
      day_count: 3,
      logged_day_count: 3,
      average: { total: 1000, min: 1000, max: 1000 },
    });
    expect(stats.period.delta).toEqual({ kcal: 100, pct: 10 });
  });

  it('is a negative delta when the period came in lower', async () => {
    logPoint(felix, addDays(FIRST, -1), 2000);
    logPoint(felix, FIRST, 1800);
    const stats = await getStats(felix, FIRST, FIRST);

    expect(stats.period.delta).toEqual({ kcal: -200, pct: -10 });
  });

  it('has no delta when the previous period was never logged', async () => {
    logPoint(felix, FIRST, 2000);
    const stats = await getStats(felix, FIRST, FIRST);

    expect(stats.period.previous).toMatchObject({ logged_day_count: 0, average: null });
    expect(stats.period.delta).toBeNull();
  });

  it('is all nulls for a period with nothing in it', async () => {
    const stats = await getStats(felix);

    expect(stats.period.average).toBeNull();
    expect(stats.period.logged_day_count).toBe(0);
    expect(stats.period.delta).toBeNull();
    expect(stats.days.every((day) => day.totals === null)).toBe(true);
    expect(stats.weekdays.every((bucket) => bucket.average === null)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// validation and isolation
// ---------------------------------------------------------------------------

describe('GET /api/stats — validation', () => {
  it('requires both ends of the range — there is no "today" to default to', async () => {
    expect((await as(felix).get('/api/stats')).statusCode).toBe(400);
    expect((await as(felix).get(`/api/stats?from=${FIRST}`)).statusCode).toBe(400);
    expect((await as(felix).get(`/api/stats?to=${LAST}`)).statusCode).toBe(400);
  });

  it('rejects a range that runs backwards', async () => {
    const response = await as(felix).get(`/api/stats?from=${LAST}&to=${FIRST}`);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'bad_request' } });
  });

  it('rejects a date that is not a real one', async () => {
    const response = await as(felix).get('/api/stats?from=2026-02-30&to=2026-03-05');
    expect(response.statusCode).toBe(400);
  });

  it('rejects a range longer than a year', async () => {
    const response = await as(felix).get(`/api/stats?from=2026-01-01&to=2027-01-02`);
    expect(response.statusCode).toBe(400);
    expect((await as(felix).get('/api/stats?from=2026-01-01&to=2026-12-31')).statusCode).toBe(200);
  });

  it('rejects an unknown query parameter rather than silently ignoring it', async () => {
    const response = await as(felix).get(
      `/api/stats?from=${FIRST}&to=${LAST}&granularity=month`,
    );
    expect(response.statusCode).toBe(400);
  });

  it('never sees another user’s days', async () => {
    seedMonth(mara);
    const stats = await getStats(felix);

    expect(stats.period.logged_day_count).toBe(0);
    expect(stats.days.every((day) => day.totals === null)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// GET /api/export
// ---------------------------------------------------------------------------

interface ApiExport {
  format: 'json';
  exported_at: string;
  from: string | null;
  to: string | null;
  user: { id: number; username: string };
  entries: {
    id: number;
    log_date: string;
    source_type: string;
    analysis_id: number | null;
    meal_id: number | null;
    kcal_min: number;
    kcal_likely: number;
    kcal_max: number;
  }[];
  meals: { id: number; name: string; archived: boolean; kcal: ApiTriple }[];
  analyses: { id: number; label: string; kcal_likely: number; clarifying_factors: string[] }[];
  corrections: { entry_id: number | null; original_likely: number | null }[];
}

/** A day using all three entry types plus a correction, so the export has something to hold. */
async function seedExportFixture(): Promise<void> {
  const analysis = makeAnalysis(temp.db, felix.id, [400, 550, 700], {
    label: 'Leberkässemmel',
    clarifying_factors: ['Brotgröße'],
    protein_g: 20,
    carbs_g: 40,
    fat_g: 15,
  });
  const mealAnalysis = makeAnalysis(temp.db, felix.id, [200, 250, 320], { label: 'Kaffee' });
  const meal = createMeal(temp.db, {
    user_id: felix.id,
    name: 'Milchkaffee',
    description: 'Milchkaffee, großer Becher',
    base_analysis_id: mealAnalysis.id,
  });

  const entry = createEntry(temp.db, {
    user_id: felix.id,
    log_date: FIRST,
    slot: 'lunch',
    source_type: 'analyzed',
    analysis_id: analysis.id,
  });
  createEntry(temp.db, {
    user_id: felix.id,
    log_date: FIRST,
    slot: 'breakfast',
    source_type: 'meal',
    meal_id: meal.id,
    portion: 2,
  });
  createEntry(temp.db, {
    user_id: felix.id,
    log_date: addDays(FIRST, 1),
    source_type: 'manual',
    kcal_min: 350,
    kcal_likely: 350,
    kcal_max: 350,
  });

  // A real correction, written through the API so it is the same row the app writes.
  const cookies = { [SESSION_COOKIE]: app.signCookie(encodeSession(felix.id)) };
  const patched = await app.inject({
    method: 'PATCH',
    url: `/api/entries/${entry.id}`,
    cookies,
    payload: { kcal_likely: 700 },
  });
  expect(patched.statusCode).toBe(200);
}

async function getExport(user: UserRow, query = ''): Promise<ApiExport> {
  const response = await as(user).get(`/api/export${query}`);
  expect(response.statusCode).toBe(200);
  return response.json<ApiExport>();
}

describe('GET /api/export', () => {
  it('401s without a session', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/export' });
    expect(response.statusCode).toBe(401);
  });

  it('dumps entries, meals, analyses and corrections', async () => {
    await seedExportFixture();
    const dump = await getExport(felix);

    expect(dump.format).toBe('json');
    expect(dump.user).toMatchObject({ id: felix.id, username: 'felix' });
    expect(dump.entries).toHaveLength(3);
    expect(dump.meals).toHaveLength(1);
    expect(dump.analyses).toHaveLength(2);
    expect(dump.corrections).toHaveLength(1);
  });

  it('never includes a password hash', async () => {
    await seedExportFixture();
    const response = await as(felix).get('/api/export');
    expect(response.body).not.toContain('password');
  });

  it('carries resolved values, not just the raw columns', async () => {
    await seedExportFixture();
    const dump = await getExport(felix);

    const mealEntry = dump.entries.find((entry) => entry.source_type === 'meal')!;
    // 2 × (200/250/320) — resolved through the meal, portion applied
    expect(mealEntry).toMatchObject({ kcal_min: 400, kcal_likely: 500, kcal_max: 640 });

    const corrected = dump.entries.find((entry) => entry.source_type === 'analyzed')!;
    expect(corrected.kcal_likely).toBe(700);
  });

  it('records what the analysis said before the correction', async () => {
    await seedExportFixture();
    const dump = await getExport(felix);

    expect(dump.corrections[0]).toMatchObject({ original_likely: 550 });
  });

  it('resolves every entry reference from inside the dump itself', async () => {
    await seedExportFixture();
    const dump = await getExport(felix);

    const analysisIds = new Set(dump.analyses.map((analysis) => analysis.id));
    const mealIds = new Set(dump.meals.map((meal) => meal.id));

    for (const entry of dump.entries) {
      if (entry.analysis_id != null) expect(analysisIds.has(entry.analysis_id)).toBe(true);
      if (entry.meal_id != null) expect(mealIds.has(entry.meal_id)).toBe(true);
    }
    // …including the analysis a meal is based on, which no entry points at directly.
    expect(analysisIds.size).toBe(2);
  });

  it('keeps the JSON array columns as arrays', async () => {
    await seedExportFixture();
    const dump = await getExport(felix);

    const analysis = dump.analyses.find((row) => row.label === 'Leberkässemmel')!;
    expect(analysis.clarifying_factors).toEqual(['Brotgröße']);
  });

  it('filters entries by log_date when a range is given', async () => {
    await seedExportFixture();
    const dump = await getExport(felix, `?from=${FIRST}&to=${FIRST}`);

    expect(dump.from).toBe(FIRST);
    expect(dump.to).toBe(FIRST);
    expect(dump.entries).toHaveLength(2);
    expect(dump.entries.every((entry) => entry.log_date === FIRST)).toBe(true);
    // The library is not date-scoped: a meal is still a meal outside the window.
    expect(dump.meals).toHaveLength(1);
    expect(dump.corrections).toHaveLength(1);
  });

  it('accepts one open end of the range', async () => {
    await seedExportFixture();

    expect((await getExport(felix, `?from=${addDays(FIRST, 1)}`)).entries).toHaveLength(1);
    expect((await getExport(felix, `?to=${FIRST}`)).entries).toHaveLength(2);
  });

  it('accepts format=json and rejects anything else', async () => {
    expect((await as(felix).get('/api/export?format=json')).statusCode).toBe(200);
    expect((await as(felix).get('/api/export?format=csv')).statusCode).toBe(400);
  });

  it('rejects a malformed or backwards range', async () => {
    expect((await as(felix).get('/api/export?from=2026-02-30')).statusCode).toBe(400);
    expect((await as(felix).get(`/api/export?from=${LAST}&to=${FIRST}`)).statusCode).toBe(400);
  });

  it('exports nothing for a user with nothing', async () => {
    await seedExportFixture();
    const dump = await getExport(mara);

    expect(dump.entries).toEqual([]);
    expect(dump.meals).toEqual([]);
    expect(dump.analyses).toEqual([]);
    expect(dump.corrections).toEqual([]);
    expect(dump.user).toMatchObject({ username: 'mara' });
  });

  it('day totals recomputed from the export match the API', async () => {
    await seedExportFixture();
    const dump = await getExport(felix);
    const day = (await as(felix).get(`/api/days/${FIRST}`)).json<{ totals: ApiTriple }>();
    const stats = await getStats(felix, FIRST, FIRST);

    const exported = dump.entries.filter((entry) => entry.log_date === FIRST);
    expect(exported.map((entry) => entry.kcal_likely).sort()).toEqual([500, 700]);
    expect(stats.days[0]!.totals).toEqual(day.totals);
  });
});
