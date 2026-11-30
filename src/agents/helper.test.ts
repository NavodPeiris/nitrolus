import type { UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { defineTool } from '../core/tool.js';
import { createChat } from '../server/chat.js';
import { memoryThreadStore } from '../server/thread-store.js';
import { helperAgent } from './helper.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const text = (value: string) => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];
const call = (toolCallId: string, toolName: string, input: unknown) => ({ type: 'tool-call', toolCallId, toolName, input: JSON.stringify(input) });
function scripted(...steps: unknown[][]) {
  let index = 0;
  const model = new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const parts = steps[index++];
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] } as never);
            if (!parts) {
              // Hangs until stopped.
              const stop = () => controller.error(new DOMException('Aborted', 'AbortError'));
              if (abortSignal?.aborted) stop();
              else abortSignal?.addEventListener('abort', stop);
              return;
            }
            for (const part of parts) controller.enqueue(part as never);
            const calls = parts.some((p) => (p as { type: string }).type === 'tool-call');
            controller.enqueue({ type: 'finish', finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined }, usage } as never);
            controller.close();
          },
        }),
      };
    },
  });
  return model;
}

const lookups: unknown[] = [];
const orderLookup = defineTool({
  name: 'order-lookup',
  description: 'Looks up an order',
  input: z.object({ orderId: z.string() }),
  execute: async ({ orderId }, ctx: { userId: string }) => {
    lookups.push({ orderId, userId: ctx.userId });
    return { orderId, deliveredDaysAgo: 5 };
  },
});

const message = (value: string): UIMessage => ({ id: 'm1', role: 'user', parts: [{ type: 'text', text: value }] });
const post = (chat: ReturnType<typeof createChat>, body: object, signal?: AbortSignal) =>
  chat.handler(
    new Request('http://test/api/chat', {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: 't1', ...body }),
    }),
  );

describe.each(['ai-sdk', 'single-pass'] as const)('helperAgent (%s)', (engine) => {
  it('hands a job to a specialist, shows its steps, and gives its answer to the main agent', async () => {
    lookups.length = 0;
    const helperModel = scripted([call('h1', 'order-lookup', { orderId: 'A1' })], text('A1 is eligible: delivered 5 days ago.'));
    const returns = helperAgent({
      name: 'returns-specialist',
      description: 'Checks return eligibility',
      model: helperModel,
      system: 'You check returns.',
      tools: [orderLookup],
    });
    const main = scripted([call('c1', 'returns-specialist', { task: 'Can order A1 be returned?' })], text('Good news: you can return A1.'));
    const threads = memoryThreadStore();
    const chat = createChat({
      authenticate: async () => ({ id: 'u1' }),
      tools: [returns as never],
      toolContext: () => ({ userId: 'u1' }),
      model: main,
      system: 'You are the shop assistant.',
      threads,
      engine,
    });
    const body = await (await post(chat, { message: message('Can I return A1?') })).text();
    expect(body).toContain('Good news: you can return A1.');
    // The helper's tool ran with the main turn's context.
    expect(lookups).toEqual([{ orderId: 'A1', userId: 'u1' }]);
    expect(JSON.stringify(helperModel.doStreamCalls[0]!.prompt)).toContain('Can order A1 be returned?');
    // The main agent read the helper's answer, not its raw steps.
    expect(JSON.stringify(main.doStreamCalls[1]!.prompt)).toContain('A1 is eligible: delivered 5 days ago.');
    const stored = (await threads.get('t1', 'u1'))!.messages[1]!;
    const part = (stored.parts as any[]).find((p) => p.toolCallId === 'c1');
    expect(part.output).toMatchObject({ done: true, calls: [{ name: 'order-lookup', status: 'done' }] });
  });

  it('stops when the main reply stops', async () => {
    const helperModel = scripted(); // never answers
    const returns = helperAgent({ name: 'slow-helper', description: 'Slow', model: helperModel, system: 's' });
    const main = scripted([call('c1', 'slow-helper', { task: 'wait' })], text('unreachable'));
    const chat = createChat({ authenticate: async () => ({ id: 'u1' }), tools: [returns as never], toolContext: () => ({}), model: main, system: 's', threads: memoryThreadStore(), engine });
    const leave = new AbortController();
    const response = await post(chat, { message: message('Go') }, leave.signal);
    const reader = response.body!.getReader();
    await vi.waitFor(() => expect(helperModel.doStreamCalls).toHaveLength(1));
    leave.abort();
    await reader.cancel().catch(() => undefined);
    await vi.waitFor(() => expect(helperModel.doStreamCalls[0]!.abortSignal?.aborted).toBe(true));
  });
});
