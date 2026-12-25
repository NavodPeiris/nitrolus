// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAssistant, type AssistantOptions } from '../react/use-assistant.js';
import { AssistantPanel } from './panel.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Helper(props: Partial<AssistantOptions<never>>) {
  const assistant = useAssistant({ api: '/api/chat', persist: false, context: () => ({ page: 'a' }), ...props });
  return (
    <>
      <AssistantPanel assistant={assistant} brand="Helper" empty={{ title: 'Ask me anything' }} />
      <output data-testid="title">{assistant.title()}</output>
    </>
  );
}

/** A server with two saved chats; `failing` deletes are refused. */
function server({ failing = false } = {}) {
  const saved = [
    { id: 't2', title: 'What is a join?', updatedAt: '2026-12-25T10:00:00.000Z' },
    { id: 't1', title: null, updatedAt: '2026-12-24T10:00:00.000Z' },
  ];
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://test');
    const threadId = url.searchParams.get('threadId');
    if (init?.method === 'DELETE') {
      if (failing) return new Response(null, { status: 500 });
      saved.splice(saved.findIndex(({ id }) => id === threadId), 1);
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/threads')) return Response.json({ threads: saved });
    return Response.json({ messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: `Saved in ${threadId}` }] }] });
  });
  vi.stubGlobal('fetch', request);
  return request;
}
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Chat history' }));

it('lists this page\'s saved chats, reopens one and deletes it', async () => {
  const request = server();
  render(<Helper history="page" headers={{ Authorization: 'Bearer 1' }} />);
  open();
  fireEvent.click(await screen.findByText('What is a join?'));
  expect(request.mock.calls[0]![0]).toBe(`/api/chat/threads?context=${encodeURIComponent('{"page":"a"}')}`);
  expect(request.mock.calls[0]![1]?.headers).toEqual({ Authorization: 'Bearer 1' });
  expect(screen.queryByText('Untitled chat')).toBeTruthy();
  await screen.findByText('Saved in t2');
  expect(screen.getByTestId('title').textContent).toBe('What is a join?');
  expect(screen.queryByRole('list', { name: 'Saved chats' })).toBeNull();

  // Deleting the open chat starts a new one, with the history still open.
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Delete "What is a join?"' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete "What is a join?"' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByText('What is a join?')).toBeNull());
  expect(screen.getByText('Untitled chat')).toBeTruthy();
  expect(screen.queryByText('Saved in t2')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close history' }));
  expect(screen.getByText('Ask me anything')).toBeTruthy();
});

it('lists every chat with `all`, and keeps one that could not be deleted', async () => {
  const request = server({ failing: true });
  render(<Helper history="all" />);
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Delete "What is a join?"' }));
  expect(request.mock.calls[0]![0]).toBe('/api/chat/threads');
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect((await screen.findByRole('alert')).textContent).toContain("Couldn't delete it");
  fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
  expect(screen.getByText('What is a join?')).toBeTruthy();
});

it('says when the chats could not be loaded, and has no button without `history`', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 500 })));
  const { unmount } = render(<Helper history="page" />);
  open();
  expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load your chats");
  unmount();
  render(<Helper />);
  expect(screen.queryByRole('button', { name: 'Chat history' })).toBeNull();
});
