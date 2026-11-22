import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { stepCountIs, streamText, wrapLanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { defineTool } from '../core/tool.js';
import { failFast, type Violation } from './fail-fast.js';
import { route } from './route.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const finish = (calls: boolean): LanguageModelV4StreamPart => ({
  type: 'finish',
  finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined },
  usage,
});
const streamingCall = (id: string, toolName: string, chunks: string[]): LanguageModelV4StreamPart[] => [
  { type: 'tool-input-start', id, toolName },
  ...chunks.map((delta): LanguageModelV4StreamPart => ({ type: 'tool-input-delta', id, delta })),
  { type: 'tool-input-end', id },
  { type: 'tool-call', toolCallId: id, toolName, input: chunks.join('') },
];
const text = (value: string, id = 't'): LanguageModelV4StreamPart[] => [
  { type: 'text-start', id },
  { type: 'text-delta', id, delta: value },
  { type: 'text-end', id },
];
function scripted(...steps: LanguageModelV4StreamPart[][]) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const parts = steps[index++] ?? [];
      return {
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          async start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            for (const part of parts) {
              controller.enqueue(part);
              await new Promise((resolve) => setTimeout(resolve, 2));
            }
            controller.enqueue(finish(parts.some((p) => p.type === 'tool-call')));
            controller.close();
          },
        }),
      };
    },
  });
}

describe('speculative prefetch', () => {
  const results: { hit: boolean }[] = [];
  const search = vi.fn(async (query: string) => [`${query}-1`, `${query}-2`]);
  const recommend = defineTool({
    name: 'recommend',
    description: 'Recommends lessons',
    input: z.object({ query: z.string(), level: z.string().optional() }),
    annotations: { readOnly: true, idempotent: true },
    prefetch: {
      when: ['/query'],
      run: async (partial) => search(partial.query!),
      onResult: (r) => results.push(r),
    },
    execute: async ({ level }, { prefetched }) => ({ hits: (await prefetched) as string[], level }),
  });

  it('starts the work once the paths are complete and reuses it when the final input matches', async () => {
    const result = streamText({
      model: scripted(streamingCall('c1', 'recommend', ['{"query":"joins"', ',"level":"', 'basic"}'])),
      prompt: 'Recommend',
      tools: { recommend: recommend.bind({}) },
    });
    const calls = await result.toolResults;
    expect(calls[0].output).toEqual({ hits: ['joins-1', 'joins-2'], level: 'basic' });
    expect(search).toHaveBeenCalledOnce();
    expect(results).toEqual([expect.objectContaining({ hit: true })]);
  });

  it('runs again when the input arrives in one piece', async () => {
    search.mockClear();
    results.length = 0;
    const result = streamText({
      model: scripted([{ type: 'tool-call', toolCallId: 'c2', toolName: 'recommend', input: '{"query":"views"}' }]),
      prompt: 'Recommend',
      tools: { recommend: recommend.bind({}) },
    });
    expect((await result.toolResults)[0].output).toEqual({ hits: ['views-1', 'views-2'] });
    expect(results).toEqual([expect.objectContaining({ hit: false })]);
  });

  it('is only allowed on read-only, idempotent tools', () => {
    expect(() =>
      defineTool({
        name: 'unsafe',
        description: 'x',
        input: z.object({ q: z.string() }),
        prefetch: { when: ['/q'], run: async () => 1 },
        execute: async () => ({}),
      }),
    ).toThrow('readOnly and idempotent');
  });
});

describe('failFast on nested values', () => {
  it('stops at a bad value deep in a list, and runs guards on nested pointers', async () => {
    const curate = defineTool({
      name: 'curate',
      description: 'Curates a roadmap',
      input: z.object({
        title: z.string(),
        steps: z.array(z.object({ lessonId: z.string(), minutes: z.number().max(120) })),
      }),
      execute: async () => ({}),
    });
    const violations: Violation[] = [];
    const result = streamText({
      model: wrapLanguageModel({
        model: scripted(
          streamingCall('c1', 'curate', ['{"title":"SQL","steps":[{"lessonId":"l1","minutes":30},', '{"lessonId":"l2","minutes":500},', '{"lessonId":"l3"', ',"minutes":10}]}']),
          streamingCall('c2', 'curate', ['{"title":"SQL","steps":[{"lessonId":"bad","minutes":30}]}']),
          streamingCall('c3', 'curate', ['{"title":"SQL","steps":[{"lessonId":"l1","minutes":30}]}']),
        ),
        middleware: failFast({
          tools: [curate],
          guards: { curate: { '/steps/*/lessonId': (id) => String(id).startsWith('l') || `Unknown lesson ${id}` } },
          onViolation: (v) => violations.push(v),
        }),
      }),
      prompt: 'Curate',
      tools: { curate: curate.bind({}) },
    });
    expect((await result.toolCalls).map((c) => c.toolCallId)).toEqual(['c3']);
    expect(violations.map((v) => [v.path, v.message])).toEqual([
      ['/steps/1/minutes', expect.stringContaining('120')],
      ['/steps/*/lessonId', 'Unknown lesson bad'],
    ]);
  });
});

describe('route failover during a tool call', () => {
  it('drops a half-written tool call and lets the next model write it again', async () => {
    const flaky = new MockLanguageModelV4({
      modelId: 'flaky',
      doStream: async () => ({
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            [...text('Looking it up. '), { type: 'tool-input-start', id: 'x1', toolName: 'lookup' }, { type: 'tool-input-delta', id: 'x1', delta: '{"q":"jo' }].forEach(
              (p) => controller.enqueue(p as LanguageModelV4StreamPart),
            );
            controller.enqueue({ type: 'error', error: new Error('reset') });
            controller.close();
          },
        }),
      }),
    });
    const steady = scripted(streamingCall('y1', 'lookup', ['{"q":"joins"}']), text('Found it.', 'u'));
    const lookup = defineTool({ name: 'lookup', description: 'x', input: z.object({ q: z.string() }), execute: async ({ q }) => ({ q }) });
    const result = streamText({
      model: route({ primary: flaky, backups: [steady] }),
      prompt: 'Look up joins',
      tools: { lookup: lookup.bind({}) },
      stopWhen: stepCountIs(3),
    });
    const parts: { type: string; id?: string }[] = [];
    for await (const part of result.fullStream) parts.push(part as never);
    expect(parts.some((p) => p.type === 'tool-input-start' && p.id === 'x1')).toBe(false);
    expect((await result.steps)[0].toolCalls.map((c) => c.toolCallId)).toEqual(['y1']);
    expect(await result.text).toContain('Found it.');
  });
});
