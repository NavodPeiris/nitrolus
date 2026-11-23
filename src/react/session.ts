import { useRef, useState } from "react";


/** A message as the session keeps it: any UI message type with an id. */
type SessionMessage = { id: string };

export interface CachedChatSession<MESSAGE extends SessionMessage = SessionMessage> {
  activeChatId: string;
  activeMessages: Array<MESSAGE>;
  chatTitle: string | undefined;
}

/** Module-level (not React state), so it survives the chat unmounting and
 * remounting (a panel closed and reopened, a tab switch). Keyed by the chat's
 * context (e.g. `lesson:<id>`), so each page's conversation is tracked on its
 * own. Kept for the page session, not across a reload (server-side history is
 * for that). */
const cache = new Map<string, CachedChatSession>();

export function getCachedChatSession<MESSAGE extends SessionMessage>(
  context: string,
): CachedChatSession<MESSAGE> | undefined {
  return cache.get(context) as CachedChatSession<MESSAGE> | undefined;
}

/** Merges into what's cached for `context`: messages and the title change at
 * different times, so one overwrite could clobber the other. */
export function patchCachedChatSession<MESSAGE extends SessionMessage>(
  context: string,
  patch: Partial<CachedChatSession<MESSAGE>>,
): void {
  const existing = cache.get(context);
  cache.set(context, {
    activeChatId: patch.activeChatId ?? existing?.activeChatId ?? '',
    activeMessages: patch.activeMessages ?? existing?.activeMessages ?? [],
    chatTitle: 'chatTitle' in patch ? patch.chatTitle : existing?.chatTitle,
  });
}


/**
 * Which conversation is active: its id, seed messages, title and whether the
 * history panel is open. Seeds from the session cache (by `context`) ahead of
 * `initialMessages`, so a remount picks up where the conversation left off;
 * `persistSession=false` or a fixed `chatId` skips the cache. A new
 * `context` starts a blank chat, during render, so the old chat never
 * flashes. `staticMessageIds` are the messages already complete when the
 * conversation was seeded, which render without a typing reveal.
 */
export function useChatSession<MESSAGE extends SessionMessage>(
  initialMessages: Array<MESSAGE> | undefined,
  context: string,
  persistSession = true,
  initialTitle?: string,
  chatId?: string,
) {
  const cached =
    persistSession && !chatId ? getCachedChatSession<MESSAGE>(context) : undefined;
  const [activeChatId, setActiveChatId] = useState<string>(
    () => chatId ?? cached?.activeChatId ?? crypto.randomUUID(),
  );
  const [activeMessages, setActiveMessages] = useState<Array<MESSAGE>>(
    () => cached?.activeMessages ?? initialMessages ?? [],
  );
  const [showHistory, setShowHistory] = useState(false);
  const chatTitleRef = useRef<string | undefined>(
    cached?.chatTitle ?? initialTitle,
  );
  // Ids of messages that were already complete when the current conversation
  // was seeded (initial props, a restored history entry, a cached session
  // from before this panel remounted, or a fresh empty chat) — these should
  // render statically. Only messages appended afterward via live streaming
  // should play the typewriter reveal.
  const staticMessageIdsRef = useRef<Set<string> | null>(null);
  if (staticMessageIdsRef.current === null) {
    staticMessageIdsRef.current = new Set(
      (cached?.activeMessages ?? initialMessages ?? []).map((m) => m.id),
    );
  }

  const newChat = () => {
    setActiveChatId(crypto.randomUUID());
    setActiveMessages([]);
    staticMessageIdsRef.current = new Set();
    chatTitleRef.current = undefined;
    setShowHistory(false);
  };

  // If `context` changes (switched lesson/question/project) while the same
  // `Chatbot` stays mounted, start a blank chat — never resume that
  // context's cache. Done during render (not an effect) so there's no
  // flash of the old chat first. Using `useState` here (not a ref) is what
  // makes that safe — React supports setting state mid-render to adjust for
  // a prop change.
  const [lastSeenContext, setLastSeenContext] = useState(context);
  if (lastSeenContext !== context) {
    setLastSeenContext(context);
    newChat();
  }

  /** Names the chat, e.g. from its first message, and keeps the name in
   * the session cache. */
  const setChatTitle = (title: string | undefined) => {
    chatTitleRef.current = title;
    if (persistSession) patchCachedChatSession<MESSAGE>(context, { chatTitle: title });
  };

  const selectHistory = (conversation: {
    id: string;
    title: string | null;
    messages: Array<MESSAGE>;
  }) => {
    setActiveChatId(conversation.id);
    setActiveMessages(conversation.messages);
    staticMessageIdsRef.current = new Set(
      conversation.messages.map((m) => m.id),
    );
    chatTitleRef.current = conversation.title ?? undefined;
    setShowHistory(false);
  };

  return {
    activeChatId,
    activeMessages,
    showHistory,
    setShowHistory,
    chatTitleRef,
    // `.current` is guaranteed non-null past the initialization check above,
    // but TS can't see that across the hook/caller boundary if we return the
    // ref itself — return the value directly instead.
    staticMessageIds: staticMessageIdsRef.current,
    newChat,
    selectHistory,
    setChatTitle,
  };
}
