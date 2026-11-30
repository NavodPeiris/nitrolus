// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { walkthroughTool } from '../builtins/tools.js';
import { createManifest } from '../core/manifest.js';
import { useAssistant, type AssistantOptions } from '../react/use-assistant.js';
import { useState } from 'react';
import { AssistantPanel } from './panel.js';
import { AssistantLauncher, AssistantSheet } from './sheet.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const walkthrough = {
  title: 'Shipped orders',
  language: 'sql',
  code: "SELECT id\nFROM orders\nWHERE status = 'shipped'",
  steps: [
    { fromLine: 2, toLine: 2, label: 'FROM orders', note: 'Start with every order.', columns: ['id'], rows: [{ cells: [1] }, { cells: [2] }] },
    { fromLine: 3, toLine: 3, label: "WHERE status = 'shipped'", note: 'Keep the shipped ones.', columns: ['id'], rows: [{ cells: [1] }] },
  ],
};

/** Answers every request with `reply`, after `before` (e.g. tool calls). */
const server = (reply: string, before: object[] = []) => {
  const chunks = [
    { type: 'start', messageId: 'a1' },
    ...before,
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: reply },
    { type: 'text-end', id: 't' },
    { type: 'finish' },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ),
    ),
  );
};

function Page(props: Partial<AssistantOptions<never>>) {
  const assistant = useAssistant({ chatKey: 'docs', api: '/api/chat', persist: false, ...props });
  return (
    <>
      <button type="button" onClick={() => void assistant.send('Explain my query')}>
        Explain on the page
      </button>
      <AssistantSheet assistant={assistant} brand="Helper" empty={{ title: 'Ask me anything' }} />
    </>
  );
}

const sheet = () => document.querySelector('dialog.nl-sheet') as HTMLDialogElement;

it('opens from its button, closes from the header or Escape, and keeps the chat while closed', async () => {
  server('Hi there');
  render(<Page />);
  // Nothing is mounted until it opens.
  expect(sheet().open).toBe(false);
  expect(screen.queryByText('Ask me anything')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Open Helper' }));
  expect(sheet().open).toBe(true);
  expect(sheet().dataset.side).toBe('right');
  expect(screen.queryByRole('button', { name: 'Open Helper' })).toBeNull();
  // Fullscreen is offered beside the page on a wide screen.
  expect(screen.getByRole('button', { name: 'Enter full screen' })).toBeTruthy();

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByText('Hi there')).toBeTruthy());

  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(sheet().open).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Open Helper' }));
  expect(screen.getByText('Hi there')).toBeTruthy();

  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(sheet().open).toBe(false);
});

it('opens by itself when the page starts a turn', async () => {
  server('Your JOIN needs ON.');
  render(<Page />);
  fireEvent.click(screen.getByRole('button', { name: 'Explain on the page' }));
  await waitFor(() => expect(sheet().open).toBe(true));
  await waitFor(() => expect(screen.getByText('Your JOIN needs ON.')).toBeTruthy());
});

it('on a phone slides up from the bottom and plays a walkthrough in the chat window, not beside it', async () => {
  server('That is how WHERE filters.', [
    { type: 'tool-input-available', toolCallId: 'w1', toolName: 'code-walkthrough', input: walkthrough },
    { type: 'tool-output-available', toolCallId: 'w1', output: { success: true, ...walkthrough } },
  ]);
  const { container } = render(<Page mobile tools={createManifest([walkthroughTool()])} />);
  fireEvent.click(screen.getByRole('button', { name: 'Open Helper' }));
  expect(sheet().dataset.side).toBe('bottom');
  // The sheet already fills the phone: no fullscreen button.
  expect(screen.queryByRole('button', { name: 'Enter full screen' })).toBeNull();

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Walk me through it' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  const card = await screen.findByRole('button', { name: /Walkthrough · Shipped orders/ });
  // It plays in the chat on a phone, so the card doesn't promise fullscreen.
  expect(card.textContent).toContain('2 steps');
  expect(card.textContent).not.toContain('fullscreen');
  fireEvent.click(card);
  expect(card.textContent).toContain('Playing in the chat');

  expect(screen.getByText('Step 1 of 2')).toBeTruthy();
  // The player takes the thread's place in the sheet; the chat isn't maximized.
  expect(container.ownerDocument.querySelector('.nl-chat-shell-thread[data-staged="true"][data-mobile="true"]')).toBeTruthy();
  expect(container.ownerDocument.querySelector('.nl-chat-shell[data-fullscreen]')).toBeNull();
  expect(sheet().style.getPropertyValue('--nl-sheet-height')).toBe('92.00dvh');

  // Escape closes the walkthrough first, then the sheet.
  fireEvent.keyDown(screen.getByRole('button', { name: /Next/ }), { key: 'Escape' });
  expect(screen.queryByText('Step 1 of 2')).toBeNull();
  expect(sheet().open).toBe(true);
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(sheet().open).toBe(false);
});

it('steps a bottom sheet between its heights from the handle', () => {
  server('Hi');
  render(<Page mobile />);
  fireEvent.click(screen.getByRole('button', { name: 'Open Helper' }));
  const handle = screen.getByRole('button', { name: 'Resize the chat' });
  fireEvent.click(handle);
  expect(sheet().style.getPropertyValue('--nl-sheet-height')).toBe('55.00dvh');
  fireEvent.click(handle);
  expect(sheet().style.getPropertyValue('--nl-sheet-height')).toBe('92.00dvh');
});

/** The page keeps whether the chat is open, for a sheet or a panel. */
function Controlled({ sheet: asSheet, onChange }: { sheet: boolean; onChange: (open: boolean) => void }) {
  const assistant = useAssistant({ chatKey: 'docs', api: '/api/chat', persist: false });
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    onChange(next);
    setOpen(next);
  };
  const panel = { assistant, brand: 'Helper', empty: { title: 'Ask me anything' } };
  if (asSheet) return <AssistantSheet {...panel} open={open} onOpenChange={change} />;
  return open ? (
    <AssistantPanel {...panel} onClose={() => change(false)} />
  ) : (
    <AssistantLauncher label="Open Helper" onClick={() => change(true)} />
  );
}

it('takes its open state from the page, and the launcher opens a panel the same way', () => {
  for (const asSheet of [true, false]) {
    const onChange = vi.fn();
    render(<Controlled sheet={asSheet} onChange={onChange} />);
    expect(screen.queryByText('Ask me anything')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Helper' }));
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('Ask me anything')).toBeTruthy();
    if (asSheet) expect(sheet().open).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: 'Open Helper' })).toBeTruthy();
    cleanup();
  }
});

it('leaves a dialog inside the chat to close itself, and gives focus back to the launcher', () => {
  function WithDialog() {
    const assistant = useAssistant({ chatKey: 'docs', api: '/api/chat', persist: false });
    return <AssistantSheet assistant={assistant} brand="Helper" defaultOpen empty={<dialog open aria-label="A page" />} />;
  }
  render(<WithDialog />);
  // A page's dialog in the chat is cancelled (Escape, back): the sheet stays.
  const cancel = new Event('cancel', { cancelable: true });
  fireEvent(screen.getByRole('dialog', { name: 'A page' }), cancel);
  expect(cancel.defaultPrevented).toBe(false);
  expect(sheet().open).toBe(true);

  const close = screen.getByRole('button', { name: 'Close' });
  close.focus();
  fireEvent.keyDown(close, { key: 'Escape' });
  expect(sheet().open).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open Helper' }));
});
