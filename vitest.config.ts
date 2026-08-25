import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * `@kcal/core` resolves to `dist/` for consumers, which means a stale build
 * would let server tests pass against yesterday's arithmetic. Under Vitest it
 * points at the source instead, so `npm test` never needs a build step and can
 * never test the wrong copy.
 *
 * `@kcal/web`'s tests are `.tsx` and live outside that package's `include`, so
 * esbuild is told how to transform JSX here rather than being left to infer it
 * from a tsconfig that does not list the file. The setting only applies to
 * files esbuild loads as JSX, so the server and core suites are unaffected.
 * Those tests also need a DOM, which they ask for per file with an
 * `@vitest-environment jsdom` docblock — the default stays `node`.
 */
export default defineConfig({
  esbuild: {
    jsx: 'automatic',
  },
  resolve: {
    alias: {
      '@kcal/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
    },
  },
});
