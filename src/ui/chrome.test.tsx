// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useChatStage } from '../react/stage.js';
import { ChatEmptyState, ChatHeader, chatHeaderActions } from './chrome.js';

afterEach(cleanup);

describe('ChatHeader', () => {
  it('labels outputs by count, shows them open, and blocks them under history', () => {
    const onToggle = vi.fn();
    const header = (historyOpen: boolean, open: boolean) => (
      <ChatHeader
        brand="Bot"
        actions={chatHeaderActions({ history: { open: historyOpen, onToggle: vi.fn() }, outputs: { open, count: 2, onToggle, panelId: 'out' } })}
      />
    );
    const { rerender } = render(header(false, false));
    fireEvent.click(screen.getByRole('button', { name: 'Outputs, 2 items' }));
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(header(false, true));
    expect(screen.getByRole('button', { name: 'Back to chat' }).getAttribute('aria-expanded')).toBe('true');
    rerender(header(true, false));
    expect(screen.getByRole('button', { name: 'Outputs, 2 items' }).hasAttribute('disabled')).toBe(true);
  });
});

describe('ChatEmptyState', () => {
  it('shows starters, or the fallback without any', () => {
    const onClick = vi.fn();
    const { rerender } = render(<ChatEmptyState title="Hi" composer={<input aria-label="Message" />} starters={[{ id: 'a', label: 'Explain', onClick }]} fallback="Ask anything" />);
    fireEvent.click(screen.getByRole('button', { name: 'Explain' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.queryByText('Ask anything')).toBeNull();
    rerender(<ChatEmptyState title="Hi" composer={null} fallback="Ask anything" />);
    expect(screen.getByText('Ask anything')).toBeTruthy();
  });
});

describe('useChatStage', () => {
  it('maximizes to open a stage, restores on close, and leaves it behind in a new chat', () => {
    const { result, rerender } = renderHook(({ chatId }) => useChatStage<string>({ chatId }), { initialProps: { chatId: 'c1' } });
    act(() => result.current.context.open('s1', 'player'));
    expect(result.current.fullscreen).toBe(true);
    expect(result.current.stage?.item).toBe('player');
    act(() => result.current.close());
    expect(result.current.fullscreen).toBe(false);
    act(() => result.current.context.open('s1', 'player'));
    rerender({ chatId: 'c2' });
    expect(result.current.stage).toBeUndefined();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(result.current.fullscreen).toBe(false);
  });
});
