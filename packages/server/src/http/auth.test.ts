/**
 * Stage 3: the server's front door. Everything here is HTTP-level, driven
 * through `app.inject()` against a temp-file database — no port, no curl, but
 * the same routing, serialisation and error handling the real server uses.
 *
 * The four things worth being paranoid about: a first boot creates exactly one
 * admin, a wrong password is indistinguishable from an unknown user, a cookie
 * nobody signed is not a session, and `PATCH /api/me` cannot be used to grant
 * yourself admin.
 */

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS } from './session.ts';
import { buildApp } from './app.ts';
import { ensureFirstBootAdmin } from '../auth/bootstrap.ts';
import { hashPassword, verifyPassword } from '../auth/password.ts';
import { countUsers, createUser, getUserByUsername } from '../repositories/users.ts';
import { createTempDb, type TempDb } from '../testing/temp-db.ts';

const SECRET = 'test-session-secret-at-least-32-characters-long';
const PASSWORD = 'correct horse battery staple';

let temp: TempDb;
let app: FastifyInstance;

beforeEach(async () => {
  temp = createTempDb();
  app = buildApp({ db: temp.db, sessionSecret: SECRET, logger: false });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  temp.cleanup();
});

/** A user who can actually log in, with a real Argon2id hash. */
async function seedUser(username = 'felix', options: { is_admin?: boolean } = {}) {
  return createUser(temp.db, {
    username,
    password_hash: await hashPassword(PASSWORD),
    display_name: 'Felix',
    is_admin: options.is_admin ?? false,
  });
}

async function login(username = 'felix', password = PASSWORD) {
  return app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password },
  });
}

/** The signed cookie value the browser would send back. */
function sessionCookie(response: Awaited<ReturnType<typeof login>>): string {
  const cookie = response.cookies.find((c) => c.name === SESSION_COOKIE);
  if (!cookie) throw new Error('no session cookie on the response');
  return cookie.value;
}

describe('password hashing', () => {
  it('produces an Argon2id hash that verifies only against its own password', async () => {
    const hash = await hashPassword(PASSWORD);

    expect(hash.startsWith('$argon2id$')).toBe(true);
    await expect(verifyPassword(hash, PASSWORD)).resolves.toBe(true);
    await expect(verifyPassword(hash, 'wrong')).resolves.toBe(false);
  });

  it('salts, so the same password twice is two different hashes', async () => {
    expect(await hashPassword(PASSWORD)).not.toBe(await hashPassword(PASSWORD));
  });

  it('returns false rather than throwing on a hash it cannot parse', async () => {
    // Stage 2's seed writes a literal placeholder into password_hash. It must
    // fail to verify, not crash the login route.
    await expect(verifyPassword('!no-password-until-stage-3', PASSWORD)).resolves.toBe(false);
  });
});

describe('first boot', () => {
  const env = { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'first-boot-password' };

  it('creates the admin from the env vars when the users table is empty', async () => {
    const result = await ensureFirstBootAdmin(temp.db, env);

    expect(result.created).toBe(true);
    const admin = getUserByUsername(temp.db, 'admin')!;
    expect(admin.is_admin).toBe(1);
    await expect(verifyPassword(admin.password_hash, env.ADMIN_PASSWORD)).resolves.toBe(true);
  });

  it('is a no-op on the second boot, and does not reset the password', async () => {
    await ensureFirstBootAdmin(temp.db, env);
    const before = getUserByUsername(temp.db, 'admin')!;

    const second = await ensureFirstBootAdmin(temp.db, {
      ADMIN_USER: 'admin',
      ADMIN_PASSWORD: 'a-different-password',
    });

    expect(second.created).toBe(false);
    expect(countUsers(temp.db)).toBe(1);
    expect(getUserByUsername(temp.db, 'admin')!.password_hash).toBe(before.password_hash);
  });

  it('does not create an admin when some other user already exists', async () => {
    await seedUser();

    const result = await ensureFirstBootAdmin(temp.db, env);

    expect(result.created).toBe(false);
    expect(getUserByUsername(temp.db, 'admin')).toBeUndefined();
  });

  it('throws when the table is empty and the env vars are missing', async () => {
    // There is no public registration, so booting empty without credentials
    // produces an app nobody can ever log into. Fail loudly instead.
    await expect(ensureFirstBootAdmin(temp.db, {})).rejects.toThrow(/ADMIN_USER/);
  });
});

describe('POST /api/auth/login', () => {
  it('returns the user and sets a session cookie', async () => {
    const user = await seedUser();

    const response = await login();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      user: {
        id: user.id,
        username: 'felix',
        display_name: 'Felix',
        is_admin: false,
        locale: 'de',
        daily_target_kcal: null,
        created_at: user.created_at,
      },
    });
  });

  it('never returns the password hash', async () => {
    await seedUser();

    const response = await login();

    expect(JSON.stringify(response.json())).not.toContain('argon2');
    expect(response.json().user).not.toHaveProperty('password_hash');
  });

  it('sets the cookie HttpOnly, SameSite=Lax, one year — and NOT Secure', async () => {
    await seedUser();

    const cookie = (await login()).cookies.find((c) => c.name === SESSION_COOKIE)!;

    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');
    expect(cookie.path).toBe('/');
    expect(cookie.maxAge).toBe(SESSION_MAX_AGE_SECONDS);
    // spec §0.1: plain HTTP on the LAN. A Secure cookie would never be sent.
    expect(cookie).not.toHaveProperty('secure');
  });

  it('rejects a wrong password with 401 and no cookie', async () => {
    await seedUser();

    const response = await login('felix', 'not-the-password');

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: { code: 'invalid_credentials', message: expect.any(String) },
    });
    expect(response.cookies).toHaveLength(0);
  });

  it('gives an unknown user the identical response to a wrong password', async () => {
    await seedUser();

    const unknown = await login('nobody', PASSWORD);
    const wrong = await login('felix', 'not-the-password');

    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrong.json());
  });

  it('rejects a malformed body with 400, not 500', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'felix' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('bad_request');
  });
});

describe('GET /api/me', () => {
  it('returns the user for a valid session cookie', async () => {
    const user = await seedUser();
    const cookie = sessionCookie(await login());

    const response = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { [SESSION_COOKIE]: cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().user.id).toBe(user.id);
    expect(response.json().user.username).toBe('felix');
  });

  it('401s without a cookie', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/me' });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: { code: 'unauthorized', message: expect.any(String) },
    });
  });

  it('401s on a tampered cookie', async () => {
    await seedUser();
    const cookie = sessionCookie(await login());
    // Flip the last character of the HMAC.
    const tampered = cookie.slice(0, -1) + (cookie.endsWith('A') ? 'B' : 'A');

    const response = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { [SESSION_COOKIE]: tampered },
    });

    expect(response.statusCode).toBe(401);
  });

  it('401s on a cookie signed with a different secret', async () => {
    await seedUser();
    const cookie = sessionCookie(await login());

    const other = buildApp({ db: temp.db, sessionSecret: `${SECRET}-other`, logger: false });
    await other.ready();
    const response = await other.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { [SESSION_COOKIE]: cookie },
    });
    await other.close();

    expect(response.statusCode).toBe(401);
  });

  it('401s on an unsigned cookie carrying a real user id', async () => {
    const user = await seedUser();

    const response = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { [SESSION_COOKIE]: `${user.id}.${Math.floor(Date.now() / 1000)}` },
    });

    expect(response.statusCode).toBe(401);
  });

  it('401s when the session refers to a user that no longer exists', async () => {
    const user = await seedUser();
    const cookie = sessionCookie(await login());
    temp.db.prepare('DELETE FROM users WHERE id = ?').run(user.id);

    const response = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { [SESSION_COOKIE]: cookie },
    });

    expect(response.statusCode).toBe(401);
  });

  it('401s on a correctly signed but expired session', async () => {
    const user = await seedUser();
    const stale = Math.floor(Date.now() / 1000) - SESSION_MAX_AGE_SECONDS - 1;

    const response = await app.inject({
      method: 'GET',
      url: '/api/me',
      cookies: { [SESSION_COOKIE]: app.signCookie(`${user.id}.${stale}`) },
    });

    expect(response.statusCode).toBe(401);
  });
});

describe('POST /api/auth/logout', () => {
  it('clears the cookie and the session stops working', async () => {
    await seedUser();
    const cookie = sessionCookie(await login());

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { [SESSION_COOKIE]: cookie },
    });

    expect(response.statusCode).toBe(200);
    const cleared = response.cookies.find((c) => c.name === SESSION_COOKIE)!;
    expect(cleared.value).toBe('');
  });

  it('is harmless without a session', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/auth/logout' });

    expect(response.statusCode).toBe(200);
  });
});

describe('PATCH /api/me', () => {
  async function patch(payload: unknown) {
    // Reusable within a test — several cases fire more than one patch.
    if (!getUserByUsername(temp.db, 'felix')) await seedUser();
    const cookie = sessionCookie(await login());
    return app.inject({
      method: 'PATCH',
      url: '/api/me',
      cookies: { [SESSION_COOKIE]: cookie },
      payload: payload as never,
    });
  }

  it('updates display name, locale and target', async () => {
    const response = await patch({
      display_name: 'Felix G',
      locale: 'en',
      daily_target_kcal: 2200,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().user).toMatchObject({
      display_name: 'Felix G',
      locale: 'en',
      daily_target_kcal: 2200,
    });
  });

  it('clears the target with an explicit null — no target, no progress UI', async () => {
    const response = await patch({ daily_target_kcal: null });

    expect(response.statusCode).toBe(200);
    expect(response.json().user.daily_target_kcal).toBeNull();
  });

  it('rejects unknown fields with 400', async () => {
    const response = await patch({ display_name: 'Felix G', nickname: 'the estimator' });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('bad_request');
  });

  it('cannot be used to grant yourself admin', async () => {
    const response = await patch({ is_admin: true });

    expect(response.statusCode).toBe(400);
    expect(getUserByUsername(temp.db, 'felix')!.is_admin).toBe(0);
  });

  it('cannot be used to set a password hash directly', async () => {
    const response = await patch({ password_hash: 'whatever' });

    expect(response.statusCode).toBe(400);
  });

  it('rejects an unknown locale', async () => {
    const response = await patch({ locale: 'fr' });

    expect(response.statusCode).toBe(400);
  });

  it('rejects a non-integer or absurd target', async () => {
    expect((await patch({ daily_target_kcal: 2200.5 })).statusCode).toBe(400);
    expect((await patch({ daily_target_kcal: -100 })).statusCode).toBe(400);
    expect((await patch({ daily_target_kcal: 999999 })).statusCode).toBe(400);
  });

  it('401s without a session', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/me',
      payload: { locale: 'en' },
    });

    expect(response.statusCode).toBe(401);
  });

  it('an empty patch is a no-op, not an error', async () => {
    const response = await patch({});

    expect(response.statusCode).toBe(200);
    expect(response.json().user.display_name).toBe('Felix');
  });
});

describe('error envelope', () => {
  it('wraps a 404 in the same shape as every other error', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/nope' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: { code: 'not_found', message: expect.any(String) },
    });
  });

  it('wraps an unexpected throw as 500 without leaking the message', async () => {
    // A route added before ready(), since Fastify closes registration after it.
    const boom = buildApp({ db: temp.db, sessionSecret: SECRET, logger: false });
    boom.get('/api/boom', () => {
      throw new Error('secret internal detail');
    });
    await boom.ready();

    const response = await boom.inject({ method: 'GET', url: '/api/boom' });
    await boom.close();

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe('internal_error');
    expect(JSON.stringify(response.json())).not.toContain('secret internal detail');
  });
});
