// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { removeChatReadable, setChatReadable } from '../client/readables.js';
import { defineContext } from '../core/context.js';
import { createChat } from '../server/chat.js';
import { memoryThreadStore } from '../server/thread-store.js';
import { clientTools, useAssistant } from './use-assistant.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** A model that answers every turn with `reply`. */
const model = (reply: string) =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          for (const part of [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: reply },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
          ])
            controller.enqueue(part as never);
          controller.close();
        },
      }),
    }),
  });

/** A real `createChat`, reached through `fetch` as a browser would. */
function server() {
  const llm = model('Hello from the server');
  const threads = memoryThreadStore();
  const chat = createChat({
    authenticate: async (request) => (request.headers.get('authorization') === 'Bearer u1' ? { id: 'u1' } : null),
    context: defineContext({ schema: z.object({ lessonId: z.string() }), resolve: async (sent) => sent }),
    tools: [],
    toolContext: () => ({}),
    model: llm,
    system: ({ page }) => `The user is on lesson ${page.lessonId}.`,
    threads,
  });
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    chat.fetch(new Request(new URL(String(input), 'http://app.test'), init)),
  );
  return { llm, threads };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  removeChatReadable('editor');
});

const options = {
  api: '/api/chat',
  headers: { authorization: 'Bearer u1' },
  context: () => ({ lessonId: 'sql-joins' }),
  persist: false,
};

it('talks to createChat: page context, readables, and the stored thread', async () => {
  const { llm, threads } = server();
  setChatReadable('editor', { description: 'Code in the editor', value: 'SELECT * FROM orders' });
  const { result } = renderHook(() => useAssistant(options));

  await act(async () => expect(await result.current.send('Explain my query')).toBe(true));
  await waitFor(() => expect(result.current.messages).toHaveLength(2));
  expect(result.current.messages[1]!.parts).toContainEqual(expect.objectContaining({ text: 'Hello from the server' }));

  const prompt = JSON.stringify(llm.doStreamCalls[0]!.prompt);
  expect(prompt).toContain('The user is on lesson sql-joins.');
  expect(prompt).toContain('SELECT * FROM orders');
  // The page state goes to the model for this turn only.
  await waitFor(async () => expect((await threads.get(result.current.chatId, 'u1'))?.messages).toHaveLength(2));
  expect(JSON.stringify((await threads.get(result.current.chatId, 'u1'))!.messages)).not.toContain('orders');
});

it('loads a resumed or picked conversation from the server', async () => {
  const { threads } = server();
  const stored: UIMessage[] = [
    { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Earlier question' }] },
    { id: 'm2', role: 'assistant', parts: [{ type: 'text', text: 'Earlier answer' }] },
  ];
  await threads.save({ id: 'old', ownerId: 'u1', context: '{}', messages: stored, continuation: null });

  const resumed = renderHook(() => useAssistant({ ...options, initial: { chatId: 'old' } }));
  await waitFor(() => expect(resumed.result.current.messages.map((m) => m.id)).toEqual(['m1', 'm2']));
  expect(resumed.result.current.staticMessageIds.has('m2')).toBe(true);

  const fresh = renderHook(() => useAssistant(options));
  expect(fresh.result.current.messages).toEqual([]);
  await act(() => fresh.result.current.history.select('old'));
  await waitFor(() => expect(fresh.result.current.messages.map((m) => m.id)).toEqual(['m1', 'm2']));
  expect(fresh.result.current.chatId).toBe('old');
});

/** A model whose first step calls `tool` with `input`, then says `reply`. */
const callsThenSays = (tool: string, input: object, reply: string) => {
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const first = calls++ === 0;
      const parts = first
        ? [
            { type: 'stream-start', warnings: [] },
            { type: 'tool-call', toolCallId: 'c1', toolName: tool, input: JSON.stringify(input) },
            { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
          ]
        : [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: reply },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
          ];
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part as never);
            controller.close();
          },
        }),
      };
    },
  });
};

it('runs browser tools in the page and continues the turn with their result', async () => {
  const { defineTool } = await import('../core/tool.js');
  const { createManifest } = await import('../core/manifest.js');
  const scroll = defineTool({
    name: 'scroll-to',
    description: 'Scrolls the page to a section.',
    execution: 'client',
    input: z.object({ section: z.string() }),
    output: z.object({ visible: z.boolean() }),
  });
  const llm = callsThenSays('scroll-to', { section: 'joins' }, 'There it is.');
  const threads = memoryThreadStore();
  const chat = createChat({
    authenticate: async () => ({ id: 'u1' }),
    tools: [scroll],
    toolContext: () => ({}),
    model: llm,
    system: 'Help.',
    threads,
  });
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    chat.fetch(new Request(new URL(String(input), 'http://app.test'), init)),
  );
  type ScrollTypes = { 'scroll-to': { input: { section: string }; output: { visible: boolean } } };
  const handler = vi.fn(async ({ section }: { section: string }) => ({ visible: section === 'joins' }));
  const { result } = renderHook(() =>
    useAssistant({ ...options, tools: createManifest([scroll]), clientTools: clientTools<ScrollTypes>({ 'scroll-to': handler }) }),
  );

  await act(async () => void (await result.current.send('Show me joins')));
  await waitFor(() =>
    expect(JSON.stringify(result.current.messages.at(-1))).toContain('There it is.'),
  );
  expect(handler).toHaveBeenCalledTimes(1);
  expect(handler.mock.calls[0]![0]).toEqual({ section: 'joins' });
  // The model got the browser's result on its second step.
  expect(JSON.stringify(llm.doStreamCalls[1]!.prompt)).toContain('"visible":true');
  const saved = (await threads.get(result.current.chatId, 'u1'))!.messages;
  expect(JSON.stringify(saved)).toContain('"visible":true');
});

it('tells the model when a browser tool fails', async () => {
  const { defineTool } = await import('../core/tool.js');
  const scroll = defineTool({
    name: 'scroll-to',
    description: 'Scrolls the page to a section.',
    execution: 'client',
    input: z.object({ section: z.string() }),
  });
  const llm = callsThenSays('scroll-to', { section: 'nowhere' }, 'Sorry.');
  const chat = createChat({
    authenticate: async () => ({ id: 'u1' }),
    tools: [scroll],
    toolContext: () => ({}),
    model: llm,
    system: 'Help.',
    threads: memoryThreadStore(),
  });
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    chat.fetch(new Request(new URL(String(input), 'http://app.test'), init)),
  );
  const { result } = renderHook(() =>
    useAssistant({
      ...options,
      clientTools: {
        'scroll-to': () => {
          throw new Error('No section called nowhere');
        },
      },
    }),
  );
  await act(async () => void (await result.current.send('Go')));
  await waitFor(() => expect(JSON.stringify(result.current.messages.at(-1))).toContain('Sorry.'));
  expect(JSON.stringify(llm.doStreamCalls[1]!.prompt)).toContain('No section called nowhere');
});
