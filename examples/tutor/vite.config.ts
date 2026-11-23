import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Serves the chat endpoint from the dev server, so one command runs it all.
 * In production, mount `chat.fetch` on your own server instead. */
const chatApi = (): Plugin => ({
  name: 'chat-api',
  configureServer(server) {
    server.middlewares.use('/api/chat', async (req, res) => {
      // Loaded through Vite, so edits to the server reload without a restart.
      const { chat } = await server.ssrLoadModule('/server/chat.ts');
      const { toNodeHandler } = await import('nitrolus/server');
      await toNodeHandler(chat.fetch)(req, res);
    });
  },
});

export default defineConfig({
  plugins: [react(), chatApi()],
  // nitrolus is linked from the repo: use one copy of React and the AI SDK.
  resolve: { dedupe: ['react', 'react-dom', 'ai', 'zod'] },
});
