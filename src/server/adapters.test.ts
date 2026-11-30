import { PGlite } from '@electric-sql/pglite';
import { MockLanguageModelV4 } from 'ai/test';
import type { UIMessage } from 'ai';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { defineTool } from '../core/tool.js';
import { memoryAllowance, periodBounds, postgresAllowance, postgresAllowanceSchema } from './allowance.js';
import { createChat } from './chat.js';
import { drizzleQuery, knexQuery } from './sql.js';
import { postgresThreadSchema, postgresThreadStore } from './postgres.js';
import { memoryThreadStore } from './thread-store.js';

const testEngine = process.env.NITROLUS_TEST_ENGINE as 'single-pass' | undefined;

const usage = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};
function scriptedModel(...steps: unknown[][]) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const parts = steps[index++] ?? [];
      const calls = parts.some((p) => (p as { type: string }).type === 'tool-call');
      return {
        stream: new ReadableStream({
          start(controller) {
            [
              { type: 'stream-start', warnings: [] },
              ...parts,
              { type: 'finish', finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined }, usage },
            ].forEach((part) => controller.enqueue(part as never));
            controller.close();
          },
        }),
      };
    },
  });
}
const text = (value: string) => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];
const call = (toolCallId: string, toolName: string, input: unknown) => ({ type: 'tool-call', toolCallId, toolName, input: JSON.stringify(input) });
const userMessage = (id: string, value: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text: value }] });
const post = (body: unknown, path = '/api/chat') =>
  new Request(`http://test${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const tool = (name: string, description: string) =>
  defineTool({ name, description, input: z.object({}), execute: async () => ({ ran: name }) });

describe('allowances', () => {
  it('computes period bounds in UTC, weeks from Monday', () => {
    const now = new Date('2026-11-11T15:00:00Z'); // a Wednesday
    expect(periodBounds('day', now)).toEqual({ start: new Date('2026-11-11T00:00:00Z'), end: new Date('2026-11-12T00:00:00Z') });
    expect(periodBounds('week', now).start).toEqual(new Date('2026-11-09T00:00:00Z'));
    expect(periodBounds('month', now).end).toEqual(new Date('2026-12-01T00:00:00Z'));
  });

  it('counts, refuses past the limit, gives back, and refuses plans without access', async () => {
    const allowance = memoryAllowance({ limit: (user) => (user.id === 'free' ? 0 : 2), period: 'day' });
    const port = allowance({ id: 'u1' });
    const first = await port.reserve();
    await port.reserve();
    await expect(port.reserve()).rejects.toMatchObject({ status: 429 });
    await first.release();
    await first.release(); // once only
    expect((await port.currentStat()).remainingPrompts).toBe(1);
    await expect(allowance({ id: 'free' }).reserve()).rejects.toMatchObject({ status: 403 });
  });

  describe('in Postgres', () => {
    let db: PGlite;
    beforeAll(async () => {
      db = new PGlite();
      await db.exec(postgresAllowanceSchema());
    });
    afterAll(() => db.close());

    it("can't be overrun by parallel requests, and adds tokens", async () => {
      const port = postgresAllowance(db, { limit: 3, period: 'month' })({ id: 'u1' });
      const results = await Promise.allSettled(Array.from({ length: 6 }, () => port.reserve()));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      expect((await port.currentStat()).remainingPrompts).toBe(0);
      const start = periodBounds('month').start;
      await port.addTokens(start, 10);
      await port.addTokens(start, 5);
      const { rows } = await db.query<{ tokens: string }>('select tokens from nitrolus_usage');
      expect(Number(rows[0].tokens)).toBe(15);
    });
  });
});

describe('knexQuery', () => {
  it('turns $n placeholders into ordered bindings and escapes literal question marks', async () => {
    const raw = vi.fn(async () => ({ rows: [{ ok: 1 }] }));
    const db = knexQuery({ raw });
    expect(await db.query("select $2 as a, $1 as b where x ? 'k'", ['one', 'two'])).toEqual({ rows: [{ ok: 1 }] });
    expect(raw).toHaveBeenCalledWith("select ? as a, ? as b where x \\? 'k'", ['two', 'one']);
  });
});

describe('drizzleQuery', () => {
  it('runs the stores on the driver Drizzle wraps', async () => {
    const pglite = new PGlite();
    await pglite.exec(postgresThreadSchema());
    const threads = postgresThreadStore(drizzleQuery({ $client: pglite }));
    await threads.save({ id: 't1', ownerId: 'u1', context: '{}', messages: [], continuation: null });
    expect((await threads.get('t1', 'u1'))?.id).toBe('t1');

    // postgres.js: rows come back as an array from `unsafe`.
    const unsafe = vi.fn(async () => [{ ok: 1 }]);
    expect(await drizzleQuery({ $client: { unsafe } }).query('select $1', [1])).toEqual({ rows: [{ ok: 1 }] });
    expect(() => drizzleQuery({ $client: {} })).toThrow(/neither query\(\) nor unsafe\(\)/);
  });
});

describe('createChat.fetch', () => {
  it('routes by path and method, and serves the manifest', async () => {
    const chat = createChat({
    engine: testEngine,
      authenticate: async () => ({ id: 'u1' }),
      tools: [tool('ping', 'Pings')],
      toolContext: () => ({}),
      model: scriptedModel(text('pong')),
      system: 'Hi',
      threads: memoryThreadStore(),
    });
    const manifest = await (await chat.fetch(new Request('http://test/api/chat/manifest'))).json();
    // The app's tools, then the question tools every chat gets.
    expect(manifest.tools.map((t: { name: string }) => t.name)).toEqual([
      'ping',
      'single-choice-question',
      'multi-choice-question',
      'text-input-question',
    ]);
    expect(manifest.tools[0].description).toBeUndefined();
    expect(await (await chat.fetch(post({ threadId: 't1', message: userMessage('m1', 'ping') }))).text()).toContain('pong');
    expect((await chat.fetch(new Request('http://test/api/chat?threadId=t1'))).status).toBe(200);
    expect((await chat.fetch(new Request('http://test/api/chat/action'))).status).toBe(405);
    expect((await chat.fetch(post({}, '/api/chat/upload'))).status).toBe(404); // attachments are off
  });
});

describe('tool discovery', () => {
  it('starts with core tools, loads found ones append-only, and keeps them next turn', async () => {
    const tools = [
      tool('search', 'Searches lessons'),
      tool('bookmark', 'Bookmarks a lesson into a list'),
      tool('create-note', 'Creates a note on a lesson'),
      tool('export-pdf', 'Exports a roadmap as a PDF file'),
    ];
    const model = scriptedModel(
      [call('f1', 'find-tools', { query: 'save a note about this lesson' })],
      [call('n1', 'create-note', {})],
      text('Saved.'),
      text('Done again.'),
    );
    const threads = memoryThreadStore();
    const chat = createChat({
    engine: testEngine,
      authenticate: async () => ({ id: 'u1' }),
      tools,
      toolContext: () => ({}),
      model,
      system: 'You help.',
      threads,
      discovery: { core: ['search'] },
    });
    await (await chat.handler(post({ threadId: 't1', message: userMessage('m1', 'Note this') }))).text();
    const names = (step: number) => model.doStreamCalls[step].tools?.map((t) => t.name);
    expect(names(0)).toEqual(['search', 'find-tools']);
    expect(names(1)).toEqual(['search', 'create-note', 'find-tools']);
    await vi.waitFor(async () => expect((await threads.get('t1', 'u1'))?.messages).toHaveLength(2));

    await (await chat.handler(post({ threadId: 't1', message: userMessage('m2', 'Again') }))).text();
    expect(names(3)).toEqual(['search', 'create-note', 'find-tools']);
    // The tool block is identical across turns, so the cached prefix holds.
    expect(JSON.stringify(model.doStreamCalls[3].tools)).toBe(JSON.stringify(model.doStreamCalls[2].tools));
  });
});

describe('postgresThreadStore with createChat', () => {
  it('runs a turn end to end on Postgres', async () => {
    const db = new PGlite();
    await db.exec(postgresThreadSchema());
    const threads = postgresThreadStore(db);
    const chat = createChat({
    engine: testEngine,
      authenticate: async () => ({ id: 'u1' }),
      tools: [],
      toolContext: () => ({}),
      model: scriptedModel(text('Stored in Postgres.')),
      system: 'Hi',
      threads,
      allowance: memoryAllowance({ limit: 5, period: 'day' }),
    });
    expect(await (await chat.handler(post({ threadId: 't1', message: userMessage('m1', 'Hi') }))).text()).toContain('Stored in Postgres.');
    await vi.waitFor(async () => expect((await threads.get('t1', 'u1'))?.messages).toHaveLength(2));
    await db.close();
  });
});
