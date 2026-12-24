/**
 * Nitrolus's speed checks: the numbers behind the comparison table, run
 * against the AI SDK in the same process so anyone can re-run them.
 *
 *   pnpm bench                       # measure, print, write bench/results.json
 *   pnpm bench:check                 # also fail on a metric >5% worse than bench/baseline.json
 *   NITROLUS_BENCH_UPDATE=1 pnpm bench   # write the current numbers as the new baseline
 *
 * Each metric is the median of several runs. Times vary between machines,
 * so make the baseline on the machine that checks against it (the CI runner).
 */
import { AbstractChat, convertToModelMessages, isStepCount, streamText, tool, type ChatState, type ChatStatus, type ChatTransport, type UIMessage, type UIMessageChunk } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as z from 'zod';
import { SharedChat } from '../src/client/chat-store.js';
import { defineTool } from '../src/core/tool.js';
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

const formInput = z.object({ fields: z.array(z.object({ name: z.string(), value: z.string() })) });
const fillForm = { description: 'Fills a form', execute: async () => ({ ok: true }) };

/** A model that fills in a form of `fields` fields, one piece at a time,
 * then says so. */
const formModel = (fields: number) => {
  let step = 0;
  return new MockLanguageModelV4({
    doStream: async (options) => {
      if (step++ > 0) return fastModel(1).doStream(options);
      return {
        stream: new ReadableStream({
          start(controller) {
            const emit = (part: object) => controller.enqueue(part as never);
            emit({ type: 'stream-start', warnings: [] });
            emit({ type: 'tool-input-start', id: 'f', toolName: 'fill-form' });
            let json = '';
            for (let i = 0; i <= fields; i++) {
              const piece = i === fields ? ']}' : `${i ? ',' : '{"fields":['}{"name":"field${i}","value":"${'v'.repeat(40)}"}`;
              json += piece;
              emit({ type: 'tool-input-delta', id: 'f', delta: piece });
            }
            emit({ type: 'tool-input-end', id: 'f' });
            emit({ type: 'tool-call', toolCallId: 'f', toolName: 'fill-form', input: json });
            emit({ type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage });
            controller.close();
          },
        }),
      };
    },
  });
};

/** The same turn on the AI SDK alone, saving the conversation when it ends
 * the way its docs do (`originalMessages`, `onEnd`): createChat saves it too.
 * `NITROLUS_BENCH_NO_SAVE=1` leaves saving out. */
const aiSdkTurn = async (model: MockLanguageModelV4) => {
  const originalMessages: UIMessage[] = [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Go' }] }];
  const saved = new Map<string, UIMessage[]>();
  const result = streamText({
    model,
    system: 's',
    messages: await convertToModelMessages(originalMessages),
    tools: { 'fill-form': tool({ ...fillForm, inputSchema: formInput }) },
    stopWhen: isStepCount(5),
  });
  if (process.env.NITROLUS_BENCH_NO_SAVE) return result.toUIMessageStreamResponse().text();
  return result
    .toUIMessageStreamResponse({ originalMessages, generateMessageId: () => 'a1', onEnd: ({ messages }) => void saved.set('t', messages) })
    .text();
};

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
  createChat({ authenticate: async () => ({ id: 'u' }), tools: [defineTool({ name: 'fill-form', input: formInput, ...fillForm })], toolContext: () => ({}), model, system: 's', threads: memoryThreadStore(), engine });

/** The AI SDK's React state, as `@ai-sdk/react` 4.0.166 keeps it: every
 * update copies the message being streamed and each of its parts, not what
 * they hold. (Earlier versions deep-cloned the message.) */
class CopyingState implements ChatState<UIMessage> {
  status: ChatStatus = 'ready';
  error: Error | undefined;
  messages: UIMessage[];
  constructor(messages: UIMessage[]) {
    this.messages = messages;
  }
  pushMessage = (message: UIMessage) => void (this.messages = this.messages.concat(message));
  popMessage = () => void (this.messages = this.messages.slice(0, -1));
  replaceMessage = (index: number, message: UIMessage) => {
    this.messages = [...this.messages.slice(0, index), this.snapshot(message), ...this.messages.slice(index + 1)];
  };
  snapshot = <T>(value: T): T => {
    const message = value as UIMessage | undefined;
    return message && Array.isArray(message.parts) ? ({ ...message, parts: message.parts.map((part) => ({ ...part })) } as T) : value;
  };
}
class CopyingChat extends AbstractChat<UIMessage> {
  constructor(init: { id: string; messages: UIMessage[]; transport: ChatTransport<UIMessage> }) {
    super({ ...init, state: new CopyingState(init.messages) });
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
          let json = '';
          for (let i = 0; i < 400; i++) {
            const piece = `${i ? ',' : '{"fields":['}{"name":"field${i}","value":"${'v'.repeat(40)}"}`;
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
type Metric = {
  name: string;
  unit: string;
  nitrolus: number;
  /** Server metrics: the same on createChat's default engine, which runs the
   * AI SDK's loop. `nitrolus` is the single-pass engine. */
  nitrolusDefault?: number;
  aiSdk?: number;
};

it('measures nitrolus against the AI SDK', async () => {
  const metrics: Metric[] = [];
  const CHUNKS = 20_000;

  // 1. Server work per streamed word, through createChat end to end.
  const serverWork = async (model: () => MockLanguageModelV4, scale = 1) => {
    const on = async (engine: 'ai-sdk' | 'single-pass') =>
      (await measure(async () => {
        await (await send(chatWith(model(), engine))).text();
      })) * scale;
    return {
      nitrolus: await on('single-pass'),
      nitrolusDefault: await on('ai-sdk'),
      aiSdk: (await measure(async () => {
        await aiSdkTurn(model());
      })) * scale,
    };
  };
  metrics.push({ name: 'Server work per streamed word', unit: 'µs', ...(await serverWork(() => fastModel(CHUNKS), 1000 / CHUNKS)) });
  metrics.push({ name: 'Server work while a 1,600-field form fills in', unit: 'ms', ...(await serverWork(() => formModel(1600))) });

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
    aiSdk: await clientTime((transport) => new CopyingChat({ id: 'b', messages: [], transport }), false),
  });
  metrics.push({
    name: 'Client work while a 400-field form fills in',
    unit: 'ms',
    nitrolus: await clientTime((transport) => new SharedChat({ id: 'c', messages: [], transport }), true),
    aiSdk: await clientTime((transport) => new CopyingChat({ id: 'd', messages: [], transport }), true),
  });

  // How often a finished card's data gets a new object while text streams
  // after it: a memoized card re-renders each time.
  const copiesOfFinishedCard = async (chat: AbstractChat<UIMessage>) => {
    const seen = new Set<unknown>();
    const state = (chat as unknown as { state: ChatState<UIMessage> }).state;
    const replace = state.replaceMessage;
    state.replaceMessage = (index, message) => {
      replace(index, message);
      const card = state.messages[index]!.parts.find((part) => part.type === 'tool-run-sql') as { state: string } | undefined;
      if (card?.state === 'output-available') seen.add(card);
    };
    await chat.sendMessage({ text: 'Explain' });
    return seen.size;
  };
  metrics.push({
    name: 'New copies of a finished card while 2,000 words stream',
    unit: 'copies',
    nitrolus: await copiesOfFinishedCard(new SharedChat({ id: 'e', messages: [], transport: replyTransport(2000) })),
    aiSdk: await copiesOfFinishedCard(new CopyingChat({ id: 'f', messages: [], transport: replyTransport(2000) })),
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
    'default engine': m.nitrolusDefault === undefined ? '' : `${m.nitrolusDefault.toFixed(m.nitrolusDefault < 10 ? 2 : 0)} ${m.unit}`,
    'AI SDK': m.aiSdk === undefined ? '—' : `${m.aiSdk.toFixed(m.aiSdk < 10 ? 2 : 0)} ${m.unit}`,
    'AI SDK / nitrolus': m.aiSdk === undefined ? '' : `${(m.aiSdk / Math.max(m.nitrolus, 1e-9)).toFixed(1)}×`,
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
