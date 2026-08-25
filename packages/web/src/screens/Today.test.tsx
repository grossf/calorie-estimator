// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Today } from './Today.tsx';
import { makeStubClient, offline, unauthorized } from '../testing/client.ts';
import { makeDay, makeEntry, makeUser } from '../testing/fixtures.ts';
import type { ApiDay, LogDate, PublicUser } from '../api/types.ts';

afterEach(cleanup);

const TODAY: LogDate = '2026-08-20';

interface Overrides {
  user?: PublicUser;
  onUnauthenticated?: () => void;
  onLogout?: () => void;
}

function renderToday(
  days: Record<LogDate, ApiDay> | ((date: LogDate) => Promise<ApiDay>),
  overrides: Overrides = {},
) {
  const emptyDay = (date: LogDate): ApiDay =>
    makeDay({ date, totals: { total: 0, min: 0, max: 0 } });
  const day =
    typeof days === 'function'
      ? days
      : (date: LogDate) => Promise.resolve(days[date] ?? emptyDay(date));
  const client = makeStubClient({ day });

  const result = render(
    <Today
      user={overrides.user ?? makeUser()}
      client={client}
      today={TODAY}
      onUnauthenticated={overrides.onUnauthenticated ?? vi.fn()}
      onLogout={overrides.onLogout ?? vi.fn()}
    />,
  );

  return { ...result, client };
}

describe('Today', () => {
  it('opens on the date it was told is today, and sends it explicitly', async () => {
    const { client } = renderToday({ [TODAY]: makeDay() });

    await screen.findByText('≈2.050 kcal (1.870–2.230)');
    expect(client.requestedDates).toEqual([TODAY]);
  });

  it('shows the macros as one muted line below the total', async () => {
    renderToday({ [TODAY]: makeDay() });

    expect(await screen.findByText('P 32 · C 48 · F 24 g')).toBeDefined();
  });

  it('hides the macro line when it would describe a minority of the day', async () => {
    const day = makeDay();
    renderToday({ [TODAY]: { ...day, macros: { ...day.macros, covered_kcal: 300 } } });

    await screen.findByText('≈2.050 kcal (1.870–2.230)');
    expect(screen.queryByText(/^P /)).toBe(null);
  });

  it('groups the entries by slot, in the order a day runs', async () => {
    renderToday({
      [TODAY]: makeDay({
        entries: [
          makeEntry({ slot: 'dinner', label: 'Schnitzel' }),
          makeEntry({ slot: 'breakfast', label: 'Brötchen' }),
          makeEntry({ slot: null, label: 'Riegel' }),
          makeEntry({ slot: 'lunch', label: 'Leberkässemmel' }),
        ],
      }),
    });

    const headings = await screen.findAllByRole('heading', { level: 2 });
    expect(headings.map((heading) => heading.textContent)).toEqual([
      'Frühstück',
      'Mittag',
      'Abend',
      'Sonstiges',
    ]);
  });

  it('shows an entry as a likely value and its band', async () => {
    renderToday({
      [TODAY]: makeDay({
        entries: [
          makeEntry({ label: 'Leberkässemmel', kcal_min: 480, kcal_likely: 570, kcal_max: 700 }),
        ],
      }),
    });

    expect(await screen.findByText('Leberkässemmel')).toBeDefined();
    expect(screen.getByText('570')).toBeDefined();
    expect(screen.getByText('480–700')).toBeDefined();
  });

  it('names a manual entry by its note, since it has no label', async () => {
    renderToday({
      [TODAY]: makeDay({
        entries: [makeEntry({ source_type: 'manual', label: null, note: 'Riegel' })],
      }),
    });

    expect(await screen.findByText('Riegel')).toBeDefined();
  });

  it('says when a portion is not one', async () => {
    renderToday({
      [TODAY]: makeDay({ entries: [makeEntry({ portion: 2, label: 'Semmel' })] }),
    });

    expect(await screen.findByText('× 2')).toBeDefined();
  });

  it('says plainly when nothing was logged, without scolding', async () => {
    renderToday({ [TODAY]: makeDay({ entries: [], totals: { total: 0, min: 0, max: 0 } }) });

    expect(await screen.findByText('Nichts geloggt.')).toBeDefined();
  });

  it('pages backwards and forwards a day at a time', async () => {
    const { client } = renderToday({});

    await screen.findByText('Nichts geloggt.');
    fireEvent.click(screen.getByRole('button', { name: 'Vorheriger Tag' }));
    await waitFor(() => expect(client.requestedDates).toEqual([TODAY, '2026-08-19']));

    fireEvent.click(screen.getByRole('button', { name: 'Nächster Tag' }));
    await waitFor(() => expect(client.requestedDates).toEqual([TODAY, '2026-08-19', TODAY]));
  });

  it('names the day in the header', async () => {
    renderToday({});

    const header = await screen.findByRole('heading', { level: 1 });
    expect(header.textContent).toContain('20');
    expect(header.textContent).toContain('August');
  });

  it('offers a way back to today only when it is not showing today', async () => {
    const { client } = renderToday({});

    await screen.findByText('Nichts geloggt.');
    expect(screen.queryByRole('button', { name: 'Heute' })).toBe(null);

    fireEvent.click(screen.getByRole('button', { name: 'Vorheriger Tag' }));
    const backToToday = await screen.findByRole('button', { name: 'Heute' });
    fireEvent.click(backToToday);

    await waitFor(() => expect(client.requestedDates.at(-1)).toBe(TODAY));
  });

  it('has no target ring when no target is set', async () => {
    renderToday({ [TODAY]: makeDay() });

    await screen.findByText('≈2.050 kcal (1.870–2.230)');
    expect(screen.queryByRole('img')).toBe(null);
  });

  it('has one when a target is set', async () => {
    renderToday(
      { [TODAY]: makeDay({ daily_target_kcal: 2200 }) },
      { user: makeUser({ daily_target_kcal: 2200 }) },
    );

    await screen.findByText('≈2.050 kcal (1.870–2.230)');
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('2.200');
  });

  it('hands a lost session back to the auth gate', async () => {
    const onUnauthenticated = vi.fn();
    renderToday(() => Promise.reject(unauthorized()), { onUnauthenticated });

    await waitFor(() => expect(onUnauthenticated).toHaveBeenCalled());
  });

  it('offers a retry when the server cannot be reached', async () => {
    let attempts = 0;
    const { client } = renderToday((date) => {
      attempts += 1;
      return attempts === 1 ? Promise.reject(offline()) : Promise.resolve(makeDay({ date }));
    });

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Keine Verbindung zum Server.',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    await screen.findByText('≈2.050 kcal (1.870–2.230)');
    expect(client.requestedDates).toEqual([TODAY, TODAY]);
  });

  it('logs out', async () => {
    const onLogout = vi.fn();
    const { client } = renderToday({}, { onLogout });

    await screen.findByText('Nichts geloggt.');
    fireEvent.click(screen.getByRole('button', { name: 'Abmelden' }));

    await waitFor(() => expect(onLogout).toHaveBeenCalled());
    expect(client.logoutCount).toBe(1);
  });

  it('follows the user locale', async () => {
    renderToday({ [TODAY]: makeDay() }, { user: makeUser({ locale: 'en' }) });

    expect(await screen.findByText('≈2,050 kcal (1,870–2,230)')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeDefined();
  });
});
