import * as z from 'zod';
import type { ComponentCatalog } from '../codegen/components.js';
import { defineTool, type BuiltinComponent, type ToolUi } from '../core/tool.js';
import {
  blocksSchema,
  type BlockComponent,
  approvalResultSchema,
  approvalSchema,
  optionListResultSchema,
  optionListSchema,
  questionFlowResultSchema,
  questionFlowSchema,
  textPromptResultSchema,
  textPromptSchema,
} from './schemas.js';

interface AskToolOptions {
  name: string;
  /** Model-facing: when to ask. */
  description: string;
  availableOn?: readonly string[];
  command?: { slash: string; hint?: string };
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
};

/**
 * Shows a server tool's output with a built-in UI. The output (or the part
 * at `from`) must match the component's schema, e.g. `planSchema`.
 */
export function builtinUi(
  component: Exclude<BuiltinComponent, 'option-list' | 'text-prompt' | 'approval' | 'question-flow' | 'render' | 'artifact'>,
  options: { from?: string; display?: ToolUi['display'] } = {},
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
