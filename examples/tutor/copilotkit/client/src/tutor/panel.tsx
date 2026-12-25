import { useAgent, useConfigureSuggestions, useCopilotKit, useSuggestions } from '@copilotkit/react-core/v2';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Composer, type Outgoing, type Suggestion } from './composer';
import { History } from './history';
import { Avatar, Icon, type IconName } from './icons';
import { currentChat, openChat } from './open-chat';
import { Launcher, Sheet } from './sheet';
import { Thread, type ChatMessage } from './thread';
import { StageContext, WalkthroughPlayer, type Stage, type Walkthrough } from './walkthrough';
import { COMMANDS, TOOLS, type Tone } from './tools';

/** Follow-up chips after each reply: a chip with a tool forces it. */
const SUGGESTIONS: Suggestion[] = [
  { label: 'Run my query', toolChoice: 'run-query' },
  { label: 'Walk me through it', toolChoice: 'code-walkthrough' },
  { label: 'Quiz me', toolChoice: 'quiz' },
  { label: 'Show the tables', toolChoice: 'sample-rows' },
  { label: 'Explain my query' },
];
/** The empty chat's tiles: each sends its label and forces its tool. */
const STARTERS: { label: string; toolChoice: string; icon: IconName; tone: Tone }[] = [
  { label: 'Run my query', toolChoice: 'run-query', icon: 'play', tone: 'success' },
  { label: 'Walk me through it', toolChoice: 'code-walkthrough', icon: 'sparkle', tone: 'accent' },
  { label: 'Quiz me', toolChoice: 'quiz', icon: 'question', tone: 'warning' },
  { label: 'Show the tables', toolChoice: 'sample-rows', icon: 'table', tone: 'info' },
];

/** Each thread's messages as last seen, so switching lessons and back shows
 * them at once (after a reload, or from the history, they come from the
 * server). */
const seen = new Map<string, ChatMessage[]>();

function HeaderButton({ label, icon, onClick }: { label: string; icon: IconName; onClick: () => void }) {
  return (
    <button type="button" className="nl-header-button" onClick={onClick} aria-label={label} title={label}>
      <Icon name={icon} className="nl-header-icon" />
    </button>
  );
}

/** Whether the chat is open, kept by the page so it stays as it was when
 * the lesson changes or the window crosses the phone width. */
interface ChatOpen {
  mobile: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The assistant panel for one lesson: a column beside it, or a sheet over
 * it on a phone. Closed, the round button opens either. */
export function TutorPanel({ lessonId, ...view }: { lessonId: string } & ChatOpen) {
  const [threadId, setThreadId] = useState(() => currentChat(lessonId));
  // Here, not in the chat, so it can stay open while the thread changes.
  const [historyOpen, setHistoryOpen] = useState(false);
  return (
    <Chat
      key={threadId}
      lessonId={lessonId}
      threadId={threadId}
      historyOpen={historyOpen}
      setHistoryOpen={setHistoryOpen}
      onOpenThread={(id) => {
        const next = openChat(lessonId, id);
        // A new thread has nothing to load.
        if (!id) seen.set(next, []);
        setThreadId(next);
      }}
      {...view}
    />
  );
}

interface ChatProps extends ChatOpen {
  lessonId: string;
  threadId: string;
  historyOpen: boolean;
  setHistoryOpen: (open: boolean) => void;
  /** Opens a past thread, or a new one. */
  onOpenThread: (id?: string) => void;
}

function Chat({ lessonId, threadId, historyOpen, setHistoryOpen, onOpenThread, mobile, open, onOpenChange }: ChatProps) {
  const agentId = `tutor:${threadId}`;
  // A private agent for this thread, routed to the runtime's `default` agent.
  const { agent, isReady } = useAgent({ agentId, runtimeAgentId: 'default', threadId });
  const { copilotkit } = useCopilotKit();
  const [fullscreen, setFullscreen] = useState(false);
  const [commandLabel, setCommandLabel] = useState<string>();
  const [failed, setFailed] = useState(false);
  // A walkthrough open beside the thread; opening one makes the chat wide.
  // On a phone it takes the thread's place instead.
  const [staged, setStaged] = useState<{ id: string; walkthrough: Walkthrough; maximized: boolean }>();
  const stage = useMemo<Stage>(
    () => ({
      openId: staged?.id,
      mobile,
      open: (id, walkthrough) => {
        const maximize = !mobile && !fullscreen;
        if (maximize) setFullscreen(true);
        setStaged({ id, walkthrough, maximized: maximize || !!staged?.maximized });
      },
    }),
    [staged, fullscreen, mobile],
  );
  const closeStage = () => {
    if (staged?.maximized) setFullscreen(false);
    setStaged(undefined);
  };
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]:not(.nl-sheet)')) return;
      if (staged) closeStage();
      else setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useConfigureSuggestions({ suggestions: SUGGESTIONS.map((s) => ({ title: s.label, message: s.label })), available: 'after-first-message' });
  const { suggestions } = useSuggestions({ agentId });

  useEffect(() => {
    if (!isReady) return;
    const known = seen.get(threadId);
    if (known) return agent.setMessages(known as never);
    let live = true;
    // Its messages as the last turn left them. `connectAgent` replays every
    // turn, also those an edit replaced, so it's only for joining a reply
    // still being written.
    void (async () => {
      const response = await fetch(`/api/threads/messages?threadId=${encodeURIComponent(threadId)}`);
      const { messages: kept, running: replying } = (await response.json()) as { messages: ChatMessage[]; running: boolean };
      if (!live || agent.messages.length) return;
      if (replying) await copilotkit.connectAgent({ agent });
      else agent.setMessages(kept as never);
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [agent, isReady, copilotkit, threadId]);

  const messages = agent.messages as unknown as ChatMessage[];
  useEffect(() => {
    if (messages.length) seen.set(threadId, messages);
  }, [messages, threadId]);

  const running = agent.isRunning;
  // A question still waiting for its answer holds the turn.
  const waiting = messages.some(
    (m) => m.role === 'assistant' && m.toolCalls?.some((call) => TOOLS[call.function.name]?.shows === 'question' && !messages.some((r) => r.toolCallId === call.id)),
  );

  const run = (toolChoice?: string) => {
    setFailed(false);
    setCommandLabel(COMMANDS.find((c) => c.name === toolChoice)?.label);
    copilotkit.runAgent({ agent, ...(toolChoice && { forwardedProps: { toolChoice } }) }).catch(() => setFailed(true));
  };
  const send = ({ text, toolChoice, mentions, images }: Outgoing) => {
    const content = images.length
      ? [
          ...(text ? [{ type: 'text', text }] : []),
          ...images.map((image) => ({ type: 'image', source: { type: 'url', value: image.url, mimeType: image.mimeType }, metadata: { filename: image.filename } })),
        ]
      : text;
    agent.addMessage({ id: crypto.randomUUID(), role: 'user', content, ...(mentions.length > 0 && { metadata: { mentions } }) } as never);
    run(toolChoice);
  };
  const edit = (messageId: string, text: string) => {
    const index = messages.findIndex((m) => m.id === messageId);
    if (index === -1) return;
    const original = messages[index]!;
    agent.setMessages(messages.slice(0, index) as never);
    agent.addMessage({ id: crypto.randomUUID(), role: 'user', content: text, ...(original.metadata && { metadata: original.metadata }) } as never);
    run();
  };
  const stop = () => void copilotkit.stopAgent({ agent });
  /** Leaves this thread for a past one, or a new one. */
  const leave = (id?: string) => {
    if (running) stop();
    seen.delete(threadId);
    setHistoryOpen(false);
    onOpenThread(id);
  };
  // Closing the phone sheet leaves fullscreen too, so it opens as a sheet again.
  const close = () => {
    if (mobile && fullscreen) {
      setStaged(undefined);
      setFullscreen(false);
    }
    onOpenChange(false);
  };

  const composer = (
    <Composer
      onSend={send}
      onStop={stop}
      streaming={running}
      disabled={waiting && !running}
      suggestions={running || waiting || !messages.length ? [] : suggestions.map((s) => SUGGESTIONS.find((x) => x.label === s.title) ?? { label: s.title })}
    />
  );

  let body: ReactNode;
  if (messages.length) {
    body = (
      <>
        <Thread messages={messages} running={running} commandLabel={commandLabel} onEdit={edit} />
        {failed && (
          <p role="alert" className="nl-thread-error" style={{ margin: '0 1rem 0.5rem', fontSize: '0.85rem', color: 'var(--nl-danger)' }}>
            The reply was interrupted. Please try again.
          </p>
        )}
        {composer}
      </>
    );
  } else {
    body = (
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
              {STARTERS.map((starter) => (
                <button key={starter.label} type="button" className="nl-empty-starter" onClick={() => send({ text: starter.label, toolChoice: starter.toolChoice, mentions: [], images: [] })}>
                  <Icon name={starter.icon} className={`nl-empty-starter-icon nl-tone-text-${starter.tone}`} />
                  <span>{starter.label}</span>
                </button>
              ))}
            </section>
          </div>
        </div>
        <div className="nl-empty-composer">{composer}</div>
      </div>
    );
  }

  const shell = (
    <div className="nl-chat-shell" data-fullscreen={fullscreen || undefined}>
      <div className="nl-header">
        <div className="nl-header-start">
          <span className="nl-brand">
            <Avatar />
            <span className="nl-brand-name">SQL tutor</span>
          </span>
        </div>
        <div className="nl-header-actions">
          <HeaderButton label="Chat history" icon="history" onClick={() => setHistoryOpen(!historyOpen)} />
          <HeaderButton label="New chat" icon="new-chat" onClick={() => leave()} />
          {!mobile && (
            <HeaderButton
              label={fullscreen ? 'Exit full screen' : 'Enter full screen'}
              icon={fullscreen ? 'minimize' : 'maximize'}
              onClick={() => {
                if (fullscreen) setStaged(undefined);
                setFullscreen(!fullscreen);
              }}
            />
          )}
          <HeaderButton label="Close" icon="close" onClick={close} />
        </div>
      </div>
      <div className="nl-chat-shell-content" data-staged={!!staged || undefined}>
        <div className="nl-chat-shell-thread" data-staged={!!staged || undefined} data-mobile={mobile || undefined}>
          {historyOpen && (
            <History
              lessonId={lessonId}
              activeId={threadId}
              activeBusy={running}
              onSelect={(id) => (id === threadId ? setHistoryOpen(false) : leave(id))}
              onDeleted={(id) => {
                if (id !== threadId) return seen.delete(id);
                leave();
                setHistoryOpen(true);
              }}
              onClose={() => setHistoryOpen(false)}
            />
          )}
          {/* Hidden, not unmounted, so the thread keeps its place. */}
          <div className="nl-chat-shell-thread-body" hidden={historyOpen}>
            <StageContext.Provider value={stage}>
              <div className="nl-chat-shell-conversation">{body}</div>
            </StageContext.Provider>
          </div>
        </div>
        {staged && <WalkthroughPlayer key={staged.id} walkthrough={staged.walkthrough} onClose={closeStage} />}
      </div>
    </div>
  );

  if (mobile) {
    return (
      <Sheet open={open} onOpen={() => onOpenChange(true)} onClose={close} streaming={running} staged={!!staged} fullscreen={fullscreen} closeStage={closeStage}>
        {shell}
      </Sheet>
    );
  }
  return (
    <>
      {/* Hidden, not unmounted, so the thread keeps its place. */}
      <aside className="assistant" hidden={!open}>
        {shell}
      </aside>
      {!open && <Launcher streaming={running} onClick={() => onOpenChange(true)} />}
    </>
  );
}
