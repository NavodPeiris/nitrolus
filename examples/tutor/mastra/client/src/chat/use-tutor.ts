import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type FileUIPart, type UIMessage } from 'ai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Walkthrough } from '@shared/schemas';
import { toolMeta } from '@shared/tools-meta';
import { currentChat, openChat } from './open-chat';
import type { OnScreen } from './Walkthrough';

export interface Mention {
  id: string;
  title: string;
  source?: string;
}
export interface Suggestion {
  label: string;
  toolChoice?: string;
}
/** What Mastra streams when a tool suspends the run: the question card's handle. */
interface Suspended {
  runId: string;
  toolCallId: string;
  toolName: string;
  resumed?: boolean;
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const toolNameOf = (part: UIMessage['parts'][number]) => (part.type.startsWith('tool-') ? part.type.slice(5) : undefined);

/** Uploads one image to the server, which checks it; the message then
 * carries its address. */
async function upload(file: File): Promise<FileUIPart> {
  if (!IMAGE_TYPES.includes(file.type)) throw new Error(`${file.name} isn't a PNG, JPEG, GIF or WebP image.`);
  const form = new FormData();
  form.append('file', file);
  const response = await fetch('/tutor/upload', { method: 'POST', body: form });
  const body = (await response.json()) as { url?: string; mediaType?: string; filename?: string; error?: string };
  if (!response.ok || !body.url) throw new Error(body.error ?? 'Upload failed');
  return { type: 'file', url: body.url, mediaType: body.mediaType!, filename: body.filename };
}

/** The suspended questions in a message, by tool call. */
export function suspendedIn(message: UIMessage | undefined) {
  const found = new Map<string, Suspended>();
  for (const part of message?.parts ?? []) {
    if (part.type === 'data-tool-call-suspended') {
      const data = (part as { data: Suspended }).data;
      found.set(data.toolCallId, data);
    }
  }
  return found;
}

/**
 * One lesson's chat: AI SDK UI's `useChat` against the Mastra route, with
 * the lesson, the editor's code and the forced tool on every request, the
 * thread loaded from Mastra memory (and past ones, from the history), uploads, edit, answers that resume a
 * suspended run, and the suggestions that follow a reply. On a phone
 * (`mobile`) a walkthrough takes the thread's place instead of widening the
 * chat.
 */
export function useTutor({ lessonId, editorCode, mobile = false }: { lessonId: string; editorCode: string; mobile?: boolean }) {
  const [threadId, setThreadId] = useState(() => currentChat(lessonId));
  const [historyOpen, setHistoryOpen] = useState(false);
  const code = useRef(editorCode);
  code.current = editorCode;
  const [suggestions, setSuggestions] = useState<Suggestion[]>();
  const [lastToolChoice, setLastToolChoice] = useState<string>();
  const [error, setError] = useState<string>();
  // Fullscreen, and a walkthrough opened beside the thread (opening one
  // widens the chat; closing it restores what it widened).
  const [fullscreen, setFullscreen] = useState(false);
  const [stage, setStage] = useState<{ id: string; walkthrough: Walkthrough; widened: boolean }>();
  const onScreen = useRef<OnScreen>(undefined);
  const setOnScreen = useCallback((state: OnScreen | undefined) => void (onScreen.current = state), []);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/tutor/chat',
        // Mastra keeps the thread: only the new message (or the answer) goes up.
        prepareSendMessagesRequest: ({ messages, body }) => {
          const { resume, ...rest } = (body ?? {}) as { resume?: object };
          return { body: { threadId, lessonId, editorCode: code.current, onScreen: onScreen.current, ...rest, ...(resume ? { resume } : { message: messages.at(-1) }) } };
        },
      }),
    [threadId, lessonId],
  );
  const chat = useChat({
    id: threadId,
    transport,
    onData: (part) => {
      if (part.type === 'data-suggestion') setSuggestions((part.data as { suggestions: Suggestion[] }).suggestions);
    },
    onError: (failure) => setError(failure.message),
  });
  const { messages, status, setMessages, sendMessage, addToolOutput, stop } = chat;

  // The thread, as Mastra memory kept it, unless a message was sent first.
  const shown = useRef(messages);
  shown.current = messages;
  useEffect(() => {
    let live = true;
    void fetch(`/tutor/history?threadId=${encodeURIComponent(threadId)}`)
      .then((response) => response.json())
      .then((body: { messages?: UIMessage[] }) => {
        if (live && body.messages?.length && !shown.current.length) setMessages(body.messages);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // Once per thread.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId]);

  const last = messages.at(-1);
  const suspended = last?.role === 'assistant' ? suspendedIn(last) : new Map<string, Suspended>();
  /** A question card waits for its answer: the turn is paused. */
  const waiting = !!last?.parts.some((part) => {
    const name = toolNameOf(part);
    const call = part as { state?: string; toolCallId?: string };
    return name && toolMeta(name)?.question && call.state === 'input-available' && suspended.has(call.toolCallId ?? '');
  });
  const streaming = status === 'submitted' || status === 'streaming';

  const send = async (text: string, turn: { toolChoice?: string; files?: File[]; mentions?: Mention[] } = {}) => {
    if (streaming || waiting || (!text.trim() && !turn.files?.length)) return false;
    setError(undefined);
    let files: FileUIPart[] = [];
    try {
      files = await Promise.all((turn.files ?? []).map(upload));
    } catch (failure) {
      setError((failure as Error).message);
      return false;
    }
    setSuggestions(undefined);
    setLastToolChoice(turn.toolChoice);
    const metadata = turn.mentions?.length ? { mentions: turn.mentions } : undefined;
    void sendMessage({ text, files, metadata } as never, { body: { toolChoice: turn.toolChoice } });
    return true;
  };

  /** The latest message, edited: sent again in its place. */
  const edit = (messageId: string, text: string) => {
    setSuggestions(undefined);
    setLastToolChoice(undefined);
    const old = messages.find((m) => m.id === messageId);
    void sendMessage({ text, messageId, metadata: old?.metadata } as never, { body: { edit: true } });
  };

  /** A question's answer: shown on its card, then the suspended run resumes. */
  const answer = async (toolName: string, toolCallId: string, output: unknown) => {
    const handle = suspended.get(toolCallId);
    if (!handle || !last) return;
    await addToolOutput({ tool: toolName as never, toolCallId, output: output as never });
    void sendMessage(undefined, { body: { resume: { runId: handle.runId, toolCallId, messageId: last.id, data: output } } });
  };

  const openStage = (id: string, walkthrough: Walkthrough) => {
    if (mobile) return setStage({ id, walkthrough, widened: !!stage?.widened });
    setStage({ id, walkthrough, widened: !fullscreen || !!stage?.widened });
    setFullscreen(true);
  };
  const closeStage = () => {
    if (stage?.widened) setFullscreen(false);
    setStage(undefined);
  };
  const toggleFullscreen = () => {
    if (fullscreen) setStage(undefined);
    setFullscreen(!fullscreen);
  };
  // Escape closes the walkthrough, then leaves fullscreen.
  const escape = useRef(() => {});
  escape.current = () => (stage ? closeStage() : setFullscreen(false));
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) escape.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  /** Leaves this chat for a past one, or a new one. */
  const switchTo = (id?: string) => {
    void stop();
    closeStage();
    setHistoryOpen(false);
    setThreadId(openChat(lessonId, id));
    setSuggestions(undefined);
    setLastToolChoice(undefined);
    setError(undefined);
  };

  return {
    messages,
    status,
    streaming,
    waiting,
    suspended,
    suggestions,
    lastToolChoice,
    error,
    send,
    edit,
    answer,
    stop,
    lessonId,
    threadId,
    switchTo,
    historyOpen,
    setHistoryOpen,
    fullscreen,
    toggleFullscreen,
    stage,
    openStage,
    closeStage,
    mobile,
    setOnScreen,
  };
}

export type Tutor = ReturnType<typeof useTutor>;
