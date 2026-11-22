/**
 * Chat state helpers over UI messages, typed structurally so they work with
 * any compatible AI SDK version the app uses.
 */

/** A message as these helpers read it. */
export interface MessageLike {
  id: string;
  role: string;
  parts: ReadonlyArray<{ type: string }>;
}

type ToolPartLike = { type: string; toolName?: string; state?: string };

const isToolPart = (part: { type: string }): part is ToolPartLike => part.type.startsWith("tool-") || part.type === "dynamic-tool";
const toolName = (part: ToolPartLike) => (part.type === "dynamic-tool" ? (part.toolName ?? "") : part.type.slice("tool-".length));
const answered = (part: ToolPartLike) => part.state === "output-available" || part.state === "output-error";

/** The parts of a message's last step (after its last `step-start`): what
 * the model is doing now, without leftovers from before a tool call. */
export function lastStepParts<PART extends { type: string }>(message: { parts: ReadonlyArray<PART> }): PART[] {
  const start = message.parts.reduce((last, part, index) => (part.type === "step-start" ? index : last), -1);
  return message.parts.slice(start + 1);
}

const lastAssistant = (messages: ReadonlyArray<MessageLike>) => {
  const message = messages.at(-1);
  return message?.role === "assistant" ? message : undefined;
};

/**
 * True while the last assistant message has a call to one of `humanTools`
 * still waiting for its answer. Sending a new message then makes the AI SDK
 * throw (every tool call needs a result first), so the input stays disabled
 * until it's answered.
 */
export function hasPendingHumanTool(messages: ReadonlyArray<MessageLike>, humanTools: ReadonlySet<string>): boolean {
  return !!lastAssistant(messages)?.parts.some((part) => isToolPart(part) && humanTools.has(toolName(part)) && part.state === "input-available");
}

/**
 * Whether to send the conversation back once the user answered: every tool
 * call of the last step is one of `humanTools` and has its answer. Unlike the
 * AI SDK's `lastAssistantMessageIsCompleteWithToolCalls`, a step whose server
 * tools finished without trailing text doesn't count, so it never resubmits
 * forever chasing a reply that won't come.
 */
export function shouldContinueAfterHumanTools(messages: ReadonlyArray<MessageLike>, humanTools: ReadonlySet<string>): boolean {
  const message = lastAssistant(messages);
  if (!message) return false;
  const calls = lastStepParts(message).filter(isToolPart);
  return calls.length > 0 && calls.every((part) => humanTools.has(toolName(part)) && answered(part));
}

const hasText = (part: { type: string }) => part.type === "text" && ((part as { text?: string }).text ?? "").length > 0;

/** Whether to show a loading indicator: the request is out, or the reply
 * streams but its current step has no text yet. */
export function isAwaitingReply(status: string, messages: ReadonlyArray<MessageLike>): boolean {
  if (status === "submitted") return true;
  if (status !== "streaming") return false;
  const message = messages.findLast((m) => m.role === "assistant");
  if (!message) return true;
  return !lastStepParts(message).some(hasText);
}

/**
 * True when a finished assistant message gave the user nothing: no text, and
 * no tool call other than `quiet` ones (read-only lookups that show only an
 * activity line). Models sometimes spend their whole budget reasoning, or
 * stop right after a lookup; retrying usually gets a real answer. A message
 * with any other tool call isn't empty: re-running it would repeat it.
 */
export function isEmptyReply<MESSAGE extends MessageLike>(message: MESSAGE, quiet: (part: MESSAGE["parts"][number]) => boolean): boolean {
  if (message.role !== "assistant") return false;
  return message.parts.every(
    (part) =>
      part.type === "reasoning" ||
      part.type === "step-start" ||
      (part.type === "text" && !((part as { text?: string }).text ?? "").trim()) ||
      (isToolPart(part) && quiet(part)),
  );
}

/** The chat as a Retry sees it when clicked. */
export interface RetryView {
  chatId: string;
  lastMessageId: string | undefined;
  busy: boolean;
}

/**
 * Whether a Retry for a turn that failed in `failedChatId`, leaving
 * `lastIdAtFailure` as its last message, can run now: `stale` when the user
 * moved on (another chat, or a message since), `busy` while a reply streams
 * or a question waits, otherwise `ok`.
 */
export function retryDecision(current: RetryView | undefined, failedChatId: string | undefined, lastIdAtFailure: string | undefined): "ok" | "stale" | "busy" {
  if (!current || current.chatId !== failedChatId || current.lastMessageId !== lastIdAtFailure) return "stale";
  return current.busy ? "busy" : "ok";
}

/** Every `data-<name>` part's data in the conversation, keyed by `key`:
 * e.g. votes stored on their messages, so a restored chat shows them. */
export function collectDataParts<DATA, VALUE = DATA>(
  messages: ReadonlyArray<MessageLike>,
  type: `data-${string}`,
  key: (data: DATA, message: MessageLike) => string,
  value: (data: DATA) => VALUE = (data) => data as unknown as VALUE,
): Map<string, VALUE> {
  const map = new Map<string, VALUE>();
  for (const message of messages)
    for (const part of message.parts)
      if (part.type === type) {
        const data = (part as unknown as { data: DATA }).data;
        map.set(key(data, message), value(data));
      }
  return map;
}
