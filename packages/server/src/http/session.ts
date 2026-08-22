/**
 * Sessions are a stateless signed cookie (plan.md → Decisions): no session
 * table, no server-side store, nothing to expire or clean up. The cookie is
 * `<user_id>.<issued_at_epoch_seconds>`, HMAC-signed by `@fastify/cookie` with
 * `SESSION_SECRET`.
 *
 * `HttpOnly` and `SameSite=Lax`, and deliberately **not** `Secure` — spec §0.1:
 * this runs on a LAN over plain HTTP, where a `Secure` cookie would simply
 * never be sent. The accepted risk is written up there and in §9; do not add
 * `secure: true` here.
 *
 * The issued-at half is what makes the one-year expiry real. A cookie's
 * `Max-Age` is a request from the server that the browser is free to ignore,
 * so the age is re-checked on the way in as well.
 */

import type { CookieSerializeOptions } from '@fastify/cookie';

export const SESSION_COOKIE = 'kcal_session';

/** One year (plan.md → Decisions). */
export const SESSION_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

export interface Session {
  userId: number;
  issuedAt: number;
}

export function sessionCookieOptions(): CookieSerializeOptions {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: SESSION_MAX_AGE_SECONDS,
    signed: true,
  };
}

/** Same attributes minus the lifetime — a browser only drops a cookie it can match. */
export function clearedCookieOptions(): CookieSerializeOptions {
  return { path: '/', httpOnly: true, sameSite: 'lax' };
}

export function encodeSession(userId: number, now: number = Date.now()): string {
  return `${userId}.${Math.floor(now / 1000)}`;
}

/**
 * Parse an already-unsigned cookie value. Returns null for anything malformed
 * or older than the session lifetime; the caller turns that into a 401.
 */
export function decodeSession(value: string, now: number = Date.now()): Session | null {
  const [rawId, rawIssuedAt, ...rest] = value.split('.');
  if (rest.length > 0 || rawId === undefined || rawIssuedAt === undefined) return null;

  const userId = Number(rawId);
  const issuedAt = Number(rawIssuedAt);
  if (!Number.isInteger(userId) || userId <= 0) return null;
  if (!Number.isInteger(issuedAt) || issuedAt <= 0) return null;

  const ageSeconds = Math.floor(now / 1000) - issuedAt;
  if (ageSeconds > SESSION_MAX_AGE_SECONDS) return null;

  return { userId, issuedAt };
}
