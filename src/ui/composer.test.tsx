// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useComposerState } from '../react/composer-state.js';
import { MessageComposer, type ComposerCommandItem } from './composer.js';

afterEach(cleanup);

const SQL = `SELECT customer_id, SUM(amount_paid) AS total_paid
FROM customer_payments
GROUP BY customer_id;`;

const COMMANDS: ComposerCommandItem[] = [
  { name: 'quiz', label: '/quiz', description: 'Quiz me', tone: 'warning' },
  { name: 'plan', label: '/plan', comingSoon: true },
];
const TOPICS = [
  { id: 'joins', title: 'Joins' },
  { id: 'window', title: 'Window functions' },
];

function Box({ onSubmit, streaming = false }: { onSubmit: () => void; streaming?: boolean }) {
  const composer = useComposerState<ComposerCommandItem>();
  return (
    <>
      <MessageComposer
        composer={composer}
        onSubmit={onSubmit}
        streaming={streaming}
        onStop={vi.fn()}
        commands={COMMANDS}
        mentionOptions={TOPICS}
        suggestions={[{ label: 'Explain joins', onClick: () => composer.prefill('Explain joins') }]}
      />
      <output data-testid="state">{JSON.stringify({ command: composer.command?.name, mentions: composer.mentions.map((m) => m.id) })}</output>
    </>
  );
}

const box = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
const paste = (text: string) => fireEvent.paste(box(), { clipboardData: { getData: () => text } });
const state = () => JSON.parse(screen.getByTestId('state').textContent!);

describe('MessageComposer', () => {
  it('turns pasted code into a card that can be edited in place and sent on its own', () => {
    const onSubmit = vi.fn();
    render(<Box onSubmit={onSubmit} />);
    paste(SQL);
    expect(screen.getByText('SQL')).toBeTruthy();
    expect(screen.getByText('3 lines')).toBeTruthy();
    expect(box().value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Edit the pasted sql' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'The pasted sql' }), { target: { value: 'SELECT 1\nFROM t' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('2 lines')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('turns code typed in the box into a card', () => {
    render(<Box onSubmit={vi.fn()} />);
    fireEvent.change(box(), { target: { value: 'x = df.groupby("a").sum()\ny = x.rename(columns={})' } });
    fireEvent.click(screen.getByRole('button', { name: 'Snippet' }));
    expect(screen.getByText('Python')).toBeTruthy();
    expect(box().value).toBe('');
  });

  it('picks a / command and an @ mention as chips, and takes them off again', () => {
    Element.prototype.scrollIntoView = vi.fn();
    render(<Box onSubmit={vi.fn()} />);
    fireEvent.change(box(), { target: { value: '/' } });
    expect(screen.getByText('Coming soon')).toBeTruthy();
    fireEvent.click(screen.getByText('/quiz'));
    expect(state().command).toBe('quiz');

    fireEvent.change(box(), { target: { value: 'about @win' } });
    fireEvent.click(screen.getByText('Window functions'));
    expect(state().mentions).toEqual(['window']);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Window functions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove /quiz' }));
    expect(state()).toEqual({ mentions: [] });
  });

  it('closes the menu on a tap outside, and opens it again on typing', () => {
    Element.prototype.scrollIntoView = vi.fn();
    render(<Box onSubmit={vi.fn()} />);
    fireEvent.change(box(), { target: { value: '/' } });
    fireEvent.pointerDown(document.body);
    expect(screen.queryByText('/quiz')).toBeNull();
    fireEvent.change(box(), { target: { value: '/q' } });
    expect(screen.getByText('/quiz')).toBeTruthy();
  });

  it('fills the box from a suggestion, sends on Enter, and offers Stop while streaming', () => {
    const onSubmit = vi.fn();
    const { rerender } = render(<Box onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Explain joins' }));
    expect(box().value).toBe('Explain joins');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledOnce();

    rerender(<Box onSubmit={onSubmit} streaming />);
    expect(screen.getByRole('button', { name: 'Stop generating' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send message' })).toBeNull();
  });
});
