import type { UIMessageChunk } from 'ai';

/** An AG-UI protocol event (the subset a chat run produces). */
export type AgUiEvent = { type: string; timestamp?: number } & Record<string, unknown>;

export interface AgUiOptions {
  threadId: string;
  runId: string;
}

/**
 * Turns a UI message stream (from `streamText().toUIMessageStream()` or
 * `createUIMessageStream`) into AG-UI events, so AG-UI clients such as
 * CopilotKit can talk to a nitrolus agent: runs, steps, text, reasoning,
 * tool calls and their results, custom data and errors.
 */
export function toAgUiEvents(
  stream: ReadableStream<UIMessageChunk>,
  { threadId, runId }: AgUiOptions,
): ReadableStream<AgUiEvent> {
  let messageId = runId;
  let step = 0;
  let started = false;
  let finished = false;
  const toolStarted = new Set<string>();
  let results = 0;

  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, AgUiEvent>({
      transform(chunk, controller) {
        const emit = (event: AgUiEvent) => controller.enqueue({ ...event, timestamp: Date.now() });
        const start = () => {
          if (started) return;
          started = true;
          emit({ type: 'RUN_STARTED', threadId, runId });
        };
        switch (chunk.type) {
          case 'start':
            if (chunk.messageId) messageId = chunk.messageId;
            start();
            break;
          case 'start-step':
            start();
            emit({ type: 'STEP_STARTED', stepName: `step-${++step}` });
            break;
          case 'finish-step':
            emit({ type: 'STEP_FINISHED', stepName: `step-${step}` });
            break;
          case 'text-start':
            start();
            emit({ type: 'TEXT_MESSAGE_START', messageId: chunk.id, role: 'assistant' });
            break;
          case 'text-delta':
            if (chunk.delta) emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: chunk.id, delta: chunk.delta });
            break;
          case 'text-end':
            emit({ type: 'TEXT_MESSAGE_END', messageId: chunk.id });
            break;
          case 'reasoning-start':
            emit({ type: 'THINKING_TEXT_MESSAGE_START' });
            break;
          case 'reasoning-delta':
            if (chunk.delta) emit({ type: 'THINKING_TEXT_MESSAGE_CONTENT', delta: chunk.delta });
            break;
          case 'reasoning-end':
            emit({ type: 'THINKING_TEXT_MESSAGE_END' });
            break;
          case 'tool-input-start':
            start();
            toolStarted.add(chunk.toolCallId);
            emit({ type: 'TOOL_CALL_START', toolCallId: chunk.toolCallId, toolCallName: chunk.toolName, parentMessageId: messageId });
            break;
          case 'tool-input-delta':
            emit({ type: 'TOOL_CALL_ARGS', toolCallId: chunk.toolCallId, delta: chunk.inputTextDelta });
            break;
          case 'tool-input-available':
            if (!toolStarted.has(chunk.toolCallId)) {
              start();
              emit({ type: 'TOOL_CALL_START', toolCallId: chunk.toolCallId, toolCallName: chunk.toolName, parentMessageId: messageId });
              emit({ type: 'TOOL_CALL_ARGS', toolCallId: chunk.toolCallId, delta: JSON.stringify(chunk.input) });
            }
            toolStarted.delete(chunk.toolCallId);
            emit({ type: 'TOOL_CALL_END', toolCallId: chunk.toolCallId });
            break;
          case 'tool-output-available':
            emit({
              type: 'TOOL_CALL_RESULT',
              messageId: `${runId}-result-${++results}`,
              toolCallId: chunk.toolCallId,
              content: JSON.stringify(chunk.output),
              role: 'tool',
            });
            break;
          case 'tool-output-error':
            emit({
              type: 'TOOL_CALL_RESULT',
              messageId: `${runId}-result-${++results}`,
              toolCallId: chunk.toolCallId,
              content: JSON.stringify({ error: chunk.errorText }),
              role: 'tool',
            });
            break;
          case 'error':
            finished = true;
            emit({ type: 'RUN_ERROR', message: chunk.errorText });
            break;
          case 'finish':
            if (!finished) {
              finished = true;
              start();
              emit({ type: 'RUN_FINISHED', threadId, runId });
            }
            break;
          default:
            if (chunk.type.startsWith('data-'))
              emit({ type: 'CUSTOM', name: chunk.type.slice(5), value: (chunk as { data?: unknown }).data });
        }
      },
      flush(controller) {
        if (!finished) controller.enqueue({ type: 'RUN_FINISHED', threadId, runId, timestamp: Date.now() });
      },
    }),
  );
}

/** AG-UI events as a server-sent events response. */
export function agUiResponse(events: ReadableStream<AgUiEvent>, init?: ResponseInit): Response {
  const encoder = new TextEncoder();
  return new Response(
    events.pipeThrough(
      new TransformStream<AgUiEvent, Uint8Array>({
        transform(event, controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        },
      }),
    ),
    {
      ...init,
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        ...init?.headers,
      },
    },
  );
}
