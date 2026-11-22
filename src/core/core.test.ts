import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { ContextError, defineContext, pageContexts, parsePageContext } from './context.js';
import { createManifest } from './manifest.js';
import { labelFor, toolStatus } from './status.js';
import { fillTemplate, isTemplateComplete } from './template.js';
import { defineTool } from './tool.js';

const LESSON = '2b1f6a0e-1c3d-4e5f-8a9b-0c1d2e3f4a5b';

describe('fillTemplate', () => {
  it('fills paths, lists arrays and drops missing values', () => {
    const data = { input: { query: 'joins', tags: ['sql', 'cte'] } };
    expect(fillTemplate('Searching {{input.query}}', data)).toBe('Searching joins');
    expect(fillTemplate('Tags: {{ input.tags }}', data)).toBe('Tags: sql, cte');
    expect(fillTemplate('By {{input.author}} today', data)).toBe('By today');
  });

  it('says whether every placeholder has a value', () => {
    expect(isTemplateComplete('list:{{output.id}}', { output: { id: 7 } })).toBe(true);
    expect(isTemplateComplete('list:{{output.id}}', { output: {} })).toBe(false);
  });
});

describe('toolStatus', () => {
  it('maps SDK states onto one lifecycle', () => {
    expect(toolStatus('input-streaming')).toBe('streaming-input');
    expect(toolStatus('input-available')).toBe('running');
    expect(toolStatus('input-available', 'human')).toBe('awaiting-answer');
    expect(toolStatus('output-available')).toBe('done');
    expect(toolStatus('output-error')).toBe('failed');
    expect(toolStatus('output-denied')).toBe('denied');
    expect(labelFor('awaiting-answer')).toBe('pending');
    expect(labelFor('denied')).toBe('failed');
  });
});

describe('createManifest', () => {
  const save = defineTool({
    name: 'save-note',
    description: 'Saves a note (prompt text)',
    input: z.object({ title: z.string().describe('The title'), body: z.string().optional() }),
    output: z.object({ noteId: z.string() }),
    execute: async () => ({ noteId: 'n1' }),
    ui: { kind: 'activity', labels: { pending: 'Saving', done: 'Saved', failed: 'Not saved' } },
    effects: { invalidates: ['notes'] },
    command: { slash: '/note' },
  });

  it('carries schemas, ui, effects and commands, and leaves descriptions out', () => {
    const [tool] = createManifest([save]).tools;
    expect(tool).toMatchObject({
      name: 'save-note',
      execution: 'server',
      input: {
        type: 'object',
        properties: { title: { type: 'string', description: 'The title' } },
        required: ['title'],
      },
      output: { type: 'object', required: ['noteId'] },
      effects: { invalidates: ['notes'] },
      command: { slash: '/note' },
    });
    expect(tool).not.toHaveProperty('description');
    expect(tool.input).not.toHaveProperty('$schema');
    expect(createManifest([save], { includeDescriptions: true }).tools[0].description).toBe(
      'Saves a note (prompt text)',
    );
  });

  it('refuses two tools with one name', () => {
    expect(() => createManifest([save, save])).toThrow(/Two tools/);
  });
});

describe('pageContexts', () => {
  const contexts = pageContexts({ resourceKinds: ['lesson'] });

  it('accepts bare kinds and known resource kinds with a UUID', () => {
    expect(contexts.validate('resume')).toEqual({ kind: 'resume', resourceId: null });
    expect(contexts.validate(`lesson:${LESSON}`)).toEqual({ kind: 'lesson', resourceId: LESSON });
    expect(parsePageContext(`lesson:${LESSON}`)).toEqual({ kind: 'lesson', resourceId: LESSON });
  });

  it('refuses unknown kinds, bad ids, extra segments and non-strings', () => {
    for (const key of [`course:${LESSON}`, 'lesson:42', `lesson:${LESSON}:x`, '', 7])
      expect(() => contexts.validate(key)).toThrow(ContextError);
  });
});

describe('defineContext', () => {
  const page = defineContext({
    schema: z.object({ questionId: z.string(), userId: z.string().optional() }),
    reserved: ['userId'],
    resolve: async (sent, request: { userId: string }) => ({ ...sent, userId: request.userId }),
  });

  it('drops reserved keys the client sent and resolves on the server', async () => {
    await expect(
      page.resolve({ questionId: 'q1', userId: 'someone-else' }, { userId: 'u1' }),
    ).resolves.toEqual({ questionId: 'q1', userId: 'u1' });
  });

  it('refuses context that fails the schema', async () => {
    await expect(page.resolve({ questionId: 7 }, { userId: 'u1' })).rejects.toThrow(ContextError);
  });
});
