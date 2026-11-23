import type { ChatInit, ChatStatus, UIMessage } from 'ai';
import type { FilePart } from '../client/attachments.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { isEmptyReply, retryDecision } from '../client/chat-state.js';
import { SharedChat } from '../client/chat-store.js';
import { useSharedChat } from './chat.js';
import { patchCachedChatSession } from './session.js';

type Part<M extends UIMessage> = M['parts'][number];

/** Why a turn didn't get an answer. `upload`: its files never went out. */
export type AssistantFailure =
  | { kind: 'error'; error: Error }
  | { kind: 'empty' }
  | { kind: 'upload'; error: unknown };

/** How a turn ended: answered, stopped by the user, failed, or empty after
 * every retry. */
export type AssistantOutcome = 'reply' | 'stopped' | 'failed' | 'empty';

export interface AssistantMessage {
  text: string;
  files?: FilePart[];
  metadata?: unknown;
}

export interface AssistantChatOptions<M extends UIMessage> {
  /** The conversation: a new id starts a new chat. */
  id: string;
  transport: ChatInit<M>['transport'];
  /** The messages the conversation starts with. */
  messages?: M[];
  sendAutomaticallyWhen?: ChatInit<M>['sendAutomaticallyWhen'];
  /** Each request's body, for the tool the turn forces (default
   * `{ toolChoice }`), merged over the transport's own. */
  body?: (toolChoice?: string) => object;
  /** A reply with nothing to read is asked again, up to `retries` times
   * (default 3). `quiet`: tool parts that don't count as an answer. */
  emptyReply?: { retries?: number; quiet?: (part: Part<M>) => boolean };
  /** Keeps the messages in the session cache under this key, so a remount
   * picks up where the chat left off (`useChatSession`). */
  persistKey?: string;
  /** Whether the messages hold the chat (e.g. a question waiting for an
   * answer): a Retry waits meanwhile. */
  busy?: (messages: M[]) => boolean;
  /** Uploads data-URL files before they're sent; returns them with URLs. */
  upload?: (files: FilePart[]) => Promise<FilePart[]>;
  onData?: ChatInit<M>['onData'];
  /** Once per turn, after any empty-reply retries. */
  onFinish?: (event: { message: M; messages: M[]; outcome: AssistantOutcome }) => void;
  /** A turn failed. Its failed message is already removed; `retry` sends
   * the turn again where it failed (absent for an upload). */
  onFailure?: (failure: AssistantFailure, retry?: () => void) => void;
  /** A Retry clicked after the user moved on (`stale`) or while a reply
   * streams (`busy`). */
  onRetryRefused?: (reason: 'stale' | 'busy') => void;
  onMessagesChange?: (messages: M[], status: ChatStatus) => void;
}

const textOf = (message: UIMessage) =>
  message.parts
    .filter((part) => part.type === 'text')
    .map((part) => (part as { text: string }).text)
    .join('\n');

/**
 * A chat with the usual assistant behaviour on top of `SharedChat`: an
 * empty reply is asked again, a failed turn is taken off and offered back
 * as a Retry bound to where it failed, files upload before they're sent, and
 * the session cache follows the messages. Callbacks are always the latest
 * render's.
 */
export function useAssistantChat<M extends UIMessage>(options: AssistantChatOptions<M>) {
  const { id, transport, persistKey } = options;
  const [uploading, setUploading] = useState(false);
  const emptyRetries = useRef(0);
  const lastToolChoice = useRef<string | undefined>(undefined);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  // Set each render, below: the chat is built once per conversation.
  const finish = useRef<NonNullable<ChatInit<M>['onFinish']>>(() => {});
  const fail = useRef<(error: Error) => void>(() => {});
  const chat = useMemo(
    () =>
      new SharedChat<M>({
        id,
        transport,
        // This render's seed: `latest` still holds the last render's options.
        messages: options.messages,
        sendAutomaticallyWhen: (event) => latest.current.sendAutomaticallyWhen?.(event) ?? false,
        onData: (part) => latest.current.onData?.(part),
        onFinish: (event) => finish.current(event),
        onError: (error) => fail.current(error),
      }),
    [id, transport],
  );
  const { messages, status } = useSharedChat(chat);
  const isStreaming = status === 'submitted' || status === 'streaming';

  const body = (toolChoice?: string) =>
    latest.current.body ? latest.current.body(toolChoice) : { toolChoice };
  const post = (message: AssistantMessage, toolChoice: string | undefined) => {
    emptyRetries.current = 0;
    lastToolChoice.current = toolChoice;
    const { text, files, metadata } = message;
    void chat.sendMessage(
      { text, files, ...(metadata !== undefined && { metadata }) } as never,
      { body: body(toolChoice) },
    );
  };

  /** The chat as a Retry clicked later sees it. */
  const view = useRef({ chatId: id, lastMessageId: undefined as string | undefined, busy: false });
  useEffect(() => {
    view.current = {
      chatId: id,
      lastMessageId: messages.at(-1)?.id,
      busy: isStreaming || uploading || !!options.busy?.(messages),
    };
  });

  /** A Retry for the turn that just failed: `removed` is the message taken
   * off, `lastId` the one left last. */
  const retryFor = (removed: M | undefined, lastId: string | undefined) => {
    const failedChatId = view.current.chatId;
    const toolChoice = lastToolChoice.current;
    return () => {
      const decision = retryDecision(view.current, failedChatId, lastId);
      if (decision !== 'ok') return latest.current.onRetryRefused?.(decision);
      // Failed before any reply started: the user's message goes out again.
      if (removed?.role === 'user') {
        const files = removed.parts.filter((part): part is FilePart => part.type === 'file');
        post({ text: textOf(removed), files: files.length ? files : undefined, metadata: removed.metadata }, toolChoice);
        return;
      }
      emptyRetries.current = 0;
      void chat.regenerate({ body: body(toolChoice) });
    };
  };

  const dropLast = () => {
    const removed = chat.messages.at(-1);
    const lastId = chat.messages.at(-2)?.id;
    chat.store.messages = chat.messages.slice(0, -1);
    return retryFor(removed, lastId);
  };

  useEffect(() => {
    finish.current = ({ message, messages: turn, isAbort, isError }) => {
      const { onFinish, onFailure, emptyReply } = latest.current;
      if (isAbort || isError) {
        onFinish?.({ message, messages: turn, outcome: isAbort ? 'stopped' : 'failed' });
        return;
      }
      if (emptyReply && isEmptyReply(message, emptyReply.quiet ?? (() => false))) {
        if (emptyRetries.current < (emptyReply.retries ?? 3)) {
          emptyRetries.current += 1;
          void chat.regenerate({ body: body(lastToolChoice.current) });
          return;
        }
        emptyRetries.current = 0;
        const retry = dropLast();
        onFailure?.({ kind: 'empty' }, retry);
        onFinish?.({ message, messages: turn, outcome: 'empty' });
        return;
      }
      emptyRetries.current = 0;
      onFinish?.({ message, messages: turn, outcome: 'reply' });
    };
    fail.current = (error) => {
      const retry = dropLast();
      latest.current.onFailure?.({ kind: 'error', error }, retry);
    };
  });

  useEffect(() => {
    if (persistKey) patchCachedChatSession(persistKey, { activeChatId: id, activeMessages: messages });
  }, [persistKey, id, messages]);

  // Read through the ref, so an inline callback doesn't refire this.
  useEffect(() => latest.current.onMessagesChange?.(messages, status), [messages, status]);

  /** Uploads the message's files, then sends it. Resolves `false` when an
   * upload failed and nothing went out. */
  const send = async (message: AssistantMessage, toolChoice?: string): Promise<boolean> => {
    let files = message.files;
    const upload = latest.current.upload;
    if (files?.length && upload) {
      setUploading(true);
      try {
        files = await upload(files);
      } catch (error) {
        latest.current.onFailure?.({ kind: 'upload', error });
        return false;
      } finally {
        setUploading(false);
      }
    }
    post({ ...message, files }, toolChoice);
    return true;
  };

  /** Drops `messageId` and everything after it, e.g. to send an edit in its
   * place. */
  const truncateFrom = (messageId: string) => {
    const index = chat.messages.findIndex((m) => m.id === messageId);
    if (index === -1) return false;
    chat.store.messages = chat.messages.slice(0, index);
    return true;
  };

  return { chat, messages, status, isStreaming, uploading, send, truncateFrom };
}
