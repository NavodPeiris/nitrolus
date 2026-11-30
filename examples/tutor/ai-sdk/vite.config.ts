import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

/** Serves the chat endpoint and the pages from the dev server, so one
 * command runs it all. Server modules load through Vite, so edits reload
 * without a restart. */
const tutorApi = (): Plugin => ({
  name: 'tutor-api',
  configureServer(server) {
    const load = async () => ({
      ...((await server.ssrLoadModule('/server/http.ts')) as typeof import('./server/http')),
      ...((await server.ssrLoadModule('/server/chat.ts')) as typeof import('./server/chat')),
      ...((await server.ssrLoadModule('/server/pages.ts')) as typeof import('./server/pages')),
    });
    server.middlewares.use('/api/chat', async (req, res) => {
      const { serveFetch, chatApi } = await load();
      await serveFetch(req, res, chatApi);
    });
    server.middlewares.use('/api/artifacts', async (req, res) => {
      const { serveFetch, artifactsApi } = await load();
      await serveFetch(req, res, async (request) => artifactsApi(request, 'demo-user'));
    });
  },
});

export default defineConfig(({ mode }) => {
  // OPENROUTER_* from .env, for the server only.
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), ['OPENROUTER_']))) process.env[key] ??= value;
  return { plugins: [react(), tutorApi()], server: { port: 5176, strictPort: true } };
});
