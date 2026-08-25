/**
 * Process entrypoint: open the database, migrate it, make sure someone can log
 * in, then serve.
 *
 * Bound to 0.0.0.0 because the whole point is reaching it from a phone on the
 * LAN (spec §6). Plain HTTP, no TLS, no redirect — spec §0.1.
 */

import { openDatabase, resolveDatabasePath } from './db/connect.ts';
import { migrate } from './db/migrate.ts';
import { createAnalysisClient } from './analysis/factory.ts';
import { hasSamplerDeterminism } from './analysis/models.ts';
import { ensureFirstBootAdmin } from './auth/bootstrap.ts';
import { buildApp } from './http/app.ts';

const DEFAULT_PORT = 8080;

/** Long enough that guessing it is not the weak link; the LAN sniffing risk is. */
const MIN_SECRET_LENGTH = 32;

function requireSessionSecret(env: NodeJS.ProcessEnv): string {
  const secret = env.SESSION_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `SESSION_SECRET must be set and at least ${MIN_SECRET_LENGTH} characters. ` +
        'Generate one with: node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"',
    );
  }
  return secret;
}

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const sessionSecret = requireSessionSecret(env);
  const path = resolveDatabasePath(env);

  const db = openDatabase(path);
  const migration = migrate(db);
  const firstBoot = await ensureFirstBootAdmin(db, env);

  // Built before `listen` so a missing key or an unreadable prompt file fails
  // at boot rather than on the first meal somebody tries to log.
  const analysisClient = createAnalysisClient(env);

  const app = buildApp({ db, sessionSecret, analysisClient });
  app.log.info({ path, ...migration }, 'database ready');
  if (firstBoot.created) app.log.info({ username: firstBoot.user?.username }, 'created first admin');

  app.log.info(
    { model: analysisClient.model, promptVersion: analysisClient.promptVersion },
    'analysis client ready',
  );

  // Spec §4 asks for this to be recorded when it happens: on a model without
  // sampling parameters, `temperature: 0` is gone and the analyses cache is the
  // only mechanism left holding "the same input always gives the same number".
  if (!hasSamplerDeterminism(analysisClient.model)) {
    app.log.warn(
      { model: analysisClient.model },
      'model does not accept temperature — determinism now rests on the analyses cache alone (spec §4); record this in docs/log.md',
    );
  }

  const close = () => {
    void app.close().then(() => {
      db.close();
      process.exit(0);
    });
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);

  await app.listen({ port: Number(env.PORT ?? DEFAULT_PORT), host: '0.0.0.0' });
}

if (process.argv[1]?.endsWith('main.ts') || process.argv[1]?.endsWith('main.js')) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
