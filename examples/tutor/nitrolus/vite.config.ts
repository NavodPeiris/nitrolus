import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin, type ViteDevServer } from 'vite';

/** A module from `server/`, loaded through Vite so edits reload without a
 * restart. */
const load = (server: ViteDevServer, path: string) => server.ssrLoadModule(path);

/** Serves the chat endpoint, the walkthrough pages and their viewer from
 * the dev server, so one command runs it all. In production, mount the same
 * handlers on your own server. */
const tutorApi = (): Plugin => ({
  name: 'tutor-api',
  configureServer(server) {
    const node = async (handler: (request: Request) => Promise<Response> | Response) =>
      (await import('nitrolus/server')).toNodeHandler(async (request) => handler(request));
    server.middlewares.use('/api/chat', async (req, res) => {
      const { chat } = await load(server, '/server/chat.ts');
      await (await node(chat.fetch))(req, res);
    });
    server.middlewares.use('/api/artifacts', async (req, res) => {
      const { artifactsApi } = await load(server, '/server/walkthroughs.ts');
      await (await node(artifactsApi))(req, res);
    });
    // The sandboxed shell walkthrough pages play in (`artifactCard`'s shellUrl).
    server.middlewares.use('/artifact-viewer', async (req, res) => {
      const { viewerShell } = await load(server, '/server/walkthroughs.ts');
      await (await node(viewerShell))(req, res);
    });
  },
});

export default defineConfig(({ mode }) => {
  // OPENROUTER_* from .env, for the server only. Vite doesn't
  // load .env into process.env, and a VITE_ prefix would expose the key to
  // the browser.
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), ['OPENROUTER_']))) process.env[key] ??= value;
  return {
    plugins: [react(), tutorApi()],
    // nitrolus is linked from the repo: use one copy of React and the AI SDK.
    resolve: { dedupe: ['react', 'react-dom', 'ai', 'zod'] },
  };
});
