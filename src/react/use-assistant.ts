import type { UIMessage } from 'ai';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  prepareAttachments,
  uploadFileParts,
  type AttachmentPolicy,
  type FilePart,
} from '../client/attachments.js';
import { shouldContinueAfterHumanTools } from '../client/chat-state.js';
import { getChatReadables } from '../client/readables.js';
import type { Manifest } from '../core/manifest.js';
import { chatTitle, readSuggestions, type ChatSuggestion } from '../client/suggestions.js';
import { chatTransport, deleteThread, loadHistory, loadMentions, loadThreads, type ChatTransportOptions, type ThreadSummary } from '../client/transport.js';
import { useAssistantChat, type AssistantChatOptions, type AssistantFailure } from './assistant.js';
import { INPUT_COLLECTION_TOOL_NAMES } from '../builtins/tools.js';
import type { ComposerCommand, ComposerMention } from './composer-input.js';
import { useComposerState, type ComposerState } from './composer-state.js';
import { messageText, type RecordedTurn } from './replay.js';
import { requestLog, traceLog, type TurnTraceView } from './request-log.js';
import { useChatSession } from './session.js';
import { useChatStage } from './stage.js';
import type { ToolTypeMap } from './registry.js';

/** What a browser tool's handler gets besides its input. */
export interface ClientToolContext {
  toolCallId: string;
  /** Aborted when the user stops the reply, starts a new chat or the panel
   * unmounts. */
  signal: AbortSignal;
}

/** Handlers for `execution: 'client'` tools, by name, typed by the generated
 * `ToolTypes`: each gets the model's input and returns the tool's output. */
export type ClientToolHandlers<TOOLS extends ToolTypeMap = ToolTypeMap> = {
  [NAME in keyof TOOLS]?: (
    input: TOOLS[NAME]['input'],
    context: ClientToolContext,
  ) => TOOLS[NAME]['output'] | Promise<TOOLS[NAME]['output']>;
};

/** Types browser tool handlers by the generated `ToolTypes`:
 * `clientTools<ToolTypes>({ 'open-size-guide': ({ productId }) => ui.open(productId) })`. */
export const clientTools = <TOOLS extends ToolTypeMap>(handlers: ClientToolHandlers<TOOLS>) =>
  handlers as ClientToolHandlers;

/** Why a send didn't go out: a question in the thread waits for its answer,
 * files are uploading, a reply is streaming, the app doesn't allow sending
 * (`allowed`), or a Retry came after the user moved on. */
export type AssistantRefusal = 'question' | 'uploading' | 'streaming' | 'not-allowed' | 'stale';

export interface AssistantOptions<M extends UIMessage>
  extends Pick<
    AssistantChatOptions<M>,
    'sendAutomaticallyWhen' | 'emptyReply' | 'busy' | 'onFinish' | 'onMessagesChange'
  > {
  /** The chat endpoint (`createChat`'s, or your own). */
  api: string;
  /** Where the conversation is kept, e.g. `lesson:42`: a new key starts a
   * new chat, and each key keeps its own across a remount (`persist`).
   * Default: one chat for the whole app. */
  chatKey?: string;
  /** The page the user is on, sent as `context` with each request:
   * `createChat` checks it with its `context.resolve`. Read at each send. */
  context?: () => unknown;
  headers?: ChatTransportOptions['headers'];
  /** Extra request data, read at each send. Every request also carries the
   * chat's `title`, the page's `readables` and the turn's `toolChoice`. */
  body?: () => object;
  /** `thread` (default, `createChat`): only the new message goes, with
   * `threadId`; the server keeps the history, and a chat opened by id loads
   * it. `messages`: the whole transcript with the chat `id`, for a server
   * that keeps nothing. */
  request?: 'thread' | 'messages';
  /** The conversation to start with, its title, or a chat id to resume (its
   * messages load from the server in `thread` mode). */
  initial?: { messages?: M[]; title?: string; chatId?: string };
  /** Adds a history panel of the user's saved chats, from `createChat`:
   * `page` lists those begun with the same `context`, `all` every one.
   * Off by default. */
  history?: 'page' | 'all';
  /** Keeps the conversation when the panel remounts (default true). */
  persist?: boolean;
  /** A phone layout: a staged result takes the thread's place. */
  mobile?: boolean;
  /** The first message's first `titleLength` characters name the chat
   * (default 40). */
  titleLength?: number;
  /** Whether the user may send at all, e.g. their plan's allowance
   * (default true). */
  allowed?: boolean;
  /** The message box's state, when the app reads it too; one is made
   * otherwise. */
  composer?: ComposerState<any, any>;
  /** The tools' manifest (`nitrolus generate`'s `manifest`): `AssistantPanel`
   * renders their calls, the `/` commands come from it, and an answered
   * question continues the turn. */
  tools?: Manifest;
  /** Tools that run in the browser (`execution: 'client'`), by name. When
   * the model calls one, its handler runs here (opening a panel, reading
   * the page, scrolling to an item), its result goes back to the server,
   * which checks it like an answer, and the turn continues. A handler that
   * throws fails the call, and the model is told why. Wrap them in
   * `clientTools<ToolTypes>(...)` for typed inputs and outputs. */
  clientTools?: ClientToolHandlers;
  /** The `/` commands (default: the manifest's): `prefill` and starters pick
   * one by its name. */
  commands?: ComposerCommand[];
  /** What `@` can attach to a message (items on the page, files, lessons):
   * picked ones go with the message (`metadata.mentions`), and `createChat`
   * tells the model about them. Without it, `@` is just text. */
  mentions?: ComposerMention[] | 'server';
  /** Files: checked and read against `policy`, uploaded (`upload`, with the
   * chat's id) before the turn goes out; `toolChoice` is the tool a turn
   * with files runs when no command is picked. */
  attachments?: {
    policy?: AttachmentPolicy;
    fileType?: (file: File) => string | undefined;
    upload?: (file: File, chatId: string) => Promise<{ url: string }>;
    onUploaded?: (url: string, blob: Blob, part: FilePart) => void;
    /** Where to show a sent file from its part's URL, e.g. an `attachment:`
     * reference served by `createChat` (`chatAttachments(api)` sets both). */
    fileUrl?: (url: string) => string;
    toolChoice?: string;
  };
  /** Each streamed data part. `data-suggestion` parts also fill
   * `suggestions`. */
  onData?: (part: { type: string; data: unknown }) => void;
  /** A turn failed (`attachments`: its files couldn't be read). `retry`
   * sends it again where it failed. */
  onFailure?: (
    failure: AssistantFailure | { kind: 'attachments' | 'history'; error: unknown },
    retry?: () => void,
  ) => void;
  /** A send that couldn't go out, and why. */
  onRefused?: (reason: AssistantRefusal) => void;
  /** Runs before a turn goes out, e.g. to check settings or prepare what
   * `body` reads. Resolve `false` to keep the turn (and the message box). */
  beforeSend?: (turn: { text: string; toolChoice?: string }) => boolean | Promise<boolean>;
  /** Each turn as it goes out, e.g. for analytics. */
  onSend?: (turn: { text: string; toolChoice?: string }) => void;
}

/** A saved conversation, as the history panel opens it. */
export interface Conversation<M extends UIMessage = UIMessage> {
  id: string;
  title: string | null;
  messages: M[];
}

const ANY_FILE: AttachmentPolicy = {
  accepts: () => true,
  maxCount: 10,
  maxTotalBytes: 20 * 1024 * 1024,
  messages: { type: 'That file type isn\'t supported', count: 'Too many files', size: 'The files are too large' },
};

/**
 * Everything an assistant panel needs, wired together: the conversation
 * (kept across remounts and switchable from history), its transport, the
 * message box, the history and outputs panels, fullscreen and a stage for
 * results, follow-up suggestions, attachments, and the rules for when a
 * turn can go out. Render it with `AssistantPanel`, or read the parts.
 */
export function useAssistant<M extends UIMessage = UIMessage, ITEM = unknown>(options: AssistantOptions<M>) {
  const { chatKey = 'chat', initial = {}, persist = true, allowed = true } = options;
  const serverHistory = (options.request ?? 'thread') === 'thread';
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const session = useChatSession<M>(initial.messages, chatKey, persist, initial.title, initial.chatId);
  const chatId = session.activeChatId;
  const stage = useChatStage<ITEM>({ chatId, mobile: options.mobile });
  const ownComposer = useComposerState();
  const composer = options.composer ?? ownComposer;
  const [outputsOpen, setOutputsOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<ChatSuggestion[]>();
  const [lastToolChoice, setLastToolChoice] = useState<string>();
  const outputsId = useId();

  const { tools } = options;
  const fromManifest = useMemo(
    () => ({
      // With the question tools every createChat chat has: an answer to one
      // continues the turn, as does a browser tool's result.
      humans: new Set([
        ...INPUT_COLLECTION_TOOL_NAMES,
        ...(tools?.tools.filter((tool) => tool.execution !== 'server').map((tool) => tool.name) ?? []),
        ...Object.keys(options.clientTools ?? {}),
      ]),
      commands: (tools?.tools ?? []).flatMap((tool): ComposerCommand[] =>
        tool.command
          ? [
              {
                name: tool.name,
                label: `/${tool.command.slash}`,
                description: tool.command.hint,
                iconName: tool.command.icon,
                tone: tool.command.tone,
                component: tool.ui?.component,
              },
            ]
          : [],
      ),
    }),
    // The handlers' names only change with the app's code.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tools, Object.keys(options.clientTools ?? {}).join()],
  );
  const commands = options.commands ?? fromManifest.commands;

  const titleRef = session.chatTitleRef;
  // `mentions: 'server'`: what `@` offers comes from createChat's
  // `mentions.list`, for this page; loaded again when the chat changes.
  const [listed, setListed] = useState<ComposerMention[]>();
  useEffect(() => {
    if (options.mentions !== 'server') return;
    let live = true;
    void (async () => {
      try {
        const { headers: given } = latest.current;
        const items = await loadMentions(latest.current.api, latest.current.context?.(), {
          headers: typeof given === 'function' ? await given() : (given ?? {}),
        });
        if (live) setListed(items);
      } catch {
        if (live) setListed(undefined);
      }
    })();
    return () => {
      live = false;
    };
    // The page is read when it loads; the chat key marks a new page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.mentions === 'server', options.api, chatKey]);
  const [requests] = useState(() => requestLog());
  const [traces] = useState(() => traceLog());
  const headers = async () => {
    const { headers: given } = latest.current;
    return typeof given === 'function' ? given() : (given ?? {});
  };
  const transport = useMemo(
    () =>
      chatTransport({
        api: options.api,
        headers,
        fetch: requests.fetch,
        body: () => {
          const page = latest.current.context?.();
          return {
            ...latest.current.body?.(),
            ...(page !== undefined && { context: page }),
            title: titleRef.current,
            readables: getChatReadables(),
          };
        },
        ...(options.request === 'messages' && {
          prepareSendMessagesRequest: ({ id, messages, body }) => ({ body: { ...body, id, messages } }),
        }),
      }),
    // Kept for the panel's life (a new one would drop the chat); the rest is
    // read at each send.
    [options.api, options.request, titleRef],
  );

  const assistant = useAssistantChat<M>({
    id: chatId,
    transport,
    messages: session.activeMessages,
    sendAutomaticallyWhen:
      options.sendAutomaticallyWhen ??
      (fromManifest.humans.size ? ({ messages }) => shouldContinueAfterHumanTools(messages, fromManifest.humans) : undefined),
    emptyReply: options.emptyReply,
    persistKey: persist ? chatKey : undefined,
    busy: options.busy,
    upload: options.attachments?.upload
      ? (parts) => {
          const { upload, onUploaded } = latest.current.attachments ?? {};
          return uploadFileParts(parts, (file) => upload!(file, chatId), onUploaded);
        }
      : undefined,
    onData: (part) => {
      if (part.type === 'data-suggestion') setSuggestions(readSuggestions(part.data));
      if (part.type === 'data-nitrolus-trace') 
        traces.add({ ...(part.data as TurnTraceView), prompt: messageText(chat.store.messages.findLast((message) => message.role === 'user')) });
      latest.current.onData?.(part as { type: string; data: unknown });
    },
    onFinish: (event) => latest.current.onFinish?.(event),
    onFailure: (failure, retry) => latest.current.onFailure?.(failure, retry),
    onRetryRefused: (reason) =>
      latest.current.onRefused?.(reason === 'stale' ? 'stale' : assistant.isStreaming ? 'streaming' : 'question'),
    onMessagesChange: (messages, status) => latest.current.onMessagesChange?.(messages, status),
  });
  const { chat, messages, isStreaming, uploading } = assistant;

  // Browser tools: each call waiting in the latest reply runs once, here.
  const ranClientCalls = useRef(new Set<string>());
  const clientAbort = useRef(new AbortController());
  useEffect(() => () => clientAbort.current.abort(), []);
  useEffect(() => {
    const handlers = latest.current.clientTools;
    const message = messages.at(-1);
    if (!handlers || message?.role !== 'assistant') return;
    for (const part of message.parts as { type: string; toolCallId?: string; state?: string; input?: unknown }[]) {
      const name = part.type.startsWith('tool-') ? part.type.slice(5) : undefined;
      const handler = name ? handlers[name] : undefined;
      if (!handler || part.state !== 'input-available' || !part.toolCallId || ranClientCalls.current.has(part.toolCallId)) continue;
      const toolCallId = part.toolCallId;
      ranClientCalls.current.add(toolCallId);
      const { signal } = clientAbort.current;
      void (async () => {
        try {
          const output = await handler(part.input as never, { toolCallId, signal });
          if (!signal.aborted) void chat.addToolOutput({ tool: name, toolCallId, output } as never);
        } catch (error) {
          if (signal.aborted) return;
          const errorText = error instanceof Error ? error.message : String(error);
          void chat.addToolOutput({ state: 'output-error', tool: name, toolCallId, errorText } as never);
        }
      })();
    }
  }, [messages, chat]);
  const abortClientTools = () => {
    clientAbort.current.abort();
    clientAbort.current = new AbortController();
  };

  const question = !!options.busy?.(messages);
  const canType = allowed && !question;
  const refusal: AssistantRefusal | undefined = question
    ? 'question'
    : uploading
      ? 'uploading'
      : isStreaming
        ? 'streaming'
        : !allowed
          ? 'not-allowed'
          : undefined;

  /** Sends a turn, with the message box's `@` mentions on its metadata.
   * Resolves `false` when it didn't go out (refused, empty, or its files
   * failed to upload). */
  const send = async (text: string, turn: { files?: FilePart[]; toolChoice?: string } = {}) => {
    if (refusal) {
      latest.current.onRefused?.(refusal);
      return false;
    }
    if (!text.trim() && !turn.files?.length) return false;
    const { beforeSend } = latest.current;
    if (beforeSend && !(await beforeSend({ text, toolChoice: turn.toolChoice }))) return false;
    setSuggestions(undefined);
    setLastToolChoice(turn.toolChoice);
    if (messages.length === 0 && !titleRef.current) session.setChatTitle(chatTitle(text, options.titleLength));
    latest.current.onSend?.({ text, toolChoice: turn.toolChoice });
    const { mentions } = composer;
    const metadata = mentions.length > 0 ? { mentions } : undefined;
    const sent = await assistant.send({ text, files: turn.files, metadata }, turn.toolChoice);
    if (sent) composer.setMentions([]);
    return sent;
  };

  /** Sends what's in the message box: its text and snippets, its files
   * (checked and read first) and its command. Empties it once sent. */
  const submit = async () => {
    const { policy = ANY_FILE, fileType, toolChoice } = latest.current.attachments ?? {};
    let read = { fileParts: [] as FilePart[], textAppend: '' };
    try {
      if (composer.files.length) read = await prepareAttachments(composer.files, policy, fileType);
    } catch (error) {
      latest.current.onFailure?.({ kind: 'attachments', error });
      return false;
    }
    const files = read.fileParts.length ? read.fileParts : undefined;
    const sent = await send(composer.message() + read.textAppend, {
      files,
      toolChoice: composer.command?.name ?? (files ? toolChoice : undefined),
    });
    if (sent) composer.reset();
    return sent;
  };

  const resetPanel = () => {
    composer.reset();
    setSuggestions(undefined);
    setOutputsOpen(false);
  };

  /** Shows a conversation: another id opens as its own chat, the open one
   * takes the messages in place. */
  const show = (conversation: Conversation<M>) => {
    resetPanel();
    session.selectHistory(conversation);
    if (conversation.id === chatId) chat.store.messages = conversation.messages;
  };
  /** A conversation's messages from `createChat`'s history endpoint. */
  const fromServer = async (id: string) => {
    try {
      return (await loadHistory(latest.current.api, id, { headers: await headers() }, requests.fetch)) as M[];
    } catch (error) {
      latest.current.onFailure?.({ kind: 'history', error });
      return undefined;
    }
  };

  /** The listed chats' titles, for the one that's opened. */
  const listedTitles = useRef(new Map<string, string | null>());

  // A chat resumed by id loads what the server kept of it.
  useEffect(() => {
    const id = initial.chatId;
    if (!serverHistory || !id || initial.messages?.length || chat.messages.length) return;
    let live = true;
    void fromServer(id).then((loaded) => {
      if (live && loaded?.length) show({ id, title: initial.title ?? null, messages: loaded });
    });
    return () => {
      live = false;
    };
    // Once per resumed id; the rest is read when it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.chatId]);

  return {
    ...assistant,
    chatId,
    mobile: !!options.mobile,
    tools,
    /** The `/` commands, for the message box. */
    commands,
    /** What `@` can attach (`mentions`). */
    mentionOptions: options.mentions === 'server' ? listed : options.mentions,
    /** The chat's title (its first message's start, or a history entry's). */
    title: () => titleRef.current,
    /** Messages that were complete when the conversation was seeded: they
     * render without a typing reveal. */
    staticMessageIds: session.staticMessageIds,
    composer,
    suggestions,
    /** Files can be attached: `attachments` is set. */
    canAttach: !!options.attachments,
    /** Where to show a sent file (`attachments.fileUrl`, else as it is). */
    fileUrl: (url: string) => latest.current.attachments?.fileUrl?.(url) ?? url,
    /** The tool the last turn forced, if any. */
    lastToolChoice,
    /** The box takes typing (sending also waits for a reply to finish). */
    canType,
    canSend: !refusal,
    /** Why a send would be refused right now, if it would. */
    refusal,
    send,
    submit,
    /** Puts a text (and the command named `toolChoice`) in the box, focused. */
    prefill: (text: string, toolChoice?: string) =>
      composer.prefill(text, commands.find((c) => c.name === toolChoice)),
    /** Sends an edit of a sent message in its place. */
    edit: (messageId: string, text: string) => {
      if (assistant.truncateFrom(messageId)) void send(text);
    },
    stop: () => {
      abortClientTools();
      void chat.stop();
    },
    /** Answers a question tool call; the chat then continues if
     * `sendAutomaticallyWhen` says so. */
    answer: (args: { tool: string; toolCallId: string; output: unknown }) => void chat.addToolOutput(args as never),
    /** Replaces the messages, e.g. with a vote stored on a reply. */
    setMessages: (next: M[]) => {
      chat.store.messages = next;
    },
    newChat: () => {
      abortClientTools();
      resetPanel();
      session.newChat();
    },
    history: {
      open: session.showHistory,
      toggle: () => {
        setOutputsOpen(false);
        session.setShowHistory((open) => !open);
      },
      close: () => session.setShowHistory(false),
      /** The server lists the user's chats (the `history` option). */
      listed: !!options.history,
      /** The user's saved chats, latest first: this page's, or all. */
      list: async (signal?: AbortSignal): Promise<ThreadSummary[]> => {
        const { api, history, context } = latest.current;
        const found = await loadThreads(
          api,
          { headers: await headers(), signal, ...(history !== 'all' && { context: context?.() ?? null }) },
          requests.fetch,
        );
        listedTitles.current = new Map(found.map((thread) => [thread.id, thread.title]));
        return found;
      },
      /** Deletes a saved chat for good. If it's the open one, a new chat
       * takes its place and the history stays open. */
      remove: async (id: string) => {
        await deleteThread(latest.current.api, id, { headers: await headers() }, requests.fetch);
        if (id !== chatId) return;
        abortClientTools();
        void chat.stop();
        resetPanel();
        session.newChat();
        session.setShowHistory(true);
      },
      /** Opens a saved conversation: its messages, or its id to load them
       * from the server (`thread` mode). */
      select: async (conversation: Conversation<M> | string) => {
        if (typeof conversation !== 'string') return show(conversation);
        const loaded = await fromServer(conversation);
        if (loaded) show({ id: conversation, title: listedTitles.current.get(conversation) ?? null, messages: loaded });
      },
    },
    outputs: {
      open: outputsOpen,
      id: outputsId,
      toggle: () => setOutputsOpen((open) => !open),
      close: () => setOutputsOpen(false),
    },
    /** For `AssistantInspector`: the requests made, and what the page sends. */
    inspect: {
      chatKey,
      requests,
      page: () => ({ context: latest.current.context?.(), readables: getChatReadables() }),
      /** Each turn's timeline, tokens and cost (`createChat({ trace: true })`). */
      traces,
      /** This chat's recorded turns, for developers `createChat`'s
       * `recorder.access` lets in. */
      recordings: async () => {
        const response = await requests.fetch(
          `${latest.current.api.replace(/\/+$/, '')}/recordings?threadId=${encodeURIComponent(chatId)}`,
          { headers: await headers() },
        );
        if (!response.ok) throw new Error(response.status === 404 ? 'Recording is off, or you may not read recordings.' : `HTTP ${response.status}`);
        return ((await response.json()) as { recordings: RecordedTurn[] }).recordings;
      },
    },
    stage: {
      open: stage.stage,
      close: stage.close,
      /** For results in the thread: which is open, and how to open one. */
      context: stage.context,
      fullscreen: stage.fullscreen,
      toggleFullscreen: stage.toggleFullscreen,
    },
  };
}

export type Assistant<M extends UIMessage = UIMessage, ITEM = unknown> = ReturnType<typeof useAssistant<M, ITEM>>;
