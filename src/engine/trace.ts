import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import type { LanguageModelMiddleware, Tool, ToolSet } from 'ai';

/** One timed piece of a run: a model call or a tool call. */
export interface Span {
  kind: 'model' | 'tool';
  name: string;
  startTime: number;
  endTime: number;
  attributes: Record<string, string | number | boolean>;
  error?: string;
}

type Usage = {
  inputTokens: { total?: number; cacheRead?: number };
  outputTokens: { total?: number };
};
const usageAttributes = (usage: Usage) => ({
  'tokens.input': usage.inputTokens.total ?? 0,
  'tokens.cached': usage.inputTokens.cacheRead ?? 0,
  'tokens.output': usage.outputTokens.total ?? 0,
});

/**
 * Times every model call: duration, time to first token, tokens (cached
 * included), finish reason and tool calls. With `wrapLanguageModel`.
 */
export function traceModel(onSpan: (span: Span) => void): LanguageModelMiddleware {
  return {
    specificationVersion: 'v4',
    async wrapGenerate({ doGenerate, model }) {
      const startTime = Date.now();
      try {
        const result = await doGenerate();
        onSpan({
          kind: 'model',
          name: `${model.provider}:${model.modelId}`,
          startTime,
          endTime: Date.now(),
          attributes: {
            ...usageAttributes(result.usage),
            'finish.reason': result.finishReason.unified,
            'tool.calls': result.content.filter((part) => part.type === 'tool-call').length,
          },
        });
        return result;
      } catch (error) {
        onSpan({ kind: 'model', name: `${model.provider}:${model.modelId}`, startTime, endTime: Date.now(), attributes: {}, error: String(error) });
        throw error;
      }
    },
    async wrapStream({ doStream, model }) {
      const startTime = Date.now();
      const result = await doStream();
      let firstToken: number | undefined;
      let toolCalls = 0;
      let error: string | undefined;
      let finish: Extract<LanguageModelV4StreamPart, { type: 'finish' }> | undefined;
      let ended = false;
      const end = () => {
        if (ended) return;
        ended = true;
        onSpan({
          kind: 'model',
          name: `${model.provider}:${model.modelId}`,
          startTime,
          endTime: Date.now(),
          attributes: {
            ...(finish ? usageAttributes(finish.usage) : {}),
            ...(finish && { 'finish.reason': finish.finishReason.unified }),
            ...(firstToken !== undefined && { 'ttft.ms': firstToken - startTime }),
            'tool.calls': toolCalls,
            ...(!finish && !error && { cancelled: true }),
          },
          ...(error && { error }),
        });
      };
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
            transform(part, controller) {
              if (firstToken === undefined && (part.type === 'text-delta' || part.type === 'tool-input-start' || part.type === 'reasoning-delta'))
                firstToken = Date.now();
              if (part.type === 'tool-call') toolCalls++;
              if (part.type === 'finish') finish = part;
              if (part.type === 'error') error = String(part.error);
              controller.enqueue(part);
            },
            flush: end,
            cancel: end,
          } as Transformer<LanguageModelV4StreamPart, LanguageModelV4StreamPart>),
        ),
      };
    },
  };
}

/** Times every tool call. */
export function traceTools<TOOLS extends ToolSet>(tools: TOOLS, onSpan: (span: Span) => void): TOOLS {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      if (!tool.execute) return [name, tool];
      const execute = tool.execute as (input: unknown, options: { toolCallId: string }) => Promise<unknown>;
      return [
        name,
        {
          ...tool,
          execute: async (input: unknown, options: { toolCallId: string }) => {
            const startTime = Date.now();
            try {
              const output = await execute(input, options);
              onSpan({ kind: 'tool', name, startTime, endTime: Date.now(), attributes: { 'tool.call_id': options.toolCallId } });
              return output;
            } catch (error) {
              onSpan({
                kind: 'tool',
                name,
                startTime,
                endTime: Date.now(),
                attributes: { 'tool.call_id': options.toolCallId },
                error: String((error as Error)?.message ?? error),
              });
              throw error;
            }
          },
        } as Tool,
      ];
    }),
  ) as TOOLS;
}

/** The part of an OpenTelemetry tracer `toOtel` uses. */
export interface OtelTracer {
  startSpan(
    name: string,
    options: { startTime: number; attributes: Record<string, string | number | boolean> },
  ): { setStatus(status: { code: number; message?: string }): void; end(endTime: number): void };
}

/** Sends spans to an OpenTelemetry tracer:
 * `traceModel(toOtel(trace.getTracer('chat')))`. */
export function toOtel(tracer: OtelTracer) {
  return (span: Span) => {
    const otel = tracer.startSpan(`${span.kind} ${span.name}`, {
      startTime: span.startTime,
      attributes: { ...span.attributes, 'nitrolus.kind': span.kind },
    });
    if (span.error) otel.setStatus({ code: 2, message: span.error });
    otel.end(span.endTime);
  };
}
