import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { axisTicks, traceStages } from '../ui/trace-timeline.js';
import { REPLAY_PAUSE_MS, messageText, replaySchedule, replayTurn, type RecordedTurn } from './replay.js';

const user = (id: string, text: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] });
const tokens = { input: 10, cached: 5, output: 5 };

/** A turn that looks a product up, then answers: 1380 ms in all. */
const turn: RecordedTurn = {
  id: 'r1',
  at: '2026-01-01T00:00:00.000Z',
  labels: [],
  history: [user('u0', 'Hi')],
  message: user('u1', 'Compare the shoes'),
  reply: [
    {
      id: 'a1',
      role: 'assistant',
      parts: [
        { type: 'step-start' },
        { type: 'tool-product-search', toolCallId: 'c1', state: 'output-available', input: { q: 'shoes' }, output: { hits: 2 } },
        { type: 'step-start' },
        { type: 'text', text: '0123456789', state: 'done' },
      ] as UIMessage['parts'],
    },
  ],
  trace: {
    startedAt: '2026-01-01T00:00:00.000Z',
    durationMs: 1380,
    spans: [
      { kind: 'model', name: 'm', startMs: 0, endMs: 400, ttftMs: 100, tokens },
      { kind: 'tool', name: 'product-search', startMs: 300, endMs: 560, toolCallId: 'c1' },
      { kind: 'model', name: 'm', startMs: 560, endMs: 1360, ttftMs: 300, tokens },
    ],
    tokens: { ...tokens, total: 30 },
    cacheRatio: 0.5,
  },
};

describe('replayTurn', () => {
  const at = replayTurn(turn);
  const toolState = (ms: number) => (at(ms).messages.at(-1)!.parts.find((part) => part.type === 'tool-product-search') as { state: string }).state;

  it('shows each moment at the time it happened', () => {
    expect(at(50)).toMatchObject({ status: 'submitted', messages: [{ id: 'u0' }, { id: 'u1' }] });
    expect(toolState(200)).toBe('input-streaming');
    expect(toolState(450)).toBe('input-available');
    expect(toolState(600)).toBe('output-available');
    expect(messageText(at(700).messages.at(-1))).toBe(''); // waiting for the answer's first token
    expect(messageText(at(1110).messages.at(-1))).toBe('01234'); // halfway through writing it
    expect(at(1370).status).toBe('streaming');
    expect(at(1380)).toEqual({ status: 'ready', messages: [...turn.history, turn.message, ...turn.reply] });
  });

  it('hides a result until its tool has finished', () => {
    const part = at(450).messages.at(-1)!.parts.find((p) => p.type === 'tool-product-search');
    expect(part).not.toHaveProperty('output');
  });

  it('continues a reply from its answer', () => {
    const answered = { type: 'tool-ask', toolCallId: 'q1', state: 'output-available', input: {}, output: { value: 'a' } };
    const continued = replayTurn({
      ...turn,
      message: { id: 'a1', role: 'assistant', parts: [answered] as UIMessage['parts'] },
      reply: [{ id: 'a1', role: 'assistant', parts: [answered, { type: 'step-start' }, { type: 'text', text: 'Thanks' }] as UIMessage['parts'] }],
      trace: { ...turn.trace, durationMs: 200, spans: [{ kind: 'model', name: 'm', startMs: 0, endMs: 200, ttftMs: 100 }] },
    });
    expect(continued(10).messages.map((message) => message.id)).toEqual(['u0', 'a1']);
    expect(continued(10).messages.at(-1)!.parts).toEqual([answered]);
    expect(messageText(continued(150).messages.at(-1))).toBe('Tha');
    expect(messageText(continued(200).messages.at(-1))).toBe('Thanks');
  });

  it('skips a failed model call that was retried', () => {
    const [first, ...rest] = turn.trace.spans;
    const spans = [{ ...first!, endMs: 50, error: 'overloaded' }, first!, ...rest];
    expect(messageText(replayTurn({ ...turn, trace: { ...turn.trace, spans } })(1110).messages.at(-1))).toBe('01234');
  });

  it('shows a turn that failed with no reply', () => {
    expect(replayTurn({ ...turn, reply: [] })(2000)).toMatchObject({ status: 'ready', messages: [{ id: 'u0' }, { id: 'u1' }] });
  });
});

it('plays turns one after the other, with a pause between', () => {
  const schedule = replaySchedule([turn, turn]);
  expect(schedule.starts).toEqual([0, 1380 + REPLAY_PAUSE_MS]);
  expect(schedule.at(1500)).toEqual({ index: 0, ms: 1500 });
  expect(schedule.at(1380 + REPLAY_PAUSE_MS + 10)).toEqual({ index: 1, ms: 10 });
  expect(schedule.total).toBe(2 * 1380 + REPLAY_PAUSE_MS);
});

it("names a turn's stages", () => {
  expect(traceStages(turn.trace).map((stage) => stage.label)).toEqual(['AI reads and plans', 'Product search', 'AI writes the answer']);
  const late = { ...turn.trace, spans: turn.trace.spans.map((span) => ({ ...span, startMs: span.startMs + 100, endMs: span.endMs + 100 })) };
  expect(traceStages(late)[0]).toMatchObject({ label: 'Getting ready', startMs: 0, endMs: 100 });
});

it('marks a time axis at round numbers', () => {
  expect(axisTicks(1380)).toEqual([0, 500, 1000, 1500]);
  expect(axisTicks(9000)).toEqual([0, 5000, 10000]);
  expect(axisTicks(1).at(-1)).toBeGreaterThanOrEqual(1);
});
