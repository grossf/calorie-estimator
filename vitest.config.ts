import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * `@kcal/core` resolves to `dist/` for consumers, which means a stale build
 * would let server tests pass against yesterday's arithmetic. Under Vitest it
 * points at the source instead, so `npm test` never needs a build step and can
 * never test the wrong copy.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@kcal/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
    },
  },
});
