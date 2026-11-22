import type { UIMessageChunk } from 'ai';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { sealed } from '../core/sealed.js';
import { defineTool } from '../core/tool.js';
import { agUiResponse, toAgUiEvents, type AgUiEvent } from './ag-ui.js';
import { realtimeTools } from './realtime.js';

const chunks: UIMessageChunk[] = [
  { type: 'start', messageId: 'msg1' },
  { type: 'start-step' },
  { type: 'text-start', id: 'a' },
  { type: 'text-delta', id: 'a', delta: 'Looking.' },
  { type: 'text-end', id: 'a' },
  { type: 'tool-input-start', toolCallId: 'c1', toolName: 'search' },
  { type: 'tool-input-delta', toolCallId: 'c1', inputTextDelta: '{"q":"joins"}' },
  { type: 'tool-input-available', toolCallId: 'c1', toolName: 'search', input: { q: 'joins' } },
  { type: 'tool-output-available', toolCallId: 'c1', output: { hits: 2 } },
  { type: 'finish-step' },
  { type: 'data-progress', data: { pct: 50 } } as UIMessageChunk,
  { type: 'finish' },
];
const streamOf = <T,>(items: T[]) =>
  new ReadableStream<T>({
    start(controller) {
      items.forEach((item) => controller.enqueue(item));
      controller.close();
    },
  });

describe('AG-UI', () => {
  it('maps a UI message stream to AG-UI events', async () => {
    const events: AgUiEvent[] = [];
    const reader = toAgUiEvents(streamOf(chunks), { threadId: 't1', runId: 'r1' }).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      events.push(value);
    }
    expect(events.map((e) => e.type)).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'TOOL_CALL_START',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'TOOL_CALL_RESULT',
      'STEP_FINISHED',
      'CUSTOM',
      'RUN_FINISHED',
    ]);
    expect(events[5]).toMatchObject({ toolCallId: 'c1', toolCallName: 'search', parentMessageId: 'msg1' });
    expect(events[8]).toMatchObject({ toolCallId: 'c1', content: '{"hits":2}', role: 'tool' });
    expect(events[10]).toMatchObject({ name: 'progress', value: { pct: 50 } });
  });

  it('reports errors as RUN_ERROR and streams as server-sent events', async () => {
    const response = agUiResponse(
      toAgUiEvents(streamOf<UIMessageChunk>([{ type: 'start' }, { type: 'error', errorText: 'boom' }]), { threadId: 't', runId: 'r' }),
    );
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const body = await response.text();
    expect(body).toContain('data: {"type":"RUN_ERROR","message":"boom"');
    expect(body).not.toContain('RUN_FINISHED');
  });
});

describe('realtimeTools', () => {
  const lookup = defineTool({
    name: 'lookup-answer',
    description: 'Looks up an answer',
    input: z.object({ id: z.string() }),
    output: z.object({ hint: z.string(), answer: sealed(z.string()) }),
    execute: async ({ id }: { id: string }, { prefix }: { prefix: string }) => ({ hint: `${prefix}${id}`, answer: 'secret' }),
  });
  const ask = defineTool({ name: 'ask', description: 'Asks', input: z.object({ question: z.string() }) });

  it('offers server tools only, checks input, and keeps sealed fields out of what is spoken', async () => {
    const voice = await realtimeTools([lookup, ask], { prefix: 'hint-' });
    expect(voice.definitions.map((d) => d.name)).toEqual(['lookup-answer']);
    const said = await voice.execute('lookup-answer', '{"id":"7"}', 'c1');
    expect(said).toContain('hint-7');
    expect(said).not.toContain('secret');
    expect(await voice.execute('lookup-answer', { id: 7 }, 'c2')).toContain("isn't valid");
    expect(await voice.execute('ask', {}, 'c3')).toContain('no tool named ask');
  });
});
