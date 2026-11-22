import type { ChatStatus, UIMessage } from 'ai';
import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { SharedChat } from '../client/chat-store.js';

export { SharedChat, SharedChatState } from '../client/chat-store.js';

/**
 * Reads a `SharedChat` in React: messages, status and error, re-rendering
 * once per (throttled) update. Methods come from the chat itself:
 * `chat.sendMessage`, `chat.stop`, `chat.addToolOutput`.
 */
export function useSharedChat<UI_MESSAGE extends UIMessage>(chat: SharedChat<UI_MESSAGE>) {
  const version = useRef(0);
  const cached = useRef<{ version: number; value: { messages: UI_MESSAGE[]; status: ChatStatus; error: Error | undefined } } | undefined>(undefined);
  const subscribe = useCallback(
    (listener: () => void) =>
      chat.store.subscribe(() => {
        version.current++;
        listener();
      }),
    [chat],
  );
  const read = () => {
    if (cached.current?.version !== version.current)
      cached.current = {
        version: version.current,
        value: { messages: chat.messages, status: chat.status, error: chat.error },
      };
    return cached.current.value;
  };
  return useSyncExternalStore(subscribe, read, read);
}
