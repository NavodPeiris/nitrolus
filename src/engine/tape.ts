import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import type { LanguageModelMiddleware, Tool, ToolSet } from 'ai';

/** One model call: what was asked, and what came back. */
export interface TapeStep {
  /** The prompt as the provider got it (messages, tools, settings). */
  request: { prompt: unknown; tools?: unknown; toolChoice?: unknown };
  /** For streamed calls: every part, in order. */
  parts?: LanguageModelV4StreamPart[];
  /** For generate calls: the result. */
  result?: Omit<LanguageModelV4GenerateResult, 'request' | 'response'>;
}

/**
 * A run as data: every model call and every tool result. Replaying it needs
 * no network and runs no tool, so a bug report becomes a test, and a prompt
 * change can be tried against real conversations (`forkModel`).
 */
export interface Tape {
  version: 1;
  steps: TapeStep[];
  /** Tool results by call id, recorded at the tool's boundary. */
  tools: Record<string, { tool: string; input: unknown; output?: unknown; error?: string }>;
}

export const emptyTape = (): Tape => ({ version: 1, steps: [], tools: {} });

const requestOf = (params: LanguageModelV4CallOptions): TapeStep['request'] => ({
  prompt: params.prompt,
  ...(params.tools && { tools: params.tools }),
  ...(params.toolChoice && { toolChoice: params.toolChoice }),
});

/** JSON-safe copy: errors become messages, dates become strings. */
const plain = <T>(value: T): T =>
  JSON.parse(
    JSON.stringify(value, (_, v) => (v instanceof Error ? { name: v.name, message: v.message } : v)),
  );

/**
 * Records every model call into `tape`. With `wrapLanguageModel`:
 * `wrapLanguageModel({ model, middleware: recordModel(tape) })`.
 */
export function recordModel(tape: Tape): LanguageModelMiddleware {
  return {
    specificationVersion: 'v4',
    async wrapGenerate({ doGenerate, params }) {
      const result = await doGenerate();
      const { request: _, response: __, ...rest } = result;
      tape.steps.push({ request: plain(requestOf(params)), result: plain(rest) });
      return result;
    },
    async wrapStream({ doStream, params }) {
      const result = await doStream();
      const step: TapeStep = { request: plain(requestOf(params)), parts: [] };
      tape.steps.push(step);
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream({
            transform(part, controller) {
              step.parts!.push(plain(part));
              controller.enqueue(part);
            },
          }),
        ),
      };
    },
  };
}

/** Wraps each tool's `execute` so its results land in `tape.tools`. */
export function recordTools<TOOLS extends ToolSet>(tools: TOOLS, tape: Tape): TOOLS {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      if (!tool.execute) return [name, tool];
      const execute = tool.execute;
      return [
        name,
        {
          ...tool,
          execute: async (input: unknown, options: { toolCallId: string }) => {
            try {
              const output = await (execute as (i: unknown, o: unknown) => Promise<unknown>)(input, options);
              tape.tools[options.toolCallId] = plain({ tool: name, input, output });
              return output;
            } catch (error) {
              tape.tools[options.toolCallId] = plain({ tool: name, input, error: String((error as Error)?.message ?? error) });
              throw error;
            }
          },
        } as Tool,
      ];
    }),
  ) as TOOLS;
}

/** Tools that return what the tape recorded and never run: by call id,
 * else (a live model's new ids) the first unused call of the same tool with
 * the same input. A call the tape doesn't have fails, so a changed run
 * shows up. */
export function replayTools<TOOLS extends ToolSet>(tools: TOOLS, tape: Tape): TOOLS {
  const used = new Set<string>();
  const find = (name: string, toolCallId: string, input: unknown) => {
    const byId = tape.tools[toolCallId];
    if (byId?.tool === name) return byId;
    const key = JSON.stringify(input);
    const match = Object.entries(tape.tools).find(
      ([id, recorded]) => !used.has(id) && recorded.tool === name && JSON.stringify(recorded.input) === key,
    );
    if (!match) return undefined;
    used.add(match[0]);
    return match[1];
  };
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      if (!tool.execute) return [name, tool];
      return [
        name,
        {
          ...tool,
          execute: async (input: unknown, { toolCallId }: { toolCallId: string }) => {
            const recorded = find(name, toolCallId, input);
            if (!recorded)
              throw new Error(`The tape has no result for ${name} call ${toolCallId}`);
            if (recorded.error !== undefined) throw new Error(recorded.error);
            return recorded.output;
          },
        } as Tool,
      ];
    }),
  ) as TOOLS;
}

const streamOf = (parts: LanguageModelV4StreamPart[]) =>
  new ReadableStream<LanguageModelV4StreamPart>({
    start(controller) {
      for (const part of parts) controller.enqueue(structuredClone(part));
      controller.close();
    },
  });

const generateFrom = (step: TapeStep): LanguageModelV4GenerateResult => {
  if (step.result) return structuredClone(step.result) as LanguageModelV4GenerateResult;
  // A streamed step asked for with generate: assemble the content.
  const content: LanguageModelV4GenerateResult['content'] = [];
  let finish: Extract<LanguageModelV4StreamPart, { type: 'finish' }> | undefined;
  const texts = new Map<string, { type: 'text'; text: string }>();
  for (const part of step.parts ?? []) {
    if (part.type === 'text-start') {
      const text = { type: 'text' as const, text: '' };
      texts.set(part.id, text);
      content.push(text);
    } else if (part.type === 'text-delta') texts.get(part.id)!.text += part.delta;
    else if (part.type === 'tool-call') content.push(part);
    else if (part.type === 'finish') finish = part;
  }
  return {
    content,
    finishReason: finish?.finishReason ?? { unified: 'stop', raw: undefined },
    usage: finish?.usage ?? {
      inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 0, text: 0, reasoning: 0 },
    },
    warnings: [],
  };
};

export interface ReplayOptions {
  /** Steps from this index on go to `live` instead of the tape: a fork. */
  atStep?: number;
  /** The model a fork continues with. */
  live?: LanguageModelV4;
  /** Called when a replayed step's prompt differs from the recorded one,
   * e.g. because the system prompt changed. Default: ignore. */
  onDrift?: (step: number, recorded: TapeStep['request'], now: TapeStep['request']) => void;
}

/**
 * A model that answers from the tape, step by step, with no network. With
 * `atStep` and `live`, the steps before `atStep` come from the tape and the
 * rest from `live`: a fork, to try a new prompt on a real conversation.
 */
export function replayModel(tape: Tape, options: ReplayOptions = {}): LanguageModelV4 {
  let index = 0;
  const next = (params: LanguageModelV4CallOptions) => {
    const at = index++;
    if (options.atStep !== undefined && at >= options.atStep) return { at, live: true as const };
    const step = tape.steps[at];
    if (!step) throw new Error(`The tape has ${tape.steps.length} steps; step ${at + 1} was asked for`);
    const now = plain(requestOf(params));
    if (options.onDrift && JSON.stringify(now) !== JSON.stringify(step.request))
      options.onDrift(at, step.request, now);
    return { at, step };
  };
  const liveModel = () => {
    if (!options.live) throw new Error('A fork needs a live model');
    return options.live;
  };
  return {
    specificationVersion: 'v4',
    provider: options.live?.provider ?? 'nitrolus-tape',
    modelId: options.live?.modelId ?? 'replay',
    supportedUrls: options.live?.supportedUrls ?? {},
    async doGenerate(params) {
      const turn = next(params);
      if ('live' in turn) return liveModel().doGenerate(params);
      return generateFrom(turn.step);
    },
    async doStream(params) {
      const turn = next(params);
      if ('live' in turn) return liveModel().doStream(params);
      if (turn.step.parts) return { stream: streamOf(turn.step.parts) };
      const result = generateFrom(turn.step);
      return {
        stream: streamOf([
          { type: 'stream-start', warnings: [] },
          ...result.content.flatMap((part, i): LanguageModelV4StreamPart[] =>
            part.type === 'text'
              ? [
                  { type: 'text-start', id: `t${i}` },
                  { type: 'text-delta', id: `t${i}`, delta: part.text },
                  { type: 'text-end', id: `t${i}` },
                ]
              : [part as LanguageModelV4StreamPart],
          ),
          { type: 'finish', finishReason: result.finishReason, usage: result.usage },
        ]),
      };
    },
  };
}

/** What a step said and did, for comparing two runs. */
export interface StepSummary {
  text: string;
  toolCalls: { tool: string; input: unknown }[];
}

const summarize = (step: TapeStep): StepSummary => {
  const result = generateFrom(step);
  return {
    text: result.content
      .filter((part) => part.type === 'text')
      .map((part) => (part as { text: string }).text)
      .join(''),
    toolCalls: result.content
      .filter((part) => part.type === 'tool-call')
      .map((part) => {
        const call = part as { toolName: string; input: string };
        let input: unknown = call.input;
        try {
          input = JSON.parse(call.input);
        } catch {
          // Keep the raw text.
        }
        return { tool: call.toolName, input };
      }),
  };
};

export interface TapeDiff {
  same: boolean;
  steps: { step: number; before?: StepSummary; after?: StepSummary }[];
}

/** The steps where two runs said or did something different. */
export function diffTapes(before: Tape, after: Tape): TapeDiff {
  const steps: TapeDiff['steps'] = [];
  const count = Math.max(before.steps.length, after.steps.length);
  for (let step = 0; step < count; step++) {
    const a = before.steps[step] && summarize(before.steps[step]);
    const b = after.steps[step] && summarize(after.steps[step]);
    if (JSON.stringify(a) !== JSON.stringify(b)) steps.push({ step, before: a, after: b });
  }
  return { same: steps.length === 0, steps };
}
