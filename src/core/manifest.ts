import * as z from 'zod';
import { omitSealedFromJsonSchema } from './sealed.js';
import {
  taintPolicyOf,
  type TaintPolicy,
  type ToolAnnotations,
  type ToolCommand,
  type DefinedTool,
  type ToolContract,
  type ToolEffects,
  type ToolExecution,
  type ToolUi,
} from './tool.js';

export type JsonSchema = Record<string, unknown>;

export interface ManifestTool {
  name: string;
  execution: ToolExecution;
  input: JsonSchema;
  output?: JsonSchema;
  ui?: ToolUi;
  effects?: ToolEffects;
  command?: ToolCommand;
  availableOn?: readonly string[];
  outcome?: 'execution';
  annotations?: ToolAnnotations;
  taintPolicy?: TaintPolicy;
  /** The tool asks the user first: `always`, or `sometimes` (by a rule). */
  approval?: 'always' | 'sometimes';
  /** With prefetch: the paths it starts on (for `nitrolus check`). */
  prefetch?: { when: readonly string[] };
  /** Card actions: each one's input and result schemas. */
  actions?: Record<string, { input: JsonSchema; output?: JsonSchema }>;
  /** Only with `includeDescriptions`: model-facing text usually stays server-side. */
  description?: string;
}

/** What the client needs to know about every tool, as plain JSON. */
export interface Manifest {
  version: 1;
  tools: ManifestTool[];
}

/** A schema as JSON Schema, without its sealed fields. */
const toJsonSchema = (schema: z.ZodType): JsonSchema => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, {
    unrepresentable: 'any',
    override: omitSealedFromJsonSchema as never,
  }) as JsonSchema;
  return rest;
};

/**
 * The manifest for `tools`: schemas, where each runs, how it shows, what it
 * changes and its shortcut. Model descriptions are left out unless asked
 * for, since they're prompt material. Generate client types and labels from
 * it with `nitrolus generate`.
 */
export function createManifest(
  tools: readonly (DefinedTool | ToolContract)[],
  { includeDescriptions = false }: { includeDescriptions?: boolean } = {},
): Manifest {
  const names = new Set<string>();
  for (const { name } of tools) {
    if (names.has(name)) throw new Error(`Two tools are named "${name}"`);
    names.add(name);
  }
  return {
    version: 1,
    tools: tools.map((tool) => ({
      name: tool.name,
      // A contract without one runs on the server.
      execution: tool.execution ?? 'server',
      input: toJsonSchema(tool.input),
      ...(tool.output && { output: toJsonSchema(tool.output) }),
      ...(tool.ui && { ui: tool.ui }),
      ...(tool.effects && { effects: tool.effects }),
      ...(tool.command && { command: tool.command }),
      ...(tool.availableOn && { availableOn: tool.availableOn }),
      ...(tool.outcome && { outcome: tool.outcome }),
      ...(tool.annotations && { annotations: tool.annotations }),
      taintPolicy: taintPolicyOf(tool),
      ...('approval' in tool && tool.approval && { approval: typeof tool.approval === 'function' ? ('sometimes' as const) : ('always' as const) }),
      ...('prefetch' in tool && tool.prefetch && { prefetch: { when: tool.prefetch.when } }),
      ...('actions' in tool && tool.actions && {
        actions: Object.fromEntries(
          Object.entries((tool as DefinedTool).actions!).map(([name, action]) => [
            name,
            {
              input: toJsonSchema(action.input),
              ...(action.output && { output: toJsonSchema(action.output) }),
            },
          ]),
        ),
      }),
      ...(includeDescriptions && { description: tool.description }),
    })),
  };
}
