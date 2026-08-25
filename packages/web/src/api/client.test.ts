/**
 * The typed API client. Runs in the default node environment — it takes its
 * `fetch` as an argument, so nothing here needs a DOM.
 */

import { describe, expect, it } from 'vitest';

import { ApiClientError, createApiClient, isUnauthorized } from './client.ts';
import { makeDay, makeUser } from '../testing/fixtures.ts';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
  credentials: string | undefined;
}

function recordingFetch(responses: Response[] | Response) {
  const queue = Array.isArray(responses) ? [...responses] : [responses];
  const calls: Call[] = [];

  // Deliberately does not build a `Request`: the client sends relative URLs and
  // `new Request('/api/me')` cannot parse one without an origin.
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body == null ? null : String(init.body),
      credentials: init?.credentials,
    });
    const next = queue.shift();
    if (next === undefined) throw new Error('no response queued');
    return next;
  };

  return { fetchImpl, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('getDay', () => {
  it('asks for the date it was given and nothing else', async () => {
    const day = makeDay();
    const { fetchImpl, calls } = recordingFetch(json(day));
    const client = createApiClient({ fetch: fetchImpl });

    await expect(client.getDay('2026-08-20')).resolves.toEqual(day);
    expect(calls[0]?.url).toBe('/api/days/2026-08-20');
    expect(calls[0]?.method).toBe('GET');
  });

  it('sends the session cookie', async () => {
    const { fetchImpl, calls } = recordingFetch(json(makeDay()));
    await createApiClient({ fetch: fetchImpl }).getDay('2026-08-20');

    expect(calls[0]?.credentials).toBe('same-origin');
  });

  it('honours a base URL', async () => {
    const { fetchImpl, calls } = recordingFetch(json(makeDay()));
    await createApiClient({ fetch: fetchImpl, baseUrl: 'http://kcal.lan:8080/api' }).getDay(
      '2026-08-20',
    );

    expect(calls[0]?.url).toBe('http://kcal.lan:8080/api/days/2026-08-20');
  });
});

describe('login', () => {
  it('posts JSON', async () => {
    const user = makeUser();
    const { fetchImpl, calls } = recordingFetch(json({ user }));
    const client = createApiClient({ fetch: fetchImpl });

    await expect(client.login('felix', 'hunter2')).resolves.toEqual({ user });
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('/api/auth/login');
    expect(calls[0]?.headers['content-type']).toContain('application/json');
    expect(JSON.parse(calls[0]!.body!)).toEqual({ username: 'felix', password: 'hunter2' });
  });

  it('turns the error envelope into a typed error', async () => {
    const { fetchImpl } = recordingFetch(
      json(
        { error: { code: 'invalid_credentials', message: 'Username or password is wrong.' } },
        401,
      ),
    );
    const client = createApiClient({ fetch: fetchImpl });

    await expect(client.login('felix', 'wrong')).rejects.toMatchObject({
      status: 401,
      code: 'invalid_credentials',
      message: 'Username or password is wrong.',
    });
  });
});

describe('logout', () => {
  it('posts with no body', async () => {
    const { fetchImpl, calls } = recordingFetch(json({ ok: true }));
    await createApiClient({ fetch: fetchImpl }).logout();

    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('/api/auth/logout');
    expect(calls[0]?.body).toBe(null);
  });
});

describe('errors', () => {
  it('carries the code and the details from the envelope', async () => {
    const { fetchImpl } = recordingFetch(
      json({ error: { code: 'bad_request', message: 'nope', details: [{ field: 'date' }] } }, 400),
    );

    const error = await createApiClient({ fetch: fetchImpl })
      .getDay('2026-08-20')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({ status: 400, code: 'bad_request', details: [{ field: 'date' }] });
  });

  it('falls back to a code derived from the status when the body is not an envelope', async () => {
    const { fetchImpl } = recordingFetch(new Response('<html>502</html>', { status: 502 }));

    await expect(createApiClient({ fetch: fetchImpl }).getMe()).rejects.toMatchObject({
      status: 502,
      code: 'upstream_error',
    });
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [409, 'conflict'],
    [500, 'internal_error'],
  ])('maps a bare %d to %s', async (status, code) => {
    const { fetchImpl } = recordingFetch(new Response('', { status }));

    await expect(createApiClient({ fetch: fetchImpl }).getMe()).rejects.toMatchObject({ code });
  });

  it('reports a dead server as status 0 rather than as an HTTP failure', async () => {
    const fetchImpl: typeof globalThis.fetch = () => Promise.reject(new TypeError('failed to fetch'));

    const error = await createApiClient({ fetch: fetchImpl })
      .getMe()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({ status: 0 });
  });

  it('recognises the logged-out case', async () => {
    const { fetchImpl } = recordingFetch(
      json({ error: { code: 'unauthorized', message: 'Authentication required.' } }, 401),
    );

    const error = await createApiClient({ fetch: fetchImpl })
      .getMe()
      .catch((caught: unknown) => caught);

    expect(isUnauthorized(error)).toBe(true);
    expect(isUnauthorized(new Error('something else'))).toBe(false);
  });

  it('does not treat wrong credentials as a lost session', async () => {
    // `invalid_credentials` means "try again here"; `unauthorized` means "you
    // are logged out". The auth gate branches on the difference.
    const error = new ApiClientError(401, 'invalid_credentials', 'wrong');
    expect(isUnauthorized(error)).toBe(false);
  });
});
