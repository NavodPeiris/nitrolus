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
import { useAssistant } from './use-assistant.js';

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
