import type {
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from '@ai-sdk/provider';
import { parsePartialJson, type LanguageModelMiddleware } from 'ai';
import type * as z from 'zod';
import { childSchema, newlyComplete, toPointer, type JsonPath } from '../core/partial.js';
import type { DefinedTool } from '../core/tool.js';

/** A check on one input field while the call streams: `true`, or the
 * problem to tell the model. */
export type StreamingGuard = (value: unknown) => true | string;

export interface Violation {
  tool: string;
  /** The field, as a JSON pointer: `/lessonId`. */
  path: string;
  message: string;
  /** How much of the call's input had streamed when it was stopped. */
  inputChars: number;
  /** Whether the step is run again (false once retries run out). */
  retried: boolean;
}

export interface FailFastOptions {
  tools: readonly DefinedTool[];
  /** Checks that need request data, by tool and JSON pointer (`*` matches
   * any key or index): `{ complete: { '/lessonId': (id) => allowed.has(id) || 'Unknown lesson' } }`,
   * `{ curate: { '/steps/*\/lessonId': ... } }` */
  guards?: Record<string, Record<string, StreamingGuard>>;
  /** Times a step is re-run after a stopped call. Default 2. After that,
   * calls stream to the end and fail the usual way. */
  maxRetries?: number;
  onViolation?: (violation: Violation) => void;
}

/** The values in `subtree` (at `base`) that a guard pattern points at. */
function guardTargets(pattern: string, base: JsonPath, subtree: unknown): unknown[] {
  const segments = pattern.split('/').slice(1);
  if (segments.length < base.length) return [];
  for (let i = 0; i < base.length; i++) if (segments[i] !== '*' && segments[i] !== String(base[i])) return [];
  let nodes: unknown[] = [subtree];
  for (const segment of segments.slice(base.length)) {
    nodes = nodes.flatMap((node) => {
      if (!node || typeof node !== 'object') return [];
      if (segment === '*') return Object.values(node);
      const child = (node as Record<string, unknown>)[segment];
      return child === undefined ? [] : [child];
    });
  }
  return nodes;
}

/**
 * Stops a tool call as soon as one of its fields is invalid, instead of
 * after the model has written all of it. Each value, at any depth, is
 * checked against its part of the tool's schema (and `guards`) the moment
 * it is complete; on
 * the first problem the provider request is cancelled, the partial call is
 * dropped, and the step runs again with the problem as a reminder.
 *
 * Tool-input parts are held back until the call is complete, so the client
 * never sees a call that's later dropped. Text streams as usual.
 */
export function failFast(options: FailFastOptions): LanguageModelMiddleware {
  const schemas = new Map(options.tools.map((tool) => [tool.name, tool.input]));
  const maxRetries = options.maxRetries ?? 2;

  /** The first problem among the values of `json` that are complete. */
  async function check(tool: string, json: string, done: boolean, checked: Set<string>) {
    const { value, state } = await parsePartialJson(json);
    if (!value || typeof value !== 'object') return undefined;
    const guards = Object.entries(options.guards?.[tool] ?? {});
    for (const found of newlyComplete(value, done || state === 'successful-parse', checked)) {
      let schema: z.ZodType | undefined = schemas.get(tool);
      for (const key of found.path) schema = childSchema(schema, key);
      const pointer = toPointer(found.path);
      if (schema) {
        const parsed = schema.safeParse(found.value);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          return {
            path: pointer + (issue?.path.length ? `/${issue.path.join('/')}` : ''),
            message: issue?.message ?? 'Invalid value',
          };
        }
      }
      for (const [pattern, guard] of guards)
        for (const target of guardTargets(pattern, found.path, found.value)) {
          const verdict = guard(target);
          if (typeof verdict === 'string') return { path: pattern, message: verdict };
        }
    }
    return undefined;
  }

  return {
    specificationVersion: 'v4',
    async wrapStream({ doStream, params, model }) {
      const first = await doStream();
      let retries = 0;
      let current: LanguageModelV4StreamResult = first;
      let text = '';

      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        async start(controller) {
          let started = false;
          for (;;) {
            const reader = current.stream.getReader();
            const calls = new Map<string, { tool: string; json: string; parts: LanguageModelV4StreamPart[]; checked: Set<string>; open: boolean }>();
            let stopped: { tool: string; path: string; message: string; inputChars: number } | undefined;
            try {
              for (;;) {
                const { done, value: part } = await reader.read();
                if (done) break;
                if (part.type === 'stream-start') {
                  if (!started) controller.enqueue(part);
                  started = true;
                  continue;
                }
                if (part.type === 'tool-input-start') {
                  const watched = schemas.has(part.toolName) || !!options.guards?.[part.toolName];
                  calls.set(part.id, { tool: part.toolName, json: '', parts: [part], checked: new Set(), open: watched && retries < maxRetries });
                  if (!watched || retries >= maxRetries) {
                    calls.get(part.id)!.parts = [];
                    controller.enqueue(part);
                  }
                  continue;
                }
                const call = 'id' in part && part.id ? calls.get(part.id) : undefined;
                if (part.type === 'tool-input-delta' && call) {
                  call.json += part.delta;
                  if (!call.open) {
                    controller.enqueue(part);
                    continue;
                  }
                  call.parts.push(part);
                  const problem = await check(call.tool, call.json, false, call.checked);
                  if (problem) {
                    stopped = { tool: call.tool, ...problem, inputChars: call.json.length };
                    break;
                  }
                  continue;
                }
                if (part.type === 'tool-input-end' && call) {
                  if (call.open) {
                    const problem = await check(call.tool, call.json, true, call.checked);
                    if (problem) {
                      stopped = { tool: call.tool, ...problem, inputChars: call.json.length };
                      break;
                    }
                    call.parts.forEach((held) => controller.enqueue(held));
                  }
                  calls.delete(part.id);
                  controller.enqueue(part);
                  continue;
                }
                if (part.type === 'text-delta') text += part.delta;
                controller.enqueue(part);
              }
            } catch (error) {
              controller.enqueue({ type: 'error', error });
              controller.close();
              return;
            }

            if (!stopped) {
              controller.close();
              return;
            }
            await reader.cancel().catch(() => undefined);
            retries++;
            options.onViolation?.({ ...stopped, retried: true });
            const prompt: LanguageModelV4Prompt = [
              ...params.prompt,
              ...(text ? [{ role: 'assistant' as const, content: [{ type: 'text' as const, text }] }] : []),
              {
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: `<system-reminder>Your call to ${stopped.tool} was stopped: ${stopped.path.slice(1).replaceAll('/', '.')} is invalid (${stopped.message}). Continue, and call it again with a valid value.</system-reminder>`,
                  },
                ],
              },
            ];
            try {
              current = await model.doStream({ ...params, prompt });
            } catch (error) {
              controller.enqueue({ type: 'error', error });
              controller.close();
              return;
            }
          }
        },
        cancel() {
          return current.stream.cancel().catch(() => undefined);
        },
      });

      return { ...first, stream };
    },
  };
}
