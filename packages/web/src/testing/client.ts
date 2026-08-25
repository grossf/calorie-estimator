/**
 * A hand-built `ApiClient` for the screen and hook tests. The real one is
 * tested against a fake `fetch` in `api/client.test.ts`; the screens are tested
 * against this, so a rendering test never depends on how a request is
 * serialised.
 *
 * Every mutating method records what it was called with. That is the assertion
 * an optimistic update actually needs — "the screen shows 1,100" cannot tell a
 * preview apart from a refetch, but "the PATCH body was exactly
 * `{slot: 'dinner'}`" can, and it is what keeps a stray `kcal_likely` from
 * dropping a zero-delta row into the corrections table.
 */

import { ApiClientError, type ApiClient } from '../api/client.ts';
import type {
  ApiDay,
  EntryUpdate,
  LogDate,
  NewEntryInput,
  PublicUser,
  ResolvedDayEntry,
} from '../api/types.ts';
import { makeEntry, makeUser } from './fixtures.ts';

export interface StubClient extends ApiClient {
  /** Every date `getDay` was called with, in order. */
  requestedDates: LogDate[];
  logoutCount: number;
  createdEntries: NewEntryInput[];
  patchedEntries: { id: number; update: EntryUpdate }[];
  deletedEntries: number[];
  copiedDays: { date: LogDate; source: LogDate }[];
}

export interface StubClientOptions {
  me?: () => Promise<{ user: PublicUser }>;
  day?: (date: LogDate) => Promise<ApiDay>;
  login?: (username: string, password: string) => Promise<{ user: PublicUser }>;
  createEntry?: (input: NewEntryInput) => Promise<{ entry: ResolvedDayEntry }>;
  patchEntry?: (id: number, update: EntryUpdate) => Promise<{ entry: ResolvedDayEntry }>;
  deleteEntry?: (id: number) => Promise<{ ok: boolean }>;
  copyDay?: (date: LogDate, source: LogDate) => Promise<ApiDay>;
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
    createdEntries: [],
    patchedEntries: [],
    deletedEntries: [],
    copiedDays: [],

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

    createEntry: (input) => {
      client.createdEntries.push(input);
      return options.createEntry === undefined
        ? Promise.resolve({ entry: makeEntry({ log_date: input.log_date }) })
        : options.createEntry(input);
    },
    patchEntry: (id, update) => {
      client.patchedEntries.push({ id, update });
      return options.patchEntry === undefined
        ? Promise.resolve({ entry: makeEntry({ id }) })
        : options.patchEntry(id, update);
    },
    deleteEntry: (id) => {
      client.deletedEntries.push(id);
      return options.deleteEntry === undefined ? Promise.resolve({ ok: true }) : options.deleteEntry(id);
    },
    copyDay: (date, source) => {
      client.copiedDays.push({ date, source });
      if (options.copyDay === undefined) throw new Error(`no copy stubbed for ${date}`);
      return options.copyDay(date, source);
    },
  };

  return client;
}
