/**
 * The auth gate, and the one place "today" is decided.
 *
 * The session cookie is `HttpOnly` (spec §3), so the browser cannot inspect it;
 * `GET /api/me` is the only honest way to ask whether there is a session. A 401
 * means logged out. Anything else — a dead server, a phone off the LAN — is
 * **not** logged out, and showing a login form for it would invite typing a
 * password at a server that is not there.
 */

import { useCallback, useEffect, useState, type JSX } from 'react';

import { Login } from './screens/Login.tsx';
import { Today } from './screens/Today.tsx';
import { todayLogDate } from './dates.ts';
import { errorMessage } from './errors.ts';
import { DEFAULT_LOCALE, stringsFor } from './strings.ts';
import { api, isUnauthorized, type ApiClient } from './api/client.ts';
import type { LogDate, PublicUser } from './api/types.ts';

type Gate =
  | { status: 'loading' }
  | { status: 'anonymous' }
  | { status: 'error'; message: string }
  | { status: 'signedIn'; user: PublicUser };

export interface AppProps {
  client?: ApiClient;
  /**
   * The client computes today and sends it explicitly (spec §3). Injectable so
   * the tests do not have to run at a particular time of day.
   */
  today?: LogDate;
}

export function App({ client = api, today }: AppProps): JSX.Element {
  // Fixed for the lifetime of the mount: a re-render must not silently move the
  // screen to a different day.
  const [resolvedToday] = useState<LogDate>(() => today ?? todayLogDate());
  const [gate, setGate] = useState<Gate>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setGate({ status: 'loading' });

    client.getMe().then(
      ({ user }) => {
        if (active) setGate({ status: 'signedIn', user });
      },
      (caught: unknown) => {
        if (!active) return;
        if (isUnauthorized(caught)) {
          setGate({ status: 'anonymous' });
          return;
        }
        setGate({ status: 'error', message: errorMessage(caught, DEFAULT_LOCALE) });
      },
    );

    return () => {
      active = false;
    };
  }, [client, attempt]);

  const onAuthenticated = useCallback((user: PublicUser) => {
    setGate({ status: 'signedIn', user });
  }, []);

  const onAnonymous = useCallback(() => {
    setGate({ status: 'anonymous' });
  }, []);

  switch (gate.status) {
    case 'loading':
      return <p className="app-loading">{stringsFor(DEFAULT_LOCALE).loading}</p>;

    case 'error':
      return (
        <main className="app-error">
          <p className="notice notice--error" role="alert">
            {gate.message}
          </p>
          <button
            type="button"
            className="button"
            onClick={() => setAttempt((count) => count + 1)}
          >
            {stringsFor(DEFAULT_LOCALE).retry}
          </button>
        </main>
      );

    case 'anonymous':
      return <Login client={client} onAuthenticated={onAuthenticated} />;

    case 'signedIn':
      return (
        <Today
          user={gate.user}
          client={client}
          today={resolvedToday}
          onUnauthenticated={onAnonymous}
          onLogout={onAnonymous}
        />
      );
  }
}
