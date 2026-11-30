import { Mastra } from '@mastra/core/mastra';
import { InMemoryStore } from '@mastra/core/storage';
import { pageWriter } from './pages';
import { tutor } from './agent';

/** The Mastra instance: the tutor and page agents, threads and suspended
 * runs in memory. The Express routes (routes/tutor.ts) use it as a library;
 * `server` and `bundler` only apply to `pnpm studio` (`mastra dev`). */
export const mastra = new Mastra({
  agents: { tutor, pageWriter },
  storage: new InMemoryStore(),
  server: { port: 4174 },
  bundler: { externals: ['@electric-sql/pglite'] },
});
