/**
 * `GET /api/me` and `PATCH /api/me` (spec §3: "user, settings, target").
 *
 * There is one user object and it carries the settings; `locale` and
 * `daily_target_kcal` are columns on `users`, so inventing a separate settings
 * envelope would only add a shape to keep in sync.
 *
 * The patch schema is `additionalProperties: false` on purpose. `is_admin` and
 * `password_hash` are columns the repository is perfectly willing to update —
 * the only thing standing between a logged-in user and self-promotion is this
 * whitelist, which is why one of Stage 3's tests fires `{is_admin: true}` at it.
 */

import type { FastifyInstance } from 'fastify';

import { requireUser } from '../app.ts';
import { toPublicUser } from '../serialize.ts';
import { updateUser } from '../../repositories/users.ts';
import type { Locale } from '../../repositories/types.ts';

const patchMeSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    display_name: { type: ['string', 'null'], maxLength: 80 },
    locale: { type: 'string', enum: ['de', 'en'] },
    // Explicit null clears the target, which removes the progress UI entirely.
    // The bounds are a typo guard, not a judgement about what you should eat.
    daily_target_kcal: { type: ['integer', 'null'], minimum: 500, maximum: 20000 },
  },
} as const;

interface PatchMeBody {
  display_name?: string | null;
  locale?: Locale;
  daily_target_kcal?: number | null;
}

export function meRoutes(app: FastifyInstance): void {
  app.get('/me', { preHandler: app.authenticate }, (request) => {
    return { user: toPublicUser(requireUser(request)) };
  });

  app.patch<{ Body: PatchMeBody }>(
    '/me',
    { preHandler: app.authenticate, schema: { body: patchMeSchema } },
    (request) => {
      const user = requireUser(request);

      // `updateUser` treats a missing key as "leave alone" and an explicit null
      // as "set NULL", so the body maps straight through. An empty body is a
      // no-op returning the unchanged user rather than a 400.
      const updated = updateUser(app.db, user.id, request.body);
      return { user: toPublicUser(updated ?? user) };
    },
  );
}
