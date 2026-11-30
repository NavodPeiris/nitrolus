import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import { Readable } from 'node:stream';

/** Runs a Fetch handler (Request → Response) on Express: the body streams
 * in, the response streams out (each chunk is written as it comes, so SSE
 * flushes), and a client that goes away (Stop) aborts the request's signal.
 * The handler also gets the route's `:params`. Don't put a body parser in
 * front of it: the handler reads the body. */
export const serveFetch =
  (handler: (request: Request, params: Record<string, string>) => Response | Promise<Response>): ((req: ExpressRequest, res: ExpressResponse) => Promise<void>) =>
  async (req, res) => {
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    let response: Response;
    try {
      response = await handler(toRequest(req, abort.signal), req.params as Record<string, string>);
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
  };

/** The Fetch `Request` for an Express one, with the full URL (before the
 * router's mount path was cut). */
function toRequest(req: ExpressRequest, signal: AbortSignal) {
  const method = req.method;
  return new Request(new URL(req.originalUrl, 'http://localhost'), {
    method,
    headers: req.headers as Record<string, string>,
    body: method === 'GET' || method === 'HEAD' ? undefined : (Readable.toWeb(req) as ReadableStream),
    signal,
    // Node needs this for a streamed request body.
    ...({ duplex: 'half' } as object),
  });
}
