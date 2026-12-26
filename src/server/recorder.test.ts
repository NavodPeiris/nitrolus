import { PGlite } from '@electric-sql/pglite';
import type { UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { defineTool, toolSet } from '../core/tool.js';
import { createChat } from './chat.js';
import { memoryRecordingStore, postgresRecordingSchema, postgresRecordingStore, type Recording } from './recorder.js';
import { compareReports, evalFile, rerun, runRecordingEvals } from './replay.js';
import { memoryThreadStore } from './thread-store.js';

const usage = {
  inputTokens: { total: 100, noCache: 20, cacheRead: 80, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};
const text = (value: string) => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];
const call = (toolCallId: string, toolName: string, input: unknown) => ({ type: 'tool-call', toolCallId, toolName, input: JSON.stringify(input) });
function scripted(...steps: unknown[][]) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const parts = steps[index++] ?? text('(no more steps)');
      const calls = parts.some((p) => (p as { type: string }).type === 'tool-call');
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] } as never);
            for (const part of parts) controller.enqueue(part as never);
            controller.enqueue({ type: 'finish', finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined }, usage } as never);
            controller.close();
          },
        }),
      };
    },
  });
}

let stock = 3;
const lookup = defineTool({
  name: 'order-status',
  description: 'Looks up an order',
  input: z.object({ orderId: z.string() }),
  execute: async ({ orderId }) => ({ orderId, status: stock > 0 ? 'shipped' : 'cancelled' }),
});

function setup() {
  const store = memoryRecordingStore();
  const chat = createChat({
    authenticate: async (request) => ({ id: request.headers.get('x-user') ?? 'u1' }),
    tools: [lookup],
    toolContext: () => ({}),
    model: scripted([call('c1', 'order-status', { orderId: 'A1' })], text('Your order A1 has shipped.')),
    system: 'You help with orders.',
    threads: memoryThreadStore(),
    recorder: { store, access: (user) => user.id === 'dev' },
    trace: true,
    pricing: { input: 1, cachedInput: 0.1, output: 4 },
  });
  return { chat, store };
}
const ask = (chat: ReturnType<typeof setup>['chat'], value: string) =>
  chat.handler(
    new Request('http://test/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: 't1', message: { id: 'm1', role: 'user', parts: [{ type: 'text', text: value }] } satisfies UIMessage }),
    }),
  );

describe('the recorder', () => {
  it('keeps each turn with its tape and trace, and sends the trace to the client', async () => {
    stock = 3;
    const { chat, store } = setup();
    const body = await (await ask(chat, 'Where is A1?')).text();
    expect(body).toContain('data-nitrolus-trace');
    const [recording] = await store.list({ threadId: 't1' });
    expect(recording).toBeDefined();
    expect(recording!.message.id).toBe('m1');
    expect(recording!.history).toEqual([]);
    expect(recording!.reply).toHaveLength(1);
    expect(recording!.tape.steps).toHaveLength(2);
    expect(recording!.tape.tools.c1).toMatchObject({ tool: 'order-status', output: { status: 'shipped' } });
    const { trace } = recording!;
    expect(trace.spans.map((span) => span.kind)).toEqual(['model', 'tool', 'model']);
    expect(trace.tokens).toEqual({ input: 200, cached: 160, output: 20, total: 220 });
    expect(trace.cacheRatio).toBe(0.8);
    // 40 uncached at $1, 160 cached at $0.10, 20 out at $4 per million.
    expect(trace.costUsd).toBeCloseTo((40 + 16 + 80) / 1e6);
  });

  it('serves recordings only to who `access` allows, and labels a reported turn', async () => {
    const { chat } = setup();
    await (await ask(chat, 'Where is A1?')).text();
    const get = (user: string, query: string) =>
      chat.fetch(new Request(`http://test/api/chat/recordings?${query}`, { headers: { 'x-user': user } }));
    expect((await get('u1', 'threadId=t1')).status).toBe(404);
    const { recordings } = (await (await get('dev', 'threadId=t1')).json()) as { recordings: Recording[] };
    expect(recordings).toHaveLength(1);
    const id = await chat.report('t1');
    expect(id).toBe(recordings[0]!.id);
    const { recordings: reported } = (await (await get('dev', 'label=reported')).json()) as { recordings: Recording[] };
    expect(reported.map((r) => r.id)).toEqual([id]);
  });

  it('replays a turn for free, with current tool code, or with a new model', async () => {
    stock = 3;
    const { chat, store } = setup();
    await (await ask(chat, 'Where is A1?')).text();
    const [recording] = await store.list();

    const same = await rerun(recording!);
    expect(same.diff.same).toBe(true);
    expect(same.record.toolCalls).toEqual([{ tool: 'order-status', input: { orderId: 'A1' } }]);

    // The tools' current code runs; the model's replies come from the tape.
    stock = 0;
    const live = await rerun(recording!, { tools: toolSet([lookup], {}) });
    expect(live.tape.tools.c1).toMatchObject({ output: { status: 'cancelled' } });

    // A fix tried from the step that went wrong.
    const fixed = await rerun(recording!, { model: scripted(text('Let me check that again.')), forkAt: 1 });
    expect(fixed.diff.same).toBe(false);
    expect(fixed.diff.steps[0]!.after!.text).toBe('Let me check that again.');
  });

  it('runs kept recordings as checks and gates on a drop', async () => {
    stock = 3;
    const { chat, store } = setup();
    await (await ask(chat, 'Where is A1?')).text();
    const [recording] = await store.list();
    const files = [
      evalFile(recording!, { calls: ['order-status'], says: ['shipped'] }, 'tracks an order'),
      evalFile(recording!, { neverSays: ['shipped'] }, 'a check that fails'),
      evalFile(recording!),
    ];
    const baseline = await runRecordingEvals(files);
    expect(baseline.cases.map((c) => c.status)).toEqual(['passed', 'failed', 'same']);
    expect(baseline.passRate).toBe(0.5);

    const worse = await runRecordingEvals(files, { model: scripted(text('No idea.'), text('No idea.'), text('No idea.')), concurrency: 1 });
    expect(worse.cases[0]!.status).toBe('failed');
    expect(worse.cases[2]!.status).toBe('changed');
    expect(compareReports(baseline, worse, { maxDrop: 0.05 })).toMatchObject({ ok: false, regressions: ['tracks an order'] });
    expect(compareReports(baseline, baseline).ok).toBe(true);
  });

  it('stores recordings in Postgres', async () => {
    const db = new PGlite();
    await db.exec(postgresRecordingSchema());
    const store = postgresRecordingStore(db);
    const base: Omit<Recording, 'id' | 'at' | 'message' | 'trace' | 'labels'> = { threadId: 't1', userId: 'u1', context: null, system: 's', history: [], reply: [], tape: { version: 1, steps: [], tools: {} }, aborted: false };
    const trace = { startedAt: '', durationMs: 1, spans: [], tokens: { input: 0, cached: 0, output: 0, total: 0 }, cacheRatio: 0 };
    const message: UIMessage = { id: 'm', role: 'user', parts: [] };
    await store.save({ ...base, id: 'a', at: '2026-01-01T00:00:00.000Z', message, trace, labels: [] } as Recording);
    await store.save({ ...base, id: 'b', at: '2026-01-02T00:00:00.000Z', message, trace, labels: [] } as Recording);
    expect((await store.list()).map((r) => r.id)).toEqual(['b', 'a']);
    expect((await store.list({ since: new Date('2026-01-01T12:00:00Z') })).map((r) => r.id)).toEqual(['b']);
    await store.label('a', ['reported']);
    await store.label('a', ['reported', 'check']);
    expect((await store.get('a'))!.labels.sort()).toEqual(['check', 'reported']);
    expect((await store.list({ label: 'check' })).map((r) => r.id)).toEqual(['a']);
  });
});
