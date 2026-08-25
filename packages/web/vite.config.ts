/**
 * Dev server for `@kcal/web`.
 *
 * `host: true` binds every interface on purpose: this app is used from a phone
 * on the LAN over plain HTTP (spec §0.1), and a dev server on 127.0.0.1 cannot
 * be reached from one. `/api` is proxied to the Fastify server so the session
 * cookie is same-origin in development exactly as it is in the single-container
 * deployment (spec §6), where one process serves both.
 */

import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Where `npm run dev`/`npm start` puts the API. `PORT` there, `KCAL_API_URL` here. */
const API_TARGET = process.env.KCAL_API_URL ?? 'http://127.0.0.1:8080';

export default defineConfig({
  // Explicit, because Vite's default root is the *working directory* rather
  // than the config's own — `vite --config packages/web/vite.config.ts` from
  // the repo root would otherwise look for `index.html` beside `package.json`.
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: { '/api': { target: API_TARGET } },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
