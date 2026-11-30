import { generateText, type LanguageModel, type UIMessage } from 'ai';
import { promptBlock } from './readables.js';

/** The part that holds a summary, on the last message it covers. */
export const SUMMARY_PART = 'data-nitrolus-summary';

export interface CompactOptions {
  /** When the history the model reads passes this many tokens (estimated
   * at four characters each), its older part is condensed. Default 24,000. */
  maxTokens?: number;
  /** Messages kept word for word at the end. Default 6. */
  keep?: number;
  /** The model that writes summaries; the chat's own by default. A small,
   * cheap one does well. */
  model?: LanguageModel;
  /** Writes the summary yourself, e.g. to keep the facts your app cares
   * about. `previous` is the summary it extends, if any. */
  summarize?: (messages: UIMessage[], previous: string | undefined) => Promise<string>;
  /** Called after each compaction. */
  onCompact?: (event: { summarized: number; before: number; after: number }) => void;
}

type SummaryData = { upTo: string; text: string };

/** The text of a message as the model reads it: text, and tool calls with
 * their results. */
function render(message: UIMessage): string {
  return message.parts
    .flatMap((part) => {
      const p = part as { type: string; text?: string; input?: unknown; output?: unknown; errorText?: string };
      if (p.type === 'text') return [p.text ?? ''];
      if (p.type.startsWith('tool-'))
        return [`[${p.type.slice(5)} ${JSON.stringify(p.input ?? {})} -> ${p.errorText ?? JSON.stringify(p.output ?? null)}]`];
      return [];
    })
    .join('\n');
}

export const estimateTokens = (messages: readonly UIMessage[]) =>
  Math.ceil(messages.reduce((sum, message) => sum + render(message).length, 0) / 4);

/** The latest summary in a thread and where it ends. */
export function latestSummary(messages: readonly UIMessage[]): { index: number; data: SummaryData } | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const part = messages[index]!.parts.find((p) => p.type === SUMMARY_PART) as { data?: SummaryData } | undefined;
    if (part?.data) return { index, data: part.data };
  }
  return undefined;
}

const defaultSummary = async (model: LanguageModel, messages: UIMessage[], previous: string | undefined, signal?: AbortSignal) => {
  const transcript = messages.map((message) => `${message.role}: ${render(message)}`).join('\n\n');
  const { text } = await generateText({
    model,
    abortSignal: signal,
    system:
      'You condense a conversation between a user and an assistant so it can continue without the full transcript. ' +
      'Keep every fact, decision, number, name, id, open question and promise, and what the user prefers. ' +
      'Drop greetings and repetition. Write short plain sentences, at most 300 words.',
    prompt: `${previous ? `The summary so far:\n${previous}\n\n` : ''}The conversation to add:\n${transcript}`,
  });
  return text.trim();
};

/**
 * Condenses the start of a long thread when it passes `maxTokens`: the
 * messages before the last `keep` (and before a user message, so a tool call
 * and its result never split) become a summary, stored on the last message
 * it covers. Returns whether it compacted. The thread keeps every message
 * for the screen; `modelView` gives what the model reads.
 */
export async function compactThread(
  messages: UIMessage[],
  options: CompactOptions,
  model: LanguageModel,
  signal?: AbortSignal,
): Promise<boolean> {
  const view = modelView(messages);
  const before = estimateTokens(view);
  if (before <= (options.maxTokens ?? 24_000)) return false;
  const previous = latestSummary(messages);
  const start = previous ? previous.index + 1 : 0;
  // The boundary: the last message before the kept tail that's followed by a user message.
  let cut = messages.length - (options.keep ?? 6);
  while (cut > start && messages[cut]?.role !== 'user') cut--;
  if (cut <= start) return false;
  const covered = messages.slice(start, cut);
  const text = options.summarize
    ? await options.summarize(covered, previous?.data.text)
    : await defaultSummary(options.model ?? model, covered, previous?.data.text, signal);
  if (!text) return false;
  const boundary = messages[cut - 1]!;
  boundary.parts = [...boundary.parts, { type: SUMMARY_PART, data: { upTo: boundary.id, text } } as UIMessage['parts'][number]];
  options.onCompact?.({ summarized: covered.length, before, after: estimateTokens(modelView(messages)) });
  return true;
}

/**
 * What the model reads of a thread: after a summary, the summary (at the
 * start of the first message after it) and the messages since. Stable
 * between compactions, so the prompt cache keeps matching.
 */
export function modelView(messages: UIMessage[]): UIMessage[] {
  const summary = latestSummary(messages);
  if (!summary) return messages;
  const rest = messages.slice(summary.index + 1);
  const first = rest[0];
  if (!first) return messages;
  const note = promptBlock('conversation_summary', [summary.data.text], 'The earlier part of this conversation, condensed.');
  return [{ ...first, parts: [{ type: 'text', text: note ?? '' }, ...first.parts] } as UIMessage, ...rest.slice(1)];
}
