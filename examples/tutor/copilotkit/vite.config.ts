import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, loadEnv, type Plugin, type ViteDevServer } from 'vite';

/** A module from `server/`, loaded through Vite so edits reload without a restart. */
const load = (server: ViteDevServer, path: string) => server.ssrLoadModule(path);

const readBody = (req: IncomingMessage, limit: number) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

const send = (res: ServerResponse, status: number, headers: Record<string, string>, body: string | Buffer) => {
  res.writeHead(status, headers);
  res.end(body);
};
const json = (res: ServerResponse, status: number, body: unknown) => send(res, status, { 'content-type': 'application/json' }, JSON.stringify(body));

/** Serves CopilotKit's runtime, uploads and pages from the dev server, so one
 * command runs it all. In production, mount the same handlers on your own server. */
const tutorApi = (): Plugin => ({
  name: 'tutor-api',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = req.url ?? '';
      try {
        if (url.startsWith('/api/copilotkit')) {
          const { copilotHandler } = await load(server, '/server/agent.ts');
          const { createCopilotNodeHandler } = await import('@copilotkit/runtime/v2/node');
          return await createCopilotNodeHandler(copilotHandler)(req, res);
        }
        const { USER } = await load(server, '/server/agent.ts');
        if (url.startsWith('/api/upload') && req.method === 'POST') {
          const { storeUpload } = await load(server, '/server/uploads.ts');
          const body = await readBody(req, 6 * 1024 * 1024).catch(() => undefined);
          if (!body) return json(res, 413, { error: 'Images must be under 5 MB.' });
          const result = storeUpload(USER.id, req.headers['content-type'] ?? '', body);
          return json(res, result.status, result.body);
        }
        if (url.startsWith('/api/files/')) {
          const { findUpload } = await load(server, '/server/uploads.ts');
          const found = findUpload(USER.id, url.split('?')[0]!);
          if (!found) return send(res, 404, { 'content-type': 'text/plain' }, 'Not found');
          return send(res, 200, { 'content-type': found.mediaType, 'x-content-type-options': 'nosniff' }, found.data);
        }
        if (url.startsWith('/api/artifacts/')) {
          const { pageResponse } = await load(server, '/server/pages.ts');
          const page = pageResponse(USER.id, url.slice('/api/artifacts'.length).split('?')[0]!);
          return send(res, page.status, page.headers, page.body);
        }
      } catch (error) {
        console.error(error);
        if (!res.headersSent) return json(res, 500, { error: 'Server error' });
        return res.end();
      }
      next();
    });
  },
});

export default defineConfig(({ mode }) => {
  // OPENROUTER_* from .env, for the server only (a VITE_
  // prefix would expose the key to the browser).
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), ['OPENROUTER_']))) process.env[key] ??= value;
  // CopilotKit's runtime sends usage telemetry unless this is set.
  process.env.COPILOTKIT_TELEMETRY_DISABLED ??= 'true';
  return {
    plugins: [react(), tutorApi()],
    server: { port: 5175, strictPort: true },
  };
});
