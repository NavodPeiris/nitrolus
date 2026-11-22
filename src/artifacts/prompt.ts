import type { UIMessage } from 'ai';

/** The request and its required context don't fit the input budget. */
export class ArtifactInputLimitError extends Error {
  constructor() {
    super('Artifact input exceeds its configured byte budget');
  }
}

export const TRUNCATED = '…[truncated]';

/** The first `bytes` UTF-8 bytes of `value`, never half a code point. */
export function head(value: string, bytes: number) {
  const encoded = Buffer.from(value);
  if (encoded.length <= bytes) return value;
  let end = Math.max(0, bytes - Buffer.byteLength(TRUNCATED));
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end--;
  return encoded.subarray(0, end).toString('utf8') + TRUNCATED;
}

/** The last `bytes` UTF-8 bytes of `value`, never half a code point. */
export function tail(value: string, bytes: number) {
  const encoded = Buffer.from(value);
  if (encoded.length <= bytes) return value;
  let start = encoded.length - Math.max(0, bytes - Buffer.byteLength(TRUNCATED));
  while (start < encoded.length && (encoded[start] & 0xc0) === 0x80) start++;
  return TRUNCATED + encoded.subarray(start).toString('utf8');
}

/** A complete UTF-8 suffix, without a marker. */
function suffix(value: string, bytes: number) {
  const encoded = Buffer.from(value);
  let start = Math.max(0, encoded.length - Math.max(0, bytes));
  while (start < encoded.length && (encoded[start] & 0xc0) === 0x80) start++;
  return encoded.subarray(start).toString('utf8');
}

/** Recent conversation as `role: text` lines, newest kept first, within
 * `bytes`; the newest message is cut to its end when even it doesn't fit. */
function conversationText(messages: readonly (UIMessage | string)[], bytes: number) {
  const entries: string[] = [];
  for (const message of [...messages].reverse()) {
    let entry: string;
    if (typeof message === 'string') entry = message;
    else {
      if (message.role !== 'user' && message.role !== 'assistant') continue;
      entry = `${message.role}: ${message.parts
        .filter((part) => part.type === 'text')
        .map((part) => (part as { text: string }).text)
        .join('\n')}`;
    }
    const remaining = bytes - Buffer.byteLength(entries.join('\n')) - (entries.length ? 1 : 0);
    if (Buffer.byteLength(entry) <= remaining) entries.unshift(entry);
    else {
      const prefix = typeof message === 'string' ? '' : `${message.role}: `;
      if (!entries.length && remaining >= Buffer.byteLength(prefix)) entries.push(prefix + suffix(entry.slice(prefix.length), remaining - Buffer.byteLength(prefix)));
      break;
    }
  }
  return entries.join('\n');
}

/** Optional data keyed by name, then group, then field. */
export type OptionalPromptData = Record<string, Record<string, Record<string, string>> | undefined>;

function capFields(pages: OptionalPromptData, bytes: number, tailFields: ReadonlySet<string>): OptionalPromptData {
  return Object.fromEntries(
    Object.entries(pages).map(([key, page]) => [
      key,
      page &&
        Object.fromEntries(
          Object.entries(page).map(([group, fields]) => [
            group,
            Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, (tailFields.has(name) ? tail : head)(value, bytes)])),
          ]),
        ),
    ]),
  );
}

function longestField(pages: OptionalPromptData) {
  let longest = 0;
  for (const page of Object.values(pages))
    for (const fields of Object.values(page ?? {})) for (const value of Object.values(fields)) longest = Math.max(longest, Buffer.byteLength(value));
  return longest;
}

/** The largest value in [low, high] that `fits`, or undefined. */
function largest(low: number, high: number, fits: (value: number) => boolean) {
  let found: number | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle)) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

export interface BoundedPromptOptions {
  /** Recent conversation, oldest first. */
  conversation?: readonly (UIMessage | string)[];
  /** Data that may be cut to fit, e.g. the page the user is on. Every field
   * is cut to the same cap, dropped when even a small cut doesn't fit. */
  optional?: OptionalPromptData;
  /** Optional fields whose end matters most (the last line of an error). */
  tailFields?: Iterable<string>;
  /** The system prompt, counted against the budget. */
  system?: string;
  /** The budget for system and prompt, in bytes. Default 128 KiB. */
  maxBytes?: number;
  /** Most conversation kept. Default 20,000 bytes. */
  maxConversationBytes?: number;
  /** Latest conversation kept before optional data is fitted, so the user's
   * latest numbers and constraints survive a large page. Default 8,000. */
  reservedConversationBytes?: number;
}

/**
 * The prompt as JSON: the required fields are never cut. The latest
 * conversation (up to `reservedConversationBytes`) is kept next, then the
 * optional data is cut to fit what is left, and older conversation fills the
 * rest. Throws `ArtifactInputLimitError` when the required part doesn't fit.
 */
export function boundedPrompt(required: Record<string, unknown>, options: BoundedPromptOptions = {}) {
  const messages = options.conversation ?? [];
  const optional = options.optional ?? {};
  const tailFields = new Set(options.tailFields ?? []);
  const maxBytes = options.maxBytes ?? 128 * 1024;
  const system = options.system ?? '';
  const build = (pages: OptionalPromptData, bytes: number) => {
    const conversation = conversationText(messages, bytes);
    return JSON.stringify({ ...required, ...pages, ...(conversation && { conversation }) });
  };
  const fits = (prompt: string) => Buffer.byteLength(system) + Buffer.byteLength(prompt) <= maxBytes;
  if (!fits(build({}, 0))) throw new ArtifactInputLimitError();
  const reserved = largest(0, options.reservedConversationBytes ?? 8_000, (bytes) => fits(build({}, bytes))) ?? 0;
  const longest = longestField(optional);
  const cap = largest(Math.min(512, longest), longest, (bytes) => fits(build(capFields(optional, bytes, tailFields), reserved)));
  const pages = cap === undefined ? {} : cap >= longest ? optional : capFields(optional, cap, tailFields);
  const history = largest(0, options.maxConversationBytes ?? 20_000, (bytes) => fits(build(pages, bytes)));
  return build(pages, history ?? 0);
}

/** A provider error that says the prompt exceeds the model's context.
 * Inspects machine codes only: provider payloads can contain private source. */
export function isProviderContextLimit(error: unknown): boolean {
  const candidate = error as { code?: string; data?: { error?: { code?: string } } } | null;
  const code = candidate?.code ?? candidate?.data?.error?.code;
  return ['context_length_exceeded', 'context_window_exceeded', 'prompt_too_long', 'max_input_tokens_exceeded', 'too_many_tokens'].includes(code ?? '');
}
