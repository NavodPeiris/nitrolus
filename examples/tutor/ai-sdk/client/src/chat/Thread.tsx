import { getToolName, isToolUIPart, type ChatStatus } from 'ai';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TutorMessage } from '@server/assistant/chat';
import type { PageOutput } from '@server/assistant/pages';
import { defaultLabels, toolIcon, TOOL_UI } from '@shared/tools';
import { Chart, CodeDiff, DataTable, LinkList, Pending, Plan, Stats } from './cards';
import { MentionChip } from './Composer';
import { Icon } from './icons';
import { Markdown } from './Markdown';
import { MultiChoiceQuestion, OptionList, QuestionFlow, SingleChoiceQuestion, TextQuestion } from './questions';
import { StatusLine, StepsGroup, ThinkingIndicator, TypingDots, type Step } from './steps';
import { ArtifactCard } from './Artifact';
import { WalkthroughCard } from './Walkthrough';

type Part = TutorMessage['parts'][number];
/** A tool part, read loosely: the thread draws every tool the same way. */
type ToolPart = { type: string; toolCallId: string; state: string; input?: any; output?: any; errorText?: string };

const toolOf = (part: Part) => (isToolUIPart(part) ? getToolName(part) : undefined);
const asTool = (part: Part) => part as unknown as ToolPart;
const isRunning = (part: Part) =>
  part.type === 'reasoning' ? part.state === 'streaming' : asTool(part).state === 'input-streaming' || asTool(part).state === 'input-available';

/** Whether a finished tool shows a card (a result, a page or a question). */
const showsCard = (name: string) => ['card', 'page', 'question'].includes(TOOL_UI[name]?.kind ?? '');

/**
 * How a tool part shows: a question is always a card (undefined: it breaks
 * the run of lines); a line tool is always a line; any other tool is a line
 * while it runs or fails, and once done keeps its line and adds its card,
 * unless it was only a step toward something else (`intermediate`).
 */
function lineKind(part: Part, intermediate: boolean): 'grouped' | 'card' | undefined {
  if (part.type === 'reasoning') return 'grouped';
  const name = toolOf(part)!;
  const ui = TOOL_UI[name];
  if (ui?.kind === 'question') return undefined;
  if (!ui || ui.kind === 'line') return 'grouped';
  return asTool(part).state === 'output-available' && !intermediate ? 'card' : 'grouped';
}

/**
 * The lookups (`sample-rows`, `run-query`) that were only steps toward
 * something else: while the reply streams, every lookup; after, those
 * followed by another tool's card or a question. Two calls of one lookup
 * both keep their cards.
 */
function intermediateLookups(parts: Part[], streaming: boolean) {
  const intermediate = new Set<number>();
  const cardsAfter = new Set<string>();
  for (let index = parts.length - 1; index >= 0; index--) {
    const name = toolOf(parts[index]!);
    if (!name) continue;
    if (TOOL_UI[name]?.lookup && (streaming || [...cardsAfter].some((other) => other !== name))) intermediate.add(index);
    if (showsCard(name) && !intermediate.has(index)) cardsAfter.add(name);
  }
  return intermediate;
}

/** One line per call (the latest of a repeat); every reasoning pass is one
 * line; a failure retried by the same tool doesn't show. */
function uniqueSteps(entries: { index: number; part: Part }[]) {
  const keyOf = (part: Part) => (part.type === 'reasoning' ? 'reasoning' : asTool(part).toolCallId);
  const byKey = new Map<string, { index: number; part: Part }>();
  entries.forEach((entry, i) => {
    const retried = asTool(entry.part).state === 'output-error' && entries.slice(i + 1).some((next) => toolOf(next.part) === toolOf(entry.part));
    if (retried) return;
    const key = keyOf(entry.part);
    const previous = byKey.get(key);
    byKey.delete(key);
    byKey.set(key, previous && isRunning(previous.part) && !isRunning(entry.part) ? previous : entry);
  });
  return [...byKey.entries()].map(([key, { part }]) => ({ key, part }));
}

function stepLine(part: Part): ReactNode {
  if (part.type === 'reasoning') {
    const thinking = part.state === 'streaming';
    return <StatusLine icon="sparkle" label={thinking ? 'Thinking...' : 'Thought it through'} pending={thinking} />;
  }
  const name = toolOf(part)!;
  const { state, input } = asTool(part);
  const labels = TOOL_UI[name]?.labels ?? defaultLabels(name);
  const which = state === 'output-error' ? 'failed' : state === 'output-available' ? 'done' : 'pending';
  return <StatusLine icon={toolIcon(name)} label={labels[which](input ?? {})} pending={which === 'pending'} failed={which === 'failed'} />;
}

/** A finished tool's card, or a question waiting for its answer. */
function ToolCard({ part, onAnswer }: { part: Part; onAnswer?: (tool: string, toolCallId: string, output: unknown) => void }) {
  const name = toolOf(part)!;
  const { state, input, output, toolCallId } = asTool(part);
  const ui = TOOL_UI[name]!;
  if (ui.kind === 'page') return <ArtifactCard output={output as PageOutput | undefined} failed={state === 'output-error'} />;
  if (ui.kind === 'question') {
    if (state === 'input-streaming') return <Pending kind={ui.component!} />;
    const answer = state === 'input-available' && onAnswer ? (value: unknown) => onAnswer(name, toolCallId, value) : undefined;
    const done = state === 'output-available' ? output : undefined;
    switch (ui.component) {
      case 'option-list':
        return <OptionList {...input} selected={done?.selected} onConfirm={answer && ((selected) => answer({ selected }))} />;
      case 'question-flow':
        return <QuestionFlow {...input} answers={done?.answers} onComplete={answer && ((answers) => answer({ answers }))} />;
      case 'single-choice':
        return <SingleChoiceQuestion {...input} answer={done} onAnswer={answer} />;
      case 'multi-choice':
        return <MultiChoiceQuestion {...input} answer={done} onAnswer={answer} />;
      case 'text-input':
        return <TextQuestion {...input} answer={done} onAnswer={answer} />;
    }
  }
  switch (ui.component) {
    case 'data-table':
      return <DataTable {...output} />;
    case 'code-diff':
      return <CodeDiff {...output} />;
    case 'chart':
      return <Chart {...output} />;
    case 'plan':
      return <Plan {...output} />;
    case 'link-list':
      return <LinkList {...output} />;
    case 'stats':
      return <Stats {...output} />;
    case 'walkthrough':
      return <WalkthroughCard toolCallId={toolCallId} output={output} />;
  }
  return null;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);
  return (
    <button
      type="button"
      className="nl-turn-action"
      aria-label={copied ? 'Copied' : 'Copy'}
      title={copied ? 'Copied' : 'Copy'}
      onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined)}
    >
      <Icon name={copied ? 'check' : 'copy'} className="nl-turn-action-icon" />
    </button>
  );
}

/** A sent message: a lit bubble with copy, and edit on the latest. */
function UserText({ text, onEdit }: { text: string; onEdit?: (text: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(text);
  if (editing && onEdit) {
    const save = () => {
      if (!value.trim()) return;
      setEditing(false);
      onEdit(value.trim());
    };
    return (
      <div className="nl-turn" data-role="user" data-editing="true">
        <div className="nl-turn-edit">
          <textarea
            aria-label="Edit message"
            className="nl-turn-edit-input"
            value={value}
            autoFocus
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                save();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setEditing(false);
              }
            }}
          />
          <div className="nl-turn-edit-actions">
            <button type="button" className="nl-turn-edit-cancel" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button type="button" className="nl-turn-edit-send" disabled={!value.trim()} onClick={save}>
              Send
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="nl-turn" data-role="user">
      <div className="nl-bubble">
        <p>{text}</p>
      </div>
      <div className="nl-turn-actions">
        <CopyButton text={text} />
        {onEdit && (
          <button
            type="button"
            className="nl-turn-action"
            aria-label="Edit"
            title="Edit"
            onClick={() => {
              setValue(text);
              setEditing(true);
            }}
          >
            <Icon name="edit" className="nl-turn-action-icon" />
          </button>
        )}
      </div>
    </div>
  );
}

function AssistantText({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <div className="nl-turn" data-role="assistant">
      <Markdown value={text} />
      {streaming && <TypingDots />}
      {!streaming && text.trim() && (
        <div className="nl-turn-actions">
          <CopyButton text={text} />
        </div>
      )}
    </div>
  );
}

function Files({ message }: { message: TutorMessage }) {
  const files = message.parts.flatMap((part) => (part.type === 'file' ? [part] : []));
  if (!files.length) return null;
  return (
    <div className="nl-turn-files" data-role={message.role}>
      <div className="nl-attachments" data-variant="grid">
        {files.map((file, i) => {
          const label = file.filename ?? 'Image';
          return (
            <div key={i} className="nl-attachment" data-variant="grid">
              <div className="nl-attachment-preview" data-variant="grid">
                <a href={file.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${label}`} className="nl-attachment-open">
                  <img src={file.url} alt={label} className="nl-attachment-image" />
                </a>
              </div>
              <span title={label} className="nl-attachment-badge">
                {label.length > 10 ? `${label.slice(0, 10)}...` : label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One message, in order: runs of steps folded into one steps line with
 * the run's finished cards after it; text and questions between runs. */
function Message({
  message,
  streaming,
  onEdit,
  onAnswer,
}: {
  message: TutorMessage;
  streaming: boolean;
  onEdit?: (text: string) => void;
  onAnswer?: (tool: string, toolCallId: string, output: unknown) => void;
}) {
  const parts = message.parts;
  const intermediate = intermediateLookups(parts, streaming);
  const blocks: ReactNode[] = [];
  let run: { index: number; part: Part }[] | undefined;
  let cards: ReactNode[] = [];
  const endRun = () => {
    if (run) {
      const steps: Step[] = uniqueSteps(run).map(({ key, part }) => ({ key, running: isRunning(part), line: stepLine(part) }));
      blocks.push(
        <div key={`steps-${run[0]!.index}`} className="nl-turn-tool nl-turn-lines">
          <StepsGroup steps={steps} />
        </div>,
      );
    }
    blocks.push(...cards);
    cards = [];
    run = undefined;
  };
  parts.forEach((part, index) => {
    if (part.type === 'step-start' || part.type === 'file' || part.type.startsWith('data-')) return;
    if (part.type === 'text' && !part.text.trim()) return;
    const isTool = !!toolOf(part);
    if (part.type !== 'reasoning' && !isTool) {
      endRun();
      if (part.type === 'text')
        blocks.push(
          message.role === 'user' ? (
            <UserText key={index} text={part.text} onEdit={onEdit} />
          ) : (
            <AssistantText key={index} text={part.text} streaming={streaming && index === parts.length - 1} />
          ),
        );
      return;
    }
    const line = lineKind(part, intermediate.has(index));
    if (!line) {
      endRun();
      blocks.push(
        <div key={index} className="nl-turn-tool">
          <ToolCard part={part} onAnswer={onAnswer} />
        </div>,
      );
      return;
    }
    if (part.type === 'reasoning' && !part.text.trim() && part.state !== 'streaming') return;
    (run ??= []).push({ index, part });
    if (line === 'card')
      cards.push(
        <div key={index} className="nl-turn-tool">
          <ToolCard part={part} />
        </div>,
      );
  });
  endRun();
  const mentions = message.role === 'user' ? (message.metadata?.mentions ?? []) : [];
  return (
    <div className="nl-message" data-role={message.role}>
      {mentions.length > 0 && (
        <div className="nl-turn-mentions">
          {mentions.map((m) => (
            <MentionChip key={m.id} title={m.title} />
          ))}
        </div>
      )}
      <Files message={message} />
      {blocks}
    </div>
  );
}

/** Nothing of the reply on screen yet. */
function awaitingReply(status: ChatStatus, messages: TutorMessage[]) {
  if (status === 'submitted') return true;
  if (status !== 'streaming') return false;
  const last = messages.at(-1);
  if (!last || last.role !== 'assistant') return true;
  return !last.parts.some((p) => (p.type === 'text' && p.text.trim() !== '') || p.type === 'reasoning' || toolOf(p));
}

/** Keeps the thread at its end while it grows, unless the reader scrolled up. */
function useStickToBottom(count: number, lastRole?: string) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const toBottom = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    stick.current = true;
    scroller.scrollTop = scroller.scrollHeight;
    setAtBottom(true);
  };
  useEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    const onScroll = () => {
      const at = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 32;
      stick.current = at;
      setAtBottom(at);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const resize = new ResizeObserver(() => {
      if (stick.current) scroller.scrollTop = scroller.scrollHeight;
    });
    resize.observe(content);
    scroller.scrollTop = scroller.scrollHeight;
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      resize.disconnect();
    };
  }, []);
  useEffect(() => {
    if (lastRole === 'user') toBottom();
  }, [count, lastRole]);
  return { scrollRef, contentRef, atBottom, toBottom };
}

/** The conversation, with a thinking line and a button back to the latest. */
export function Thread({
  messages,
  status,
  thinkingLabel,
  avatar,
  footer,
  onEdit,
  onAnswer,
}: {
  messages: TutorMessage[];
  status: ChatStatus;
  thinkingLabel?: string;
  avatar: ReactNode;
  footer?: ReactNode;
  onEdit: (messageId: string, text: string) => void;
  onAnswer: (tool: string, toolCallId: string, output: unknown) => void;
}) {
  const { scrollRef, contentRef, atBottom, toBottom } = useStickToBottom(messages.length, messages.at(-1)?.role);
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  return (
    <div className="nl-thread">
      <div ref={scrollRef} className="nl-messages">
        <div ref={contentRef} className="nl-messages-inner">
          {messages.map((message, index) => {
            const streaming = status === 'streaming' && index === messages.length - 1;
            return (
              <Message
                key={message.id}
                message={message}
                streaming={streaming}
                onEdit={index === lastUser && status === 'ready' ? (text) => onEdit(message.id, text) : undefined}
                onAnswer={index === messages.length - 1 && status === 'ready' ? onAnswer : undefined}
              />
            );
          })}
          {footer}
          {awaitingReply(status, messages) && <ThinkingIndicator label={thinkingLabel} avatar={avatar} />}
        </div>
      </div>
      {!atBottom && (
        <button type="button" className="nl-scroll-latest" aria-label="Scroll to latest" onClick={toBottom}>
          <Icon name="chevron-down" className="nl-scroll-latest-icon" />
        </button>
      )}
    </div>
  );
}
