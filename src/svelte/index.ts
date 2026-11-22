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
