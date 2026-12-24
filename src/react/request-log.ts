/** One request the assistant made, for `AssistantInspector`. */
export interface LoggedRequest {
  id: number;
  /** When it started (ms since the epoch). */
  at: number;
  method: string;
  url: string;
  /** The body as sent, when it was text. */
  body?: string;
  status?: number;
  /** How long until the response started. */
  ms?: number;
  error?: string;
}

export interface RequestLog {
  entries: () => readonly LoggedRequest[];
  subscribe: (listener: () => void) => () => void;
  /** `fetch`, recording each request: newest first, the last `limit`. */
  fetch: typeof fetch;
}

/** A small record of the requests made through its `fetch`. */
export function requestLog(limit = 50): RequestLog {
  let entries: LoggedRequest[] = [];
  let next = 0;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  const update = (id: number, patch: Partial<LoggedRequest>) => {
    entries = entries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry));
    emit();
  };

  return {
    entries: () => entries,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    fetch: async (input, init) => {
      const entry: LoggedRequest = {
        id: next++,
        at: Date.now(),
        method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
        url: input instanceof Request ? input.url : String(input),
        ...(typeof init?.body === 'string' && { body: init.body }),
      };
      entries = [entry, ...entries].slice(0, limit);
      emit();
      try {
        const response = await fetch(input, init);
        update(entry.id, { status: response.status, ms: Date.now() - entry.at });
        return response;
      } catch (error) {
        update(entry.id, { error: error instanceof Error ? error.message : String(error), ms: Date.now() - entry.at });
        throw error;
      }
    },
  };
}

/** One turn's trace, as `createChat({ trace: true })` sends it: where the
 * time, tokens and money went. */
export interface TurnTraceView {
  startedAt: string;
  /** What the user asked, added by the client. */
  prompt?: string;
  durationMs: number;
  spans: {
    kind: 'model' | 'tool';
    name: string;
    startMs: number;
    endMs: number;
    ttftMs?: number;
    tokens?: { input: number; cached: number; output: number };
    toolCallId?: string;
    error?: string;
  }[];
  tokens: { input: number; cached: number; output: number; total: number };
  cacheRatio: number;
  costUsd?: number;
}

export interface TraceLog {
  entries: () => readonly TurnTraceView[];
  subscribe: (listener: () => void) => () => void;
  add: (trace: TurnTraceView) => void;
}

/** The traces of the latest turns, newest first, for `AssistantInspector`. */
export function traceLog(limit = 20): TraceLog {
  let entries: TurnTraceView[] = [];
  const listeners = new Set<() => void>();
  return {
    entries: () => entries,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    add: (trace) => {
      entries = [trace, ...entries].slice(0, limit);
      listeners.forEach((listener) => listener());
    },
  };
}
