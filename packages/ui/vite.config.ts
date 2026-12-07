import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { DEFAULT_PORT, DEV_UI_PORT } from '../server/src/protocol';
import { ensureSessionToken } from '../server/src/session';

const apiPort = Number(process.env.AGENT_OFFICE_PORT ?? DEFAULT_PORT);
const target = `http://127.0.0.1:${apiPort}`;

/**
 * The dev proxy attaches the local session token itself, so the browser never
 * holds it and the API stays closed to anything else on the machine. In a
 * production build Fastify serves the page and sets the token as a cookie.
 */
const token = ensureSessionToken();
const headers = { 'x-agent-office-token': token };

export default defineConfig({
  resolve: {
    // The wire types live with the server, which owns them. The file is
    // types-and-constants only, so importing it here costs nothing at runtime.
    alias: { '@shared': fileURLToPath(new URL('../server/src/protocol.ts', import.meta.url)) },
  },
  server: {
    port: DEV_UI_PORT,
    strictPort: true,
    host: '127.0.0.1',
    proxy: {
      '/api': { target, changeOrigin: false, headers },
      '/ws': { target, ws: true, headers },
      '/terminal': { target, ws: true, headers },
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
  },
});
