import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchServerSentEvents, useChat, type UIMessage } from '@tanstack/ai-react';
import { COMMANDS, TOOL_LOOKS, QUESTION_CARDS, type IconName, type Suggestion, type Tone } from '@shared/catalog';
import { Composer, type Draft, type Mention } from './Composer';
import { History } from './History';
import { Avatar, Icon } from './icons';
import { Thread } from './Thread';
import { ChatSheet, Launcher } from './sheet';
import { StageContext, WalkthroughPlayer, type StageHandle } from './walkthrough';
import type { Walkthrough, WalkthroughView } from '@shared/schemas';

/** What `@` can add: the server tells the model which items a message is about. */
const MENTIONS: Mention[] = [
  { id: 'orders', title: 'orders table', source: 'table' },
  { id: 'customers', title: 'customers table', source: 'table' },
];

/** The empty chat's tiles: each sends its label and forces its tool. */
const STARTERS: { label: string; toolChoice: string; icon: IconName; tone: Tone }[] = [
  { label: 'Run my query', toolChoice: 'run-query', icon: 'play', tone: 'success' },
  { label: 'Walk me through it', toolChoice: 'code-walkthrough', icon: 'sparkle', tone: 'accent' },
  { label: 'Quiz me', toolChoice: 'quiz', icon: 'question', tone: 'warning' },
  { label: 'Show the tables', toolChoice: 'sample-rows', icon: 'table', tone: 'info' },
];

/** The thread each lesson has open, by id. Kept for the browser session, so
 * a reload opens it again; past ones are in the history panel. */
const openThreads = new Map<string, string>();
const threadKey = (lessonId: string) => `tanstack-ai-tutor-chat:${lessonId}`;
/** Makes a thread the lesson's open one: a past one, or a new one. */
function openThread(lessonId: string, id = `lesson:${lessonId}:${crypto.randomUUID()}`) {
  openThreads.set(lessonId, id);
  try {
    sessionStorage.setItem(threadKey(lessonId), id);
  } catch {
    // Private mode: remembered until a reload.
  }
  return id;
}
function currentThread(lessonId: string) {
  let id = openThreads.get(lessonId);
  try {
    id ??= sessionStorage.getItem(threadKey(lessonId)) ?? undefined;
  } catch {
    // Private mode.
  }
  return id ?? openThread(lessonId);
}

/** Uploads an image to the chat endpoint, which checks it. */
async function uploadImage(file: File) {
  const response = await fetch('/api/chat/upload', { method: 'POST', body: file, headers: { 'content-type': file.type || 'application/octet-stream' } });
  const body = (await response.json()) as { url?: string; mediaType?: string; error?: string };
  if (!response.ok || !body.url) throw new Error(body.error ?? "The image couldn't be attached.");
  return { type: 'image' as const, source: { type: 'url' as const, value: body.url, mimeType: body.mediaType }, metadata: { filename: file.name } };
}

/** A question tool still waiting for its answer pauses the chat. */
const waitingOnQuestion = (messages: readonly UIMessage[]) =>
  messages.at(-1)?.role === 'assistant' &&
  messages.at(-1)!.parts.some((p) => p.type === 'tool-call' && QUESTION_CARDS.has(TOOL_LOOKS[p.name]?.card ?? 'plan') && p.state !== 'complete' && p.state !== 'error');

function Header({ fullscreen, mobile, onHistory, onNewChat, onFullscreen, onClose }: {
  fullscreen: boolean;
  mobile: boolean;
  onHistory: () => void;
  onNewChat: () => void;
  onFullscreen: () => void;
  onClose: () => void;
}) {
  const button = (label: string, icon: IconName, onClick: () => void) => (
    <button type="button" className="nl-header-button" onClick={onClick} aria-label={label} title={label}>
      <Icon name={icon} className="nl-header-icon" />
    </button>
  );
  return (
    <div className="nl-header">
      <div className="nl-header-start">
        <span className="nl-brand">
          <Avatar />
          <span className="nl-brand-name">SQL tutor</span>
        </span>
      </div>
      <div className="nl-header-actions">
        {button('Chat history', 'history', onHistory)}
        {button('New chat', 'new-chat', onNewChat)}
        {/* A phone's sheet already fills the screen. */}
        {!mobile && button(fullscreen ? 'Exit full screen' : 'Enter full screen', fullscreen ? 'minimize' : 'maximize', onFullscreen)}
        {button('Close', 'close', onClose)}
      </div>
    </div>
  );
}

function EmptyState({ disabled, composer, onStarter }: { disabled: boolean; composer: ReactNode; onStarter: (label: string, toolChoice: string) => void }) {
  return (
    <div className="nl-empty">
      <div className="nl-empty-body">
        <div className="nl-empty-inner">
          <div className="nl-empty-intro">
            <span className="nl-empty-hero">
              <Avatar size="lg" />
            </span>
            <div className="nl-empty-greeting">
              <span className="nl-empty-title">Stuck on a query?</span>
              <span className="nl-empty-subtitle">I can see your editor.</span>
            </div>
          </div>
          <section aria-label="Actions" className="nl-empty-starters">
            {STARTERS.map(({ label, toolChoice, icon, tone }) => (
              <button key={label} type="button" disabled={disabled} onClick={() => onStarter(label, toolChoice)} className="nl-empty-starter">
                <Icon name={icon} className={`nl-empty-starter-icon nl-tone-text-${tone}`} />
                <span>{label}</span>
              </button>
            ))}
          </section>
        </div>
      </div>
      <div className="nl-empty-composer">{composer}</div>
    </div>
  );
}

/** What the frame around the chat (the sheet, the launcher) needs to know. */
interface Activity {
  streaming: boolean;
  /** Set while a walkthrough is open. */
  closeStage?: () => void;
}

/** One thread of one lesson: `useChat` against the chat endpoint, with the
 * server keeping the thread (`persistence: true`). */
function TutorChat({ lessonId, threadId, code, mobile, fullscreen, setFullscreen, historyOpen, setHistoryOpen, onOpenThread, onClose, onActivity }: {
  lessonId: string;
  threadId: string;
  code: string;
  mobile: boolean;
  fullscreen: boolean;
  setFullscreen: (fullscreen: boolean) => void;
  historyOpen: boolean;
  setHistoryOpen: (open: boolean) => void;
  /** Opens a past thread, or a new one. */
  onOpenThread: (id?: string) => void;
  onClose: () => void;
  onActivity: (activity: Activity) => void;
}) {
  const codeRef = useRef(code);
  codeRef.current = code;
  // The walkthrough step on screen, while the player is open.
  const viewRef = useRef<WalkthroughView | undefined>(undefined);
  // Read on every request: the lesson (checked by the server), the
  // editor's code and the step on screen. They go to the model and are
  // never stored.
  const connection = useMemo(
    () => fetchServerSentEvents('/api/chat', () => ({ body: { lessonId, code: codeRef.current, ...(viewRef.current && { walkthrough: viewRef.current }) } })),
    [lessonId],
  );

  // A walkthrough opened beside the thread: the chat goes wide (fullscreen)
  // for it, and back when it closes if it went wide for it. On a phone it
  // takes the thread's place instead.
  const [stage, setStage] = useState<{ id: string; walkthrough: Walkthrough; maximized: boolean }>();
  const closeStage = () => {
    if (stage?.maximized) setFullscreen(false);
    setStage(undefined);
    viewRef.current = undefined;
  };
  const toggleFullscreen = () => {
    if (fullscreen) {
      setStage(undefined);
      viewRef.current = undefined;
    }
    setFullscreen(!fullscreen);
  };
  const stageHandle = useMemo<StageHandle>(
    () => ({
      openId: stage?.id,
      mobile,
      open: (id, walkthrough) => {
        const maximize = !mobile && !fullscreen;
        if (maximize) setFullscreen(true);
        setStage({ id, walkthrough, maximized: maximize || (!!stage?.maximized && fullscreen) });
      },
    }),
    [stage, mobile, fullscreen, setFullscreen],
  );
  // Escape closes the walkthrough, then fullscreen (not while a dialog is open).
  const onEscape = useRef(() => {});
  onEscape.current = () => (stage ? closeStage() : setFullscreen(false));
  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const inDialog = event.composedPath().some((node) => node instanceof HTMLDialogElement);
      if (event.key === 'Escape' && !event.defaultPrevented && !inDialog) onEscape.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>();
  const [commandLabel, setCommandLabel] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const chat = useChat({
    connection,
    threadId,
    persistence: true,
    onCustomEvent: (type, data) => {
      if (type === 'suggestions') setSuggestions((data as { suggestions: Suggestion[] }).suggestions);
    },
  });
  const { messages, status, isLoading } = chat;
  const question = waitingOnQuestion(messages);
  useEffect(() => {
    onActivity({ streaming: isLoading, closeStage: stage && closeStage });
    return () => onActivity({ streaming: false });
  }, [isLoading, stage]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Sends a turn: images uploaded first, `@` items on its metadata, and a
   * tool to force on the request. False when it didn't go out. */
  const send = async (text: string, turn: { toolChoice?: string; mentions?: Mention[]; files?: File[]; images?: unknown[] } = {}) => {
    if (isLoading || question || (!text.trim() && !turn.files?.length)) return false;
    setFailure(undefined);
    let images = turn.images ?? [];
    try {
      if (turn.files?.length) images = await Promise.all(turn.files.map(uploadImage));
    } catch (error) {
      setFailure((error as Error).message);
      return false;
    }
    setSuggestions(undefined);
    setCommandLabel(COMMANDS.find((c) => c.name === turn.toolChoice)?.label);
    const content = images.length ? [{ type: 'text' as const, content: text }, ...(images as never[])] : text;
    const metadata = turn.mentions?.length ? { mentions: turn.mentions.map(({ id, title }) => ({ id, title })) } : undefined;
    void chat.sendMessage({ content, ...(metadata && { metadata }) }, { body: turn.toolChoice ? { toolChoice: turn.toolChoice } : {} });
    return true;
  };

  /** Edits the latest message in place: the thread is cut before it and it
   * goes again (the server drops what followed it). */
  const edit = (messageId: string, text: string) => {
    const index = messages.findIndex((m) => m.id === messageId);
    const original = messages[index];
    if (!original) return;
    chat.setMessages(messages.slice(0, index));
    void send(text, { mentions: original.metadata?.mentions, images: original.parts.filter((p) => p.type === 'image') });
  };

  const composer = (
    <Composer
      onSubmit={(draft: Draft) => send(draft.text, { toolChoice: draft.command?.name, mentions: draft.mentions, files: draft.files })}
      onStop={chat.stop}
      disabled={question}
      streaming={isLoading}
      mentionOptions={MENTIONS}
      suggestions={!isLoading && !question ? suggestions : undefined}
      onSuggestion={(chip) => void send(chip.label, { toolChoice: chip.toolChoice })}
    />
  );

  const note = (failure ?? chat.error?.message) && (
    <div className="nl-surface nl-invalid" role="note">
      {failure ?? "The reply didn't come through. Try again."}
    </div>
  );

  /** Leaves this thread for a past one, or a new one. */
  const leave = (id?: string) => {
    chat.stop();
    closeStage();
    setHistoryOpen(false);
    onOpenThread(id);
  };

  return (
    <StageContext.Provider value={stageHandle}>
    <div className="nl-chat-shell" data-fullscreen={fullscreen || undefined}>
      <Header fullscreen={fullscreen} mobile={mobile} onHistory={() => setHistoryOpen(!historyOpen)} onNewChat={() => leave()} onFullscreen={toggleFullscreen} onClose={onClose} />
      <div className="nl-chat-shell-content" data-staged={!!stage || undefined}>
        <div className="nl-chat-shell-thread" data-staged={!!stage || undefined} data-mobile={mobile || undefined}>
          {historyOpen && (
            <History
              lessonId={lessonId}
              activeId={threadId}
              activeBusy={isLoading}
              onSelect={(id) => (id === threadId ? setHistoryOpen(false) : leave(id))}
              onDeleted={(id) => {
                if (id !== threadId) return;
                leave();
                setHistoryOpen(true);
              }}
              onClose={() => setHistoryOpen(false)}
            />
          )}
          {/* Hidden, not unmounted, so the thread keeps its place. */}
          <div className="nl-chat-shell-thread-body" hidden={historyOpen}>
            <div className="nl-chat-shell-conversation">
              {messages.length > 0 ? (
                <>
                  <Thread
                    messages={messages}
                    status={status}
                    commandLabel={commandLabel}
                    onEdit={edit}
                    onAnswer={(part, output) => void chat.addToolResult({ toolCallId: part.id, tool: part.name, output, state: 'output-available' })}
                  />
                  {note}
                  {composer}
                </>
              ) : (
                <EmptyState disabled={question} onStarter={(label, toolChoice) => void send(label, { toolChoice })} composer={<>{note}{composer}</>} />
              )}
            </div>
          </div>
        </div>
        {stage && <WalkthroughPlayer key={stage.id} walkthrough={stage.walkthrough} onClose={closeStage} onView={(view) => (viewRef.current = view)} />}
      </div>
    </div>
    </StageContext.Provider>
  );
}

/** The assistant: each lesson keeps its own conversation. A column beside
 * the lesson, or a sheet over it on a phone; closed, the round button opens
 * either. Whether it's open is kept by the page. */
export function Tutor({ lessonId, code, mobile, open, onOpenChange }: {
  lessonId: string;
  code: string;
  mobile: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [threadId, setThreadId] = useState(() => currentThread(lessonId));
  const [fullscreen, setFullscreen] = useState(false);
  // Here, not in the chat, so it can stay open while the thread changes.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activity, setActivity] = useState<Activity>({ streaming: false });
  // Focus in the chat when it closes moves to the launcher, once that renders.
  const launcherRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    launcherRef.current?.focus();
  }, [open]);
  const close = () => {
    // Leaving the sheet leaves fullscreen too, so it opens as a sheet again.
    if (mobile) setFullscreen(false);
    refocus.current = !!document.activeElement?.closest('.assistant, .nl-sheet');
    onOpenChange(false);
  };
  const chat = (
    <TutorChat
      key={threadId}
      lessonId={lessonId}
      threadId={threadId}
      code={code}
      mobile={mobile}
      fullscreen={fullscreen}
      setFullscreen={setFullscreen}
      historyOpen={historyOpen}
      setHistoryOpen={setHistoryOpen}
      onOpenThread={(id) => setThreadId(openThread(lessonId, id))}
      onClose={close}
      onActivity={setActivity}
    />
  );
  if (mobile)
    return (
      <>
        {!open && <Launcher ref={launcherRef} streaming={activity.streaming} onClick={() => onOpenChange(true)} />}
        <ChatSheet open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())} streaming={activity.streaming} closeStage={activity.closeStage}>
          {chat}
        </ChatSheet>
      </>
    );
  return (
    <>
      {/* Hidden, not unmounted, so the thread keeps its place. */}
      <aside className="assistant" hidden={!open}>
        {chat}
      </aside>
      {!open && <Launcher ref={launcherRef} streaming={activity.streaming} onClick={() => onOpenChange(true)} />}
    </>
  );
}
