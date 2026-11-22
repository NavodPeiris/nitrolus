import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from '@ai-sdk/provider';

export type RouteEvent =
  | { type: 'hedge'; model: string; afterMs: number }
  | { type: 'winner'; model: string; ttftMs: number }
  | { type: 'failover'; from: string; to: string; error: unknown; midStream: boolean };

export interface RouteOptions {
  primary: LanguageModelV4;
  /** Models good enough to stand in for the primary, in order. Switching
   * mid-answer changes the voice, so list only equivalent models. */
  backups?: LanguageModelV4[];
  /** Start one backup when the first token is late; the first to answer
   * wins and the other is cancelled. */
  hedge?: {
    /** Fixed wait before hedging. Used until there are enough samples. */
    afterMs?: number;
    /** Hedge when the wait passes this percentile of recent times to first
     * token. */
    ttftAbove?: 'p90' | 'p95' | 'p99';
    /** Samples needed before the percentile is used. Default 20. */
    minSamples?: number;
  };
  /** When a model fails after it began answering: `continue` asks the next
   * model to carry on from the text so far (a tool call that was being
   * written is dropped and written again); `error` ends the step. Default
   * `continue`. */
  failover?: { midStream?: 'continue' | 'error' };
  onEvent?: (event: RouteEvent) => void;
}

const nameOf = (model: LanguageModelV4) => `${model.provider}:${model.modelId}`;
const CONTENT = new Set(['text-start', 'text-delta', 'reasoning-start', 'reasoning-delta', 'tool-input-start', 'tool-call']);

class Samples {
  private values: number[] = [];
  add(ms: number) {
    this.values.push(ms);
    if (this.values.length > 200) this.values.shift();
  }
  get count() {
    return this.values.length;
  }
  percentile(p: number) {
    const sorted = [...this.values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
  }
}

type Running = { abort: AbortController; ready: Promise<Attempt> };

type Attempt = {
  model: LanguageModelV4;
  abort: AbortController;
  /** Parts read before the first content, then the first content part. */
  head: LanguageModelV4StreamPart[];
  reader: ReadableStreamDefaultReader<LanguageModelV4StreamPart>;
  result: LanguageModelV4StreamResult;
  ttftMs: number;
};

/**
 * One model made of several: hedged requests (a backup starts when the
 * first token is late, the first answer wins) and failover (before the
 * answer starts, the next model is tried; mid-answer, the next model
 * continues from the text so far).
 */
export function route(options: RouteOptions): LanguageModelV4 {
  const models = [options.primary, ...(options.backups ?? [])];
  const samples = new Map<string, Samples>();
  const samplesOf = (model: LanguageModelV4) => {
    const key = nameOf(model);
    if (!samples.has(key)) samples.set(key, new Samples());
    return samples.get(key)!;
  };
  const hedgeAfter = (model: LanguageModelV4) => {
    const hedge = options.hedge;
    if (!hedge) return undefined;
    const stats = samplesOf(model);
    if (hedge.ttftAbove && stats.count >= (hedge.minSamples ?? 20))
      return stats.percentile(Number(hedge.ttftAbove.slice(1)));
    return hedge.afterMs ?? 4000;
  };

  const linked = (signal: AbortSignal | undefined) => {
    const abort = new AbortController();
    signal?.addEventListener('abort', () => abort.abort(signal.reason), { once: true });
    return abort;
  };

  /** Starts a stream and reads up to its first content part. The abort
   * controller is there at once, so a lost hedge is cancelled right away. */
  function attempt(model: LanguageModelV4, params: LanguageModelV4CallOptions): Running {
    const abort = linked(params.abortSignal);
    const started = Date.now();
    const ready = (async (): Promise<Attempt> => {
      const result = await model.doStream({ ...params, abortSignal: abort.signal });
      const reader = result.stream.getReader();
      const head: LanguageModelV4StreamPart[] = [];
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value.type === 'error') throw value.error;
          head.push(value);
          if (CONTENT.has(value.type) || value.type === 'finish') break;
        }
      } catch (error) {
        abort.abort();
        reader.cancel().catch(() => undefined);
        throw error;
      }
      return { model, abort, head, reader, result, ttftMs: Date.now() - started };
    })();
    return { abort, ready };
  }

  const cancel = (running: Running) => {
    running.abort.abort();
    running.ready.then(
      (lost) => lost.reader.cancel().catch(() => undefined),
      () => undefined,
    );
  };

  /** The first model to start answering, hedging and failing over. */
  async function firstAnswer(params: LanguageModelV4CallOptions, from = 0): Promise<{ won: Attempt; next: number }> {
    let next = from + 1;
    let lastError: unknown;
    let primary = attempt(models[from], params);
    for (;;) {
      const wait = next < models.length ? hedgeAfter(models[from]) : undefined;
      const timer =
        wait === undefined
          ? undefined
          : new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), wait).unref?.());
      try {
        const first = await (timer ? Promise.race([primary.ready, timer]) : primary.ready);
        if (first !== 'late') {
          samplesOf(first.model).add(first.ttftMs);
          options.onEvent?.({ type: 'winner', model: nameOf(first.model), ttftMs: first.ttftMs });
          return { won: first, next };
        }
        // Late: race the primary against one backup.
        options.onEvent?.({ type: 'hedge', model: nameOf(models[next]), afterMs: wait! });
        const running = primary;
        const backup = attempt(models[next++], params);
        const { won, loser } = await Promise.any([
          running.ready.then((won) => ({ won, loser: backup })),
          backup.ready.then((won) => ({ won, loser: running })),
        ]);
        void cancel(loser);
        samplesOf(won.model).add(won.ttftMs);
        options.onEvent?.({ type: 'winner', model: nameOf(won.model), ttftMs: won.ttftMs });
        return { won, next };
      } catch (error) {
        lastError = error instanceof AggregateError ? error.errors.at(-1) : error;
        if (next >= models.length) throw lastError;
        options.onEvent?.({ type: 'failover', from: nameOf(models[next - 1]), to: nameOf(models[next]), error: lastError, midStream: false });
        primary = attempt(models[next], params);
        from = next++;
      }
    }
  }

  return {
    specificationVersion: 'v4',
    provider: 'nitrolus-route',
    modelId: models.map(nameOf).join('|'),
    supportedUrls: options.primary.supportedUrls,

    async doGenerate(params): Promise<LanguageModelV4GenerateResult> {
      let lastError: unknown;
      for (const [index, model] of models.entries()) {
        try {
          return await model.doGenerate(params);
        } catch (error) {
          lastError = error;
          if (params.abortSignal?.aborted) throw error;
          if (models[index + 1])
            options.onEvent?.({ type: 'failover', from: nameOf(model), to: nameOf(models[index + 1]), error, midStream: false });
        }
      }
      throw lastError;
    },

    async doStream(params): Promise<LanguageModelV4StreamResult> {
      let { won, next } = await firstAnswer(params);
      const midStream = options.failover?.midStream ?? 'continue';
      let text = '';
      let openText: string | undefined;
      /** Tool input held back until the call is complete, so a call cut
       * off by a failure can be dropped and written again by the next model. */
      let held: LanguageModelV4StreamPart[] = [];

      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        async start(controller) {
          let idMap = new Map<string, string>();
          let sentStart = false;
          const forward = (part: LanguageModelV4StreamPart) => {
            if (part.type === 'stream-start') {
              if (sentStart) return;
              sentStart = true;
            }
            if (part.type === 'text-start') {
              // A continuation's text joins the part that was open.
              if (openText && !idMap.has(part.id)) {
                idMap.set(part.id, openText);
                return;
              }
              openText = part.id;
            }
            if ('id' in part && part.id && idMap.has(part.id) && part.type.startsWith('text'))
              part = { ...part, id: idMap.get(part.id)! } as LanguageModelV4StreamPart;
            if (part.type === 'text-delta') text += part.delta;
            if (part.type === 'text-end') openText = undefined;
            if (part.type === 'tool-input-start' || (held.length && part.type === 'tool-input-delta')) {
              held.push(part);
              return;
            }
            if (part.type === 'tool-input-end' || part.type === 'tool-call') {
              held.forEach((p) => controller.enqueue(p));
              held = [];
            }
            controller.enqueue(part);
          };

          for (;;) {
            won.head.forEach(forward);
            let failure: unknown;
            try {
              for (;;) {
                const { done, value } = await won.reader.read();
                if (done) break;
                if (value.type === 'error') {
                  failure = value.error;
                  break;
                }
                forward(value);
              }
            } catch (error) {
              failure = error;
            }
            if (failure === undefined) {
              controller.close();
              return;
            }
            const canContinue = midStream === 'continue' && next < models.length && !params.abortSignal?.aborted;
            // A half-written tool call was never shown: drop it.
            held = [];
            if (!canContinue) {
              controller.enqueue({ type: 'error', error: failure });
              controller.close();
              return;
            }
            options.onEvent?.({ type: 'failover', from: nameOf(won.model), to: nameOf(models[next]), error: failure, midStream: true });
            const prompt = [
              ...params.prompt,
              ...(text ? [{ role: 'assistant' as const, content: [{ type: 'text' as const, text }] }] : []),
              { role: 'user' as const, content: [{ type: 'text' as const, text: '<system-reminder>Your reply was cut off. Continue it exactly where it stopped, without repeating anything.</system-reminder>' }] },
            ];
            try {
              ({ won, next } = await firstAnswer({ ...params, prompt }, next));
              idMap = new Map();
            } catch (error) {
              controller.enqueue({ type: 'error', error });
              controller.close();
              return;
            }
          }
        },
        cancel() {
          won.abort.abort();
          return won.reader.cancel().catch(() => undefined);
        },
      });
      return { ...won.result, stream };
    },
  };
}
