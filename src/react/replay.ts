import type { ChatStatus, UIMessage } from 'ai';
import type { TurnTraceView } from './request-log.js';

/** A recorded turn (`createChat`'s `recorder`), as `GET /recordings` returns
 * it: what a replay needs of it. */
export interface RecordedTurn {
  id: string;
  at: string;
  labels: string[];
  toolChoice?: string;
  /** The thread before the turn. */
  history: UIMessage[];
  /** The user's message, or the reply carrying their answers. */
  message: UIMessage;
  /** What the turn added. */
  reply: UIMessage[];
  trace: TurnTraceView;
  aborted?: boolean;
}

/** The chat at one moment of a recorded turn. */
export interface ReplayFrame {
  messages: UIMessage[];
  status: ChatStatus;
}

type Part = UIMessage['parts'][number];
type ToolPart = Part & { toolCallId: string; state: string; input?: unknown };
/** When a part starts and stops being written, in ms from the turn's start. */
type Window = { part: Part; from: number; to: number };

const isTool = (part: Part): part is ToolPart => 'toolCallId' in part;
const isWritten = (part: Part): part is Extract<Part, { type: 'text' | 'reasoning' }> => part.type === 'text' || part.type === 'reasoning';

/** How much of a step's writing a part took. */
const weightOf = (part: Part) =>
  isWritten(part) ? part.text.length : isTool(part) ? 20 + (JSON.stringify(part.input) ?? '').length : 0;

/** The words of a message, on one line. */
export const messageText = (message: UIMessage | undefined) =>
  (message?.parts ?? [])
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

/** How long a turn took, its last call included. */
export const turnLength = (trace: TurnTraceView) => Math.max(trace.durationMs, ...trace.spans.map((span) => span.endMs), 1);

/**
 * A recorded turn as a function of time: the chat as the user saw it, that
 * many ms in. Nothing runs again. When each model call started, wrote its
 * first token and ended, and how long each tool ran, are the trace's;
 * between a call's first token and its end, its words are spread evenly
 * (single tokens aren't timed).
 */
export function replayTurn(turn: RecordedTurn): (ms: number) => ReplayFrame {
  const length = turnLength(turn.trace);
  // An answer (or approval) continues the reply it belongs to.
  const continued = turn.message.role === 'assistant' ? turn.message : undefined;
  const before = continued ? turn.history : [...turn.history, turn.message];
  const reply = turn.reply.find((message) => message.role === 'assistant');
  const kept = continued?.parts.length ?? 0;

  const tools = new Map(turn.trace.spans.filter((span) => span.kind === 'tool' && span.toolCallId).map((span) => [span.toolCallId!, span]));
  // A failed model call that was retried added nothing to the reply.
  const calls = turn.trace.spans.filter((span) => span.kind === 'model' && !span.error);

  const steps: Part[][] = [];
  for (const part of reply?.parts.slice(kept) ?? []) {
    if (part.type === 'step-start' || !steps.length) steps.push([]);
    steps.at(-1)!.push(part);
  }
  const windows: Window[] = [];
  let clock = 0;
  steps.forEach((parts, index) => {
    const call = calls[index];
    const from = call ? call.startMs + (call.ttftMs ?? 0) : clock;
    const to = Math.max(call?.endMs ?? length, from);
    const total = parts.reduce((sum, part) => sum + weightOf(part), 0) || 1;
    let done = 0;
    for (const part of parts) {
      const start = from + ((to - from) * done) / total;
      done += weightOf(part);
      windows.push({ part, from: start, to: from + ((to - from) * done) / total });
    }
    clock = to;
  });

  const partAt = ({ part, from, to }: Window, ms: number): Part | undefined => {
    if (ms < from) return undefined;
    if (isWritten(part)) {
      if (ms >= to) return part;
      const text = part.text.slice(0, Math.floor((part.text.length * (ms - from)) / (to - from)));
      return text ? { ...part, text, state: 'streaming' } : undefined;
    }
    if (!isTool(part)) return part;
    const { output: _, errorText: __, approval: ___, preliminary: ____, ...call } = part as ToolPart & Record<string, unknown>;
    if (ms < to) return { ...call, state: 'input-streaming', input: undefined } as unknown as Part;
    if (ms < (tools.get(part.toolCallId)?.endMs ?? to)) return { ...call, state: 'input-available' } as unknown as Part;
    return part;
  };

  return (ms) => {
    if (ms >= length) {
      const messages = turn.reply.length ? [...before, ...turn.reply] : [...turn.history, turn.message];
      return { messages, status: 'ready' };
    }
    const parts = [
      // The earlier part of a continued reply; an approved call gets its
      // result when its tool finishes.
      ...(continued?.parts ?? []).map((part, index) => {
        const ran = isTool(part) && tools.get(part.toolCallId);
        return ran && ms >= ran.endMs ? (reply?.parts[index] ?? part) : part;
      }),
      ...windows.map((window) => partAt(window, ms)).filter((part) => part !== undefined),
    ];
    const shown = parts.some((part) => part.type !== 'step-start');
    if (!shown) return { messages: before, status: 'submitted' };
    return { messages: [...before, { ...(reply ?? continued!), parts }], status: 'streaming' };
  };
}

/** The pause between two turns of a replayed conversation. The time the user
 * really took to write isn't replayed. */
export const REPLAY_PAUSE_MS = 700;

/** Recorded turns one after the other: where each starts, and how long the
 * whole takes. */
export function replaySchedule(turns: readonly RecordedTurn[]) {
  let total = 0;
  const starts = turns.map((turn, index) => {
    const start = index ? total + REPLAY_PAUSE_MS : 0;
    total = start + turnLength(turn.trace);
    return start;
  });
  return {
    total,
    starts,
    /** The turn playing at `ms`, and how far into it that is. */
    at: (ms: number) => {
      const index = Math.max(starts.findLastIndex((start) => start <= ms), 0);
      return { index, ms: ms - (starts[index] ?? 0) };
    },
  };
}
