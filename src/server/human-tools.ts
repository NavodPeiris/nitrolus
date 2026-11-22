import { createHash } from 'node:crypto';
import type { UIMessage } from 'ai';

export const INTERRUPTED_TOOL_ERROR = 'Interrupted before completion.';

export interface HumanToolsConfig {
  /** Tools whose calls pause the turn until the user answers. */
  toolNames: readonly string[];
  /** Data parts the client adds to a message after the turn, pointing at
   * another part of the same message by index (e.g. a feedback vote). They
   * are left out of the digest and re-pointed when parts are dropped. */
  clientParts?: readonly { type: string; indexKey: string }[];
}

/** What the server saves when its turn ends on unanswered questions. */
export interface ContinuationState {
  version: 1 | 2;
  context: string;
  additionalPromptData?: unknown;
  digest: string;
  toolCallIds: string[];
}

type ToolLike = Record<string, unknown>;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}

/**
 * Tools that ask the user. The server answers for them: only questions it
 * asked in a turn that completed can be answered, once, and only in the
 * conversation as it left it. Partial calls are never executed again.
 */
export function humanTools({ toolNames, clientParts = [] }: HumanToolsConfig) {
  const partTypes = new Set(toolNames.map((name) => `tool-${name}`));
  const clientPartKeys = new Map(
    clientParts.map(({ type, indexKey }) => [type, indexKey]),
  );

  const isHumanToolName = (name: string) => partTypes.has(`tool-${name}`);

  /** Never execute a partial call again. Only questions emitted by this
   * completed server turn may stay pending, and only in its final assistant
   * message. */
  function sanitize(
    messages: readonly UIMessage[],
    pendingQuestionIds: readonly string[] = [],
  ): UIMessage[] {
    return messages.flatMap((message, messageIndex) => {
      const originalIndices: number[] = [];
      const parts = message.parts.flatMap((part, index) => {
        const tool = part as unknown as ToolLike;
        let prepared = part;
        if (part.type.startsWith('tool-') || part.type === 'dynamic-tool') {
          if (
            tool.state === 'input-streaming' ||
            tool.state === 'input-available'
          ) {
            const keepQuestion =
              messageIndex === messages.length - 1 &&
              message.role === 'assistant' &&
              partTypes.has(part.type) &&
              tool.state === 'input-available' &&
              pendingQuestionIds.includes(tool.toolCallId as string);
            if (!keepQuestion) {
              if (
                typeof tool.toolCallId !== 'string' ||
                !tool.input ||
                typeof tool.input !== 'object' ||
                Array.isArray(tool.input)
              )
                return [];
              prepared = {
                ...part,
                state: 'output-error',
                errorText: INTERRUPTED_TOOL_ERROR,
              } as typeof part;
            }
          }
        }
        originalIndices.push(index);
        return [prepared];
      });
      const indexOf = (part: UIMessage['parts'][number]) => {
        const key = clientPartKeys.get(part.type);
        if (!key) return undefined;
        const data = (part as unknown as { data?: Record<string, unknown> })
          .data;
        return { key, data, index: data?.[key] as number };
      };
      const retained = parts
        .map((part, i) => ({ part, index: originalIndices[i] }))
        .filter(({ part }) => {
          const ref = indexOf(part);
          return !ref || (ref.data && originalIndices.includes(ref.index));
        });
      const indices = new Map(retained.map(({ index }, i) => [index, i]));
      const remapped = retained.map(({ part }) => {
        const ref = indexOf(part);
        if (!ref) return part;
        return {
          ...part,
          data: { ...ref.data, [ref.key]: indices.get(ref.index) },
        } as typeof part;
      });
      const meaningful = remapped.some((part) =>
        part.type === 'text' || part.type === 'reasoning'
          ? part.text.trim().length > 0
          : part.type !== 'step-start' && !clientPartKeys.has(part.type),
      );
      return message.role === 'assistant' && !meaningful
        ? []
        : [{ ...message, parts: remapped }];
    });
  }

  function digest(
    messages: UIMessage[],
    toolCallIds: string[],
    version: 1 | 2,
  ) {
    const prepared = version === 1 ? messages : sanitize(messages, toolCallIds);
    const normalized = prepared.map(({ metadata: _metadata, ...message }) => ({
      ...message,
      parts: message.parts
        .filter((part) => version === 1 || !clientPartKeys.has(part.type))
        .map((part) => {
          const tool = part as unknown as ToolLike;
          if (
            !partTypes.has(part.type) ||
            !toolCallIds.includes(tool.toolCallId as string)
          )
            return part;
          const { output: _output, errorText: _error, ...rest } = tool;
          return { ...rest, state: 'input-available' };
        }),
    }));
    return createHash('sha256')
      .update(JSON.stringify(canonical(normalized)))
      .digest('hex');
  }

  /** Only server-generated, unfinished question calls can grant one
   * continuation. */
  function createContinuationState(
    messages: UIMessage[],
    context: string,
    additionalPromptData?: unknown,
    emittedQuestionCallIds: readonly string[] = [],
  ): ContinuationState | null {
    const last = messages.at(-1);
    if (last?.role !== 'assistant') return null;
    const toolCallIds = last.parts
      .filter(
        (part) =>
          partTypes.has(part.type) &&
          'state' in part &&
          part.state === 'input-available' &&
          emittedQuestionCallIds.includes(
            (part as { toolCallId: string }).toolCallId,
          ),
      )
      .map((part) => (part as { toolCallId: string }).toolCallId);
    return toolCallIds.length
      ? {
          version: 2,
          context,
          additionalPromptData,
          digest: digest(messages, toolCallIds, 2),
          toolCallIds,
        }
      : null;
  }

  function isVerifiedContinuation(
    state: ContinuationState | null | undefined,
    messages: UIMessage[],
    context: string,
  ): boolean {
    // Editor data is not a verification input. A verified continuation uses
    // the entire server-saved prompt context.
    if (!state || ![1, 2].includes(state.version) || state.context !== context)
      return false;
    const last = messages.at(-1);
    if (last?.role !== 'assistant') return false;
    const answered = last.parts
      .filter(
        (part) =>
          partTypes.has(part.type) &&
          'state' in part &&
          part.state === 'output-available' &&
          'output' in part,
      )
      .map((part) => (part as { toolCallId: string }).toolCallId);
    return (
      state.toolCallIds.every((id) => answered.includes(id)) &&
      digest(messages, state.toolCallIds, state.version) === state.digest
    );
  }

  return {
    isHumanToolName,
    sanitize,
    createContinuationState,
    isVerifiedContinuation,
  };
}
