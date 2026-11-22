import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import type { UIMessage } from 'ai';
import * as z from 'zod';
import { askTools } from '../builtins/tools.js';
import { defineContext } from '../core/context.js';
import { defineTool } from '../core/tool.js';
import { createChat, type CreateChatOptions } from './chat.js';
import type { AllowancePort } from './meter.js';
import { toNodeHandler } from './node.js';
import { memoryThreadStore } from './thread-store.js';

const testEngine = process.env.NITROLUS_TEST_ENGINE as 'single-pass' | undefined;

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const text = (value: string) => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];
const call = (toolCallId: string, toolName: string, input: unknown) => ({
  type: 'tool-call',
  toolCallId,
  toolName,
  input: JSON.stringify(input),
});

/** A model that replies with one step per call. */
function scriptedModel(...steps: unknown[][]) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const parts = steps[index++] ?? [];
      const toolCalls = parts.some((p) => (p as { type: string }).type === 'tool-call');
      return {
        stream: new ReadableStream({
          start(controller) {
            [
              { type: 'stream-start', warnings: [] },
              ...parts,
              { type: 'finish', finishReason: { unified: toolCalls ? 'tool-calls' : 'stop', raw: undefined }, usage },
            ].forEach((part) => controller.enqueue(part as never));
            controller.close();
          },
        }),
      };
    },
  });
}

const addToCart = defineTool({
  name: 'add-to-cart',
  description: 'Adds a product',
  input: z.object({ productId: z.string() }),
  output: z.object({ cartSize: z.number() }),
  execute: async (_, { cart }: { cart: string[] }) => {
    cart.push('p');
    return { cartSize: cart.length };
  },
});
const askSize = askTools.optionList({ name: 'ask-size', description: 'Ask for a size' });

function setup(model: MockLanguageModelV4, overrides: Partial<CreateChatOptions<{ productId: string }, { cart: string[] }>> = {}) {
  const threads = memoryThreadStore();
  const cart: string[] = [];
  const allowance = { reserve: vi.fn(), requireAccess: vi.fn(), release: vi.fn() };
  const port: AllowancePort = {
    reserve: async () => {
      allowance.reserve();
      return { periodStart: new Date(0), limit: 10, used: 0, remaining: 10, resetsAt: null, release: async () => allowance.release() };
    },
    requireAccess: async () => (allowance.requireAccess(), new Date(0)),
    currentStat: async () => ({ remainingPrompts: 10, limit: 10, used: 0, resetsAt: null }),
    addTokens: async () => undefined,
  };
  const chat = createChat({
    engine: testEngine,
    authenticate: async (request) => {
      const id = request.headers.get('x-user');
      return id ? { id } : null;
    },
    context: defineContext({
      schema: z.object({ productId: z.string() }),
      resolve: async (sent) => sent,
    }),
    tools: [addToCart, askSize],
    toolContext: () => ({ cart }),
    model,
    system: ({ page }) => `The user is looking at ${page.productId}.`,
    threads,
    allowance: () => port,
    ...overrides,
  });
  const send = async (body: Record<string, unknown>, user = 'u1') => {
    const response = await chat.handler(
      new Request('http://test/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(user && { 'x-user': user }) },
        body: JSON.stringify({ threadId: 't1', context: { productId: 'shoe' }, ...body }),
      }),
    );
    return { status: response.status, text: await response.text() };
  };
  const stored = async () => (await threads.get('t1', 'u1'))?.messages ?? [];
  return { chat, send, stored, allowance, cart, threads };
}

const userMessage = (id: string, value: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text: value }] });

describe('createChat', () => {
  it('refuses requests without a user or with bad input', async () => {
    const { send } = setup(scriptedModel());
    expect((await send({ message: userMessage('m1', 'Hi') }, '')).status).toBe(401);
    expect((await send({ message: { role: 'user' } })).status).toBe(400);
    expect((await send({ message: userMessage('m1', 'Hi'), context: { productId: 7 } })).status).toBe(400);
  });

  it('streams a reply, runs server tools with their context, and stores the thread', async () => {
    const model = scriptedModel([call('c1', 'add-to-cart', { productId: 'shoe' })], text('Added.'));
    const { send, stored, cart, allowance } = setup(model);
    const { status, text: body } = await send({ message: userMessage('m1', 'Add this') });
    expect(status).toBe(200);
    expect(body).toContain('Added.');
    expect(cart).toEqual(['p']);
    await vi.waitFor(async () => expect(await stored()).toHaveLength(2));
    const [first, reply] = await stored();
    expect(first.id).toBe('m1');
    expect(reply.parts).toContainEqual(expect.objectContaining({ type: 'tool-add-to-cart', state: 'output-available', output: { cartSize: 1 } }));
    expect(allowance.reserve).toHaveBeenCalledOnce();
    expect(allowance.release).not.toHaveBeenCalled();
    expect(JSON.stringify(model.doStreamCalls[0].prompt)).toContain('looking at shoe');
  });

  it('pauses on a question, accepts only a real, valid answer, then continues without counting it', async () => {
    const question = { question: 'Size?', options: [{ id: '41', label: '41' }, { id: '42', label: '42' }] };
    const { send, stored, allowance } = setup(scriptedModel([call('q1', 'ask-size', question)], text('Size 42 it is.')));
    await send({ message: userMessage('m1', 'Buy shoes') });
    await vi.waitFor(async () => expect(await stored()).toHaveLength(2));
    const reply = (await stored())[1];
    expect(reply.parts).toContainEqual(expect.objectContaining({ type: 'tool-ask-size', state: 'input-available' }));

    // A new message while the question is open is refused.
    expect((await send({ message: userMessage('m2', 'Hello?') })).status).toBe(409);

    const answer = (output: unknown, toolCallId = 'q1') => ({
      ...reply,
      parts: [{ type: 'tool-ask-size', toolCallId, state: 'output-available', input: question, output }],
    });
    expect((await send({ message: answer({ selected: 42 }) })).status).toBe(400); // wrong shape
    expect((await send({ message: answer({ selected: ['42'] }, 'forged') })).status).toBe(400); // not asked

    const { status, text: body } = await send({ message: answer({ selected: ['42'] }) });
    expect(status).toBe(200);
    expect(body).toContain('Size 42 it is.');
    expect(allowance.reserve).toHaveBeenCalledOnce(); // the answer wasn't counted
    expect(allowance.requireAccess).toHaveBeenCalledOnce();
    await vi.waitFor(async () =>
      expect((await stored())[1].parts).toContainEqual(expect.objectContaining({ toolCallId: 'q1', output: { selected: ['42'] } })),
    );
  });

  it('refunds a turn that produced nothing', async () => {
    const { send, allowance, stored } = setup(scriptedModel([]));
    await send({ message: userMessage('m1', 'Hi') });
    await vi.waitFor(async () => expect(await stored()).not.toHaveLength(0));
    expect(allowance.release).toHaveBeenCalledOnce();
  });

  it('shows history only to the thread owner', async () => {
    const { chat, send, stored } = setup(scriptedModel(text('Hello.')));
    await send({ message: userMessage('m1', 'Hi') });
    await vi.waitFor(async () => expect(await stored()).toHaveLength(2));
    const history = (user: string) =>
      chat.history(new Request('http://test/api/chat?threadId=t1', { headers: { 'x-user': user } })).then((r) => r.json());
    expect((await history('u1')).messages).toHaveLength(2);
    expect((await history('u2')).messages).toEqual([]);
  });

  it('runs on Node http through toNodeHandler', async () => {
    const { chat, stored } = setup(scriptedModel(text('From Node.')));
    const server = createServer(toNodeHandler(chat.handler));
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://localhost:${port}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-user': 'u1' },
        body: JSON.stringify({ threadId: 't1', context: { productId: 'shoe' }, message: userMessage('m1', 'Hi') }),
      });
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      expect(await response.text()).toContain('From Node.');
      await vi.waitFor(async () => expect(await stored()).toHaveLength(2));
    } finally {
      server.close();
    }
  });
});
