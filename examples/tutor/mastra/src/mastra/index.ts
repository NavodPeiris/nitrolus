import { Mastra } from '@mastra/core/mastra';
import { InMemoryStore } from '@mastra/core/storage';
import { pageWriter } from './pages';
import { tutor } from './agent';
import { apiRoutes } from './routes';

/** The Mastra server (`mastra dev`): the tutor and page agents, threads
 * and suspended runs in memory, and the app's routes under `/tutor`. The
 * Vite dev server on 5174 proxies `/tutor` here. */
export const mastra = new Mastra({
  agents: { tutor, pageWriter },
  storage: new InMemoryStore(),
  server: {
    port: 4174,
    bodySizeLimit: 8 * 1024 * 1024,
    apiRoutes,
  },
  bundler: { externals: ['@electric-sql/pglite'] },
});
