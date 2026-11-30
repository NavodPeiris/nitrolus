import type { UIMessage, UIMessageChunk } from 'ai';

const encoder = new TextEncoder();
/** One server-sent event, as the AI SDK's UI message stream writes it. */
export const encodeChunk = (chunk: UIMessageChunk | '[DONE]') =>
  encoder.encode(`data: ${chunk === '[DONE]' ? chunk : JSON.stringify(chunk)}\n\n`);

type Subscriber = { write: (bytes: Uint8Array) => void; close: () => void };

/** A reply being streamed, that any number of clients can follow. */
export interface LiveRun {
  readonly threadId: string;
  readonly abort: AbortController;
  /** Messages sent with `mode: 'steer'`, read at the next step boundary. */
  readonly inbox: UIMessage[];
  /** Resolves once the run is over and its messages are saved. */
  readonly done: Promise<void>;
  /** Encodes a chunk once and writes it to every subscriber. */
  publish(chunk: UIMessageChunk): Uint8Array;
  /** Ends the run: subscribers get `[DONE]` and close. */
  end(): void;
  /** Follows the run: the chunks so far (snapshot), then live ones. */
  subscribe(write: Subscriber['write'], close: Subscriber['close']): (() => void) | undefined;
}

/** Live runs by thread: one at a time per thread. `memoryRunHub` is per
 * process; `redisRunHub` follows runs across servers. */
export interface RunHub {
  /** Starts a run, or returns undefined when one is already live. */
  start(threadId: string): LiveRun | undefined | Promise<LiveRun | undefined>;
  active(threadId: string): LiveRun | undefined | Promise<LiveRun | undefined>;
  /** Follows every run on a thread, now (from its start) and later, until
   * unsubscribed. */
  watch(threadId: string, write: Subscriber['write']): (() => void) | undefined;
}

export interface RunHubOptions {
  /** Chunks kept per run for late joiners. Default 20,000. */
  maxBuffer?: number;
  /** Clients following one thread. Default 50. */
  maxSubscribers?: number;
}

/** A run hub in memory. */
export function memoryRunHub({ maxBuffer = 20_000, maxSubscribers = 50 }: RunHubOptions = {}): RunHub {
  const runs = new Map<string, LiveRun>();
  const buffers = new Map<string, Uint8Array[]>();
  const watchers = new Map<string, Set<Subscriber['write']>>();
  const count = (threadId: string, run?: { size: number }) => (watchers.get(threadId)?.size ?? 0) + (run?.size ?? 0);

  return {
    start(threadId) {
      if (runs.has(threadId)) return undefined;
      const frames: Uint8Array[] = [];
      buffers.set(threadId, frames);
      let overflowed = false;
      const subscribers = new Set<Subscriber>();
      let finish!: () => void;
      const done = new Promise<void>((resolve) => (finish = resolve));
      const fanOut = (bytes: Uint8Array) => {
        subscribers.forEach((s) => s.write(bytes));
        watchers.get(threadId)?.forEach((write) => write(bytes));
      };
      const run: LiveRun = {
        threadId,
        abort: new AbortController(),
        inbox: [],
        done,
        publish(chunk) {
          const bytes = encodeChunk(chunk);
          if (frames.length < maxBuffer) frames.push(bytes);
          else overflowed = true;
          fanOut(bytes);
          return bytes;
        },
        end() {
          if (runs.get(threadId) !== run) return;
          runs.delete(threadId);
          buffers.delete(threadId);
          subscribers.forEach((s) => {
            s.write(encodeChunk('[DONE]'));
            s.close();
          });
          subscribers.clear();
          finish();
        },
        subscribe(write, close) {
          if (count(threadId, subscribers) >= maxSubscribers) return undefined;
          if (overflowed) {
            write(encodeChunk({ type: 'error', errorText: 'This reply is too long to join midway. Reload the conversation.' }));
            close();
            return () => undefined;
          }
          frames.forEach(write);
          const subscriber = { write, close };
          subscribers.add(subscriber);
          return () => subscribers.delete(subscriber);
        },
      };
      runs.set(threadId, run);
      return run;
    },
    active: (threadId) => runs.get(threadId),
    watch(threadId, write) {
      if (count(threadId, runs.get(threadId) ? { size: 0 } : undefined) >= maxSubscribers) return undefined;
      if (!watchers.has(threadId)) watchers.set(threadId, new Set());
      buffers.get(threadId)?.forEach(write);
      watchers.get(threadId)!.add(write);
      return () => {
        watchers.get(threadId)?.delete(write);
        if (!watchers.get(threadId)?.size) watchers.delete(threadId);
      };
    },
  };
}

/** A server-sent events response from a hub subscription. */
export function sseResponse(start: (write: (bytes: Uint8Array) => void, close: () => void) => (() => void) | undefined, signal?: AbortSignal): Response | undefined {
  let unsubscribe: (() => void) | undefined;
  let refused = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        controller.close();
      };
      unsubscribe = start((bytes) => !closed && controller.enqueue(bytes), close);
      if (!unsubscribe) refused = true;
      signal?.addEventListener('abort', () => {
        unsubscribe?.();
        close();
      });
    },
    cancel() {
      unsubscribe?.();
    },
  });
  if (refused) return undefined;
  return new Response(body, { headers: UI_STREAM_HEADERS });
}

export const UI_STREAM_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
  'x-vercel-ai-ui-message-stream': 'v1',
  'x-accel-buffering': 'no',
};
