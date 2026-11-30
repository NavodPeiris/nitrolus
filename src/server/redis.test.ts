import type { UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { createChat } from './chat.js';
import { memoryRedisPort, redisRunHub, redisThreadStore } from './redis.js';
import { ThreadConflictError } from './thread-store.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** A model that writes `first`, waits for `gate`, then writes `rest`. */
function gatedModel(first: string, gate: Promise<void>, rest: string) {
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const gated = calls++ === 0;
      return {
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] } as never);
            controller.enqueue({ type: 'text-start', id: 't' } as never);
            controller.enqueue({ type: 'text-delta', id: 't', delta: gated ? first : 'Second reply.' } as never);
            if (gated) {
              await Promise.race([gate, new Promise((resolve) => abortSignal?.addEventListener('abort', resolve))]);
              if (abortSignal?.aborted) return controller.error(new DOMException('Aborted', 'AbortError'));
              controller.enqueue({ type: 'text-delta', id: 't', delta: rest } as never);
            }
            controller.enqueue({ type: 'text-end', id: 't' } as never);
            controller.enqueue({ type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage } as never);
            controller.close();
          },
        }),
      };
    },
  });
}
const gate = () => {
  let open!: () => void;
  return { promise: new Promise<void>((resolve) => (open = resolve)), open };
};
const message = (id: string, text: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] });

/** Two servers sharing one Redis. */
function servers(model: MockLanguageModelV4) {
  const redis = memoryRedisPort();
  const threads = redisThreadStore(redis);
  const make = () =>
    createChat({
      authenticate: async () => ({ id: 'u1' }),
      tools: [],
      toolContext: () => ({}),
      model,
      system: 's',
      threads,
      live: redisRunHub(redis),
      engine: 'single-pass',
    });
  return { a: make(), b: make(), threads, redis };
}
const post = (chat: ReturnType<typeof createChat>, body: object) =>
  chat.handler(
    new Request('http://test/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId: 't1', ...body }) }),
  );

describe('redisRunHub', () => {
  it('lets another server follow a reply from its start to its end', async () => {
    const wait = gate();
    const { a, b } = servers(gatedModel('First half, ', wait.promise, 'second half.'));
    const sent = await post(a, { message: message('m1', 'Hi') });
    const reader = sent.body!.getReader();
    let seen = '';
    while (!seen.includes('First half')) seen += new TextDecoder().decode((await reader.read()).value);

    const followed = await b.fetch(new Request('http://test/api/chat/stream?threadId=t1'));
    expect(followed.status).toBe(200);
    wait.open();
    const text = await followed.text();
    expect(text).toContain('First half, ');
    expect(text).toContain('second half.');
    expect(text.trim().endsWith('data: [DONE]')).toBe(true);
  });

  it('queues a message sent to another server until the reply ends, and interrupts across servers', async () => {
    const wait = gate();
    const model = gatedModel('Working', wait.promise, ' done.');
    const { a, b, threads } = servers(model);
    const first = await post(a, { message: message('m1', 'Hi') });
    const reader = first.body!.getReader();
    await vi.waitFor(() => expect(model.doStreamCalls).toHaveLength(1));

    // Server B refuses a second reply at once only when asked to interrupt;
    // otherwise it waits for server A's reply to end.
    const queued = post(b, { message: message('m2', 'And?') });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(model.doStreamCalls).toHaveLength(1);
    wait.open();
    await (await queued).text();
    await reader.cancel().catch(() => undefined);
    expect(model.doStreamCalls).toHaveLength(2);
    expect((await threads.get('t1', 'u1'))!.messages.map((m) => m.id)).toContain('m2');
  });

  it('stops a reply on server A when server B interrupts it', async () => {
    const never = new Promise<void>(() => undefined);
    const model = gatedModel('Working', never, 'never');
    const { a, b } = servers(model);
    const first = await post(a, { message: message('m1', 'Hi') });
    void first.text();
    await vi.waitFor(() => expect(model.doStreamCalls).toHaveLength(1));
    const second = await post(b, { message: message('m2', 'Stop that'), mode: 'interrupt' });
    await second.text();
    expect(model.doStreamCalls[0]!.abortSignal?.aborted).toBe(true);
    expect(model.doStreamCalls).toHaveLength(2);
  });
});

describe('redisThreadStore', () => {
  it('saves with version checks, keeps owners apart and takes a continuation once', async () => {
    const threads = redisThreadStore(memoryRedisPort());
    const saved = await threads.save({ id: 't', ownerId: 'u1', context: '{}', messages: [message('m1', 'Hi')], continuation: null }, { expectedVersion: 0 });
    expect(saved.version).toBe(1);
    await expect(threads.save({ ...saved, messages: [] }, { expectedVersion: 0 })).rejects.toBeInstanceOf(ThreadConflictError);
    await expect(threads.save({ ...saved, ownerId: 'u2' })).rejects.toThrow('another user');
    expect(await threads.get('t', 'u2')).toBeUndefined();
    const continuation = { version: 2 as const, context: '{}', digest: 'd', toolCallIds: ['c1'] };
    await threads.save({ ...saved, continuation }, { expectedVersion: 1 });
    expect((await threads.get('t', 'u1'))!.continuation).toEqual(continuation);
    expect(await threads.takeContinuation('t', 'u1')).toEqual(continuation);
    expect(await threads.takeContinuation('t', 'u1')).toBeNull();
    expect(await threads.delete('t', 'u2')).toBe(false);
    expect(await threads.delete('t', 'u1')).toBe(true);
    expect(await threads.find!('t')).toBeUndefined();
  });
});
