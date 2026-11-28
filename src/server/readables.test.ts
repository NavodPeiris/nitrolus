import { describe, expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { promptBlock, renderReadables, withChatContext } from './readables.js';

const pageContextBlock = (sections: Array<string | undefined>) => promptBlock('page_context', sections);
const pageStateBlock = (sections: Array<string | undefined>) =>
  promptBlock('page_state', sections, 'What the learner has open as they send this message.');

describe('renderReadables', () => {
  it('renders each readable as a section, skipping empty ones', () => {
    expect(
      renderReadables([
        { description: 'Code in the editor', value: 'SELECT 1' },
        { description: 'Error', value: '' },
        { description: 'Nothing', value: null },
        { description: 'Run', value: { rows: 2 } },
      ]),
    ).toBe('### Code in the editor\nSELECT 1\n\n### Run\n{"rows":2}');
    expect(renderReadables([])).toBeUndefined();
    expect(renderReadables(undefined)).toBeUndefined();
  });

  it('cuts off a value that is too long', () => {
    const text = renderReadables([{ description: 'Big', value: 'x'.repeat(20_000) }]);
    expect(text).toContain('… (cut off)');
    expect(text!.length).toBeLessThan(17_000);
  });
});

describe('withChatContext', () => {
  const history: ModelMessage[] = [
    { role: 'user', content: 'first' },
    { role: 'assistant', content: 'reply' },
    { role: 'user', content: [{ type: 'text', text: 'second' }] },
  ];

  it('puts the page context first and the page state in the latest user message only', () => {
    const out = withChatContext(history, '<page_context>p</page_context>', '<page_state>s</page_state>');
    expect(out[0]).toEqual({ role: 'user', content: '<page_context>p</page_context>' });
    expect(out[1]).toEqual(history[0]);
    expect(out[2]).toEqual(history[1]);
    expect(out[3]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '<page_state>s</page_state>' },
        { type: 'text', text: 'second' },
      ],
    });
    expect(history[2].content).toEqual([{ type: 'text', text: 'second' }]);
  });

  it('adds the page state to the turn being continued after a tool answer', () => {
    const continued: ModelMessage[] = [
      { role: 'user', content: 'ask me' },
      { role: 'assistant', content: 'picking' },
      { role: 'tool', content: [] },
    ];
    const out = withChatContext(continued, undefined, 'state');
    expect(out[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'state' },
        { type: 'text', text: 'ask me' },
      ],
    });
  });

  it('leaves the messages alone when there is nothing to add', () => {
    expect(withChatContext(history)).toEqual(history);
    expect(pageContextBlock([undefined, false] as never)).toBeUndefined();
    expect(pageStateBlock([])).toBeUndefined();
  });
});
