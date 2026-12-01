import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const pkg = (name: string) => fileURLToPath(new URL(`../../packages/${name}/src/index.ts`, import.meta.url));

/**
 * The web client is served from the same origin as the API: the reverse proxy
 * (TLS 1.3) maps /api/* to the NestJS API without the prefix, and /api/ws to
 * the Socket.io endpoint. The dev server does the same.
 */
const API = process.env.PUET_API_URL ?? 'http://127.0.0.1:3000';

/**
 * Emoji names and categories (Emojibase) for the composer's emoji picker, served
 * by this server at /emoji/<locale>/{data,messages}.json instead of a CDN, so the
 * CSP keeps `connect-src 'self'` and on-premise installs work offline.
 */
function emojiData(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve('emojibase-data/package.json'));
  const files = ['uk', 'en'].flatMap((l) => ['data.json', 'messages.json'].map((f) => `${l}/${f}`));
  const read = (f: string) => readFileSync(join(root, f));
  return {
    name: 'puet-emoji-data',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = req.url?.split('?')[0]?.replace(/^\/emoji\//, '');
        if (!req.url?.startsWith('/emoji/') || !f || !files.includes(f)) return next();
        res.setHeader('content-type', 'application/json');
        res.end(read(f));
      });
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: 'asset', fileName: `emoji/${f}`, source: read(f) });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), emojiData()],
  resolve: {
    // Workspace packages are compiled from source (they publish CommonJS for Node).
    alias: { '@puet/shared': pkg('shared'), '@puet/signing': pkg('signing'), '@puet/e2ee': pkg('e2ee') },
  },
  optimizeDeps: { exclude: ['@matrix-org/matrix-sdk-crypto-wasm'] },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api/ws': { target: API, ws: true, rewrite: (p) => p.replace(/^\/api/, '') },
      '/api': { target: API, changeOrigin: false, rewrite: (p) => p.replace(/^\/api/, '') },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        // nginx's stock mime.types has no .mjs, so the PDF.js worker was served as
        // application/octet-stream and refused under `nosniff`. Emit it as .js.
        assetFileNames: (a) => (a.names?.[0] ?? a.name ?? '').endsWith('.mjs') ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]',
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}'],
    css: false,
  },
});
