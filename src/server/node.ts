import type { IncomingMessage, ServerResponse } from 'node:http';

type FetchHandler = (request: Request) => Promise<Response>;

/** A Node request that a body parser (express.json, Nest) may have read. */
type NodeRequest = IncomingMessage & { body?: unknown; originalUrl?: string };

/** The body as the client sent it: bytes stay bytes (a file upload is
 * multipart binary), a parser's string stays a string, and a parsed object
 * goes back to JSON. */
async function readBody(req: NodeRequest): Promise<string | Uint8Array<ArrayBuffer> | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  if (req.body !== undefined) {
    if (typeof req.body === 'string') return req.body;
    if (req.body instanceof Uint8Array) return new Uint8Array(req.body);
    return JSON.stringify(req.body);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * Runs a Fetch handler (like `createChat().handler`) on Node's http,
 * Express or Nest. The request is aborted when the client disconnects, so
 * the model stops and the turn is refunded if nothing came out.
 *
 * Express: `app.post('/api/chat', toNodeHandler(chat.handler))`.
 * Nest: `@Post() send(@Req() req, @Res() res) { return toNodeHandler(chat.handler)(req, res); }`
 */
export function toNodeHandler(handler: FetchHandler) {
  return async (req: NodeRequest, res: ServerResponse): Promise<void> => {
    const abort = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) abort.abort();
    });

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
      else if (value !== undefined) headers.set(key, value);
    }
    const host = req.headers.host ?? 'localhost';
    const request = new Request(new URL(req.originalUrl ?? req.url ?? '/', `http://${host}`), {
      method: req.method,
      headers,
      body: await readBody(req),
      signal: abort.signal,
    });

    const response = await handler(request);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (!response.body) {
      res.end();
      return;
    }
    // Imported here so `nitrolus/server` still loads on Workers and Deno.
    const { Readable } = await import('node:stream');
    const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
    abort.signal.addEventListener('abort', () => body.destroy(), { once: true });
    body.pipe(res);
  };
}
