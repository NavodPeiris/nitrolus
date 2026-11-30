import { stepCountIs, streamText, type LanguageModel } from 'ai';
import * as z from 'zod';
import { defineTool, toolSet, type DefinedTool, type ToolLabels } from '../core/tool.js';

/** What a helper did: its answer, and each tool call it made (shown as
 * steps of their own in the chat). */
export interface HelperOutput {
  text: string;
  calls: { id: string; name: string; input: unknown; status: 'running' | 'done' | 'failed'; error?: string }[];
  steps: number;
  /** False while it's still working (preliminary results). */
  done: boolean;
}

const helperOutput = z.object({
  text: z.string(),
  calls: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      input: z.unknown(),
      status: z.enum(['running', 'done', 'failed']),
      error: z.string().optional(),
    }),
  ),
  steps: z.number(),
  done: z.boolean(),
});

export interface HelperOptions<INPUT, CONTEXT> {
  /** The tool's name, e.g. `returns-specialist`. */
  name: string;
  /** When the main agent should hand a job over, for the model. */
  description: string;
  /** What the main agent sends; by default `{ task }`. */
  input?: z.ZodType<INPUT>;
  /** The job as the helper reads it; by default the `task` field. */
  task?: (input: INPUT) => string;
  model: LanguageModel;
  /** The helper's own instructions. */
  system: string | ((input: INPUT, context: CONTEXT) => string);
  /** The helper's own tools, bound to the main turn's tool context. */
  tools?: readonly DefinedTool<any, any, CONTEXT>[];
  /** Most steps the helper may take. Default 8. */
  maxSteps?: number;
  /** The steps line while it works and once done, e.g.
   * `{ pending: 'Returns specialist is checking', done: 'Returns specialist checked', failed: ... }`. */
  labels?: ToolLabels;
  /** What the main agent reads of the helper's work: its answer by default. */
  toModel?: (output: HelperOutput) => string;
}

/**
 * A specialist the main agent hands a job to, as a tool: it runs with its
 * own instructions, model and tools, and reports back to the main agent,
 * which stays the voice the user talks to. Its tool calls show as steps in
 * the chat while it works. Stopping the main reply stops it, and its tools
 * run with the same context (and permission checks) as the main agent's.
 *
 * ```ts
 * const returns = helperAgent({
 *   name: 'returns-specialist',
 *   description: 'Handles return and refund questions about an order.',
 *   model: openai('gpt-5-mini'),
 *   system: 'You check return eligibility. Report what you found in two sentences.',
 *   tools: [orderLookup, returnPolicy],
 * });
 * createChat({ tools: [returns, ...], ... });
 * ```
 */
export function helperAgent<INPUT = { task: string }, CONTEXT = unknown>(
  options: HelperOptions<INPUT, CONTEXT>,
): DefinedTool<INPUT, HelperOutput, CONTEXT> {
  const input = (options.input ?? z.object({ task: z.string().describe('The job, with everything the helper needs to know') })) as z.ZodType<INPUT>;
  const task = options.task ?? ((value: INPUT) => (value as { task?: string }).task ?? JSON.stringify(value));
  const label = options.name.replace(/[-_]+/g, ' ');
  return defineTool<INPUT, HelperOutput, CONTEXT>({
    name: options.name,
    description: options.description,
    input,
    output: helperOutput as z.ZodType<HelperOutput>,
    ui: {
      kind: 'activity',
      innerCalls: true,
      labels: options.labels ?? { pending: `Asking the ${label}`, done: `Asked the ${label}`, failed: `The ${label} couldn't finish` },
    },
    toModel: options.toModel ?? ((output) => output.text || '(The helper gave no answer.)'),
    execute: async function* (value, context) {
      const { signal, toolCallId: _id, messages: _messages, prefetched: _prefetched, ...own } = context;
      const tools = toolSet(options.tools ?? [], own as CONTEXT);
      const result = streamText({
        model: options.model,
        system: typeof options.system === 'function' ? options.system(value, own as CONTEXT) : options.system,
        prompt: task(value),
        tools,
        stopWhen: stepCountIs(options.maxSteps ?? 8),
        abortSignal: signal,
      });
      const output: HelperOutput = { text: '', calls: [], steps: 0, done: false };
      const snapshot = (): HelperOutput => ({ ...output, calls: output.calls.map((call) => ({ ...call })) });
      for await (const part of result.fullStream) {
        switch (part.type) {
          case 'tool-call':
            output.calls.push({ id: part.toolCallId, name: part.toolName, input: part.input, status: 'running' });
            yield snapshot();
            break;
          case 'tool-result':
          case 'tool-error': {
            const call = output.calls.find((each) => each.id === part.toolCallId);
            if (call) {
              call.status = part.type === 'tool-result' ? 'done' : 'failed';
              if (part.type === 'tool-error') call.error = String((part.error as Error)?.message ?? part.error);
            }
            yield snapshot();
            break;
          }
          case 'text-delta':
            output.text += part.text;
            break;
          case 'finish-step':
            output.steps++;
            break;
          case 'error':
            throw part.error;
          case 'abort':
            throw new DOMException('The helper was stopped', 'AbortError');
        }
      }
      output.done = true;
      yield snapshot();
    },
  });
}
