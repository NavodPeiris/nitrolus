import type { UIMessage } from 'ai';
import { subscribeToChat, type ChatSnapshot, type SharedChat } from '../client/chat-store.js';

export {
  createToolResolver,
  groupParts,
  toolNameOf,
  type ToolCall,
  type ToolPartLike,
  type ToolView,
} from '../client/resolver.js';
export { SharedChat } from '../client/chat-store.js';

/** The Svelte store contract: `$chat` in a component. */
export interface Readable<T> {
  subscribe(run: (value: T) => void): () => void;
}

/**
 * A `SharedChat` as a Svelte store: `const chat = chatStore(new SharedChat(...))`,
 * then `{#each $chat.messages as message}`. Updates once per (throttled)
 * chunk; unchanged parts keep their identity, so keyed blocks don't redo
 * work. Render tool parts from `createToolResolver(manifest).resolve(part)`:
 * `{#if view.kind === 'builtin'} ... {/if}`.
 */
export function chatStore<UI_MESSAGE extends UIMessage>(chat: SharedChat<UI_MESSAGE>): Readable<ChatSnapshot<UI_MESSAGE>> {
  return { subscribe: (run) => subscribeToChat(chat, run) };
}

/**
 * The built-in assistant UI as a Svelte action: `<div use:assistant={props} />`.
 * React runs inside it and loads only when it mounts. Import
 * `nitrolus/ui/styles.css` too; `props.onAssistant` gets the assistant, to
 * `send` from the page.
 */
export function assistant(node: HTMLElement, props: import('../ui/mount.js').MountAssistantProps) {
  let current = props;
  let mounted: import('../ui/mount.js').MountedAssistant | undefined;
  let gone = false;
  void import('../ui/mount.js').then(({ mountAssistant }) => {
    if (!gone) mounted = mountAssistant(node, current);
  });
  return {
    update(next: import('../ui/mount.js').MountAssistantProps) {
      current = next;
      mounted?.update(next);
    },
    destroy() {
      gone = true;
      mounted?.unmount();
    },
  };
}
