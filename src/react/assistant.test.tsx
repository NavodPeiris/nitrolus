// @vitest-environment jsdom
import type { ChatTransport, UIMessage, UIMessageChunk } from 'ai';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAssistantChat, type AssistantFailure } from './assistant.js';

/** Streams each reply in turn: its text (empty for an empty reply), or an
 * error. */
const scripted = (replies: Array<string | Error>): ChatTransport<UIMessage> & { calls: number } => {
  const transport = {
    calls: 0,
    async sendMessages() {
      const reply = replies[transport.calls++] ?? 'done';
      if (reply instanceof Error) throw reply;
      return new ReadableStream<UIMessageChunk>({
        start(controller) {
          controller.enqueue({ type: 'start', messageId: `a${transport.calls}` });
          controller.enqueue({ type: 'text-start', id: 't' });
          if (reply) controller.enqueue({ type: 'text-delta', id: 't', delta: reply });
          controller.enqueue({ type: 'text-end', id: 't' });
          controller.enqueue({ type: 'finish' });
          controller.close();
        },
      });
    },
    async reconnectToStream() {
      return null;
    },
  };
  return transport;
};

const lastText = (messages: UIMessage[]) =>
  (messages.at(-1)?.parts.find((part) => part.type === 'text') as { text: string } | undefined)?.text;

describe('useAssistantChat', () => {
  it('asks an empty reply again, then answers', async () => {
    const transport = scripted(['', 'Hello']);
    const onFinish = vi.fn();
    const { result } = renderHook(() => useAssistantChat({ id: 'c1', transport, emptyReply: {}, onFinish }));
    await act(() => result.current.send({ text: 'Hi' }));
    await waitFor(() => expect(onFinish).toHaveBeenCalledOnce());
    expect(onFinish.mock.calls[0]![0].outcome).toBe('reply');
    expect(transport.calls).toBe(2);
    expect(lastText(result.current.messages)).toBe('Hello');
  });

  it('drops an empty reply once retries run out and offers a Retry', async () => {
    const transport = scripted(['', '', 'Answer']);
    const failures: Array<[AssistantFailure, (() => void) | undefined]> = [];
    const { result } = renderHook(() =>
      useAssistantChat({ id: 'c2', transport, emptyReply: { retries: 1 }, onFailure: (f, retry) => failures.push([f, retry]) }),
    );
    await act(() => result.current.send({ text: 'Hi' }));
    await waitFor(() => expect(failures).toHaveLength(1));
    expect(failures[0]![0].kind).toBe('empty');
    await waitFor(() => expect(result.current.messages.map((m) => m.role)).toEqual(['user']));
    act(() => failures[0]![1]!());
    await waitFor(() => expect(lastText(result.current.messages)).toBe('Answer'));
  });

  it('takes off a failed turn and resends it on Retry, refusing a stale one', async () => {
    const transport = scripted([new Error('down'), 'Back']);
    const failures: Array<(() => void) | undefined> = [];
    const onRetryRefused = vi.fn();
    const { result } = renderHook(() =>
      useAssistantChat({ id: 'c3', transport, onFailure: (_, retry) => failures.push(retry), onRetryRefused }),
    );
    await act(() => result.current.send({ text: 'Hi' }));
    await waitFor(() => expect(failures).toHaveLength(1));
    await waitFor(() => expect(result.current.messages).toHaveLength(0));
    act(() => failures[0]!());
    await waitFor(() => expect(lastText(result.current.messages)).toBe('Back'));
    expect(result.current.messages[0]!.role).toBe('user');
    act(() => failures[0]!());
    expect(onRetryRefused).toHaveBeenCalledWith('stale');
  });

  it("reports a failed upload and doesn't send", async () => {
    const transport = scripted(['x']);
    const onFailure = vi.fn();
    const { result } = renderHook(() =>
      useAssistantChat({ id: 'c4', transport, upload: () => Promise.reject(new Error('nope')), onFailure }),
    );
    let sent = true;
    await act(async () => {
      sent = await result.current.send({ text: 'Hi', files: [{ type: 'file', mediaType: 'text/plain', url: 'data:,x' }] });
    });
    expect(sent).toBe(false);
    expect(onFailure.mock.calls[0]![0].kind).toBe('upload');
    expect(transport.calls).toBe(0);
  });
});
