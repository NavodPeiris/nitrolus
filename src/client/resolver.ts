import { inputCollectionManifest } from '../builtins/tools.js';
import type { Manifest, ManifestTool } from '../core/manifest.js';
import { labelFor, toolStatus, type ToolStatus } from '../core/status.js';
import { fillTemplate, readPath } from '../core/template.js';

/** One tool call, in the same shape for every tool. */
export interface ToolCall<INPUT = unknown, OUTPUT = unknown> {
  name: string;
  toolCallId: string;
  status: ToolStatus;
  /** Partial while the model is still writing it. */
  input: Partial<INPUT> | undefined;
  output: OUTPUT | undefined;
  errorText: string | undefined;
  /** The manifest's label for this call's status, filled from the call. */
  label: string | undefined;
  /** Answers a `human` tool; undefined for other tools or once answered. */
  answer: ((output: OUTPUT) => void) | undefined;
  /** Approves or denies a call waiting for approval (a tainted call, or a
   * tool that always asks); undefined otherwise. */
  approve: ((approved: boolean, reason?: string) => void) | undefined;
  /** Asks for a failed call again (the chat offers it on its latest reply);
   * undefined otherwise. */
  retry?: () => void;
}

/** A tool part from an AI SDK `UIMessage`. */
export interface ToolPartLike {
  type: string;
  toolCallId?: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  approval?: { id: string; approved?: boolean; reason?: string };
}

/** Called when the user asks for a failed call again. */
export type OnRetry = (call: { name: string; toolCallId: string; input: unknown }) => void;

/** Called when the user answers an approval request. */
export type OnApprove = (approval: { id: string; approved: boolean; reason?: string }) => void;

/** What to show for one tool part, whatever the UI framework. */
export type ToolView =
  /** The app's own renderer for this tool. */
  | { kind: 'custom'; call: ToolCall }
  /** A call waiting for the user's approval. */
  | { kind: 'approval'; call: ToolCall; toolName: string; input: unknown }
  /** A built-in component with its props. */
  | { kind: 'builtin'; call: ToolCall; component: string; props: unknown }
  /** One status line. */
  | { kind: 'activity'; call: ToolCall; label: string }
  /** A tool with nothing better: its name and status. */
  | { kind: 'fallback'; call: ToolCall }
  /** Nothing at all. */
  | { kind: 'hidden'; call: ToolCall };

/** The tool name of a tool part, or undefined for other parts. */
export function toolNameOf(part: ToolPartLike): string | undefined {
  if (part.type === 'dynamic-tool') return part.toolName;
  return part.type.startsWith('tool-') ? part.type.slice(5) : undefined;
}

/**
 * Decides how each tool part shows, from the manifest, for any UI
 * framework: Vue, Svelte, Solid or plain DOM render the `ToolView` it
 * returns; the React registry is built on it.
 */
export function createToolResolver(
  manifest: Manifest,
  {
    hasCustom = () => false,
    hasBuiltin = () => true,
    labels = {},
  }: {
    /** Whether the app renders this tool itself. */
    hasCustom?: (name: string) => boolean;
    /** Whether a built-in component is available. */
    hasBuiltin?: (component: string) => boolean;
    /** Labels worked out on the client, by tool: for wording a template
     * can't express. Return undefined to fall back to the manifest's. */
    labels?: Record<string, (call: { status: ToolStatus; input: unknown; output: unknown }) => string | undefined>;
  } = {},
) {
  // The question tools every createChat chat has, unless the manifest says otherwise.
  const tools = new Map<string, ManifestTool>([...inputCollectionManifest(), ...manifest.tools].map((tool) => [tool.name, tool]));

  /** The call a part describes, or undefined if it isn't a tool part. */
  function callOf(
    part: ToolPartLike,
    onAnswer?: (toolCallId: string, output: unknown) => void,
    onApprove?: OnApprove,
    onRetry?: (call: { name: string; toolCallId: string; input: unknown }) => void,
  ): ToolCall | undefined {
    const name = toolNameOf(part);
    if (!name) return undefined;
    const tool = tools.get(name);
    const status = toolStatus(part.state ?? '', tool?.execution);
    const template = tool?.ui?.labels?.[labelFor(status)];
    const toolCallId = part.toolCallId ?? '';
    return {
      name,
      toolCallId,
      status,
      input: part.input as never,
      output: part.output as never,
      errorText: part.errorText,
      label:
        labels[name]?.({ status, input: part.input, output: part.output }) ??
        (template ? fillTemplate(template, { input: part.input, output: part.output }) : undefined),
      answer: status === 'awaiting-answer' && onAnswer ? (output) => onAnswer(toolCallId, output) : undefined,
      approve:
        status === 'awaiting-approval' && part.approval && onApprove
          ? (approved, reason) => onApprove({ id: part.approval!.id, approved, ...(reason && { reason }) })
          : undefined,
      retry: status === 'failed' && onRetry ? () => onRetry({ name, toolCallId, input: part.input }) : undefined,
    };
  }

  /** How a part shows, or undefined if it isn't a tool part. */
  function resolve(
    part: ToolPartLike,
    onAnswer?: (toolCallId: string, output: unknown) => void,
    onApprove?: OnApprove,
    onRetry?: (call: { name: string; toolCallId: string; input: unknown }) => void,
  ): ToolView | undefined {
    const call = callOf(part, onAnswer, onApprove, onRetry);
    if (!call) return undefined;
    const tool = tools.get(call.name);
    // An approval shows even for hidden tools: the user must see what runs.
    if (call.status === 'awaiting-approval' && !hasCustom(call.name))
      return { kind: 'approval', call, toolName: call.name, input: call.input };
    if (tool?.ui?.kind === 'hidden') return { kind: 'hidden', call };
    if (hasCustom(call.name)) return { kind: 'custom', call };
    if (tool?.ui?.kind === 'builtin' && tool.ui.component && hasBuiltin(tool.ui.component)) {
      const from = tool.ui.from ?? (tool.execution === 'human' ? 'input' : 'output');
      return {
        kind: 'builtin',
        call,
        component: tool.ui.component,
        props: readPath({ input: call.input, output: call.output }, from),
      };
    }
    if (call.label !== undefined) return { kind: 'activity', call, label: call.label };
    return { kind: 'fallback', call };
  }

  /** Whether a part's tool folds into a group of activity lines. */
  function isGrouped(part: ToolPartLike): boolean {
    const name = toolNameOf(part);
    const tool = name ? tools.get(name) : undefined;
    return !!tool && tool.ui?.kind === 'activity' && tool.ui.display !== 'standalone' && !hasCustom(tool.name);
  }

  return { callOf, resolve, isGrouped, tools };
}

export type PartGroup<PART> = { kind: 'part'; part: PART } | { kind: 'group'; parts: PART[] };

/**
 * Folds runs of consecutive parts that `inGroup` accepts into groups, e.g.
 * activity lines into one "worked through 3 steps" block. A run of one stays
 * a single part.
 */
export function groupParts<PART>(parts: readonly PART[], inGroup: (part: PART) => boolean): PartGroup<PART>[] {
  const result: PartGroup<PART>[] = [];
  let run: PART[] = [];
  const flush = () => {
    if (run.length === 1) result.push({ kind: 'part', part: run[0] });
    else if (run.length > 1) result.push({ kind: 'group', parts: run });
    run = [];
  };
  for (const part of parts) {
    if (inGroup(part)) run.push(part);
    else {
      flush();
      result.push({ kind: 'part', part });
    }
  }
  flush();
  return result;
}
