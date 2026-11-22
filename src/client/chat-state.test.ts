import { describe, expect, it } from 'vitest';
import { retryDecision } from './chat-state.js';

describe('retryDecision', () => {
  const view = { chatId: 'chat-1', lastMessageId: 'user-1', busy: false };

  it('retries in the chat and spot it failed in', () => {
    expect(retryDecision(view, 'chat-1', 'user-1')).toBe('ok');
  });

  it('refuses once the learner opened another chat', () => {
    expect(
      retryDecision({ ...view, chatId: 'chat-2' }, 'chat-1', 'user-1'),
    ).toBe('stale');
  });

  it('refuses once another message went out', () => {
    expect(
      retryDecision({ ...view, lastMessageId: 'user-2' }, 'chat-1', 'user-1'),
    ).toBe('stale');
  });

  it('waits while a reply streams or a question is pending', () => {
    expect(retryDecision({ ...view, busy: true }, 'chat-1', 'user-1')).toBe(
      'busy',
    );
  });

  it('refuses before the chat state is known', () => {
    expect(retryDecision(undefined, 'chat-1', 'user-1')).toBe('stale');
  });
});
