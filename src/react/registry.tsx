import { createElement, type ComponentType, type ReactNode } from 'react';
import {
  createToolResolver,
  groupParts,
  toolNameOf,
  type OnApprove,
  type PartGroup,
  type ToolCall,
  type ToolPartLike,
} from '../client/resolver.js';
import type { Manifest } from '../core/manifest.js';

export { groupParts, toolNameOf, type PartGroup, type ToolCall, type ToolPartLike };

/** Tool types by name, as `nitrolus generate` writes them. */
export type ToolTypeMap = Record<
  string,
  { input: unknown; output: unknown; actions?: Record<string, { input: unknown; output: unknown }> }
>;

export type ToolRenderer<INPUT = unknown, OUTPUT = unknown> = ComponentType<{
  call: ToolCall<INPUT, OUTPUT>;
}>;

/** A built-in tool UI: gets the call and the props found at the tool's
 * `ui.from` path. */
export type BuiltinRenderer = ComponentType<{ call: ToolCall; props: unknown }>;

export interface ToolRegistryOptions {
  /** Shown for an `activity` tool's line. Defaults to a plain status line. */
  Activity?: ToolRenderer;
  /** Shown for a tool with no renderer and no labels, including tools this
   * client doesn't know yet. Defaults to the tool's name and status. */
  Fallback?: ToolRenderer;
  /** Shown for a call waiting for the user's approval. Defaults to a plain
   * prompt with Approve and Deny; `ToolApproval` from `nitrolus/ui` is the
   * styled one. */
  Approval?: ToolRenderer;
  /** Components for `builtin` tools, by name: `builtinRenderers` from
   * `nitrolus/ui`, or your own. */
  builtins?: Partial<Record<string, BuiltinRenderer>>;
  /** Activity labels worked out on the client, by tool, over the
   * manifest's templates. */
  labels?: Parameters<typeof createToolResolver>[1] extends infer O ? NonNullable<O> extends { labels?: infer L } ? L : never : never;
}

function DefaultActivity({ call }: { call: ToolCall }) {
  return createElement(
    'div',
    { role: 'status', 'data-tool': call.name, 'data-status': call.status },
    call.label ?? call.name,
  );
}

function DefaultApproval({ call }: { call: ToolCall }) {
  return createElement(
    'div',
    { role: 'group', 'aria-label': `Allow ${call.name}?`, 'data-tool': call.name, 'data-status': call.status },
    `Allow ${call.name}?`,
    call.approve && createElement('button', { type: 'button', onClick: () => call.approve!(false) }, 'Deny'),
    call.approve && createElement('button', { type: 'button', onClick: () => call.approve!(true) }, 'Approve'),
  );
}

function DefaultFallback({ call }: { call: ToolCall }) {
  return createElement(
    'div',
    { role: 'status', 'data-tool': call.name, 'data-status': call.status },
    `${call.name}: ${call.status}`,
  );
}

/**
 * Renders tool parts by tool name, typed by the generated `ToolTypes`.
 * Every call gets one lifecycle (`streaming-input` → `running` /
 * `awaiting-answer` → `done` / `failed` / `denied`). `activity` tools need no
 * renderer: their line comes from the manifest's labels. No tool renders
 * nothing by accident: unknown tools get the fallback.
 */
export function createToolRegistry<TOOLS extends ToolTypeMap>(
  manifest: Manifest,
  renderers: {
    [NAME in keyof TOOLS]?: ToolRenderer<
      TOOLS[NAME]['input'],
      TOOLS[NAME]['output']
    >;
  },
  {
    Activity = DefaultActivity,
    Fallback = DefaultFallback,
    Approval = DefaultApproval,
    builtins = {},
    labels,
  }: ToolRegistryOptions = {},
) {
  const resolver = createToolResolver(manifest, {
    hasCustom: (name) => !!renderers[name],
    hasBuiltin: (component) => !!builtins[component],
    labels,
  });

  function ToolPart({
    part,
    onAnswer,
    onApprove,
  }: {
    part: ToolPartLike;
    /** Called when the user answers a `human` tool. */
    onAnswer?: (toolCallId: string, output: unknown) => void;
    /** Called when the user approves or denies a call: with `useChat`,
     * `addToolApprovalResponse`. */
    onApprove?: OnApprove;
  }): ReactNode {
    const view = resolver.resolve(part, onAnswer, onApprove);
    if (!view) return null;
    switch (view.kind) {
      case 'hidden':
        return null;
      case 'custom':
        return createElement(renderers[view.call.name] as ToolRenderer, { call: view.call });
      case 'builtin':
        return createElement(builtins[view.component]!, { call: view.call, props: view.props });
      case 'activity':
        return createElement(Activity, { call: view.call });
      case 'approval':
        return createElement(Approval, { call: view.call });
      default:
        return createElement(Fallback, { call: view.call });
    }
  }

  return { ToolPart, callOf: resolver.callOf, isGrouped: resolver.isGrouped };
}
