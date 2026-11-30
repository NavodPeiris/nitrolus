import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

/** Runs a Fetch handler on a Node request (the Vite dev server's
 * middleware): the body streams in, the response streams out, and a client
 * that goes away (Stop) aborts the request's signal. */
export async function serveFetch(req: IncomingMessage, res: ServerResponse, handler: (request: Request) => Promise<Response>) {
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) abort.abort();
  });
  const method = req.method ?? 'GET';
  const request = new Request(new URL(req.originalUrl ?? req.url ?? '/', 'http://localhost'), {
    method,
    headers: req.headers as Record<string, string>,
    body: method === 'GET' || method === 'HEAD' ? undefined : (Readable.toWeb(req) as ReadableStream),
    signal: abort.signal,
    // Node needs this for a streamed request body.
    ...({ duplex: 'half' } as object),
  });
  let response: Response;
  try {
    response = await handler(request);
  } catch (error) {
    console.error(error);
    response = Response.json({ error: 'Something went wrong.' }, { status: 500 });
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return void res.end();
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } catch {
    // The client went away mid-stream.
  }
  res.end();
}

declare module 'node:http' {
  interface IncomingMessage {
    /** Set by connect's `use(path)`, the URL before the mount path was cut. */
    originalUrl?: string;
  }
}
