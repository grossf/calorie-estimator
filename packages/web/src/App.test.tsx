// @vitest-environment jsdom

/**
 * The auth gate. `GET /api/me` is the only thing that decides whether there is
 * a session — the cookie is `HttpOnly`, so the browser cannot look at it and
 * asking the server is the only honest test.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { App } from './App.tsx';
import { makeStubClient, offline, unauthorized } from './testing/client.ts';
import { makeDay, makeUser } from './testing/fixtures.ts';

afterEach(cleanup);

const TODAY = '2026-08-20';

describe('App', () => {
  it('shows Today when there is a session', async () => {
    const client = makeStubClient({ day: (date) => Promise.resolve(makeDay({ date })) });

    render(<App client={client} today={TODAY} />);

    expect(await screen.findByText('≈2.050 kcal (1.870–2.230)')).toBeDefined();
    expect(client.requestedDates).toEqual([TODAY]);
  });

  it('shows the login screen when there is not', async () => {
    const client = makeStubClient({ me: () => Promise.reject(unauthorized()) });

    render(<App client={client} today={TODAY} />);

    expect(await screen.findByLabelText('Benutzername')).toBeDefined();
  });

  it('does not ask for a day before it knows who is asking', async () => {
    const client = makeStubClient({ me: () => Promise.reject(unauthorized()) });

    render(<App client={client} today={TODAY} />);
    await screen.findByLabelText('Benutzername');

    expect(client.requestedDates).toEqual([]);
  });

  it('goes to Today after a successful login', async () => {
    let session = false;
    const client = makeStubClient({
      me: () => (session ? Promise.resolve({ user: makeUser() }) : Promise.reject(unauthorized())),
      login: () => {
        session = true;
        return Promise.resolve({ user: makeUser() });
      },
      day: (date) => Promise.resolve(makeDay({ date })),
    });

    render(<App client={client} today={TODAY} />);

    fireEvent.change(await screen.findByLabelText('Benutzername'), {
      target: { value: 'felix' },
    });
    fireEvent.change(screen.getByLabelText('Passwort'), { target: { value: 'hunter2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Anmelden' }));

    expect(await screen.findByText('≈2.050 kcal (1.870–2.230)')).toBeDefined();
  });

  it('returns to the login screen on logout', async () => {
    const client = makeStubClient({ day: (date) => Promise.resolve(makeDay({ date })) });

    render(<App client={client} today={TODAY} />);
    await screen.findByText('≈2.050 kcal (1.870–2.230)');

    fireEvent.click(screen.getByRole('button', { name: 'Abmelden' }));

    expect(await screen.findByLabelText('Benutzername')).toBeDefined();
    expect(client.logoutCount).toBe(1);
  });

  it('returns to the login screen when a session expires mid-session', async () => {
    let alive = true;
    const client = makeStubClient({
      day: (date) => (alive ? Promise.resolve(makeDay({ date })) : Promise.reject(unauthorized())),
    });

    render(<App client={client} today={TODAY} />);
    await screen.findByText('≈2.050 kcal (1.870–2.230)');

    alive = false;
    fireEvent.click(screen.getByRole('button', { name: 'Vorheriger Tag' }));

    expect(await screen.findByLabelText('Benutzername')).toBeDefined();
  });

  it('does not mistake an unreachable server for a logged-out user', async () => {
    const client = makeStubClient({ me: () => Promise.reject(offline()) });

    render(<App client={client} today={TODAY} />);

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Keine Verbindung zum Server.',
    );
    expect(screen.queryByLabelText('Benutzername')).toBe(null);
  });

  it('retries after an unreachable server comes back', async () => {
    let attempts = 0;
    const client = makeStubClient({
      me: () => {
        attempts += 1;
        return attempts === 1 ? Promise.reject(offline()) : Promise.resolve({ user: makeUser() });
      },
      day: (date) => Promise.resolve(makeDay({ date })),
    });

    render(<App client={client} today={TODAY} />);
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(await screen.findByText('≈2.050 kcal (1.870–2.230)')).toBeDefined();
  });

  it('computes today itself when it is not told', async () => {
    const client = makeStubClient({ day: (date) => Promise.resolve(makeDay({ date })) });
    const now = new Date();
    const expected = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');

    render(<App client={client} />);

    await waitFor(() => expect(client.requestedDates).toEqual([expected]));
  });

  it('speaks the language on the user record', async () => {
    const client = makeStubClient({
      me: () => Promise.resolve({ user: makeUser({ locale: 'en' }) }),
      day: (date) => Promise.resolve(makeDay({ date })),
    });

    render(<App client={client} today={TODAY} />);

    expect(await screen.findByText('≈2,050 kcal (1,870–2,230)')).toBeDefined();
  });
});

describe('workspace wiring', () => {
  it('can import @kcal/core at runtime', async () => {
    // Stage 9's first checklist item is a web workspace that imports
    // `@kcal/core`. Nothing on a read-only Today screen needs the arithmetic —
    // the API arrives resolved — so this is the assertion that the dependency,
    // the project reference and the bundler alias all actually resolve, rather
    // than Stage 13 being the first to find out that they do not.
    const core = await import('@kcal/core');

    expect(core.CORRELATION_FACTOR).toBe(1.3);
    expect(core.RANGE_TO_SD_DIVISOR).toBe(2.56);
  });
});
