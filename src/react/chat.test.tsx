// @vitest-environment jsdom
import type { ChatTransport, UIMessage, UIMessageChunk } from 'ai';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SharedChat, useSharedChat } from './chat.js';

const big = { rows: Array.from({ length: 3000 }, (_, i) => ({ id: i, text: 'x'.repeat(90) })) }; // ~300 KB
const history: UIMessage[] = [
  { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Run it' }] },
  {
    id: 'a1',
    role: 'assistant',
    parts: [{ type: 'tool-run-sql', toolCallId: 'c1', state: 'output-available', input: {}, output: big } as never],
  },
];

/** A transport that streams `deltas` text chunks as the reply. */
const transport = (deltas: number): ChatTransport<UIMessage> => ({
  async sendMessages() {
    return new ReadableStream<UIMessageChunk>({
      start(controller) {
        controller.enqueue({ type: 'start', messageId: 'a2' });
        controller.enqueue({ type: 'start-step' });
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

describe('SharedChat', () => {
  it('streams a reply after a large tool output without copying it, and keeps unchanged parts identical', async () => {
    const chat = new SharedChat({ id: 't1', messages: history, transport: transport(2000) });
    const bigPart = chat.messages[1].parts[0];
    const seen = new Set<unknown>();
    chat.store.subscribe(() => seen.add(chat.messages[1].parts[0]));

    const started = performance.now();
    await chat.sendMessage({ text: 'Explain' });
    const elapsed = performance.now() - started;

    expect(chat.messages).toHaveLength(4);
    expect((chat.messages[3].parts.find((p) => p.type === 'text') as { text: string }).text).toBe('word '.repeat(2000));
    expect(chat.messages[1].parts[0]).toBe(bigPart);
    expect(seen.size).toBe(1);
    // A deep clone of 300 KB per delta takes seconds (Appendix C, bench B).
    expect(elapsed).toBeLessThan(1500);
  });

  it('gives React the latest messages and status, throttled', async () => {
    const chat = new SharedChat({ id: 't2', messages: [], transport: transport(50), throttleMs: 16 });
    const { result } = renderHook(() => useSharedChat(chat));
    expect(result.current.status).toBe('ready');
    await act(() => chat.sendMessage({ text: 'Hi' }));
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(result.current.status).toBe('ready');
    expect((result.current.messages[1].parts.find((p) => p.type === 'text') as { text: string }).text).toBe('word '.repeat(50));
  });
});
