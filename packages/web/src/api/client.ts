/**
 * The typed API client. Every request the frontend makes goes through here.
 *
 * Two things it deliberately does not do:
 *
 * - It does not touch the session cookie. The cookie is `HttpOnly` (spec §3),
 *   so the only way to know whether there is a session is to ask `/api/me`.
 * - It does not know what day it is. `getDay` takes a date because the client
 *   owns "today" and sends it explicitly (spec §3), and a default here would be
 *   the clock reappearing one layer down.
 */

import type {
  ApiDay,
  EntryUpdate,
  ErrorCode,
  LogDate,
  NewEntryInput,
  PublicUser,
  ResolvedDayEntry,
} from './types.ts';

/** Same-origin in production (one process serves both) and in dev (Vite proxy). */
const DEFAULT_BASE_URL = '/api';

/**
 * A failed request, with the server's error envelope already unpacked.
 *
 * `status: 0` means the request never got an answer — the server is down, the
 * phone is off the LAN. It is not an HTTP status and the UI says so differently.
 */
export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(status: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }

  /** True when there was no response at all, as opposed to a bad one. */
  get isOffline(): boolean {
    return this.status === 0;
  }
}

/**
 * "You are logged out", specifically. Not `invalid_credentials`, which is what
 * a wrong password on the login form returns — that one belongs on the form,
 * this one belongs to the auth gate.
 */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'unauthorized';
}

/** What a bare status means when the body was not one of our envelopes. */
function codeForStatus(status: number): ErrorCode {
  switch (status) {
    case 400:
      return 'bad_request';
    case 401:
      return 'unauthorized';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 502:
      return 'upstream_error';
    default:
      return 'internal_error';
  }
}

function isEnvelope(payload: unknown): payload is { error: { code: ErrorCode; message: string; details?: unknown } } {
  if (typeof payload !== 'object' || payload === null || !('error' in payload)) return false;
  const { error } = payload as { error: unknown };
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    // An HTML error page from something in front of the app, or an empty body.
    return null;
  }
}

export interface ApiClientOptions {
  /** Defaults to `/api`. */
  baseUrl?: string;
  /** Injectable so the tests never need a network or a DOM. */
  fetch?: typeof globalThis.fetch;
}

export interface ApiClient {
  login(username: string, password: string): Promise<{ user: PublicUser }>;
  logout(): Promise<{ ok: boolean }>;
  getMe(): Promise<{ user: PublicUser }>;
  getDay(date: LogDate): Promise<ApiDay>;
  createEntry(input: NewEntryInput): Promise<{ entry: ResolvedDayEntry }>;
  patchEntry(id: number, update: EntryUpdate): Promise<{ entry: ResolvedDayEntry }>;
  deleteEntry(id: number): Promise<{ ok: boolean }>;
  /** "Repeat a day": appends `source`'s entries to `date`, never replaces. */
  copyDay(date: LogDate, source: LogDate): Promise<ApiDay>;
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        // The session cookie rides on every request. Same-origin because the
        // API is served from the same origin in both dev and production.
        credentials: 'same-origin',
        headers: {
          accept: 'application/json',
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...init.headers,
        },
      });
    } catch (cause) {
      throw new ApiClientError(0, 'internal_error', 'network request failed', cause);
    }

    const payload = await readJson(response);

    if (!response.ok) {
      if (isEnvelope(payload)) {
        throw new ApiClientError(
          response.status,
          payload.error.code,
          payload.error.message,
          payload.error.details,
        );
      }
      throw new ApiClientError(
        response.status,
        codeForStatus(response.status),
        `HTTP ${response.status}`,
      );
    }

    return payload as T;
  }

  return {
    login(username, password) {
      return request('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
    },

    logout() {
      return request('/auth/logout', { method: 'POST' });
    },

    getMe() {
      return request('/me');
    },

    getDay(date) {
      return request(`/days/${date}`);
    },

    // One entry at a time. The route also takes an array — that is Stage 11's
    // bulk-confirm of an analyze run, and it answers with a different shape.
    createEntry(input) {
      return request('/entries', { method: 'POST', body: JSON.stringify(input) });
    },

    patchEntry(id, update) {
      return request(`/entries/${id}`, { method: 'PATCH', body: JSON.stringify(update) });
    },

    deleteEntry(id) {
      return request(`/entries/${id}`, { method: 'DELETE' });
    },

    copyDay(date, source) {
      return request(`/days/${date}/copy-from`, {
        method: 'POST',
        body: JSON.stringify({ source_date: source }),
      });
    },
  };
}

/** The instance the app runs on. Tests build their own. */
export const api: ApiClient = createApiClient();
