import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { askTools, builtinUi, statsSchema } from '../builtins/index.js';
import { createManifest } from '../core/manifest.js';
import { defineTool } from '../core/tool.js';
import { createToolResolver } from './resolver.js';

const manifest = createManifest([
  defineTool({
    name: 'search',
    description: 'Searches',
    input: z.object({ q: z.string() }),
    execute: async () => ({}),
    ui: { kind: 'activity', labels: { pending: 'Searching {{input.q}}', done: 'Searched {{input.q}}', failed: 'Search failed' } },
  }),
  defineTool({ name: 'score', description: 'Scores', input: z.object({}), output: statsSchema, execute: async () => ({ stats: [{ key: 'a', label: 'A', value: 1 }] }), ui: builtinUi('stats') }),
  defineTool({ name: 'secret', description: 'Hidden', input: z.object({}), execute: async () => ({}), ui: { kind: 'hidden' } }),
  askTools.textPrompt({ name: 'ask', description: 'Asks' }),
]);

describe('createToolResolver (no framework)', () => {
  const resolver = createToolResolver(manifest, { hasCustom: (name) => name === 'ask' });

  it('says how each part shows', () => {
    expect(resolver.resolve({ type: 'text' })).toBeUndefined();
    expect(resolver.resolve({ type: 'tool-search', toolCallId: '1', state: 'input-available', input: { q: 'joins' } })).toMatchObject({
      kind: 'activity',
      label: 'Searching joins',
    });
    expect(resolver.resolve({ type: 'tool-score', toolCallId: '2', state: 'output-available', output: { stats: [] } })).toMatchObject({
      kind: 'builtin',
      component: 'stats',
      props: { stats: [] },
    });
    expect(resolver.resolve({ type: 'tool-secret', state: 'output-available' })?.kind).toBe('hidden');
    expect(resolver.resolve({ type: 'tool-unknown', state: 'output-available' })?.kind).toBe('fallback');
  });

  it('wires answers for questions the app renders itself', () => {
    const onAnswer = vi.fn();
    const view = resolver.resolve({ type: 'tool-ask', toolCallId: 'q1', state: 'input-available', input: { question: 'Name?' } }, onAnswer);
    expect(view?.kind).toBe('custom');
    view!.call.answer!({ text: 'Ada' });
    expect(onAnswer).toHaveBeenCalledWith('q1', { text: 'Ada' });
    expect(resolver.isGrouped({ type: 'tool-search' })).toBe(true);
  });
});
