import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { createToolResolver } from '../client/resolver.js';
import { createManifest } from '../core/manifest.js';
import type { ToolContract } from '../core/tool.js';
import { createToolEffects } from './index.js';

/** Contracts only: a server with its own tool runtime still has a manifest. */
const contracts: ToolContract[] = [
  {
    name: 'flashcards',
    description: 'Manages decks',
    input: z.object({ action: z.enum(['list', 'create']) }),
    effects: {
      invalidates: [
        { tag: 'decks', when: { 'output.success': true }, unless: { 'output.action': 'list' } },
        'workspace:{{output.workspaceId}}',
      ],
    },
    command: { slash: 'cards' },
  },
  { name: 'bookmark', description: 'Bookmarks a page', input: z.object({ remove: z.boolean().optional() }), ui: { kind: 'activity', labels: { pending: 'Saving', done: 'Saved', failed: 'Not saved' } } },
];

const call = (id: string, output: unknown) => ({
  parts: [{ type: 'tool-flashcards', toolCallId: id, state: 'output-available', output }],
});

describe('tools described as contracts', () => {
  it('make a manifest, running on the server unless they say otherwise', () => {
    const manifest = createManifest(contracts);
    expect(manifest.tools.map((tool) => [tool.name, tool.execution])).toEqual([
      ['flashcards', 'server'],
      ['bookmark', 'server'],
    ]);
    expect(manifest.tools[0]!.command).toEqual({ slash: 'cards' });
  });

  it('refresh only what a call changed: conditions and missing values skip a tag', () => {
    const invalidateQueries = vi.fn();
    const effects = createToolEffects({ invalidateQueries } as never, createManifest(contracts), {
      decks: () => ['decks'],
      workspace: (id) => ['workspace', id],
    });
    expect(effects.apply([call('a', { success: true, action: 'create', workspaceId: 'w1' })])).toEqual([['decks'], ['workspace', 'w1']]);
    expect(effects.apply([call('b', { success: true, action: 'list', workspaceId: 'w1' })])).toEqual([['workspace', 'w1']]);
    expect(effects.apply([call('c', { success: false, action: 'create' })])).toEqual([]);
    // Once per call.
    expect(effects.apply([call('a', { success: true, action: 'create', workspaceId: 'w1' })])).toEqual([]);
  });

  it('word activity lines on the client where a template can’t', () => {
    const resolver = createToolResolver(createManifest(contracts), {
      labels: {
        bookmark: ({ status, input }) =>
          (input as { remove?: boolean })?.remove ? (status === 'done' ? 'Removed the bookmark' : 'Removing the bookmark') : undefined,
      },
    });
    const view = (input: unknown) => resolver.callOf({ type: 'tool-bookmark', toolCallId: 'x', state: 'output-available', input })?.label;
    expect(view({ remove: true })).toBe('Removed the bookmark');
    // Undefined falls back to the manifest's template.
    expect(view({})).toBe('Saved');
  });

  it('take a plain { tool: tags } map instead of a manifest', () => {
    const invalidateQueries = vi.fn();
    const effects = createToolEffects({ invalidateQueries } as never, { bookmark: ['bookmarks'] }, { bookmarks: () => ['bookmarks'] });
    expect(effects.apply([{ parts: [{ type: 'tool-bookmark', toolCallId: 'a', state: 'output-available' }] }])).toEqual([['bookmarks']]);
  });
});
