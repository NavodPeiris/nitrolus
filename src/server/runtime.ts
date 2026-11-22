import type { UIMessage, UIMessageChunk } from "ai";

/**
 * A stale or corrupted saved session can hand back a `toolCallId` duplicated
 * across two messages: an earlier partial copy from a paused turn alongside
 * the up-to-date one. Providers reject two tool calls sharing an id in one
 * request, so keep each id only in the last message it appears in.
 */
export function dedupeToolCalls(messages: UIMessage[]): UIMessage[] {
  const latest = new Map<string, number>();
  messages.forEach((message, i) => {
    for (const part of message.parts) {
      const toolCallId = (part as { toolCallId?: string }).toolCallId;
      if (toolCallId) latest.set(toolCallId, i);
    }
  });
  return messages.map((message, i) => ({
    ...message,
    parts: message.parts.filter((part) => {
      const toolCallId = (part as { toolCallId?: string }).toolCallId;
      return !toolCallId || latest.get(toolCallId) === i;
    }),
  }));
}

/**
 * An agent `prepareCall` that reports stream errors through `onError`
 * instead of the SDK's console default. ai@7's agent does not expose
 * `onError` as a top-level setting, so it's forwarded to each call.
 */
export function reportModelErrors(onError: () => void) {
  return <T extends object>(options: T) => ({ ...options, onError });
}

/** Writes a transient heartbeat every `ms`, so proxies keep the stream open
 * while a long tool call produces no text. Returns the function that stops
 * it. */
export function startHeartbeat(
  writer: { write(chunk: UIMessageChunk): void },
  ms = 15_000,
): () => void {
  const timer = setInterval(
    () => writer.write({ type: "data-heartbeat", data: {}, transient: true }),
    ms,
  );
  return () => clearInterval(timer);
}

/** Appends the chunks `trailing` returns once `stream` has ended. The SDK's
 * writer closes before `onEnd`, so this is how anything decided in `onEnd`
 * still reaches the client. */
export function appendAfterEnd(
  stream: ReadableStream<UIMessageChunk>,
  trailing: () => UIMessageChunk[],
): ReadableStream<UIMessageChunk> {
  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
      },
      flush(controller) {
        for (const chunk of trailing()) controller.enqueue(chunk);
      },
    }),
  );
}

export interface FirstStepToolConfig {
  /** Tools a forced tool may need to call first (it sets something up, or
   * looks up what the forced tool needs). */
  companions?: Partial<Record<string, readonly string[]>>;
  /** Tools that may first ask the user something, with `askTools`. */
  asksFirst?: ReadonlySet<string>;
  /** The tools that ask the user. */
  askTools?: readonly string[];
  /** Tools to leave optional on the first step instead of forcing. */
  skipForce?: ReadonlySet<string>;
}

/**
 * Tool settings for one step of the agent loop. A requested tool (e.g. from
 * a slash command) is forced on the first step only; left as a static
 * option, it would make the model call it forever. A tool with companions,
 * or one that may ask the user first, gets `required` with just those tools
 * active, so the model can take that detour instead of guessing arguments.
 * Every other step offers the whole tool set: offering fewer misses the
 * provider's prompt cache for everything after the tool definitions.
 */
export function firstStepTools({
  companions = {},
  asksFirst = new Set(),
  askTools = [],
  skipForce = new Set(),
}: FirstStepToolConfig) {
  return (stepNumber: number, toolChoice: string | undefined) => {
    if (stepNumber !== 0 || !toolChoice || skipForce.has(toolChoice))
      return { toolChoice: "auto" as const };
    if (!companions[toolChoice] && !asksFirst.has(toolChoice))
      return { toolChoice: { type: "tool" as const, toolName: toolChoice } };
    return {
      toolChoice: "required" as const,
      activeTools: [
        ...new Set([
          toolChoice,
          ...(companions[toolChoice] ?? []),
          ...askTools,
        ]),
      ],
    };
  };
}
