// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { askTools, walkthroughTool } from '../builtins/tools.js';
import * as z from 'zod';
import { createManifest } from '../core/manifest.js';
import { defineTool } from '../core/tool.js';
import { useAssistant, type AssistantOptions } from '../react/use-assistant.js';
import { createChat } from '../server/chat.js';
import { memoryThreadStore } from '../server/thread-store.js';
import { AssistantInspector } from './inspector.js';
import { AssistantPanel } from './panel.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A server that answers each request with `reply` and a suggestion,
 * after `before` (e.g. tool calls). */
const server = (reply: string, before: object[] = []) => {
  const chunks = [
    { type: 'start', messageId: 'a1' },
    ...before,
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
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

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

it('shows the user as a bubble with copy and edit, and the reply as markdown', async () => {
  const request = server('Use **JOIN** here');
  const { container } = render(<Helper />);
  // The empty state has the default avatar above the greeting.
  expect(container.querySelector('.nl-empty-hero .nl-avatar')).toBeTruthy();
  // No `attachments` on the hook: no attach button to fail with.
  expect(screen.queryByRole('button', { name: 'Attach file' })).toBeNull();

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(container.querySelector('.nl-turn[data-role="assistant"] strong')?.textContent).toBe('JOIN'));

  expect(container.querySelector('.nl-turn[data-role="user"] .nl-bubble')?.textContent).toBe('Hello');
  expect(screen.getAllByRole('button', { name: 'Copy' })).toHaveLength(2);
  // Editing the latest message sends it again in its place.
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Edit message' }), { target: { value: 'Hello again' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls[1]![1]!.body as string).toContain('Hello again');
  await waitFor(() => expect(container.querySelector('.nl-turn[data-role="user"] .nl-bubble')?.textContent).toBe('Hello again'));
  expect(container.querySelectorAll('.nl-turn[data-role="user"]')).toHaveLength(1);
});

it('lists / commands with their hint, an icon and a colour, and offers @ items', async () => {
  server('ok');
  // jsdom doesn't scroll; the menu keeps its highlighted row in view.
  Element.prototype.scrollIntoView = vi.fn();
  const tools = createManifest([
    askTools.optionList({ name: 'ask-level', description: 'Ask the level.', command: { slash: 'level', hint: 'Check how much I know' } }),
  ]);
  const { container } = render(<Helper tools={tools} mentions={[{ id: 'orders', title: 'orders table', source: 'table' }]} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '/' } });
  expect(await screen.findByText('Check how much I know')).toBeTruthy();
  expect(screen.getByText('/level')).toBeTruthy();
  // An icon that fits a question tool, in the first command's colour.
  expect(container.querySelector('.nl-menu-row svg.nl-menu-row-icon.nl-tone-text-accent')).toBeTruthy();

  fireEvent.change(screen.getByRole('textbox'), { target: { value: '@ord' } });
  expect(await screen.findByText('orders table')).toBeTruthy();
  expect(screen.getByText('table')).toBeTruthy();
});

it('folds tool calls into one steps line, as AB does: the latest, +N, expandable', async () => {
  const done = (id: string, toolName: string, input: object, output: object) => [
    { type: 'tool-input-available', toolCallId: id, toolName, input },
    { type: 'tool-output-available', toolCallId: id, output },
  ];
  server('Here is your plan.', [
    ...done('c1', 'remember', { goal: 'joins' }, { ok: true }),
    ...done('c2', 'lookup-lessons', { topic: 'joins' }, { found: 3 }),
  ]);
  const tools = createManifest([
    defineTool({
      name: 'remember',
      description: 'Notes a goal.',
      input: z.object({ goal: z.string() }),
      execute: async () => ({ ok: true }),
      ui: { kind: 'activity', labels: { pending: 'Noting your goal...', done: 'Noted your goal.', failed: "Couldn't note it." } },
    }),
  ]);
  render(<Helper tools={tools} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Plan joins' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('Here is your plan.')).toBeTruthy());
  // The latest call shows (a tool without labels gets one from its name), the rest behind +1.
  expect(screen.getByText('Ran lookup lessons')).toBeTruthy();
  expect(screen.getByText('+1')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show all 2 steps' }));
  expect(screen.getByText('Noted your goal.')).toBeTruthy();
  expect(screen.getByText('2 steps')).toBeTruthy();
});

it('keeps a finished card tool in the steps line, with its card after it', async () => {
  server('Here are the rows.', [
    { type: 'tool-input-available', toolCallId: 'c1', toolName: 'sample-rows', input: { table: 'orders' } },
    { type: 'tool-output-available', toolCallId: 'c1', output: { caption: 'Sample of orders', columns: [{ key: 'id', label: 'id' }], rows: [{ id: 1 }] } },
  ]);
  const tools = createManifest([
    defineTool({
      name: 'sample-rows',
      description: 'Shows rows.',
      input: z.object({ table: z.string() }),
      execute: async () => ({ caption: '', columns: [], rows: [] }),
      ui: { kind: 'builtin', component: 'data-table', labels: { pending: 'Fetching {{input.table}}...', done: 'Fetched rows from {{input.table}}', failed: 'x' } },
    }),
  ]);
  const { container } = render(<Helper tools={tools} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Rows' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('Here are the rows.')).toBeTruthy());
  expect(screen.getByText('Fetched rows from orders')).toBeTruthy();
  expect(screen.getByText('Sample of orders')).toBeTruthy();
  // The line comes first, then the card.
  const message = container.querySelector('.nl-message[data-role="assistant"]')!;
  expect(message.children[0]!.classList.contains('nl-turn-lines')).toBe(true);
});

it('shows reasoning as a live step while the model thinks', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const encode = (chunk: object) => new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`);
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            async start(controller) {
              for (const chunk of [
                { type: 'start', messageId: 'a1' },
                { type: 'start-step' },
                { type: 'reasoning-start', id: 'r' },
                { type: 'reasoning-delta', id: 'r', delta: 'Okay, the user wants rows.' },
              ])
                controller.enqueue(encode(chunk));
              await held;
              controller.close();
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
    ),
  );
  const { container } = render(<Helper />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Rows' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('Thinking...')).toBeTruthy());
  expect(container.querySelector('.nl-status-line[data-pending]')).toBeTruthy();
  // The step takes over from the waiting line, rather than both showing.
  expect(container.querySelector('.nl-thinking')).toBeNull();
  release();
});

it('shows the default question tools as cards, even without them in the manifest, and answering continues', async () => {
  const request = server('', [
    {
      type: 'tool-input-available',
      toolCallId: 'q1',
      toolName: 'single-choice-question',
      input: { question: 'Which column holds the labels?', options: [{ value: 'customer', label: 'customer' }, { value: 'status', label: 'status' }], index: 1, total: 1 },
    },
  ]);
  render(<Helper />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Chart this query' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect(await screen.findByText('Which column holds the labels?')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: /customer/ }));
  // The answer goes back as the tool's output, and the turn continues.
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls[1]![1]!.body as string).toContain('"value":"customer"');
});

it('shows only final results: lookups that led to another card stay lines, as AB does', async () => {
  const call = (id: string, toolName: string, input: object, output: object) => [
    { type: 'tool-input-available', toolCallId: id, toolName, input },
    { type: 'tool-output-available', toolCallId: id, output },
  ];
  const table = (caption: string) => ({ caption, columns: [{ key: 'id', label: 'id' }], rows: [{ id: 1 }] });
  const rows = defineTool({
    name: 'sample-rows',
    description: 'Shows rows.',
    input: z.object({ table: z.string() }),
    execute: async () => table(''),
    ui: { kind: 'builtin', component: 'data-table', lookup: true, labels: { pending: '...', done: 'Fetched {{input.table}}', failed: 'x' } },
  });
  const chart = defineTool({
    name: 'chart-query',
    description: 'Charts.',
    input: z.object({ sql: z.string() }),
    execute: async () => ({ title: 'Orders per customer', data: [{ label: 'Ada', value: 2 }] }),
    ui: { kind: 'builtin', component: 'chart', labels: { pending: '...', done: 'Charted the query', failed: 'x' } },
  });
  const tools = createManifest([rows, chart]);

  // Rows fetched on the way to a chart: only the chart is a card.
  server('Here is the chart.', [
    ...call('c1', 'sample-rows', { table: 'orders' }, table('Table orders')),
    ...call('c2', 'chart-query', { sql: 'SELECT 1' }, { title: 'Orders per customer', kind: 'bar', data: [{ label: 'Ada', value: 2 }] }),
  ]);
  const first = render(<Helper tools={tools} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Chart orders' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('Here is the chart.')).toBeTruthy());
  expect(screen.getByText('Orders per customer')).toBeTruthy();
  expect(screen.queryByText('Table orders')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show all 2 steps' }));
  expect(screen.getByText('Fetched orders')).toBeTruthy();
  first.unmount();

  // Two calls of one lookup are the answer itself: both show.
  server('Both tables.', [
    ...call('d1', 'sample-rows', { table: 'orders' }, table('Table orders')),
    ...call('d2', 'sample-rows', { table: 'customers' }, table('Table customers')),
  ]);
  render(<Helper tools={tools} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Show both tables' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('Both tables.')).toBeTruthy());
  expect(screen.getByText('Table orders')).toBeTruthy();
  expect(screen.getByText('Table customers')).toBeTruthy();
});

it('shows the tool calls a program made (code mode) as steps', async () => {
  server('Done.', [
    { type: 'tool-input-available', toolCallId: 'r1', toolName: 'run-code', input: { code: '...' } },
    {
      type: 'tool-output-available',
      toolCallId: 'r1',
      output: { result: 2, calls: [{ id: 'r1:1', name: 'remember', input: { goal: 'joins' }, status: 'done' }] },
    },
  ]);
  const tools = createManifest([
    defineTool({
      name: 'run-code',
      description: 'Runs code.',
      input: z.object({ code: z.string() }),
      execute: async () => ({}),
      ui: { kind: 'activity', innerCalls: true, labels: { pending: 'Running code...', done: 'Ran code', failed: 'x' } },
    }),
    defineTool({
      name: 'remember',
      description: 'Notes a goal.',
      input: z.object({ goal: z.string() }),
      execute: async () => ({}),
      ui: { kind: 'activity', labels: { pending: '...', done: 'Noted your goal: {{input.goal}}', failed: 'x' } },
    }),
  ]);
  render(<Helper tools={tools} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Go' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('Done.')).toBeTruthy());
  expect(screen.getByText('Noted your goal: joins')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show all 2 steps' }));
  expect(screen.getByText('Ran code')).toBeTruthy();
});

it('shows a code walkthrough as a card that opens the player beside the thread', async () => {
  const walkthrough = {
    title: 'Shipped orders',
    language: 'sql',
    code: "SELECT id\nFROM orders\nWHERE status = 'shipped'",
    steps: [
      { fromLine: 2, toLine: 2, label: 'FROM orders', note: 'Start with every order.', columns: ['id'], rows: [{ cells: [1] }, { cells: [2] }] },
      { fromLine: 3, toLine: 3, label: "WHERE status = 'shipped'", note: 'Keep the shipped ones.', columns: ['id'], rows: [{ cells: [1], highlight: true }] },
    ],
  };
  server('That is how WHERE filters.', [
    { type: 'tool-input-available', toolCallId: 'w1', toolName: 'code-walkthrough', input: walkthrough },
    { type: 'tool-output-available', toolCallId: 'w1', output: { success: true, ...walkthrough } },
  ]);
  const tools = createManifest([walkthroughTool()]);
  const { container } = render(<Helper tools={tools} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Walk me through it' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  const card = await screen.findByRole('button', { name: /Walkthrough · Shipped orders/ });
  fireEvent.click(card);
  expect(screen.getByText('Step 1 of 2')).toBeTruthy();
  expect(container.querySelector('.nl-walkthrough-line[data-state="current"]')?.textContent).toContain('FROM orders');
  fireEvent.click(screen.getByRole('button', { name: /Next/ }));
  expect(screen.getByText('Step 2 of 2')).toBeTruthy();
  expect(screen.getByText('Keep the shipped ones.')).toBeTruthy();
  expect(container.querySelector('tr[data-highlight]')?.textContent).toBe('1');
  fireEvent.click(screen.getByRole('button', { name: 'Close walkthrough' }));
  expect(screen.queryByText('Step 2 of 2')).toBeNull();
});

it('shows a tool whose card this client cannot draw only as its step, with no "name: done" text', async () => {
  server('Done.', [
    { type: 'tool-input-available', toolCallId: 'p1', toolName: 'make-page', input: { name: 'x' } },
    { type: 'tool-output-available', toolCallId: 'p1', output: { success: true } },
  ]);
  const tools = createManifest([
    defineTool({
      name: 'make-page',
      description: 'Makes a page.',
      input: z.object({ name: z.string() }),
      execute: async () => ({ success: true }),
      // A built-in the app didn't register a renderer for.
      ui: { kind: 'builtin', component: 'artifact', labels: { pending: '...', done: 'Made a page', failed: 'x' } },
    }),
  ]);
  const { container } = render(<Helper tools={tools} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Page' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('Done.')).toBeTruthy());
  expect(screen.getByText('Made a page')).toBeTruthy();
  expect(container.textContent).not.toMatch(/make-page: done/);
});

it('shows a result that says it did not work (success: false) as a failed step', async () => {
  server('I explained it in words.', [
    { type: 'tool-input-available', toolCallId: 'w1', toolName: 'code-walkthrough', input: {} },
    { type: 'tool-output-available', toolCallId: 'w1', output: { success: false, message: 'Fix it and call code-walkthrough again.' } },
  ]);
  render(<Helper tools={createManifest([walkthroughTool()])} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Walk me through it' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('I explained it in words.')).toBeTruthy());
  expect(screen.getByText("Couldn't make the walkthrough.")).toBeTruthy();
  expect(screen.queryByText('Made a walkthrough')).toBeNull();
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
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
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
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('Hi there')).toBeTruthy());

  fireEvent.click(screen.getByRole('button', { name: 'Inspect assistant' }));
  expect(screen.getByText('docs')).toBeTruthy(); // the chat key, on the State tab
  fireEvent.click(screen.getByRole('tab', { name: /Requests/ }));
  expect(screen.getByText('POST')).toBeTruthy();
  expect(screen.getByText('200')).toBeTruthy();
  expect(screen.getByText(/"page": "intro"/)).toBeTruthy();
});

it('replays a recorded chat in the inspector, and can fill the window', async () => {
  const recording = {
    id: 'r1',
    at: '2026-01-01T00:00:00.000Z',
    labels: [],
    history: [],
    message: { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Which shoe?' }] },
    reply: [{ id: 'a1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text: 'The lighter one' }] }],
    trace: {
      startedAt: '2026-01-01T00:00:00.000Z',
      durationMs: 1000,
      spans: [{ kind: 'model', name: 'm', startMs: 0, endMs: 1000, ttftMs: 400, tokens: { input: 8, cached: 4, output: 2 } }],
      tokens: { input: 8, cached: 4, output: 2, total: 10 },
      cacheRatio: 0.5,
    },
  };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ recordings: [recording] })));
  function Inspected() {
    const assistant = useAssistant({ chatKey: 'docs', api: '/api/chat', persist: false });
    return <AssistantInspector assistant={assistant} />;
  }
  render(<Inspected />);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect assistant' }));
  fireEvent.click(screen.getByRole('button', { name: 'Maximize inspector' }));
  expect(screen.getByRole('region', { name: 'Assistant inspector' }).hasAttribute('data-maximized')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Restore inspector' }));

  fireEvent.click(screen.getByRole('tab', { name: 'Replay' }));
  const chat = await screen.findByRole('region', { name: 'Replayed chat' });
  expect(chat.textContent).toContain('Which shoe?');
  expect(chat.textContent).not.toContain('The lighter one');
  fireEvent.change(screen.getByRole('slider', { name: 'Position' }), { target: { value: '1000' } });
  expect(chat.textContent).toContain('The lighter one');
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull(); // only shows the chat
  expect(screen.getByText('AI writes the answer')).toBeTruthy();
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
