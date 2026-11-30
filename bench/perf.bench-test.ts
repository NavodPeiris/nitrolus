/**
 * Nitrolus's speed checks: the numbers behind the comparison table, run
 * against the AI SDK path in the same process so anyone can re-run them.
 *
 *   pnpm bench                       # measure, print, write bench/results.json
 *   pnpm bench:check                 # also fail on a metric >5% worse than bench/baseline.json
 *   NITROLUS_BENCH_UPDATE=1 pnpm bench   # write the current numbers as the new baseline
 *
 * Each metric is the median of several runs. Times vary between machines,
 * so make the baseline on the machine that checks against it (the CI runner).
 */
import { AbstractChat, type ChatState, type ChatStatus, type ChatTransport, type UIMessage, type UIMessageChunk } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import { SharedChat } from '../src/client/chat-store.js';
import { createChat } from '../src/server/chat.js';
import { memoryThreadStore } from '../src/server/thread-store.js';

const RUNS = Number(process.env.NITROLUS_BENCH_RUNS ?? 7);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
async function measure(run: () => Promise<number | void>, runs = RUNS) {
  await run(); // warm-up
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    const reported = await run();
    times.push(typeof reported === 'number' ? reported : performance.now() - started);
  }
  return median(times);
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** A model that streams `deltas` text parts as fast as it can. */
const fastModel = (deltas: number) =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] } as never);
          controller.enqueue({ type: 'text-start', id: 't' } as never);
          for (let i = 0; i < deltas; i++) controller.enqueue({ type: 'text-delta', id: 't', delta: 'word ' } as never);
          controller.enqueue({ type: 'text-end', id: 't' } as never);
          controller.enqueue({ type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage } as never);
          controller.close();
        },
      }),
    }),
  });

let thread = 0;
const send = (chat: ReturnType<typeof createChat>, extra: object = {}) =>
  chat.handler(
    new Request('http://bench/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: `t${thread++}`, message: { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Go' }] }, ...extra }),
    }),
  );
const chatWith = (model: MockLanguageModelV4, engine: 'ai-sdk' | 'single-pass') =>
  createChat({ authenticate: async () => ({ id: 'u' }), tools: [], toolContext: () => ({}), model, system: 's', threads: memoryThreadStore(), engine });

/** The AI SDK's React state, as `@ai-sdk/react` keeps it: every update
 * deep-clones the message being streamed. */
class CloningState implements ChatState<UIMessage> {
  status: ChatStatus = 'ready';
  error: Error | undefined;
  messages: UIMessage[];
  constructor(messages: UIMessage[]) {
    this.messages = messages;
  }
  pushMessage = (message: UIMessage) => void (this.messages = this.messages.concat(message));
  popMessage = () => void (this.messages = this.messages.slice(0, -1));
  replaceMessage = (index: number, message: UIMessage) => {
    this.messages = [...this.messages.slice(0, index), structuredClone(message), ...this.messages.slice(index + 1)];
  };
  snapshot = <T>(value: T): T => structuredClone(value);
}
class CloningChat extends AbstractChat<UIMessage> {
  constructor(init: { id: string; messages: UIMessage[]; transport: ChatTransport<UIMessage> }) {
    super({ ...init, state: new CloningState(init.messages) });
  }
}

/** A thread with a 300 KB tool result, then a reply of `deltas` words. */
const bigHistory: UIMessage[] = [
  { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Run it' }] },
  {
    id: 'a1',
    role: 'assistant',
    parts: [{ type: 'tool-run-sql', toolCallId: 'c1', state: 'output-available', input: {}, output: { rows: Array.from({ length: 3000 }, (_, i) => ({ id: i, text: 'x'.repeat(90) })) } } as never],
  },
];
const bigOutput = bigHistory[1]!.parts[0] as unknown as { output: unknown };
const replyTransport = (deltas: number, withTool = false): ChatTransport<UIMessage> => ({
  async sendMessages() {
    return new ReadableStream<UIMessageChunk>({
      start(controller) {
        controller.enqueue({ type: 'start', messageId: 'a2' });
        controller.enqueue({ type: 'start-step' });
        if (!withTool) {
          // The reply ran a query first: its 300 KB result is in the message being streamed.
          controller.enqueue({ type: 'tool-input-available', toolCallId: 'q', toolName: 'run-sql', input: {} });
          controller.enqueue({ type: 'tool-output-available', toolCallId: 'q', output: bigOutput.output });
          controller.enqueue({ type: 'finish-step' });
          controller.enqueue({ type: 'start-step' });
        }
        if (withTool) {
          // A large form the model fills in, one field at a time.
          controller.enqueue({ type: 'tool-input-start', toolCallId: 'f', toolName: 'fill-form' });
          let json = '{"fields":[';
          for (let i = 0; i < 400; i++) {
            const piece = `${i ? ',' : ''}{"name":"field${i}","value":"${'v'.repeat(40)}"}`;
            json += piece;
            controller.enqueue({ type: 'tool-input-delta', toolCallId: 'f', inputTextDelta: piece });
          }
          controller.enqueue({ type: 'tool-input-available', toolCallId: 'f', toolName: 'fill-form', input: JSON.parse(`${json}]}`) });
        }
        controller.enqueue({ type: 'text-start', id: 't' });
        for (let i = 0; i < deltas; i++) controller.enqueue({ type: 'text-delta', id: 't', delta: 'word ' });
        controller.enqueue({ type: 'text-end', id: 't' });
        controller.enqueue({ type: 'finish-step' });
        controller.enqueue({ type: 'finish' });
        controller.close();
      },
    });
  },
  async reconnectToStream() {
    return null;
  },
});

/** Lower is better for every metric. */
type Metric = { name: string; unit: string; nitrolus: number; aiSdk?: number };

it('measures nitrolus against the AI SDK path', async () => {
  const metrics: Metric[] = [];
  const CHUNKS = 20_000;

  // 1. Server work per streamed word, through createChat end to end.
  const perWord = async (engine: 'ai-sdk' | 'single-pass') =>
    ((await measure(async () => {
      await (await send(chatWith(fastModel(CHUNKS), engine))).text();
    })) *
      1000) /
    CHUNKS;
  metrics.push({ name: 'Server work per streamed word', unit: 'µs', nitrolus: await perWord('single-pass'), aiSdk: await perWord('ai-sdk') });

  // 2. Client work for one long answer after a large tool result.
  const clientTime = (make: (transport: ChatTransport<UIMessage>) => AbstractChat<UIMessage>, withTool: boolean) =>
    measure(async () => {
      const chat = make(replyTransport(2000, withTool));
      await chat.sendMessage({ text: 'Explain' });
    }, Math.min(RUNS, 3));
  metrics.push({
    name: 'Client work for one long answer after a 300 KB tool result',
    unit: 'ms',
    nitrolus: await clientTime((transport) => new SharedChat({ id: 'a', messages: [], transport }), false),
    aiSdk: await clientTime((transport) => new CloningChat({ id: 'b', messages: [], transport }), false),
  });
  metrics.push({
    name: 'Client work while a 400-field form fills in',
    unit: 'ms',
    nitrolus: await clientTime((transport) => new SharedChat({ id: 'c', messages: [], transport }), true),
    aiSdk: await clientTime((transport) => new CloningChat({ id: 'd', messages: [], transport }), true),
  });

  // 3. Stopping after the user leaves: from the request's abort to the
  // model's stream being cancelled.
  const stopTime = async () =>
    measure(async () => {
      let cancelled = 0;
      const waiting = new MockLanguageModelV4({
        doStream: async ({ abortSignal }) => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] } as never);
              controller.enqueue({ type: 'text-start', id: 't' } as never);
              controller.enqueue({ type: 'text-delta', id: 't', delta: 'Thinking' } as never);
              abortSignal?.addEventListener('abort', () => {
                cancelled = performance.now();
                controller.error(new DOMException('Aborted', 'AbortError'));
              });
            },
          }),
        }),
      });
      const leave = new AbortController();
      const chat = createChat({ authenticate: async () => ({ id: 'u' }), tools: [], toolContext: () => ({}), model: waiting, system: 's', threads: memoryThreadStore(), engine: 'single-pass' });
      const response = await chat.handler(
        new Request('http://bench/api/chat', {
          method: 'POST',
          signal: leave.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ threadId: `s${thread++}`, message: { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Go' }] } }),
        }),
      );
      // Leave once the model is writing.
      const reader = response.body!.getReader();
      for (let seen = ''; !seen.includes('Thinking'); ) seen += new TextDecoder().decode((await reader.read()).value);
      const left = performance.now();
      leave.abort();
      await reader.cancel().catch(() => undefined);
      for (let i = 0; i < 100 && !cancelled; i++) await new Promise((resolve) => setTimeout(resolve, 1));
      return cancelled ? cancelled - left : 1000;
    }, 5);
  metrics.push({ name: 'Stopping the model after the user leaves', unit: 'ms', nitrolus: await stopTime() });

  // 4. Bytes sent with the 20th message: only the new one, or the whole chat.
  const turns: UIMessage[] = Array.from({ length: 38 }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? 'assistant' : 'user',
    parts: [{ type: 'text', text: 'A sentence of about this length, said in the conversation. '.repeat(8) }],
  }));
  const next: UIMessage = { id: 'm38', role: 'user', parts: [{ type: 'text', text: 'And one more question?' }] };
  metrics.push({
    name: 'Data sent with the 20th message',
    unit: 'KB',
    nitrolus: JSON.stringify({ threadId: 't', message: next }).length / 1024,
    aiSdk: JSON.stringify({ id: 't', messages: [...turns, next] }).length / 1024,
  });

  const rows = metrics.map((m) => ({
    metric: m.name,
    nitrolus: `${m.nitrolus.toFixed(m.nitrolus < 10 ? 2 : 0)} ${m.unit}`,
    'AI SDK path': m.aiSdk === undefined ? '—' : `${m.aiSdk.toFixed(m.aiSdk < 10 ? 2 : 0)} ${m.unit}`,
    faster: m.aiSdk === undefined ? '' : `${(m.aiSdk / Math.max(m.nitrolus, 1e-9)).toFixed(1)}×`,
  }));
  console.table(rows);
  const results = { at: new Date().toISOString(), node: process.version, platform: `${process.platform}-${process.arch}`, metrics };
  writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(results, null, 2) + '\n');

  const baselineUrl = new URL('./baseline.json', import.meta.url);
  if (process.env.NITROLUS_BENCH_UPDATE) writeFileSync(baselineUrl, JSON.stringify(results, null, 2) + '\n');
  const allowed = Number(process.env.NITROLUS_BENCH_MAX_REGRESSION ?? NaN);
  if (Number.isFinite(allowed)) {
    if (!existsSync(baselineUrl)) throw new Error('No bench/baseline.json yet: run NITROLUS_BENCH_UPDATE=1 pnpm bench first.');
    const baseline = JSON.parse(readFileSync(baselineUrl, 'utf8')) as typeof results;
    const slower = metrics.flatMap((metric) => {
      const before = baseline.metrics.find((m) => m.name === metric.name);
      // Under a millisecond or microsecond, timer noise swamps 5%.
      if (!before || metric.nitrolus <= before.nitrolus * (1 + allowed) || metric.nitrolus - before.nitrolus < 0.05) return [];
      return [`${metric.name}: ${before.nitrolus.toFixed(2)} → ${metric.nitrolus.toFixed(2)} ${metric.unit} (+${(((metric.nitrolus - before.nitrolus) / before.nitrolus) * 100).toFixed(1)}%)`];
    });
    expect(slower, `slower than bench/baseline.json by more than ${allowed * 100}%`).toEqual([]);
  }
}, 600_000);
