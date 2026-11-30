import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/** The page runs on port 5734 and the API in ../server (Express, port
 * 3000). In development Vite forwards the API's routes (`/tutor`) there, so
 * the page calls them on its own origin; in production put both behind one
 * origin the same way. */
const api = process.env.API_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5734,
    strictPort: true,
    proxy: { '/tutor': api },
    // `@shared` lives in ../server.
    fs: { allow: ['..'] },
  },
  preview: {
    port: 5734,
    strictPort: true,
    proxy: { '/tutor': api },
  },
  resolve: {
    // How each tool shows and the cards' schemas, shared with the server.
    alias: { '@shared': fileURLToPath(new URL('../server/src/shared', import.meta.url)) },
    // The shared schemas import zod: bundle the client's one copy.
    dedupe: ['zod'],
  },
});
