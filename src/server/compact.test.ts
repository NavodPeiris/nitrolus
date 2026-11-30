import type { UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { createChat } from './chat.js';
import { modelView, SUMMARY_PART } from './compact.js';
import { memoryThreadStore } from './thread-store.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const replies = () =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          for (const part of [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: 'Sure.' },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
          ])
            controller.enqueue(part as never);
          controller.close();
        },
      }),
    }),
  });

const long = (i: number): UIMessage[] => [
  { id: `u${i}`, role: 'user', parts: [{ type: 'text', text: `Question ${i}: ${'detail '.repeat(60)}` }] },
  { id: `a${i}`, role: 'assistant', parts: [{ type: 'text', text: `Answer ${i}: ${'detail '.repeat(60)}` }] },
];

describe('compact', () => {
  it('condenses the start of a long thread once, and the model reads the summary and the recent messages', async () => {
    const threads = memoryThreadStore();
    await threads.save({ id: 't1', ownerId: 'u1', context: 'null', messages: Array.from({ length: 10 }, (_, i) => long(i)).flat(), continuation: null });
    const model = replies();
    const summaries: { count: number; previous?: string }[] = [];
    const chat = createChat({
      authenticate: async () => ({ id: 'u1' }),
      tools: [],
      toolContext: () => ({}),
      model,
      system: 's',
      threads,
      compact: {
        maxTokens: 1000,
        keep: 4,
        summarize: async (messages, previous) => {
          summaries.push({ count: messages.length, previous });
          return `Summary of ${messages.length} messages.`;
        },
      },
    });
    const ask = (id: string) =>
      chat.handler(
        new Request('http://test/api/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ threadId: 't1', message: { id, role: 'user', parts: [{ type: 'text', text: 'Next?' }] } }),
        }),
      );
    await (await ask('n1')).text();

    expect(summaries).toEqual([{ count: 16, previous: undefined }]);
    const prompt = JSON.stringify(model.doStreamCalls[0]!.prompt);
    expect(prompt).toContain('Summary of 16 messages.');
    expect(prompt).not.toContain('Question 0:');
    expect(prompt).toContain('Question 9:');

    // Every message stays on the thread for the screen; the summary rides on the last one it covers.
    const stored = (await threads.get('t1', 'u1'))!.messages;
    expect(stored).toHaveLength(22);
    expect(stored[15]!.parts.some((part) => part.type === SUMMARY_PART)).toBe(true);

    // The next turn under the budget reads the same start: the cache keeps matching.
    await (await ask('n2')).text();
    expect(summaries).toHaveLength(1);
    const first = JSON.stringify(model.doStreamCalls[0]!.prompt[1]);
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt[1])).toBe(first);
  });

  it('leaves a thread without a summary as it is', () => {
    const messages = long(1);
    expect(modelView(messages)).toBe(messages);
  });
});
