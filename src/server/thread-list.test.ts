import { PGlite } from '@electric-sql/pglite';
import type { UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createChat } from './chat.js';
import { postgresThreadSchema, postgresThreadStore } from './postgres.js';
import { memoryRedisPort, redisThreadStore } from './redis.js';
import { memoryThreadStore, ThreadConflictError, type ThreadStore } from './thread-store.js';

const message = (id: string, text: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] });
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(postgresThreadSchema());
});
afterAll(() => db.close());

describe.each<[string, () => ThreadStore]>([
  ['memory', () => memoryThreadStore()],
  ['Postgres', () => postgresThreadStore(db)],
  ['Redis', () => redisThreadStore(memoryRedisPort())],
])('listing threads in %s', (_name, make) => {
  it("lists the owner's threads, latest first, by context, and forgets deleted ones", async () => {
    const store = make();
    const save = async (id: string, ownerId: string, context: string, messages: UIMessage[]) => {
      await store.save({ id, ownerId, context, messages, continuation: null });
      await pause();
    };
    const joins = '{"lesson":"joins"}';
    await save('a', 'u1', joins, [message('1', `  What's a\n join?  ${'x'.repeat(100)}`)]);
    await save('b', 'u1', '{"lesson":"group"}', [{ id: '2', role: 'user', parts: [{ type: 'file', mediaType: 'image/png', url: 'data:,' }] }]);
    await save('c', 'u1', joins, [{ id: '0', role: 'assistant', parts: [{ type: 'text', text: 'Hello' }] }, message('3', 'Third'), message('4', 'Not this')]);
    await save('d', 'u2', joins, [message('5', 'Someone else')]);
    await save('a', 'u1', joins, [message('1', "What's a join?"), message('6', 'More')]);

    const all = await store.list!('u1');
    expect(all.map(({ id, title }) => [id, title])).toEqual([['a', "What's a join?"], ['c', 'Third'], ['b', null]]);
    expect(Date.now() - Date.parse(all[0]!.updatedAt)).toBeLessThan(60_000);
    expect((await store.list!('u1', { context: joins })).map(({ id }) => id)).toEqual(['a', 'c']);
    expect((await store.list!('u1', { limit: 1 })).map(({ id }) => id)).toEqual(['a']);

    expect(await store.delete('a', 'u2')).toBe(false);
    expect(await store.delete('a', 'u1')).toBe(true);
    expect((await store.list!('u1')).map(({ id }) => id)).toEqual(['c', 'b']);
    // A save based on the deleted copy doesn't bring it back.
    await expect(store.save({ id: 'a', ownerId: 'u1', context: joins, messages: [], continuation: null }, { expectedVersion: 2 })).rejects.toBeInstanceOf(ThreadConflictError);
    expect(await store.get('a', 'u1')).toBeUndefined();
  });
});

it('drops expired threads from the Redis list', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const store = redisThreadStore(memoryRedisPort(), { ttlSeconds: 60 });
    await store.save({ id: 'old', ownerId: 'u1', context: '', messages: [], continuation: null });
    vi.setSystemTime(Date.now() + 61_000);
    await store.save({ id: 'new', ownerId: 'u1', context: '', messages: [], continuation: null });
    expect((await store.list!('u1')).map(({ id }) => id)).toEqual(['new']);
  } finally {
    vi.useRealTimers();
  }
});

describe('createChat threads', () => {
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
  /** Answers at once, but the call numbered `hangs` waits to be stopped. */
  const model = (hangs = 0) => {
    let calls = 0;
    return new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => {
        const hang = ++calls === hangs;
        return {
          stream: new ReadableStream({
            start(controller) {
              const write = (...parts: object[]) => parts.forEach((part) => controller.enqueue(part as never));
              write({ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Hi' });
              if (hang) return abortSignal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
              write({ type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage });
              controller.close();
            },
          }),
        };
      },
    });
  };
  const setup = (engine: 'ai-sdk' | 'single-pass', hangs?: number, threads: ThreadStore = memoryThreadStore()) => {
    const replies = model(hangs);
    const chat = createChat({
      authenticate: async (request) => ({ id: request.headers.get('x-user') ?? 'u1' }),
      tools: [],
      toolContext: () => ({}),
      model: replies,
      system: 's',
      threads,
      engine,
    });
    const call = (method: string, path: string, { body, user = 'u1' }: { body?: object; user?: string } = {}) =>
      chat.fetch(new Request(`http://test/api/chat${path}`, { method, headers: { 'x-user': user, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }));
    const send = (threadId: string, text: string, context?: object) => call('POST', '', { body: { threadId, context, message: message(crypto.randomUUID(), text) } });
    const list = async (query = '', user?: string) => ((await (await call('GET', `/threads${query}`, { user })).json()) as { threads: { id: string }[] }).threads.map(({ id }) => id);
    return { call, send, list, replies, threads };
  };

  it("lists and deletes only the user's own, by page", async () => {
    const { call, send, list } = setup('single-pass');
    await (await send('t1', 'One', { page: 'a' })).text();
    await pause();
    await (await send('t2', 'Two', { page: 'b' })).text();
    expect(await list()).toEqual(['t2', 't1']);
    expect(await list(`?context=${encodeURIComponent('{ "page": "a" }')}`)).toEqual(['t1']);
    expect(await list('', 'u2')).toEqual([]);
    expect((await call('GET', '/threads?context=nope')).status).toBe(400);
    expect((await call('DELETE', '/threads')).status).toBe(400);
    expect((await call('DELETE', '/threads?threadId=t1', { user: 'u2' })).status).toBe(404);
    expect((await call('DELETE', '/threads?threadId=t1')).status).toBe(204);
    expect((await call('DELETE', '/threads?threadId=t1')).status).toBe(404);
    expect(await list()).toEqual(['t2']);
  });

  it.each(['ai-sdk', 'single-pass'] as const)('stops a reply being written before deleting its thread (%s)', async (engine) => {
    const { call, send, list, replies } = setup(engine, 2);
    await (await send('t1', 'One')).text();
    const reply = (await send('t1', 'Two')).text();
    await vi.waitFor(() => expect(replies.doStreamCalls).toHaveLength(2));
    expect((await call('DELETE', '/threads?threadId=t1')).status).toBe(204);
    await reply;
    expect(replies.doStreamCalls[1]!.abortSignal?.aborted).toBe(true);
    await pause();
    expect(await list()).toEqual([]);
  });

  it('answers 404 when the store lists none', async () => {
    const { call } = setup('single-pass', 0, { ...memoryThreadStore(), list: undefined });
    expect((await call('GET', '/threads')).status).toBe(404);
  });
});
