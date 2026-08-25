/**
 * The Fastify app. Built from an already-open database rather than opening one
 * itself, so tests can hand it a temp file and `main.ts` keeps ownership of the
 * connection's lifetime.
 *
 * Everything the API answers with — success or failure — is JSON, and every
 * failure goes through one error handler so the envelope in `errors.ts` is the
 * only error shape a client ever has to parse.
 */

import cookie from '@fastify/cookie';
import type { Database } from 'better-sqlite3';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';

import { ApiError } from './errors.ts';
import { analyzeRoutes } from './routes/analyze.ts';
import { authRoutes } from './routes/auth.ts';
import { dayRoutes } from './routes/days.ts';
import { entryRoutes } from './routes/entries.ts';
import { mealRoutes } from './routes/meals.ts';
import { meRoutes } from './routes/me.ts';
import { statsRoutes } from './routes/stats.ts';
import { SESSION_COOKIE, decodeSession } from './session.ts';
import type { AnalysisClient } from '../analysis/client.ts';
import { StubClient } from '../analysis/stub-client.ts';
import { getUser, type UserRow } from '../repositories/users.ts';

declare module 'fastify' {
  interface FastifyInstance {
    db: Database;
    /** Where estimates come from. A stub until Stage 7 swaps the real one in. */
    analysis: AnalysisClient;
    /** preHandler: 401 unless the request carries a valid session. */
    authenticate: (request: FastifyRequest) => Promise<void>;
  }

  interface FastifyRequest {
    /** Set by `authenticate`; null on unauthenticated routes. */
    user: UserRow | null;
  }
}

export interface AppOptions {
  db: Database;
  /** `SESSION_SECRET`. Signs the session cookie; rotating it logs everyone out. */
  sessionSecret: string;
  /** Pino config, or `false` in tests. Defaults to request logging on stdout. */
  logger?: FastifyServerOptions['logger'];
  /**
   * Defaults to the stub. Passing the client in rather than constructing it
   * here is what lets Stage 7 select stub vs. real from an env flag without
   * this file learning about `ANTHROPIC_API_KEY`, and what lets a test swap the
   * model or the prompt version to prove the cache key covers both.
   */
  analysisClient?: AnalysisClient;
}

/**
 * Look the session's user up on every request rather than trusting the cookie's
 * contents. It costs one indexed primary-key read and it is what makes deleting
 * a user actually revoke their sessions — the alternative, for a stateless
 * cookie, is a year of valid tokens for an account that no longer exists.
 */
function sessionUser(app: FastifyInstance, request: FastifyRequest): UserRow | null {
  const raw = request.cookies[SESSION_COOKIE];
  if (raw === undefined) return null;

  const unsigned = request.unsignCookie(raw);
  if (!unsigned.valid || unsigned.value == null) return null;

  const session = decodeSession(unsigned.value);
  if (session === null) return null;

  return getUser(app.db, session.userId) ?? null;
}

export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? { level: process.env.LOG_LEVEL ?? 'info' },
    // Spec §3 is JSON in / JSON out; an unknown key is a client bug worth a 400
    // rather than something to silently drop.
    //
    // `coerceTypes: false` overrides a Fastify default, and it matters more here
    // than in most apps: AJV's coercion table turns `null` into `0` for an
    // integer field, so `{"kcal_likely": null}` would have been accepted as a
    // zero-calorie entry. A missing number must never arrive as 0 (spec §1) —
    // it has to be a 400. The cost is that path parameters stay strings, which
    // the routes parse explicitly.
    ajv: { customOptions: { removeAdditional: false, allErrors: true, coerceTypes: false } },
  });

  app.decorate('db', options.db);
  app.decorate('analysis', options.analysisClient ?? new StubClient());
  app.decorateRequest('user', null);

  app.register(cookie, { secret: options.sessionSecret });

  app.decorate('authenticate', async (request: FastifyRequest) => {
    const user = sessionUser(app, request);
    if (user === null) throw ApiError.unauthorized();
    request.user = user;
  });

  app.setNotFoundHandler((request, reply) => {
    const error = ApiError.notFound(`No route for ${request.method} ${request.url}.`);
    void reply.status(error.statusCode).send(error.toEnvelope());
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ApiError) {
      void reply.status(error.statusCode).send(error.toEnvelope());
      return;
    }

    // Schema validation, unparseable JSON, wrong content type: all client-side,
    // all 4xx, and the message names the offending field.
    if (error.validation !== undefined || (error.statusCode ?? 500) < 500) {
      const wrapped = ApiError.badRequest(error.message, error.validation);
      void reply.status(error.statusCode ?? 400).send(wrapped.toEnvelope());
      return;
    }

    // Genuinely unexpected. Log the real thing, return a generic one.
    request.log.error({ err: error }, 'unhandled error');
    void reply
      .status(500)
      .send(new ApiError(500, 'internal_error', 'Something went wrong.').toEnvelope());
  });

  app.register(authRoutes, { prefix: '/api' });
  app.register(meRoutes, { prefix: '/api' });
  app.register(dayRoutes, { prefix: '/api' });
  app.register(entryRoutes, { prefix: '/api' });
  app.register(mealRoutes, { prefix: '/api' });
  app.register(analyzeRoutes, { prefix: '/api' });
  app.register(statsRoutes, { prefix: '/api' });

  return app;
}

/** Narrows `request.user` after the `authenticate` preHandler has run. */
export function requireUser(request: FastifyRequest): UserRow {
  if (request.user === null) throw ApiError.unauthorized();
  return request.user;
}
