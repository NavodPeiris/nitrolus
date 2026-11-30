import { createElement, type ComponentType, type ReactNode } from 'react';
import {
  createToolResolver,
  groupParts,
  toolNameOf,
  type OnApprove,
  type OnRetry,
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

/** A tool designed state by state: only the states that make the tool
 * special need a component. The rest are built in: a status line while it
 * fills in or runs, the approval prompt, a failure with Try again, and a
 * line saying it was declined. Each component gets the same typed `call`.
 *
 * ```tsx
 * createToolRegistry<ToolTypes>(manifest, {
 *   'add-to-cart': {
 *     approval: ({ call }) => <ConfirmOrder input={call.input} onAnswer={call.approve} />,
 *     done: ({ call }) => <CartLine item={call.output!.addedItem} />,
 *   },
 * });
 * ```
 */
export interface ToolStates<INPUT = unknown, OUTPUT = unknown> {
  /** The model is still writing the input (it's partial). */
  streaming?: ToolRenderer<INPUT, OUTPUT>;
  /** Waiting for the user's OK. */
  approval?: ToolRenderer<INPUT, OUTPUT>;
  /** A question waiting for the user's answer (`human` tools). */
  answer?: ToolRenderer<INPUT, OUTPUT>;
  /** Running, on the server or in the browser. */
  running?: ToolRenderer<INPUT, OUTPUT>;
  done?: ToolRenderer<INPUT, OUTPUT>;
  failed?: ToolRenderer<INPUT, OUTPUT>;
  /** The user said no, or the reply was stopped. */
  denied?: ToolRenderer<INPUT, OUTPUT>;
}

/** A tool's renderer: one component for every state, or one per state. */
export type ToolDesign<INPUT = unknown, OUTPUT = unknown> = ToolRenderer<INPUT, OUTPUT> | ToolStates<INPUT, OUTPUT>;

/** Renderers by tool, typed by the generated `ToolTypes`. */
export type ToolRenderers<TOOLS extends ToolTypeMap = ToolTypeMap> = {
  [NAME in keyof TOOLS]?: ToolDesign<TOOLS[NAME]['input'], TOOLS[NAME]['output']>;
};

/** Types renderers by the generated `ToolTypes`, for `AssistantPanel`'s
 * `renderers`: `toolRenderers<ToolTypes>({ quiz: { done: QuizCard } })`. */
export const toolRenderers = <TOOLS extends ToolTypeMap>(renderers: ToolRenderers<TOOLS>) =>
  renderers as Record<string, ToolDesign<any, any>>;

const STATE_OF: Record<ToolCall['status'], keyof ToolStates> = {
  'streaming-input': 'streaming',
  'awaiting-approval': 'approval',
  'awaiting-answer': 'answer',
  running: 'running',
  done: 'done',
  failed: 'failed',
  denied: 'denied',
};

/** The state slot a call's status fills. */
export const stateOf = (status: ToolCall['status']): keyof ToolStates => STATE_OF[status];

/** Whether a view is designed state by state. */
export const isToolStates = (view: ToolDesign<any, any> | undefined): view is ToolStates<any, any> =>
  !!view && typeof view === 'object' && !('$$typeof' in view);

/** Which states a view draws itself: all of them for a component. */
export const drawsState = (view: ToolDesign<any, any> | undefined, status: ToolCall['status']) =>
  !!view && (!isToolStates(view) || !!view[stateOf(status)]);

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
  /** Shown for a failed call of a tool designed state by state, when it
   * has no `failed`. Defaults to the error and Try again. */
  Failed?: ToolRenderer;
  /** Shown for a declined call of a tool designed state by state, when it
   * has no `denied`. */
  Denied?: ToolRenderer;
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

function DefaultFailed({ call }: { call: ToolCall }) {
  return createElement(
    'div',
    { role: 'alert', className: 'nl-tool-failed', 'data-tool': call.name, 'data-status': call.status },
    createElement('span', null, call.errorText ? `Couldn't finish: ${call.errorText}` : `${call.label ?? call.name} didn't work.`),
    call.retry && createElement('button', { type: 'button', className: 'nl-tool-retry', onClick: call.retry }, 'Try again'),
  );
}

function DefaultDenied({ call }: { call: ToolCall }) {
  return createElement(
    'div',
    { role: 'status', className: 'nl-tool-denied', 'data-tool': call.name, 'data-status': call.status },
    'You said no, so nothing was done.',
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
  renderers: ToolRenderers<TOOLS>,
  {
    Activity = DefaultActivity,
    Fallback = DefaultFallback,
    Approval = DefaultApproval,
    Failed = DefaultFailed,
    Denied = DefaultDenied,
    builtins = {},
    labels,
  }: ToolRegistryOptions = {},
) {
  const resolver = createToolResolver(manifest, {
    hasCustom: (name) => !!views[name],
    hasBuiltin: (component) => !!builtins[component],
    labels,
  });

  const views = renderers as Record<string, ToolDesign | undefined>;
  /** A state the tool doesn't design: the built-in one. */
  const builtinState = (call: ToolCall) => {
    switch (call.status) {
      case 'awaiting-approval':
        return Approval;
      case 'failed':
        return Failed;
      case 'denied':
        return Denied;
      case 'done':
      case 'awaiting-answer':
        return Fallback;
      default:
        return Activity;
    }
  };

  function ToolPart({
    part,
    onAnswer,
    onApprove,
    onRetry,
  }: {
    part: ToolPartLike;
    /** Called when the user answers a `human` tool. */
    onAnswer?: (toolCallId: string, output: unknown) => void;
    /** Called when the user approves or denies a call: with `useChat`,
     * `addToolApprovalResponse`. */
    onApprove?: OnApprove;
    /** Called when the user asks for a failed call again. */
    onRetry?: OnRetry;
  }): ReactNode {
    const view = resolver.resolve(part, onAnswer, onApprove, onRetry);
    if (!view) return null;
    switch (view.kind) {
      case 'hidden':
        return null;
      case 'custom': {
        const own = views[view.call.name]!;
        if (!isToolStates(own)) return createElement(own, { call: view.call });
        return createElement(own[stateOf(view.call.status)] ?? builtinState(view.call), { call: view.call });
      }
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
