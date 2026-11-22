import { describe, expect, it, vi } from 'vitest';
import { asSchema, generateText, stepCountIs } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import * as z from 'zod';
import { defineTool, humanToolNames, toolSet } from './tool.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

const bookmark = defineTool({
  name: 'bookmark',
  description: 'Bookmarks a lesson',
  input: z.object({ lessonId: z.string() }),
  output: z.object({ title: z.string() }),
  execute: async ({ lessonId }, context: { userId: string }) => ({
    title: `${lessonId} for ${context.userId}`,
  }),
  toModel: (output) => `Bookmarked ${output.title}`,
});

const askSize = defineTool({
  name: 'ask-size',
  description: 'Asks the user for a size',
  input: z.object({ question: z.string() }),
  output: z.object({ size: z.string() }),
  availableOn: ['product'],
});

describe('defineTool', () => {
  it('sends lean input schemas while preserving input validation', async () => {
    const schemaTool = defineTool({
      name: 'schema-check',
      description: 'Checks a schema',
      input: z.object({
        id: z.string().uuid(),
        count: z.number().int(),
        page: z.number().int().min(1),
        nested: z.object({ count: z.number().int() }),
      }),
    });
    const schema = asSchema(schemaTool.bind({}).inputSchema);
    const jsonSchema = JSON.stringify(await schema.jsonSchema);

    expect(jsonSchema).not.toContain('$schema');
    expect(jsonSchema).not.toContain(String(Number.MAX_SAFE_INTEGER));
    expect(jsonSchema).not.toContain('"pattern"');
    expect(jsonSchema).toContain('"format":"uuid"');
    expect(jsonSchema).toContain('"minimum":1');
    expect((await schema.validate!({
      id: 'invalid',
      count: 1.5,
      page: 1,
      nested: { count: 2 },
    })).success).toBe(false);
    expect((await schema.validate!({
      id: '0b8f1f5e-8a5e-4c3b-9d7a-2f1e3c4b5a69',
      count: 1,
      page: 1,
      nested: { count: 2 },
    })).success).toBe(true);
  });

  it('runs server tools with the request context, and shows the model the projection', async () => {
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () =>
        step++ === 0
          ? {
              content: [
                {
                  type: 'tool-call',
                  toolCallId: 'c1',
                  toolName: 'bookmark',
                  input: JSON.stringify({ lessonId: 'joins' }),
                },
              ],
              finishReason: { unified: 'tool-calls', raw: undefined },
              usage,
              warnings: [],
            }
          : {
              content: [{ type: 'text', text: 'Saved.' }],
              finishReason: { unified: 'stop', raw: undefined },
              usage,
              warnings: [],
            },
    });

    const result = await generateText({
      model,
      tools: toolSet([bookmark], { userId: 'u1' }),
      prompt: 'Save this',
      stopWhen: stepCountIs(2),
    });

    expect(result.steps[0].toolResults[0].output).toEqual({ title: 'joins for u1' });
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain(
      'Bookmarked joins for u1',
    );
    expect(result.text).toBe('Saved.');
  });

  it('treats a tool without execute as one the user answers', () => {
    expect(askSize.execution).toBe('human');
    expect(humanToolNames([bookmark, askSize])).toEqual(['ask-size']);
    expect(askSize.bind({})).not.toHaveProperty('execute');
  });

  it('refuses contradictory definitions', () => {
    expect(() =>
      defineTool({
        name: 'x',
        description: '',
        input: z.object({}),
        execution: 'server',
      }),
    ).toThrow(/no execute/);
    expect(() =>
      defineTool({
        name: 'y',
        description: '',
        input: z.object({}),
        execution: 'human',
        execute: vi.fn(),
      }),
    ).toThrow(/must not have execute/);
  });
});

describe('toolSet', () => {
  it('offers a tool only on the pages it lists', () => {
    expect(Object.keys(toolSet([bookmark, askSize], { userId: 'u1' }, 'lesson'))).toEqual([
      'bookmark',
    ]);
    expect(Object.keys(toolSet([bookmark, askSize], { userId: 'u1' }, 'product'))).toEqual([
      'bookmark',
      'ask-size',
    ]);
  });
});
