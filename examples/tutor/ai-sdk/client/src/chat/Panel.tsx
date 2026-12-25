import { Chat, useChat } from '@ai-sdk/react';
import { DefaultChatTransport, getToolName, isToolUIPart, lastAssistantMessageIsCompleteWithToolCalls, type FileUIPart } from 'ai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Walkthrough } from '@server/assistant/schemas';
import type { TutorMessage } from '@server/assistant/chat';
import { COMMANDS, QUESTION_TOOLS, type IconName, type Mention, type Suggestion, type Tone } from '@shared/tools';
import { Composer, emptyDraft, type Draft } from './Composer';
import { History } from './History';
import { Avatar, Icon } from './icons';
import { currentChat, openChat } from './open-chat';
import { Launcher, Sheet } from './Sheet';
import { Thread } from './Thread';
import { CodeWalkthrough, StageContext, type StageHandle, type WalkthroughView } from './Walkthrough';

/** The empty chat's tiles: each sends its label and forces its tool. */
const STARTERS: { label: string; toolChoice: string; icon: IconName; tone: Tone }[] = [
  { label: 'Run my query', toolChoice: 'run-query', icon: 'play', tone: 'success' },
  { label: 'Walk me through it', toolChoice: 'code-walkthrough', icon: 'sparkle', tone: 'accent' },
  { label: 'Quiz me', toolChoice: 'quiz', icon: 'question', tone: 'warning' },
  { label: 'Show the tables', toolChoice: 'sample-rows', icon: 'table', tone: 'info' },
];

/** The last step of the last message asked the user something, and every
 * call in it has its answer: send the answers back to continue the turn. */
function answeredQuestions({ messages }: { messages: TutorMessage[] }) {
  if (!lastAssistantMessageIsCompleteWithToolCalls({ messages })) return false;
  const parts = messages.at(-1)!.parts;
  const lastStep = parts.slice(parts.findLastIndex((p) => p.type === 'step-start') + 1);
  return lastStep.some((p) => isToolUIPart(p) && QUESTION_TOOLS.includes(getToolName(p)));
}

/** What each request needs from the page, read when it goes out. */
interface Live {
  code: string;
  /** The walkthrough step on screen, while the player is open. */
  walkthrough?: WalkthroughView;
}

/** One `Chat` per conversation, kept while the page is open, so switching
 * lessons or chats switches conversations (and a reply keeps streaming
 * meanwhile). */
const chats = new Map<string, { chat: Chat<TutorMessage>; live: Live }>();
function chatFor(lessonId: string, threadId: string) {
  let entry = chats.get(threadId);
  if (entry) return entry;
  const live: Live = { code: '' };
  const chat = new Chat<TutorMessage>({
    id: threadId,
    transport: new DefaultChatTransport({
      api: '/api/chat',
      // History lives on the server: send only the new message (or the
      // answered reply), the page context, the editor's code and a forced tool.
      prepareSendMessagesRequest: ({ messages, body }) => ({
        body: { message: messages.at(-1), threadId, lessonId, code: live.code, walkthrough: live.walkthrough, toolChoice: body?.toolChoice },
      }),
    }),
    sendAutomaticallyWhen: answeredQuestions,
  });
  // What the server kept of this conversation.
  void fetch(`/api/chat?threadId=${encodeURIComponent(threadId)}`)
    .then((r) => (r.ok ? r.json() : []))
    .then((messages: TutorMessage[]) => {
      if (!chat.messages.length && messages.length) chat.messages = messages;
    })
    .catch(() => undefined);
  entry = { chat, live };
  chats.set(threadId, entry);
  return entry;
}

/** An image to the server's upload route, checked there. */
async function upload(file: File): Promise<FileUIPart> {
  const form = new FormData();
  form.append('file', file);
  const response = await fetch('/api/chat/upload', { method: 'POST', body: form });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Couldn't upload the image.");
  return { type: 'file', mediaType: body.mediaType, filename: body.filename, url: body.url };
}

/** The assistant panel for one lesson: a column beside the lesson, or a
 * bottom sheet on a phone. Whether it's open is the page's, so it stays as
 * it was across lessons; closed, the corner button opens it. */
export function Tutor({
  lessonId,
  code,
  mobile,
  open,
  onOpenChange,
}: {
  lessonId: string;
  code: string;
  mobile: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [threadId, setThreadId] = useState(() => currentChat(lessonId));
  const [historyOpen, setHistoryOpen] = useState(false);
  const entry = chatFor(lessonId, threadId);
  entry.live.code = code;
  const { messages, status, sendMessage, addToolOutput, stop, error } = useChat<TutorMessage>({ chat: entry.chat });
  const [draft, setDraftState] = useState<Draft>(emptyDraft);
  const setDraft = (update: (d: Draft) => Draft) => setDraftState(update);
  const [fullscreen, setFullscreen] = useState(false);
  // A walkthrough opened beside the thread. Opening one widens the chat;
  // closing it restores the panel if opening widened it.
  const [stage, setStage] = useState<{ id: string; walkthrough: Walkthrough; maximized: boolean }>();
  const closeStage = () => {
    if (stage?.maximized) setFullscreen(false);
    setStage(undefined);
  };
  const toggleFullscreen = () => {
    if (fullscreen) setStage(undefined);
    setFullscreen((f) => !f);
  };
  const stageHandle = useMemo<StageHandle>(
    () => ({
      openId: stage?.id,
      mobile,
      // On a phone it takes the thread's place instead of maximizing the chat.
      open: (id, walkthrough) => {
        const maximize = !mobile && !fullscreen;
        if (maximize) setFullscreen(true);
        setStage({ id, walkthrough, maximized: maximize || (!!stage?.maximized && fullscreen) });
      },
    }),
    [stage, fullscreen, mobile],
  );
  const onView = useCallback((view: WalkthroughView | undefined) => (entry.live.walkthrough = view), [entry]);
  // Escape closes the walkthrough, then leaves fullscreen.
  const onEscape = useRef(() => {});
  onEscape.current = () => (stage ? closeStage() : setFullscreen(false));
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as Element | null)?.closest?.('dialog')) onEscape.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);
  // Closing a sheet leaves fullscreen too, so it opens as a sheet again.
  const close = () => {
    if (mobile) setFullscreen(false);
    onOpenChange(false);
  };
  const [lastToolChoice, setLastToolChoice] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const busy = status === 'submitted' || status === 'streaming';
  const last = messages.at(-1);
  const questionOpen = !!last && last.role === 'assistant' && last.parts.some((p) => isToolUIPart(p) && QUESTION_TOOLS.includes(getToolName(p)) && p.state === 'input-available');
  // The reply's suggestions: its data part, once it's done.
  const suggestions =
    status === 'ready' && last?.role === 'assistant' && !questionOpen
      ? last.parts.flatMap((p) => (p.type === 'data-suggestion' ? p.data.suggestions : [])).filter((s, i, all) => all.findIndex((x) => x.label === s.label) === i)
      : undefined;

  const send = (text: string, turn: { toolChoice?: string; files?: FileUIPart[]; mentions?: Mention[] } = {}) => {
    if (busy || questionOpen) return;
    setNotice(undefined);
    setLastToolChoice(turn.toolChoice);
    void sendMessage(
      { text, files: turn.files, metadata: turn.mentions?.length ? { mentions: turn.mentions } : undefined },
      { body: { toolChoice: turn.toolChoice } },
    );
  };
  const submit = async () => {
    const { text, command, mentions, files } = draft;
    let uploaded: FileUIPart[] = [];
    try {
      uploaded = await Promise.all(files.map(upload));
    } catch (e) {
      setNotice((e as Error).message);
      return;
    }
    setDraftState(emptyDraft());
    send(text, { toolChoice: command?.name, files: uploaded.length ? uploaded : undefined, mentions });
  };
  /** Opens a past chat, or a new one. */
  const switchTo = (id?: string) => {
    setThreadId(openChat(lessonId, id));
    setHistoryOpen(false);
    closeStage();
    setDraftState(emptyDraft());
    setNotice(undefined);
    setLastToolChoice(undefined);
  };
  const newChat = () => {
    void stop();
    switchTo();
  };
  const onDeleted = (id: string) => {
    // It may still be streaming from an earlier visit.
    void chats.get(id)?.chat.stop();
    chats.delete(id);
    if (id !== threadId) return;
    switchTo();
    setHistoryOpen(true);
  };
  const pickSuggestion = (s: Suggestion) => send(s.label, { toolChoice: s.toolChoice });

  const composer = (
    <Composer
      draft={draft}
      setDraft={setDraft}
      onSubmit={() => void submit()}
      disabled={questionOpen}
      streaming={busy}
      onStop={() => void stop()}
      suggestions={suggestions}
      onSuggestion={pickSuggestion}
    />
  );
  const problem = notice ?? (error && 'The reply was interrupted. Please try again.');
  const headerButton = (label: string, icon: IconName, onClick: () => void) => (
    <button type="button" className="nl-header-button" onClick={onClick} aria-label={label} title={label}>
      <Icon name={icon} className="nl-header-icon" />
    </button>
  );

  const panel = (
    <StageContext.Provider value={stageHandle}>
    <div className="nl-chat-shell" data-fullscreen={fullscreen || undefined}>
      <div className="nl-header">
        <div className="nl-header-start">
          <span className="nl-brand">
            <Avatar />
            <span className="nl-brand-name">SQL tutor</span>
          </span>
        </div>
        <div className="nl-header-actions">
          {headerButton('Chat history', 'history', () => setHistoryOpen((shown) => !shown))}
          {headerButton('New chat', 'new-chat', newChat)}
          {!mobile && headerButton(fullscreen ? 'Exit full screen' : 'Enter full screen', fullscreen ? 'minimize' : 'maximize', toggleFullscreen)}
          {headerButton('Close', 'close', close)}
        </div>
      </div>
      <div className="nl-chat-shell-content" data-staged={stage ? true : undefined}>
        <div className="nl-chat-shell-thread" data-staged={stage ? true : undefined} data-mobile={mobile || undefined}>
          {historyOpen && (
            <History
              lessonId={lessonId}
              activeId={threadId}
              activeBusy={busy}
              onSelect={(id) => (id === threadId ? setHistoryOpen(false) : switchTo(id))}
              onDeleted={onDeleted}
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
                    thinkingLabel={COMMANDS.find((c) => c.name === lastToolChoice)?.label}
                    avatar={<Avatar />}
                    footer={
                      problem && (
                        <div className="nl-surface nl-invalid" role="note">
                          {problem}
                        </div>
                      )
                    }
                    onEdit={(messageId, text) => {
                      setLastToolChoice(undefined);
                      void sendMessage({ text, messageId });
                    }}
                    onAnswer={(tool, toolCallId, output) => void addToolOutput({ tool: tool as never, toolCallId, output: output as never })}
                  />
                  {composer}
                </>
              ) : (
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
                        {STARTERS.map((s) => (
                          <button key={s.label} type="button" disabled={busy} onClick={() => send(s.label, { toolChoice: s.toolChoice })} className="nl-empty-starter">
                            <Icon name={s.icon} className={`nl-empty-starter-icon nl-tone-text-${s.tone}`} />
                            <span>{s.label}</span>
                          </button>
                        ))}
                      </section>
                      {problem && (
                        <div className="nl-surface nl-invalid" role="note">
                          {problem}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="nl-empty-composer">{composer}</div>
                </div>
              )}
            </div>
          </div>
        </div>
        {stage && <CodeWalkthrough key={stage.id} walkthrough={stage.walkthrough} onClose={closeStage} onView={onView} className="nl-stage-walkthrough" />}
      </div>
    </div>
    </StageContext.Provider>
  );

  return (
    <>
      {mobile ? (
        <Sheet
          label="SQL tutor"
          launcherLabel="Open SQL tutor"
          open={open}
          onOpen={() => onOpenChange(true)}
          onClose={close}
          onEscape={() => (stage ? closeStage() : close())}
          streaming={busy}
          staged={!!stage}
        >
          {panel}
        </Sheet>
      ) : (
        <>
          {/* Hidden, not unmounted, so the thread keeps its place. */}
          <aside className="assistant" hidden={!open}>
            {panel}
          </aside>
          {!open && <Launcher label="Open SQL tutor" streaming={busy} onClick={() => onOpenChange(true)} />}
        </>
      )}
    </>
  );
}
