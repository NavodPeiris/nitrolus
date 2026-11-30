import { asSchema, jsonSchema, tool as sdkTool, type JSONSchema7, type ModelMessage, type Tool } from 'ai';
import type * as z from 'zod';
import { prefetcher, type ToolPrefetch } from './prefetch.js';
import { refFor } from './ref.js';
import { hasSealed, withoutSealed } from './sealed.js';

type JSONSchema7Definition = JSONSchema7 | boolean;

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** Trim model-facing schema noise; the original schema validator stays attached. */
export function leanJsonSchema(schema: JSONSchema7): JSONSchema7 {
  const clean = (node: JSONSchema7Definition): JSONSchema7Definition => {
    if (typeof node !== 'object' || node === null) return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === '$schema') continue;
      if (key === 'minimum' && value === -MAX_SAFE) continue;
      if (key === 'maximum' && value === MAX_SAFE) continue;
      if (key === 'pattern' && node.format === 'uuid') continue;
      out[key] = cleanValue(value);
    }
    return out as JSONSchema7;
  };
  const cleanValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(cleanValue);
    if (value && typeof value === 'object')
      return clean(value as JSONSchema7Definition);
    return value;
  };
  return clean(schema) as JSONSchema7;
}

/** Where a tool runs. `human` tools have no executor: the user answers them,
 * and the server verifies the answer before the turn continues. `client`
 * tools run in the browser. */
export type ToolExecution = 'server' | 'client' | 'human';

/** An activity line's text for each state of one call. Placeholders like
 * `{{input.query}}` and `{{output.title}}` are filled from the call, so
 * several calls to one tool read differently. */
export interface ToolLabels {
  pending: string;
  done: string;
  failed: string;
}

/** The tool UIs nitrolus ships (`nitrolus/ui`). */
export type BuiltinComponent =
  | 'option-list'
  | 'text-prompt'
  | 'approval'
  | 'question-flow'
  /** One question, the way AB asks: pick one, pick several, or type. */
  | 'single-choice'
  | 'multi-choice'
  | 'text-input'
  /** A step-by-step run of a short piece of data code, with the data after each step. */
  | 'walkthrough'
  | 'plan'
  | 'link-list'
  | 'data-table'
  | 'stats'
  | 'chart'
  | 'citations'
  | 'code-diff'
  | 'image-gallery'
  | 'blocks'
  /** The app's own components, from a `renderTool` catalog. */
  | 'render'
  /** A generated HTML artifact (`nitrolus/artifacts`). */
  | 'artifact';

/** A tool's `/` shortcut and how the message box's menu shows it. */
export interface ToolCommand {
  /** Typed after `/`, e.g. `rows`. */
  slash: string;
  /** What it does, beside its name in the menu. */
  hint?: string;
  /** A `nitrolus/ui` icon name (`table`, `question`, `sparkle`, ...); by default
   * one that fits the tool's UI. */
  icon?: string;
  /** The icon's colour; by default each command gets its own. */
  tone?: 'neutral' | 'brand' | 'success' | 'warning' | 'error' | 'info' | 'accent';
}

export interface ToolUi {
  /** `activity`: one status line from `labels`, no client code needed.
   * `builtin`: a component from `nitrolus/ui`, no client code needed.
   * `card`: the app registers a renderer. `hidden`: nothing is shown. */
  kind: 'activity' | 'builtin' | 'card' | 'hidden';
  /** For `builtin`: which component. */
  component?: BuiltinComponent;
  /** For `builtin`: where its props are in the call, e.g. `output.table`.
   * Defaults to `input` for tools the user answers and `output` otherwise. */
  from?: string;
  labels?: ToolLabels;
  /** Activity lines fold into one group unless a tool is `standalone`. */
  display?: 'grouped' | 'standalone';
  /** A lookup (a fetch, a search, a query run on the way to an answer): its
   * card shows only as the reply's final result. While the reply streams, or
   * when a later call shows another tool's card or asks a question, it stays
   * a line in the steps, as AB shows its research. */
  lookup?: boolean;
  /** The tool runs other tools (code mode): the calls in its `output.calls`
   * (`{ id, name, input, status }`) show as steps of their own. */
  innerCalls?: boolean;
}

export interface ToolEffects {
  /** Data a finished call changed, as tags such as `bookmarks` or
   * `bookmark-list:{{output.listId}}`. The client maps tags to the queries
   * to refresh. A tag whose placeholder has no value is skipped; an object
   * tag applies only `when` its paths have those values, and not `unless`. */
  invalidates: EffectTag[];
}

/** An effect tag, or one with conditions on the call, e.g.
 * `{ tag: 'decks', when: { 'output.success': true }, unless: { 'output.action': 'list' } }`. */
export type EffectTag =
  | string
  | { tag: string; when?: Record<string, unknown>; unless?: Record<string, unknown> };

/** Everything about a tool that isn't code: what the manifest carries to the
 * client. */
export interface ToolContract<INPUT = unknown, OUTPUT = unknown> {
  name: string;
  description: string;
  input: z.ZodType<INPUT>;
  /** Declare it to get a typed output on the client. */
  output?: z.ZodType<OUTPUT>;
  execution?: ToolExecution;
  ui?: ToolUi;
  effects?: ToolEffects;
  /** A chat-box shortcut, e.g. `/bookmark`, with how it shows in the `/` menu. */
  command?: ToolCommand;
  /** Page kinds the tool is offered on; everywhere when omitted. This is
   * visibility only: `execute` still checks permission. */
  availableOn?: readonly string[];
  /** `execution`: whether the turn achieved this tool's job is decided by
   * the call finishing, never by the model's text. The engine reports it to
   * `onTurnEnd` as `outcomes`. */
  outcome?: 'execution';
  /** What the tool does to the world, as in MCP's annotations. Used for the
   * taint policy and for speculative `prefetch`. */
  annotations?: ToolAnnotations;
  /** `untrusted`: the output carries content from outside (web pages,
   * uploaded documents, other servers). Once such content is in a step's
   * context, the step's calls are tainted, and each tool's `taintPolicy`
   * applies. */
  source?: 'trusted' | 'untrusted';
  /** What a tainted call to this tool does: run (`allow`), wait for the
   * user's approval (`approve`) or fail (`deny`). Defaults to `approve` for
   * `destructive` or `openWorld` tools and `allow` otherwise. */
  taintPolicy?: TaintPolicy;
}

export interface ToolAnnotations {
  readOnly?: boolean;
  destructive?: boolean;
  idempotent?: boolean;
  /** Reaches outside the app: sends email, posts, calls third parties. */
  openWorld?: boolean;
}

export type TaintPolicy = 'allow' | 'approve' | 'deny';

/** The policy a tainted call to `tool` follows. */
export const taintPolicyOf = (tool: Pick<ToolContract, 'taintPolicy' | 'annotations'>): TaintPolicy =>
  tool.taintPolicy ??
  (tool.annotations?.destructive || tool.annotations?.openWorld ? 'approve' : 'allow');

/** What a tool action gets besides its input. */
export interface ToolActionContext<OUTPUT, CONTEXT> {
  /** The call's stored output, sealed fields included. */
  output: OUTPUT;
  toolCallId: string;
  context: CONTEXT;
  /** Replaces the stored output, e.g. to record that a quiz was answered.
   * Checked against the tool's `output` schema. */
  update(output: OUTPUT): void;
}

/** A button on a tool's card that runs on the server against the call's
 * stored output, e.g. grading a quiz without the answers leaving the server. */
export interface ToolAction<INPUT = any, OUTPUT = any, CONTEXT = any> {
  input: z.ZodType<INPUT>;
  /** The result's schema: checked on the server, typed on the client.
   * Sealed fields in it stay on the server. */
  output?: z.ZodType;
  run(input: INPUT, ctx: ToolActionContext<OUTPUT, CONTEXT>): Promise<unknown>;
}

/** A tool's actions, each typed from its own input schema. */
export type ToolActions<ACTIONS, OUTPUT, CONTEXT> = {
  [NAME in keyof ACTIONS]: ToolAction<ACTIONS[NAME], OUTPUT, CONTEXT>;
};

export interface ToolDefinition<INPUT, OUTPUT, CONTEXT, ACTIONS = Record<string, any>>
  extends ToolContract<INPUT, OUTPUT> {
  /** Runs a `server` tool. Omit for `human` and `client` tools. Its result
   * is checked against `output`'s type, not used to infer it. */
  execute?: (
    input: INPUT,
    context: CONTEXT & {
      signal?: AbortSignal;
      /** This call's id: stable across retries, so writes can be idempotent. */
      toolCallId?: string;
      /** The conversation as the model has it at this call, this reply's
       * earlier steps included (e.g. to count earlier attempts). */
      messages?: ModelMessage[];
      /** With `prefetch`: the early work, reused when the input matched. */
      prefetched?: Promise<any>;
    },
  ) => Promise<NoInfer<OUTPUT>> | AsyncIterable<NoInfer<OUTPUT>>;
  /** Starts work before the input has finished streaming. Only for tools
   * annotated `readOnly` and `idempotent`. */
  prefetch?: ToolPrefetch<NoInfer<INPUT>, NoInfer<CONTEXT>>;
  /** What the model sees of the output. The client still gets the whole
   * output, minus sealed fields. Defaults to the output as JSON without its
   * sealed fields; a `toModel` gets them and decides itself. */
  toModel?: (output: NoInfer<OUTPUT>) => string;
  /** Ask the user before running: `true` always, or a rule over the input
   * and the tool's context, e.g. only for big orders:
   * `approval: (input, ctx) => ctx.price(input) > 500`. The call waits in
   * `awaiting-approval` and the server accepts only the approval it issued.
   * A tainted call of an `approve` tool asks whatever the rule says. */
  approval?: boolean | ((input: NoInfer<INPUT>, context: NoInfer<CONTEXT>) => boolean | Promise<boolean>);
  /** Store the output by reference: the model gets a short `summary` and a
   * ref, and reads more with the `inspect` tool, which `createChat` adds.
   * For large outputs (result sets, documents) that would fill the context.
   * The client still gets the whole output. */
  byRef?: { summary: (output: NoInfer<OUTPUT>) => string };
  /** Card buttons that act on the stored output, called through
   * `createChat().action`:
   * `grade: { input: z.object({ choice: z.number() }), run: async ({ choice }, { output }) => ... }` */
  actions?: ToolActions<ACTIONS, NoInfer<OUTPUT>, NoInfer<CONTEXT>>;
}

export interface DefinedTool<INPUT = any, OUTPUT = any, CONTEXT = any>
  extends ToolDefinition<INPUT, OUTPUT, CONTEXT> {
  readonly execution: ToolExecution;
  /** The AI SDK tool for one request, with `context` closed over. */
  bind(context: CONTEXT): Tool<INPUT, OUTPUT>;
}

/**
 * One tool, defined once: its schema, where it runs, how it shows, what data
 * it changes and its shortcut. The server binds it per request; the manifest
 * carries the rest to the client, so the client never restates it.
 */
export function defineTool<INPUT, OUTPUT, CONTEXT = unknown, ACTIONS = {}>(
  definition: ToolDefinition<INPUT, OUTPUT, CONTEXT, ACTIONS>,
): DefinedTool<INPUT, OUTPUT, CONTEXT> {
  const execution =
    definition.execution ?? (definition.execute ? 'server' : 'human');
  if (execution === 'server' && !definition.execute)
    throw new Error(`Tool "${definition.name}" runs on the server but has no execute`);
  if (definition.approval && execution !== 'server')
    throw new Error(`Tool "${definition.name}" asks for approval, so it must run on the server`);
  if (execution !== 'server' && definition.execute)
    throw new Error(`Tool "${definition.name}" is a ${execution} tool and must not have execute`);
  if (definition.prefetch && !(definition.annotations?.readOnly && definition.annotations?.idempotent))
    throw new Error(`Tool "${definition.name}" has prefetch, so it must be annotated readOnly and idempotent`);

  return {
    ...definition,
    execution,
    bind(context) {
      const { execute, output } = definition;
      const { byRef, approval } = definition;
      const early = definition.prefetch && prefetcher(definition.name, definition.prefetch, context);
      const toModel =
        definition.toModel ??
        (output && hasSealed(output)
          ? (value: OUTPUT) => JSON.stringify(withoutSealed(output, value))
          : undefined);
      const inputSchema = asSchema(definition.input);
      const config = {
        description: definition.description,
        inputSchema: jsonSchema<INPUT>(
          async () => leanJsonSchema(await inputSchema.jsonSchema),
          inputSchema.validate && { validate: inputSchema.validate },
        ),
        ...(definition.output && { outputSchema: definition.output }),
        ...(execute && {
          execute: (input: INPUT, options: { abortSignal?: AbortSignal; toolCallId: string; messages?: ModelMessage[] }) =>
            execute(input, {
              ...context,
              signal: options.abortSignal,
              toolCallId: options.toolCallId,
              ...(options.messages && { messages: options.messages }),
              ...(early && { prefetched: early.take(options.toolCallId, input, options.abortSignal) }),
            }),
        }),
        ...(early && { onInputStart: early.onInputStart, onInputDelta: early.onInputDelta }),
        ...(approval !== undefined && {
          needsApproval: typeof approval === 'function' ? (input: INPUT) => approval(input, context) : approval,
        }),
        ...(byRef
          ? {
              toModelOutput: ({ toolCallId, output }: { toolCallId: string; output: OUTPUT }) => ({
                type: 'json' as const,
                value: refFor(toolCallId, byRef.summary(output)) as never,
              }),
            }
          : toModel && {
              toModelOutput: ({ output }: { output: OUTPUT }) => ({
                type: 'text' as const,
                value: toModel(output),
              }),
            }),
      };
      return sdkTool(config as Tool<INPUT, OUTPUT>);
    },
  };
}

/**
 * The tools offered for one request: those available on `pageKind`, bound
 * to `context`. Every tool stays in the set on every step, so the prompt
 * prefix (tool definitions first) stays cacheable.
 */
export function toolSet<CONTEXT>(
  tools: readonly DefinedTool<any, any, CONTEXT>[],
  context: CONTEXT,
  pageKind?: string,
): Record<string, Tool> {
  return Object.fromEntries(
    tools
      .filter(
        (tool) =>
          !tool.availableOn || (pageKind && tool.availableOn.includes(pageKind)),
      )
      .map((tool) => [tool.name, tool.bind(context)]),
  );
}

/** The names of the tools the user answers. */
export function humanToolNames(tools: readonly DefinedTool[]): string[] {
  return tools.filter((tool) => tool.execution === 'human').map((t) => t.name);
}
