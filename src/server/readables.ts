import type { ModelMessage, UserModelMessage } from 'ai';

/** What the page told the chat about what the user has open, sent with each
 * message (`useChatReadable` on the client). Rendered as data in the latest
 * user message, never in the system prompt. */
export interface ChatReadable {
  description: string;
  value: unknown;
}

export const MAX_READABLES = 20;
export const MAX_READABLE_DESCRIPTION = 200;

export interface ReadableLimits {
  /** Most readables read. Default 20. */
  count?: number;
  /** Longest value, in characters. Default 16 KiB. */
  valueChars?: number;
  /** All sections together. Default 48 KiB. */
  totalChars?: number;
}

const CUT_NOTE = '\n… (cut off)';

/** The value as text, at most `max` characters including the cut note, so a
 * value already cut comes back unchanged. */
function valueText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === 'string' ? value.trim() : (JSON.stringify(value) ?? '');
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - CUT_NOTE.length)}${CUT_NOTE}` : text;
}

const sectionOf = ({ description, value }: ChatReadable) => `### ${description}\n${value as string}`;

/** The readables a prompt shows: each value as capped text, empty ones left
 * out, within a total budget (later ones are dropped once it's spent). */
export function fitReadables(readables: readonly ChatReadable[] | undefined, limits: ReadableLimits = {}): ChatReadable[] {
  const fitting: ChatReadable[] = [];
  let total = 0;
  for (const { description, value } of (readables ?? []).slice(0, limits.count ?? MAX_READABLES)) {
    const text = valueText(value, limits.valueChars ?? 16 * 1024);
    if (!text) continue;
    const readable = { description: description.trim().slice(0, MAX_READABLE_DESCRIPTION), value: text };
    const size = sectionOf(readable).length;
    if (total + size > (limits.totalChars ?? 48 * 1024)) break;
    total += size;
    fitting.push(readable);
  }
  return fitting;
}

/** The readables as `### description` prompt sections (`fitReadables`). */
export function renderReadables(readables: readonly ChatReadable[] | undefined, limits?: ReadableLimits): string | undefined {
  const sections = fitReadables(readables, limits).map(sectionOf);
  return sections.length ? sections.join('\n\n') : undefined;
}

/** Sections wrapped in `<tag>`, with an optional first line; undefined when
 * every section is empty. */
export function promptBlock(tag: string, sections: Array<string | false | undefined>, intro?: string) {
  const body = sections.filter(Boolean).join('\n\n');
  return body ? `<${tag}>\n${intro ? `${intro}\n\n` : ''}${body}\n</${tag}>` : undefined;
}

/**
 * The conversation as the model gets it: the page context as a first user
 * message (after the system prompt and tools, so those stay one cached
 * prefix for every chat), and this turn's page state at the start of the
 * latest user message. The page state isn't saved with the message, so the
 * cache covers everything before the latest turn.
 */
export function withChatContext(messages: ModelMessage[], pageContext?: string, pageState?: string): ModelMessage[] {
  const result = [...messages];
  if (pageState) {
    const last = result.findLastIndex((m) => m.role === 'user');
    if (last !== -1) {
      const message = result[last] as UserModelMessage;
      const content = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content;
      result[last] = { ...message, content: [{ type: 'text', text: pageState }, ...content] };
    } else result.push({ role: 'user', content: pageState });
  }
  return pageContext ? [{ role: 'user', content: pageContext }, ...result] : result;
}
