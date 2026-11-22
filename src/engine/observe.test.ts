import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { stepCountIs, streamText, tool, wrapLanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { expectRun, recordFromSteps, recordFromTape, runEvals } from './evals.js';
import { emptyTape, recordModel } from './tape.js';
import { toOtel, traceModel, traceTools, type Span } from './trace.js';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 4, cacheWrite: 0 },
  outputTokens: { total: 3, text: 3, reasoning: 0 },
};
function scripted(...steps: LanguageModelV4StreamPart[][]) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const parts = steps[index++] ?? [];
      const calls = parts.some((p) => p.type === 'tool-call');
      return {
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            [
              { type: 'stream-start', warnings: [] } as LanguageModelV4StreamPart,
              ...parts,
              { type: 'finish', finishReason: { unified: calls ? 'tool-calls' : 'stop', raw: undefined }, usage } as LanguageModelV4StreamPart,
            ].forEach((p) => controller.enqueue(p));
            controller.close();
          },
        }),
      };
    },
  });
}
const text = (value: string): LanguageModelV4StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];
const call = (id: string, toolName: string, input: unknown): LanguageModelV4StreamPart => ({
  type: 'tool-call',
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
});
const tools = {
  search: tool({ inputSchema: z.object({ q: z.string() }), execute: async ({ q }) => ({ hits: [q] }) }),
  broken: tool({ inputSchema: z.object({}), execute: async (): Promise<{ ok: boolean }> => { throw new Error('down'); } }),
};

describe('tracing', () => {
  it('times model calls (with first token and tokens) and tool calls, and maps to OpenTelemetry', async () => {
    const spans: Span[] = [];
    const result = streamText({
      model: wrapLanguageModel({ model: scripted([call('c1', 'search', { q: 'joins' }), call('c2', 'broken', {})], text('Done.')), middleware: traceModel((s) => spans.push(s)) }),
      prompt: 'Go',
      tools: traceTools(tools, (s) => spans.push(s)),
      stopWhen: stepCountIs(3),
    });
    await result.text;
    const models = spans.filter((s) => s.kind === 'model');
    expect(models).toHaveLength(2);
    expect(models[0].attributes).toMatchObject({ 'tokens.input': 10, 'tokens.cached': 4, 'tokens.output': 3, 'tool.calls': 2, 'finish.reason': 'tool-calls' });
    expect(models[1].attributes['ttft.ms']).toBeTypeOf('number');
    const toolSpans = spans.filter((s) => s.kind === 'tool');
    expect(toolSpans.map((s) => [s.name, s.error])).toEqual(expect.arrayContaining([['search', undefined], ['broken', 'down']]));

    const otelSpan = { setStatus: vi.fn(), end: vi.fn() };
    const tracer = { startSpan: vi.fn(() => otelSpan) };
    toOtel(tracer)(toolSpans.find((s) => s.error)!);
    expect(tracer.startSpan).toHaveBeenCalledWith('tool broken', expect.objectContaining({ attributes: expect.objectContaining({ 'nitrolus.kind': 'tool' }) }));
    expect(otelSpan.setStatus).toHaveBeenCalledWith({ code: 2, message: 'down' });
  });
});

describe('evals', () => {
  it('checks behaviour budgets on live runs and on tapes', async () => {
    const run = async (prompt: string) => {
      const result = streamText({
        model: scripted([call('c1', 'search', { q: prompt })], text(`Found ${prompt}.`)),
        prompt,
        tools: { search: tools.search },
        stopWhen: stepCountIs(4),
      });
      return recordFromSteps(await result.steps);
    };
    const report = await runEvals(
      [
        { name: 'searches first', input: 'joins', checks: [expectRun.calls('search', (i) => i.q === 'joins'), expectRun.says('Found joins'), expectRun.atMostSteps(2)] },
        { name: 'too strict', input: 'views', checks: [expectRun.neverCalls('search'), expectRun.atMostTokens(5)] },
      ],
      run,
    );
    expect(report.passed).toBe(1);
    expect(report.cases[1].failures).toEqual(['expected no call to search', 'used 26 tokens; the budget is 5']);

    const tape = emptyTape();
    await streamText({ model: wrapLanguageModel({ model: scripted(text('Hi there.')), middleware: recordModel(tape) }), prompt: 'Hi' }).text;
    const fromTape = recordFromTape(tape);
    expect(fromTape).toEqual({ text: 'Hi there.', toolCalls: [], steps: 1, tokens: 13 });
    expect(expectRun.callsInOrder('a', 'b')({ ...fromTape, toolCalls: [{ tool: 'b', input: {} }, { tool: 'a', input: {} }] })).toMatch('order');
  });
});
