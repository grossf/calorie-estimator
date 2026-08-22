/**
 * `POST /api/auth/login`, `POST /api/auth/logout` (spec §3).
 *
 * No registration route exists and none is coming — admins create users
 * (spec §0.1). Rate limiting is deferred to the day this is exposed beyond the
 * LAN, which is written up in spec §9 rather than left as a TODO here.
 */

import type { FastifyInstance } from 'fastify';

import { ApiError } from '../errors.ts';
import { toPublicUser } from '../serialize.ts';
import { SESSION_COOKIE, clearedCookieOptions, encodeSession, sessionCookieOptions } from '../session.ts';
import { burnVerificationTime, verifyPassword } from '../../auth/password.ts';
import { getUserByUsername } from '../../repositories/users.ts';

const loginSchema = {
  type: 'object',
  required: ['username', 'password'],
  additionalProperties: false,
  properties: {
    username: { type: 'string', minLength: 1, maxLength: 64 },
    password: { type: 'string', minLength: 1, maxLength: 1024 },
  },
} as const;

interface LoginBody {
  username: string;
  password: string;
}

export function authRoutes(app: FastifyInstance): void {
  app.post<{ Body: LoginBody }>(
    '/auth/login',
    { schema: { body: loginSchema } },
    async (request, reply) => {
      const { username, password } = request.body;
      const user = getUserByUsername(app.db, username);

      // Same response and roughly the same latency either way: an unknown
      // username must not be distinguishable from a wrong password.
      if (user === undefined) {
        await burnVerificationTime();
        throw ApiError.invalidCredentials();
      }

      if (!(await verifyPassword(user.password_hash, password))) {
        throw ApiError.invalidCredentials();
      }

      void reply.setCookie(SESSION_COOKIE, encodeSession(user.id), sessionCookieOptions());
      return { user: toPublicUser(user) };
    },
  );

  app.post('/auth/logout', (request, reply) => {
    // Deliberately works without a session: clearing a cookie you may not have
    // is harmless, and 401-ing a logout is a nuisance with no security value.
    void reply.clearCookie(SESSION_COOKIE, clearedCookieOptions());
    return { ok: true };
  });
}
