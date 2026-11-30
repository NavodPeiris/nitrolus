import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin, type ViteDevServer } from 'vite';

/** A Node request as a Fetch `Request`, and a Fetch `Response` written back,
 * streaming (server-sent events go out as they're made). */
async function serve(req: IncomingMessage, res: ServerResponse, handler: (request: Request) => Promise<Response> | Response) {
  const controller = new AbortController();
  res.on('close', () => controller.abort());
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
  const method = req.method ?? 'GET';
  const request = new Request(new URL((req as IncomingMessage & { originalUrl?: string }).originalUrl ?? req.url ?? '/', `http://${req.headers.host}`), {
    method,
    headers,
    signal: controller.signal,
    ...(method !== 'GET' && method !== 'HEAD' && { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' }),
  });
  try {
    const response = await handler(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (!response.body) return void res.end();
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk);
    res.end();
  } catch (error) {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
    res.end(controller.signal.aborted ? undefined : String(error instanceof Error ? error.message : error));
  }
}

/** A module from `server/`, loaded through Vite so edits reload without a
 * restart. */
const load = (server: ViteDevServer) => server.ssrLoadModule('/server/chat.ts') as Promise<typeof import('./server/chat')>;

/** Serves the chat endpoint and the pages from the dev server, so one
 * command runs it all. In production, mount the same handlers on a server. */
const tutorApi = (): Plugin => ({
  name: 'tutor-api',
  configureServer(server) {
    server.middlewares.use('/api/chat', async (req, res) => serve(req, res, (await load(server)).handleChat));
    server.middlewares.use('/api/artifacts', async (req, res) => serve(req, res, (await load(server)).handleArtifacts));
  },
});

export default defineConfig(({ mode }) => {
  // OPENROUTER_* from .env, for the server only.
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), ['OPENROUTER_']))) process.env[key] ??= value;
  return {
    plugins: [react(), tutorApi()],
    server: { port: 5177, strictPort: true },
  };
});
