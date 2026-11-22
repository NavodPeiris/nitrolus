import { parsePartialJson } from 'ai';
import { deepEqual } from './equal.js';
import { isOpen, openPath, readJsonPath, type JsonPath } from './partial.js';

/** Starts a safe tool's work before its input has finished streaming. */
export interface ToolPrefetch<INPUT, CONTEXT> {
  /** JSON pointers that must be complete to start, e.g. `['/query']`. */
  when: readonly string[];
  /** The early work, given the input so far. Its promise reaches `execute`
   * as `prefetched` when the final input matches on the `when` paths;
   * otherwise it's cancelled and run again with the final input. */
  run: (partial: Partial<INPUT>, ctx: CONTEXT & { signal: AbortSignal }) => Promise<unknown>;
  /** Hit or miss, and how long before `execute` the work started. */
  onResult?: (result: { tool: string; hit: boolean; savedMs: number }) => void;
}

const toPath = (pointer: string): JsonPath => pointer.split('/').slice(1);

type Started = { values: unknown[]; promise: Promise<unknown>; abort: AbortController; at: number };

/** The prefetch state for one bound tool (one request). */
export function prefetcher<INPUT, CONTEXT>(tool: string, spec: ToolPrefetch<INPUT, CONTEXT>, context: CONTEXT) {
  const paths = spec.when.map(toPath);
  const calls = new Map<string, { json: string; started?: Started; queue: Promise<void> }>();

  const start = (input: unknown, signal?: AbortSignal): Started => {
    const abort = new AbortController();
    signal?.addEventListener('abort', () => abort.abort(signal.reason), { once: true });
    const promise = spec.run(input as Partial<INPUT>, { ...context, signal: abort.signal });
    promise.catch(() => undefined); // a miss may never be awaited
    return { values: paths.map((path) => readJsonPath(input, path)), promise, abort, at: Date.now() };
  };

  return {
    onInputStart({ toolCallId }: { toolCallId: string }) {
      calls.set(toolCallId, { json: '', queue: Promise.resolve() });
    },

    onInputDelta({ toolCallId, inputTextDelta, abortSignal }: { toolCallId: string; inputTextDelta: string; abortSignal?: AbortSignal }) {
      let call = calls.get(toolCallId);
      if (!call) calls.set(toolCallId, (call = { json: '', queue: Promise.resolve() }));
      call.json += inputTextDelta;
      const json = call.json;
      // One check at a time, in order, so the work starts once.
      call.queue = call.queue.then(async () => {
        if (call.started) return;
        const { value, state } = await parsePartialJson(json);
        if (!value || typeof value !== 'object') return;
        const open = state === 'successful-parse' ? [] : openPath(value);
        const ready = paths.every((path) => readJsonPath(value, path) !== undefined && !isOpen(path, open));
        if (ready && !call.started) call.started = start(value, abortSignal);
      });
      return call.queue;
    },

    /** The work for the final input: the early one if it matches. */
    async take(toolCallId: string, input: INPUT, signal?: AbortSignal): Promise<unknown> {
      const call = calls.get(toolCallId);
      calls.delete(toolCallId);
      await call?.queue;
      const values = paths.map((path) => readJsonPath(input, path));
      if (call?.started && deepEqual(values, call.started.values)) {
        spec.onResult?.({ tool, hit: true, savedMs: Date.now() - call.started.at });
        return call.started.promise;
      }
      call?.started?.abort.abort();
      spec.onResult?.({ tool, hit: false, savedMs: 0 });
      return start(input, signal).promise;
    },
  };
}
