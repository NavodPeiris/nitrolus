import type { ModelMessage } from 'ai';
import * as z from 'zod';
import type { ComponentCatalog } from '../codegen/components.js';
import { createManifest, type ManifestTool } from '../core/manifest.js';
import { defineTool, type BuiltinComponent, type ToolCommand, type ToolUi } from '../core/tool.js';
import {
  blocksSchema,
  type BlockComponent,
  approvalResultSchema,
  approvalSchema,
  optionListResultSchema,
  optionListSchema,
  multiChoiceQuestionSchema,
  multiChoiceResultSchema,
  questionFlowResultSchema,
  questionFlowSchema,
  singleChoiceQuestionSchema,
  singleChoiceResultSchema,
  textInputQuestionSchema,
  textInputResultSchema,
  textPromptResultSchema,
  textPromptSchema,
  walkthroughProblem,
  walkthroughResultSchema,
  walkthroughSchema,
  WALKTHROUGH_LIMITS,
  type Walkthrough,
} from './schemas.js';

interface AskToolOptions {
  name: string;
  /** Model-facing: when to ask. */
  description: string;
  availableOn?: readonly string[];
  command?: ToolCommand;
}

const ask =
  <INPUT, OUTPUT>(
    component: BuiltinComponent,
    input: z.ZodType<INPUT>,
    output: z.ZodType<OUTPUT>,
  ) =>
  (options: AskToolOptions) =>
    defineTool<INPUT, OUTPUT>({
      ...options,
      input,
      output,
      execution: 'human',
      ui: { kind: 'builtin', component },
    });

/**
 * Tools that ask the user, each shown by a built-in UI with no client code.
 * The model writes the question as the tool input; the user's answer is the
 * output, verified by `verifiedHumanTools` before the turn continues.
 */
export const askTools = {
  /** Pick one or several options. Output: `{ selected: string[] }`. */
  optionList: ask('option-list', optionListSchema, optionListResultSchema),
  /** A short written answer. Output: `{ text }`. */
  textPrompt: ask('text-prompt', textPromptSchema, textPromptResultSchema),
  /** Approve or deny an action before it runs. Output: `{ decision }`. */
  approval: ask('approval', approvalSchema, approvalResultSchema),
  /** Several questions in steps. Output: `{ answers: { [stepId]: ids } }`. */
  questionFlow: ask('question-flow', questionFlowSchema, questionFlowResultSchema),
  /** One question, pick exactly one option. Output: `{ value }` (null if skipped). */
  singleChoice: ask('single-choice', singleChoiceQuestionSchema, singleChoiceResultSchema),
  /** One question, pick one or more options. Output: `{ values }` (null if skipped). */
  multiChoice: ask('multi-choice', multiChoiceQuestionSchema, multiChoiceResultSchema),
  /** One question answered in words. Output: `{ text }` (null if skipped). */
  textInput: ask('text-input', textInputQuestionSchema, textInputResultSchema),
};

/**
 * The tools that ask the user something and wait for the answer, as AB's
 * chat has them: `createChat` gives every chat these (`inputCollection`), on
 * every step, including the first step of a forced tool, so the model can
 * ask whatever it can't infer instead of guessing or asking in prose.
 */
export const inputCollectionTools = [
  askTools.singleChoice({
    name: 'single-choice-question',
    description:
      'Asks the user a single-choice question and waits for their answer. Use this any time you need the user to pick exactly one option from a short list.',
  }),
  askTools.multiChoice({
    name: 'multi-choice-question',
    description:
      'Asks the user a multi-choice question and waits for their answer. Use this any time you need the user to pick one or more options from a short list.',
  }),
  askTools.textInput({
    name: 'text-input-question',
    description:
      'Asks the user a free-text question and waits for their answer. Use this when the answer does not fit a short multiple-choice list.',
  }),
] as const;

/** Their names. */
export const INPUT_COLLECTION_TOOL_NAMES: readonly string[] = inputCollectionTools.map((tool) => tool.name);

let inputManifest: ManifestTool[] | undefined;
/** Their manifest entries: what a client knows them by when its own
 * manifest leaves them out. */
export const inputCollectionManifest = (): readonly ManifestTool[] => (inputManifest ??= createManifest([...inputCollectionTools]).tools);

/** How many of a tool's calls since the user's last message came back to fix. */
function sentBack(messages: ModelMessage[] | undefined, name: string) {
  if (!messages) return 0;
  const start = messages.findLastIndex((message) => message.role === 'user');
  let count = 0;
  for (const message of messages.slice(start + 1)) {
    if (message.role !== 'tool' || typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (part.type !== 'tool-result' || part.toolName !== name) continue;
      const output = part.output as { type?: string; value?: unknown };
      if (typeof output?.value === 'string' && output.value.includes(`call ${name} again`)) count++;
    }
  }
  return count;
}

/**
 * A code walkthrough, as AB has it: the chat model writes a short piece of
 * data code and the data after each step, and the chat plays it step by
 * step (a card that opens the player beside the thread). The walkthrough is
 * checked first; a problem goes back to the model to fix. `check` adds your
 * own, e.g. running the code against your data.
 */
export function walkthroughTool<CONTEXT = unknown>({
  name = 'code-walkthrough',
  description = 'Shows an animated step-by-step run of a short piece of data code (SQL, pandas, R), with the data after each step. ' +
    'Use it without being asked whenever they ask about or are unsure of a data concept (a JOIN, GROUP BY, a window function, ' +
    `a merge, a pivot, NULLs): build a tiny example (at most ${WALKTHROUGH_LIMITS.rows} rows, ${WALKTHROUGH_LIMITS.columns} columns) ` +
    'and walk through it. One clause or operation per line; steps in the order the engine runs them (SQL: FROM/JOIN, WHERE, ' +
    "GROUP BY, HAVING, SELECT, ORDER BY, LIMIT). Each step's data must follow exactly from the step before and show every column " +
    'the real result has; highlight the rows a step changes or adds. Not for code longer than a screen. Afterwards, a sentence or ' +
    'two on the key idea, without repeating the steps.',
  command,
  check,
  maxAttempts = 3,
}: {
  name?: string;
  description?: string;
  command?: ToolCommand;
  /** Your own check, after the built-in ones: a problem for the model to fix, or undefined. */
  check?: (walkthrough: Walkthrough, context: CONTEXT) => string | undefined | Promise<string | undefined>;
  /** Tries per reply: after this many walkthroughs sent back to fix, the
   * model is told to stop and explain in words, so it can't loop. */
  maxAttempts?: number;
} = {}) {
  return defineTool<Walkthrough, z.infer<typeof walkthroughResultSchema>, CONTEXT>({
    name,
    description,
    input: walkthroughSchema,
    output: walkthroughResultSchema,
    ...(command && { command }),
    ui: {
      kind: 'builtin',
      component: 'walkthrough',
      labels: { pending: 'Preparing a walkthrough...', done: 'Made a walkthrough', failed: "Couldn't make the walkthrough." },
    },
    execute: async (walkthrough, context) => {
      const problem = walkthroughProblem(walkthrough) ?? (await check?.(walkthrough, context));
      if (problem) {
        // Earlier tries in this reply that came back to fix.
        const tries = sentBack((context as { messages?: ModelMessage[] }).messages, name) + 1;
        if (tries >= maxAttempts)
          return { success: false, message: `${problem} That was the last try: don't call ${name} again in this reply. Explain it in words instead, using only data you were given or looked up; never make up rows or columns.` };
        return { success: false, message: `${problem} Fix it and call ${name} again.` };
      }
      return { success: true, ...walkthrough };
    },
    toModel: (output) =>
      output.success
        ? `The walkthrough is playing for the user (${output.steps.length} steps). Don't repeat the steps; add the key idea in a sentence or two.`
        : output.message,
  });
}

/**
 * Shows a server tool's output with a built-in UI. The output (or the part
 * at `from`) must match the component's schema, e.g. `planSchema`.
 */
export function builtinUi(
  component: Exclude<
    BuiltinComponent,
    'option-list' | 'text-prompt' | 'approval' | 'question-flow' | 'single-choice' | 'multi-choice' | 'text-input' | 'render' | 'artifact'
  >,
  /** `labels`: its line while it runs (and if it fails), before the card
   * shows, with `{{input.x}}` placeholders. `lookup`: its card shows only as
   * the reply's final result (see `ToolUi.lookup`). */
  options: { from?: string; display?: ToolUi['display']; labels?: ToolUi['labels']; lookup?: boolean } = {},
): ToolUi {
  return { kind: 'builtin', component, ...options };
}

/**
 * A tool the model uses to show things, composing built-in components from
 * a catalog you choose: a chart next to a table, citations under a plan.
 * The input is checked against each component's schema; the client renders
 * the blocks with no code of its own.
 *
 * `showTool({ name: 'show', components: ['chart', 'data-table', 'citations'] })`
 */
export function showTool(options: {
  name: string;
  description?: string;
  components: readonly BlockComponent[];
  maxBlocks?: number;
  availableOn?: readonly string[];
}) {
  const input = blocksSchema(options.components, options.maxBlocks);
  return defineTool({
    name: options.name,
    description:
      options.description ??
      `Shows information to the user as visual blocks (${options.components.join(', ')}) instead of long text. Use it for numbers, comparisons, sources and lists.`,
    input,
    output: input,
    ...(options.availableOn && { availableOn: options.availableOn }),
    ui: { kind: 'builtin', component: 'blocks', from: 'input' },
    execute: async (blocks) => blocks,
    toModel: (blocks) => `Shown to the user: ${blocks.blocks.map((block) => block.component).join(', ')}.`,
  });
}

/**
 * A tool that renders the app's own components, from the catalog
 * `nitrolus components` reads out of `@nitrolus.render` components. Each
 * component's props are checked against its schema on the server; the
 * client renders it with `componentRenderer` (as props stream in, if the
 * component allows it).
 */
export function renderTool(options: {
  catalog: ComponentCatalog;
  name?: string;
  description?: string;
  /** Only these components from the catalog. */
  components?: readonly string[];
  availableOn?: readonly string[];
}) {
  const names = Object.keys(options.catalog.components).filter((name) => !options.components || options.components.includes(name));
  if (!names.length) throw new Error('renderTool needs at least one component');
  const variants = names.map((name) =>
    z.object({
      component: z.literal(name),
      props: z.fromJSONSchema(options.catalog.components[name].props as never),
    }),
  );
  const input = (variants.length === 1 ? variants[0] : z.discriminatedUnion('component', variants as never)) as z.ZodType<{
    component: string;
    props: Record<string, unknown>;
  }>;
  const catalogText = names
    .map((name) => `${name}${options.catalog.components[name].description ? `: ${options.catalog.components[name].description}` : ''}`)
    .join('; ');
  return defineTool({
    name: options.name ?? 'render',
    description:
      options.description ??
      `Shows the user one of the app's components instead of text, when a card clearly beats prose. Components: ${catalogText}.`,
    input,
    output: input,
    ...(options.availableOn && { availableOn: options.availableOn }),
    ui: { kind: 'builtin', component: 'render', from: 'input' },
    execute: async (value) => value,
    toModel: (value) => `Shown to the user: ${value.component}.`,
  });
}
