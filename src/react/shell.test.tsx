// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatShell } from './shell.js';

afterEach(cleanup);

describe('ChatShell', () => {
  it('renders the empty state and app-owned header', () => {
    render(
      <ChatShell
        slots={{
          header: <header>Product</header>,
          conversation: <p>Conversation</p>,
          emptyState: <p>Start a conversation</p>,
        }}
        hasMessages={false}
      />,
    );

    expect(screen.getByText('Product')).toBeTruthy();
    expect(screen.getByText('Start a conversation')).toBeTruthy();
    expect(screen.queryByText('Conversation')).toBeNull();
  });

  it('keeps the conversation mounted while history or outputs are open', () => {
    const { container, rerender } = render(
      <ChatShell
        slots={{
          header: <header>Product</header>,
          history: <aside>History</aside>,
          conversation: <p>Conversation</p>,
          emptyState: <p>Empty</p>,
          outputs: <section>Outputs</section>,
        }}
        hasMessages
        historyOpen
      />,
    );

    expect(screen.getByText('History')).toBeTruthy();
    expect(
      container.querySelector('.nl-chat-shell-thread-body')?.hasAttribute('hidden'),
    ).toBe(true);

    rerender(
      <ChatShell
        slots={{
          header: <header>Product</header>,
          conversation: <p>Conversation</p>,
          emptyState: <p>Empty</p>,
          outputs: <section>Outputs</section>,
        }}
        hasMessages
        outputsOpen
      />,
    );

    expect(screen.getByText('Conversation')).toBeTruthy();
    expect(
      container.querySelector('.nl-chat-shell-conversation')?.hasAttribute('hidden'),
    ).toBe(true);
    expect(screen.getByText('Outputs')).toBeTruthy();
  });
});
