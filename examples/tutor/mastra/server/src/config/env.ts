import { existsSync } from 'node:fs';

/** OPENROUTER_* and the like from `server/.env` (the folder the server runs
 * in), before any other module reads them. `src/index.ts` imports this first. */
if (existsSync('.env')) process.loadEnvFile('.env');
