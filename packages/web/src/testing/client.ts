/**
 * A hand-built `ApiClient` for the screen tests. The real one is tested against
 * a fake `fetch` in `api/client.test.ts`; the screens are tested against this,
 * so a rendering test never depends on how a request is serialised.
 */

import { ApiClientError, type ApiClient } from '../api/client.ts';
import type { ApiDay, LogDate, PublicUser } from '../api/types.ts';
import { makeUser } from './fixtures.ts';

export interface StubClient extends ApiClient {
  /** Every date `getDay` was called with, in order. */
  requestedDates: LogDate[];
  logoutCount: number;
}

export interface StubClientOptions {
  me?: () => Promise<{ user: PublicUser }>;
  day?: (date: LogDate) => Promise<ApiDay>;
  login?: (username: string, password: string) => Promise<{ user: PublicUser }>;
}

export function unauthorized(): ApiClientError {
  return new ApiClientError(401, 'unauthorized', 'Authentication required.');
}

export function offline(): ApiClientError {
  return new ApiClientError(0, 'internal_error', 'Cannot reach the server.');
}

export function makeStubClient(options: StubClientOptions = {}): StubClient {
  const requestedDates: LogDate[] = [];
  const client: StubClient = {
    requestedDates,
    logoutCount: 0,
    getMe: options.me ?? (() => Promise.resolve({ user: makeUser() })),
    login: options.login ?? ((username) => Promise.resolve({ user: makeUser({ username }) })),
    logout: () => {
      client.logoutCount += 1;
      return Promise.resolve({ ok: true });
    },
    getDay: (date) => {
      requestedDates.push(date);
      if (options.day === undefined) throw new Error(`no day stubbed for ${date}`);
      return options.day(date);
    },
  };

  return client;
}
