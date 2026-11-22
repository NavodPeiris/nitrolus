import type { UIMessage } from 'ai';
import { deepEqual } from '../core/equal.js';

/** A thread the policies refuse; `message` is shown to the user. */
export class ThreadPolicyError extends Error {}

/** A data part the client adds to a message after the turn, pointing at
 * another part of the same message by index (e.g. a feedback vote). */
export interface ClientPart {
  type: string;
  indexKey: string;
  /** Whether the part's data is valid, beyond its index. */
  isValid?: (data: Record<string, unknown>) => boolean;
  /** Shown when the part is invalid. */
  invalidMessage: string;
}

export interface ThreadPolicyConfig {
  maxMessages: number;
  maxBytes: number;
  clientParts?: readonly ClientPart[];
  /** Shown when a thread has too many messages. */
  tooManyMessages: string;
  /** Shown when a thread is too large; gets the byte size of the text in the
   * last user message, so it can blame that message when it's the cause. */
  tooLarge: (lastUserTextBytes: number) => string;
}

const PART_TYPES = [
  'text',
  'reasoning',
  'file',
  'source-url',
  'source-document',
  'step-start',
  'dynamic-tool',
];
const TOOL_STATES = [
  'input-streaming',
  'input-available',
  'output-available',
  'output-error',
  'approval-requested',
  'approval-responded',
  'output-denied',
];

const byteSize = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * How a stored thread is checked and merged: its limits, which messages and
 * parts are valid, and how a save merges with what was stored meanwhile.
 * Storage stays with the app.
 */
export function threadPolicies(config: ThreadPolicyConfig) {
  const { maxMessages, maxBytes, clientParts = [] } = config;
  const clientPartsByType = new Map(clientParts.map((p) => [p.type, p]));
  const indexOf = (part: UIMessage['parts'][number]) => {
    const spec = clientPartsByType.get(part.type);
    if (!spec) return undefined;
    const data = (part as unknown as { data: Record<string, unknown> }).data;
    return data[spec.indexKey] as number;
  };

  function isWithinLimits(
    messages: readonly UIMessage[],
    reserveAssistant = false,
  ) {
    return (
      messages.length <= maxMessages - Number(reserveAssistant) &&
      byteSize(messages) <= maxBytes
    );
  }

  function validate(
    messages: UIMessage[],
    reserveAssistant = false,
    enforceLimits = true,
  ) {
    if (!Array.isArray(messages))
      throw new ThreadPolicyError('Messages must be an array');
    const ids = new Set<string>();
    for (const message of messages) {
      if (
        !message ||
        typeof message.id !== 'string' ||
        !message.id ||
        message.id.length > 100 ||
        ids.has(message.id) ||
        !['user', 'assistant', 'system'].includes(message.role) ||
        !Array.isArray(message.parts)
      )
        throw new ThreadPolicyError(
          'Messages require unique IDs, valid roles and a parts array',
        );
      ids.add(message.id);
      if (
        message.metadata != null &&
        (typeof message.metadata !== 'object' ||
          Array.isArray(message.metadata))
      )
        throw new ThreadPolicyError('Message metadata must be an object');
      for (const part of message.parts) {
        if (!part || typeof part.type !== 'string')
          throw new ThreadPolicyError('Message parts require a type');
        if (
          !PART_TYPES.includes(part.type) &&
          !/^(tool|data)-[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(part.type)
        )
          throw new ThreadPolicyError('Unsupported message part type');
        if (
          (part.type === 'text' || part.type === 'reasoning') &&
          typeof part.text !== 'string'
        )
          throw new ThreadPolicyError('Text message parts require text');
        if (
          part.type === 'file' &&
          (typeof part.url !== 'string' || typeof part.mediaType !== 'string')
        )
          throw new ThreadPolicyError(
            'Attachment parts require a URL and media type',
          );
        if (part.type.startsWith('tool-') || part.type === 'dynamic-tool') {
          const tool = part as unknown as { toolCallId: string; state: string };
          if (
            typeof tool.toolCallId !== 'string' ||
            !tool.toolCallId ||
            !TOOL_STATES.includes(tool.state)
          )
            throw new ThreadPolicyError(
              'Tool parts require a call ID and valid state',
            );
        }
        const spec = clientPartsByType.get(part.type);
        if (spec) {
          const data = (part as unknown as { data?: Record<string, unknown> })
            .data;
          const index = data?.[spec.indexKey];
          if (
            !data ||
            !Number.isInteger(index) ||
            (index as number) < 0 ||
            (index as number) >= message.parts.length ||
            (spec.isValid && !spec.isValid(data))
          )
            throw new ThreadPolicyError(spec.invalidMessage);
        }
      }
    }
    if (
      enforceLimits &&
      messages.length > maxMessages - Number(reserveAssistant)
    )
      throw new ThreadPolicyError(config.tooManyMessages);
    if (enforceLimits && byteSize(messages) > maxBytes) {
      const lastUser = messages.findLast((message) => message.role === 'user');
      const textBytes =
        lastUser?.parts.reduce(
          (sum, part) =>
            sum +
            (part.type === 'text' ? Buffer.byteLength(part.text, 'utf8') : 0),
          0,
        ) ?? 0;
      throw new ThreadPolicyError(config.tooLarge(textBytes));
    }
  }

  /** `stored` with the client parts from `incoming` that still point at an
   * unchanged part. */
  function mergeClientParts(
    stored: UIMessage,
    incoming: UIMessage,
    preferStored: boolean,
  ): UIMessage {
    const parts = [...stored.parts];
    for (const part of incoming.parts) {
      const target = indexOf(part);
      if (target === undefined) continue;
      if (!deepEqual(incoming.parts[target], stored.parts[target])) continue;
      const existing = parts.findIndex(
        (value) => value.type === part.type && indexOf(value) === target,
      );
      if (existing < 0) parts.push(part);
      else if (!preferStored) parts[existing] = part;
    }
    return {
      ...stored,
      ...(stored.metadata !== undefined || incoming.metadata !== undefined
        ? {
            metadata: preferStored
              ? {
                  ...(incoming.metadata as object),
                  ...(stored.metadata as object),
                }
              : {
                  ...(stored.metadata as object),
                  ...(incoming.metadata as object),
                },
          }
        : {}),
      parts,
    };
  }

  const withoutClientParts = (message: UIMessage) =>
    message.parts.filter((part) => !clientPartsByType.has(part.type));

  /** Saves a stream completion over a thread that changed meanwhile.
   * `baseline` is what was stored when the turn started. A message the turn
   * extended (a question continuation reuses its ID) keeps the turn's
   * content when the stored copy only gained client parts since then;
   * otherwise the newer stored content wins, as in `mergeMessages`. */
  function mergeStreamCompletion(
    stored: UIMessage[],
    turnMessages: UIMessage[],
    baseline: UIMessage[],
  ) {
    const originals = new Map(baseline.map((message) => [message.id, message]));
    const byId = new Map(turnMessages.map((message) => [message.id, message]));
    const result = stored.map((message) => {
      const update = byId.get(message.id);
      byId.delete(message.id);
      if (!update) return message;
      const original = originals.get(message.id);
      return original &&
        deepEqual(withoutClientParts(message), withoutClientParts(original))
        ? mergeClientParts(update, message, false)
        : mergeClientParts(message, update, true);
    });
    return [...result, ...byId.values()];
  }

  /** A client save keeps server content. Conflicting stream completions keep
   * the newer stored content, while accepting client parts and new IDs. */
  function mergeMessages(
    stored: UIMessage[],
    incoming: UIMessage[],
    preferStored = false,
  ) {
    const byId = new Map(incoming.map((message) => [message.id, message]));
    const result = stored.map((message) => {
      const update = byId.get(message.id);
      byId.delete(message.id);
      return update ? mergeClientParts(message, update, preferStored) : message;
    });
    return [...result, ...byId.values()];
  }

  return {
    isWithinLimits,
    validate,
    mergeStreamCompletion,
    mergeMessages,
  };
}
