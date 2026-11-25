// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { askTools } from '../builtins/tools.js';
import { createManifest } from '../core/manifest.js';
import { useAssistant, type AssistantOptions } from '../react/use-assistant.js';
import { createChat } from '../server/chat.js';
import { memoryThreadStore } from '../server/thread-store.js';
import { AssistantInspector } from './inspector.js';
import { AssistantPanel } from './panel.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A server that answers each request with `reply` and a suggestion. */
const server = (reply: string) => {
  const chunks = [
    { type: 'start', messageId: 'a1' },
    { type: 'data-suggestion', data: { suggestions: ['Tell me more', { label: 'Quiz me', toolChoice: 'quiz' }] } },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: reply },
    { type: 'text-end', id: 't' },
    { type: 'finish' },
  ];
  const request = vi.fn<typeof fetch>(() =>
    Promise.resolve(
      new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    ),
  );
  vi.stubGlobal('fetch', request);
  return request;
};

function Helper(props: Partial<AssistantOptions<never>>) {
  const assistant = useAssistant({ chatKey: 'docs', api: '/api/chat', persist: false, ...props });
  return (
    <>
      <AssistantPanel assistant={assistant} brand="Helper" empty={{ title: 'Ask me anything' }} />
      <output data-testid="suggestions">{assistant.suggestions?.map((s) => s.label).join(',')}</output>
    </>
  );
}

it('is a working assistant from a hook and a panel', async () => {
  const request = server('Hi there');
  let token = 0;
  render(
    <Helper request="messages" headers={() => ({ Authorization: `Bearer ${++token}` })} body={() => ({ page: 'intro' })} />,
  );
  expect(screen.getByText('Ask me anything')).toBeTruthy();

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } });
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);

  await waitFor(() => expect(screen.getByText('Hi there')).toBeTruthy());
  expect(screen.getByText('Hello')).toBeTruthy();
  expect(screen.getByTestId('suggestions').textContent).toBe('Tell me more,Quiz me');
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  const body = JSON.parse(request.mock.calls[0]![1]!.body as string);
  expect(body).toMatchObject({ id: expect.any(String), page: 'intro', title: 'Hello', readables: [] });
  expect(body.messages).toHaveLength(1);
  // Headers are read per request (e.g. a fresh auth token).
  expect(new Headers(request.mock.calls[0]![1]!.headers).get('Authorization')).toBe('Bearer 1');

  // A new chat starts empty again.
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(screen.getByText('Ask me anything')).toBeTruthy();
});

it('refuses a send the app does not allow, and says why', async () => {
  server('never');
  const onRefused = vi.fn();
  const { result } = renderHook(() =>
    useAssistant({ chatKey: 'docs', api: '/api/chat', persist: false, allowed: false, onRefused }),
  );
  expect(result.current.canType).toBe(false);
  await act(async () => expect(await result.current.send('Hello')).toBe(false));
  expect(onRefused).toHaveBeenCalledWith('not-allowed');
  expect(fetch).not.toHaveBeenCalled();
});

it('asks with a built-in card on a real createChat, and continues once answered', async () => {
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  };
  const steps = [
    [{ type: 'tool-call', toolCallId: 'q1', toolName: 'ask-level', input: JSON.stringify({ question: 'Your level?', options: [{ id: 'new', label: 'New to SQL' }, { id: 'pro', label: 'Experienced' }] }) }],
    [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Starting from the basics.' }, { type: 'text-end', id: 't' }],
  ];
  let step = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      const parts = steps[step++] ?? [];
      const calls = parts.some((p) => p.type === 'tool-call');
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of [
              { type: 'stream-start', warnings: [] },
              ...parts,
              { type: 'finish', finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined }, usage },
            ])
              controller.enqueue(part as never);
            controller.close();
          },
        }),
      };
    },
  });
  const askLevel = askTools.optionList({ name: 'ask-level', description: 'Ask the learner their level' });
  const chat = createChat({
    authenticate: async () => ({ id: 'u1' }),
    tools: [askLevel],
    toolContext: () => ({}),
    model,
    system: 'You teach SQL.',
    threads: memoryThreadStore(),
  });
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    chat.fetch(new Request(new URL(String(input), 'http://app.test'), init)),
  );
  const manifest = createManifest([askLevel]);
  function Tutor() {
    const assistant = useAssistant({ api: '/api/chat', tools: manifest, persist: false });
    return <AssistantPanel assistant={assistant} brand="Tutor" empty={{ title: 'Hi' }} />;
  }
  render(<Tutor />);

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Teach me joins' } });
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);
  fireEvent.click(await screen.findByLabelText('New to SQL'));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

  await waitFor(() => expect(screen.getByText('Starting from the basics.')).toBeTruthy());
  expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('new');
});

it('shows the requests and state in the inspector', async () => {
  server('Hi there');
  function Inspected() {
    const assistant = useAssistant({ chatKey: 'docs', api: '/api/chat', persist: false, body: () => ({ page: 'intro' }) });
    return (
      <>
        <AssistantPanel assistant={assistant} brand="Helper" empty={{ title: 'Ask me anything' }} />
        <AssistantInspector assistant={assistant} />
      </>
    );
  }
  render(<Inspected />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } });
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);
  await waitFor(() => expect(screen.getByText('Hi there')).toBeTruthy());

  fireEvent.click(screen.getByRole('button', { name: 'Inspect assistant' }));
  expect(screen.getByText('docs')).toBeTruthy(); // the chat key, on the State tab
  fireEvent.click(screen.getByRole('tab', { name: /Requests/ }));
  expect(screen.getByText('POST')).toBeTruthy();
  expect(screen.getByText('200')).toBeTruthy();
  expect(screen.getByText(/"page": "intro"/)).toBeTruthy();
});

it('lets beforeSend hold a turn, or prepare it', async () => {
  const request = server('Ready');
  let ready = false;
  const { result } = renderHook(() =>
    useAssistant({ chatKey: 'docs', api: '/api/chat', persist: false, beforeSend: async () => ready }),
  );
  await act(async () => expect(await result.current.send('Hello')).toBe(false));
  expect(request).not.toHaveBeenCalled();
  ready = true;
  await act(async () => expect(await result.current.send('Hello')).toBe(true));
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
});
