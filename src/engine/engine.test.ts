import type { LanguageModelV4, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { stepCountIs, streamText, tool, wrapLanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { defineTool } from '../core/tool.js';
import { cacheLayout, cacheStats, lintPromptCache } from './cache.js';
import { failFast, type Violation } from './fail-fast.js';
import { route, type RouteEvent } from './route.js';
import { diffTapes, emptyTape, recordModel, recordTools, replayModel, replayTools } from './tape.js';

const usage = {
  inputTokens: { total: 10, noCache: 4, cacheRead: 6, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const finish = (calls = false): LanguageModelV4StreamPart => ({
  type: 'finish',
  finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined },
  usage,
});
const text = (value: string, id = 't'): LanguageModelV4StreamPart[] => [
  { type: 'text-start', id },
  { type: 'text-delta', id, delta: value },
  { type: 'text-end', id },
];
const call = (id: string, toolName: string, input: unknown): LanguageModelV4StreamPart => ({
  type: 'tool-call',
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
});
/** A stream of `parts`, with an optional pause before the first one. */
const stream = (parts: LanguageModelV4StreamPart[], delayMs = 0) =>
  new ReadableStream<LanguageModelV4StreamPart>({
    async start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
function scripted(...steps: LanguageModelV4StreamPart[][]) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => ({ stream: stream([...(steps[index++] ?? []), finish(false)]) }),
  });
}
function scriptedWithCalls(...steps: LanguageModelV4StreamPart[][]) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const parts = steps[index++] ?? [];
      return { stream: stream([...parts, finish(parts.some((p) => p.type === 'tool-call'))]) };
    },
  });
}

describe('record, replay and fork', () => {
  const lookup = vi.fn(async ({ id }: { id: string }) => ({ title: `Lesson ${id}` }));
  const tools = { lookup: tool({ description: 'Finds a lesson', inputSchema: z.object({ id: z.string() }), execute: lookup }) };

  it('replays a run with no network and no tool running, then forks it at a step', async () => {
    const tape = emptyTape();
    const live = scriptedWithCalls([call('c1', 'lookup', { id: '7' })], text('Lesson 7 is about joins.'));
    const first = streamText({
      model: wrapLanguageModel({ model: live, middleware: recordModel(tape) }),
      prompt: 'Tell me about lesson 7',
      tools: recordTools(tools, tape),
      stopWhen: stepCountIs(5),
    });
    const firstText = await first.text;
    expect(tape.steps).toHaveLength(2);
    expect(tape.tools.c1).toEqual({ tool: 'lookup', input: { id: '7' }, output: { title: 'Lesson 7' } });
    const saved = JSON.parse(JSON.stringify(tape));

    lookup.mockClear();
    const replay = await streamText({
      model: replayModel(saved),
      prompt: 'Tell me about lesson 7',
      tools: replayTools(tools, saved),
      stopWhen: stepCountIs(5),
    });
    expect(await replay.text).toBe(firstText);
    expect(lookup).not.toHaveBeenCalled();

    const forkTape = emptyTape();
    const fork = streamText({
      model: wrapLanguageModel({
        model: replayModel(saved, { atStep: 1, live: scripted(text('Joins, explained briefly.')) }),
        middleware: recordModel(forkTape),
      }),
      prompt: 'Tell me about lesson 7',
      tools: replayTools(tools, saved),
      stopWhen: stepCountIs(5),
    });
    expect(await fork.text).toBe('Joins, explained briefly.');
    const diff = diffTapes(saved, forkTape);
    expect(diff.same).toBe(false);
    expect(diff.steps).toEqual([
      { step: 1, before: { text: 'Lesson 7 is about joins.', toolCalls: [] }, after: { text: 'Joins, explained briefly.', toolCalls: [] } },
    ]);
    expect(diffTapes(saved, saved).same).toBe(true);
  });

  it('fails a replayed tool call the tape never saw', async () => {
    await expect(replayTools(tools, emptyTape()).lookup.execute!({ id: '1' }, { toolCallId: 'x', messages: [] } as never)).rejects.toThrow('no result');
  });
});

describe('failFast', () => {
  const complete = defineTool({
    name: 'complete',
    description: 'Marks a lesson done',
    input: z.object({ level: z.enum(['basic', 'advanced']), lessonId: z.string(), note: z.string() }),
    execute: async () => ({ ok: true }),
  });
  const streamingCall = (id: string, chunks: string[]): LanguageModelV4StreamPart[] => [
    { type: 'tool-input-start', id, toolName: 'complete' },
    ...chunks.map((delta): LanguageModelV4StreamPart => ({ type: 'tool-input-delta', id, delta })),
    { type: 'tool-input-end', id },
    { type: 'tool-call', toolCallId: id, toolName: 'complete', input: chunks.join('') },
  ];

  it('stops a call at its first bad field, drops it and re-runs the step with the problem', async () => {
    const cancelled = vi.fn();
    let calls = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        calls++;
        if (calls === 1)
          return {
            stream: new ReadableStream<LanguageModelV4StreamPart>({
              start(controller) {
                controller.enqueue({ type: 'stream-start', warnings: [] });
                [...text('Marking it.'), ...streamingCall('c1', ['{"level":"exp', 'ert","lessonId":"', 'l1', '","note":"', 'x'.repeat(50)])].forEach((p) =>
                  controller.enqueue(p),
                );
              },
              cancel: cancelled,
            }),
          };
        return { stream: stream([...streamingCall('c2', ['{"level":"basic",', '"lessonId":"l1","note":"ok"}']), finish(true)]) };
      },
    });
    const violations: Violation[] = [];
    const guards = { complete: { '/lessonId': (id: unknown) => id === 'l1' || `Unknown lesson ${id}` } };
    const result = streamText({
      model: wrapLanguageModel({ model, middleware: failFast({ tools: [complete], guards, onViolation: (v) => violations.push(v) }) }),
      prompt: 'Mark lesson l1 done',
      tools: { complete: complete.bind({}) },
    });
    const parts = [];
    for await (const part of result.fullStream) parts.push(part);

    expect(cancelled).toHaveBeenCalled();
    expect(violations).toEqual([expect.objectContaining({ tool: 'complete', path: '/level', retried: true })]);
    expect(violations[0].inputChars).toBeLessThan(40); // of about 80
    const toolCalls = parts.filter((p) => p.type === 'tool-call');
    expect(toolCalls).toEqual([expect.objectContaining({ toolCallId: 'c2', input: { level: 'basic', lessonId: 'l1', note: 'ok' } })]);
    expect(parts.some((p) => p.type === 'tool-input-start' && p.id === 'c1')).toBe(false);
    const retryPrompt = JSON.stringify(model.doStreamCalls[1].prompt);
    expect(retryPrompt).toContain('Marking it.');
    expect(retryPrompt).toContain('level is invalid');
  });

  it('runs request guards on fields the schema allows', async () => {
    const violations: Violation[] = [];
    const model = scriptedWithCalls(streamingCall('c1', ['{"level":"basic","lessonId":"l9",', '"note":"x"}']), streamingCall('c2', ['{"level":"basic","lessonId":"l1","note":"x"}']));
    const result = streamText({
      model: wrapLanguageModel({
        model,
        middleware: failFast({ tools: [complete], guards: { complete: { '/lessonId': (id) => id === 'l1' || `Unknown lesson ${id}` } }, onViolation: (v) => violations.push(v) }),
      }),
      prompt: 'Go',
      tools: { complete: complete.bind({}) },
    });
    expect((await result.toolCalls).map((c) => c.toolCallId)).toEqual(['c2']);
    expect(violations).toEqual([expect.objectContaining({ path: '/lessonId', message: 'Unknown lesson l9' })]);
  });
});

describe('route', () => {
  const model = (id: string, parts: () => ReadableStream<LanguageModelV4StreamPart> | Promise<never>) =>
    new MockLanguageModelV4({ modelId: id, doStream: async () => ({ stream: await parts() }) });

  it('hedges a slow first token: the backup answers and the slow request is cancelled', async () => {
    const cancelled = vi.fn();
    const slow = new MockLanguageModelV4({
      modelId: 'slow',
      doStream: async ({ abortSignal }) => {
        abortSignal?.addEventListener('abort', cancelled);
        return { stream: stream([...text('slow'), finish()], 500) };
      },
    });
    const fast = model('fast', () => stream([...text('fast'), finish()]));
    const events: RouteEvent[] = [];
    const result = streamText({ model: route({ primary: slow, backups: [fast], hedge: { afterMs: 30 }, onEvent: (e) => events.push(e) }), prompt: 'Hi' });
    expect(await result.text).toBe('fast');
    expect(events.map((e) => e.type)).toEqual(['hedge', 'winner']);
    expect(cancelled).toHaveBeenCalled();
  });

  it('fails over before the answer starts, and continues mid-answer in the same text part', async () => {
    const down = model('down', async () => {
      throw new Error('503');
    });
    const flaky = model('flaky', () =>
      new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] });
          controller.enqueue({ type: 'text-start', id: 'a' });
          controller.enqueue({ type: 'text-delta', id: 'a', delta: 'Joins combine ' });
          controller.enqueue({ type: 'error', error: new Error('connection reset') });
          controller.close();
        },
      }),
    );
    const steady = model('steady', () => stream([...text('rows from two tables.', 'b'), finish()]));
    const events: RouteEvent[] = [];
    const result = streamText({ model: route({ primary: down, backups: [flaky, steady], onEvent: (e) => events.push(e) }), prompt: 'Explain joins' });
    const parts = [];
    for await (const part of result.fullStream) parts.push(part);
    expect(await result.text).toBe('Joins combine rows from two tables.');
    expect(parts.filter((p) => p.type === 'text-start')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'failover').map((e) => (e as { midStream: boolean }).midStream)).toEqual([false, true]);
    expect(JSON.stringify(steady.doStreamCalls[0].prompt)).toContain('Joins combine ');
  });
});

describe('prompt cache', () => {
  it('orders tools, marks the stable prefix and reports cache use', async () => {
    const stats = vi.fn();
    const model = scripted(text('ok'));
    await streamText({
      model: wrapLanguageModel({ model, middleware: [cacheLayout(), cacheStats(stats)] }),
      system: 'You help.',
      messages: [
        { role: 'user', content: 'One' },
        { role: 'assistant', content: 'Two' },
        { role: 'user', content: 'Three' },
      ],
      tools: {
        zeta: tool({ inputSchema: z.object({}) }),
        alpha: tool({ inputSchema: z.object({}) }),
      },
    }).text;
    const params = model.doStreamCalls[0];
    expect(params.tools!.map((t) => t.name)).toEqual(['alpha', 'zeta']);
    const marked = params.prompt.map((m) => !!m.providerOptions?.anthropic);
    expect(marked).toEqual([true, false, true, false]);
    expect(stats).toHaveBeenCalledWith({ inputTokens: 10, cachedTokens: 6, hitRatio: 0.6 });
  });

  it('finds what breaks caching', () => {
    const bookmark = defineTool({
      name: 'bookmark',
      description: 'Bookmarks a lesson',
      input: z.object({ list: z.string() }),
      execute: async () => ({}),
    });
    const perUser = {
      ...bookmark,
      bind: (context: { lists: string[] }) => ({ ...bookmark.bind(context), description: `Lists: ${context.lists.join(', ')}` }),
    } as typeof bookmark;
    const issues = lintPromptCache({
      tools: [perUser, { ...bookmark, name: 'stable', availableOn: ['lesson'] } as typeof bookmark],
      contexts: [{ lists: ['a'] }, { lists: ['b'] }],
      system: ['Today is 2026-11-11. You help.', 'Today is 2026-11-12. You help.'],
    });
    expect(issues.map((i) => i.rule)).toEqual(['tools-vary', 'tool-set-varies', 'system-varies', 'system-has-time']);
  });
});

// Keeps the type import used for editors that check unused imports.
export type { LanguageModelV4 };
