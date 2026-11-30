import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import { Readable } from 'node:stream';

/** Runs a Fetch handler on Express: the Node request as a Fetch `Request`,
 * and the `Response` written back, streaming (server-sent events go out as
 * they're made). A browser that goes away aborts the request's signal. */
export const serveFetch =
  (handler: (request: Request) => Promise<Response> | Response): ((req: ExpressRequest, res: ExpressResponse) => Promise<void>) =>
  async (req, res) => {
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
    const method = req.method;
    // `originalUrl`: the full path, before the router's mount path was cut.
    const request = new Request(new URL(req.originalUrl, `http://${req.headers.host}`), {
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
  };
