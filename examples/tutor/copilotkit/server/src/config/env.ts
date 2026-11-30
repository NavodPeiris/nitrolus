import { existsSync } from 'node:fs';

/** OPENROUTER_* and the like from `server/.env` (the folder the server runs
 * in), before any other module reads them. `src/index.ts` imports this first. */
if (existsSync('.env')) process.loadEnvFile('.env');

// CopilotKit's runtime sends usage telemetry unless this is set.
process.env.COPILOTKIT_TELEMETRY_DISABLED ??= 'true';
