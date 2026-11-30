import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The page runs on port 5734 and the API in ../server (Express, port
 * 3000). In development Vite forwards the API's routes there, so the page
 * calls `/api/...` on its own origin; in production put both behind one
 * origin the same way. */
const api = process.env.API_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5734,
    strictPort: true,
    proxy: {
      '/api': api,
      '/artifact-viewer': api,
    },
  },
  preview: {
    port: 5734,
    strictPort: true,
    proxy: {
      '/api': api,
      '/artifact-viewer': api,
    },
  },
  // nitrolus is linked from the repo: use one copy of React and the AI SDK.
  resolve: { dedupe: ['react', 'react-dom', 'ai', 'zod'] },
});
