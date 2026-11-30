import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { UIMessage } from '@tanstack/ai-react';
import { TextPart } from '@tanstack/ai-react/ui';
import { createHighlighter } from '@tanstack/highlight/core';
import { sql } from '@tanstack/highlight/languages/sql';
import { createTanStackMarkdownHighlighter } from '@tanstack/highlight/markdown';
import { QUESTION_CARDS, TOOL_LOOKS, toolIcon, toolLabel, type IconName } from '../../shared/catalog';
import { Chart, CodeDiff, DataTable, LinkList, PageCard, Plan, Stats } from './cards';
import { MentionChip } from './Composer';
import { Avatar, Icon } from './icons';
import { MultiChoice, OptionList, QuestionFlow, SingleChoice, TextQuestion } from './questions';
import { WalkthroughCard } from './walkthrough';

type Part = UIMessage['parts'][number];
type ToolPart = Extract<Part, { type: 'tool-call' }>;
type ThinkingPart = Extract<Part, { type: 'thinking' }>;
type StepPart = ToolPart | ThinkingPart;
type Status = 'pending' | 'done' | 'failed';

/** Replies as markdown with SQL coloured; links in a new tab, wide tables
 * scrolling inside the message. */
const highlighter = createTanStackMarkdownHighlighter(createHighlighter({ languages: [sql] }));
const MARKDOWN_COMPONENTS: ComponentProps<typeof TextPart>['components'] = {
  a: (props: ComponentProps<'a'>) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  table: (props: ComponentProps<'table'>) => (
    <div className="nl-markdown-table">
      <table {...props} />
    </div>
  ),
};

const statusOf = (part: ToolPart): Status =>
  part.state === 'error' || (part.state === 'complete' && isErrorOutput(part)) ? 'failed' : part.state === 'complete' ? 'done' : 'pending';
/** A tool error reaches the part as `{ error }` output. */
const isErrorOutput = (part: ToolPart) => {
  const output = part.output as Record<string, unknown> | undefined;
  return !!output && Object.keys(output).length === 1 && typeof output.error === 'string';
};
const isQuestion = (part: ToolPart) => QUESTION_CARDS.has(TOOL_LOOKS[part.name]?.card ?? 'plan');
const hasCard = (part: ToolPart) => !!TOOL_LOOKS[part.name]?.card;

/** One step as a status line: a pulsing icon while working, tinted if it failed. */
function StatusLine({ icon, label, pending, failed }: { icon: IconName; label: string; pending?: boolean; failed?: boolean }) {
  return (
    <div className="nl-status-line" data-failed={failed || undefined} data-pending={pending || undefined}>
      <Icon name={icon} className="nl-status-line-icon" />
      <span className="nl-status-line-label">{label}</span>
    </div>
  );
}

/** A run of steps as one line: the latest, "+N" and a chevron that shows them all. */
function Steps({ entries, renderLine }: { entries: { key: string; part: StepPart; running: boolean }[]; renderLine: (part: StepPart, running: boolean) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const latest = entries.at(-1);
  if (!latest) return null;
  const canExpand = entries.length > 1;
  const expanded = open && canExpand;
  return (
    <div className="nl-steps">
      <div className="nl-steps-head" data-expandable={canExpand || undefined}>
        <span className="nl-steps-current" key={expanded ? 'summary' : latest.key}>
          {expanded ? <StatusLine icon="list" label={`${entries.length} steps`} pending={entries.some((e) => e.running)} /> : renderLine(latest.part, latest.running)}
        </span>
        {canExpand && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? 'Hide steps' : `Show all ${entries.length} steps`}
            onClick={() => setOpen(!open)}
            className="nl-steps-toggle"
          >
            {!expanded && <span className="nl-steps-more">+{entries.length - 1}</span>}
            <Icon name="chevron-down" className="nl-steps-chevron" />
          </button>
        )}
      </div>
      {expanded && (
        <div className="nl-steps-panel">
          <div className="nl-steps-list">
            {entries.map((entry) => (
              <div key={entry.key}>{renderLine(entry.part, entry.running)}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);
  const label = copied ? 'Copied' : 'Copy';
  return (
    <button type="button" className="nl-turn-action" aria-label={label} title={label} onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined)}>
      <Icon name={copied ? 'check' : 'copy'} className="nl-turn-action-icon" />
    </button>
  );
}

/** What the user wrote: a lit bubble with copy, and edit on the latest. */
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
                event.preventDefault(); // so the phone sheet stays open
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

const TypingDots = () => (
  <span className="nl-typing-dots" aria-hidden="true">
    <span />
    <span />
    <span />
  </span>
);

const WORDS = ['Thinking', 'Cooking', 'Tackling', 'Solving', 'Cracking', 'Persuading', 'Brainstorming'];
/** While a reply is on its way: the avatar and a rotating word, or the command. */
function ThinkingIndicator({ label }: { label?: string }) {
  const [index, setIndex] = useState(() => Math.floor(Math.random() * WORDS.length));
  useEffect(() => {
    if (label) return;
    const id = setInterval(() => setIndex((i) => (i + 1) % WORDS.length), 2000);
    return () => clearInterval(id);
  }, [label]);
  return (
    <div className="nl-thinking">
      <Avatar />
      <span key={label ?? index} className="nl-thinking-word">
        <span className="nl-shimmer">{label ?? WORDS[index]}...</span>
      </span>
    </div>
  );
}

/** A tool's card: a data card once done, or a question (live or answered). */
function ToolCard({ part, live, onAnswer }: { part: ToolPart; live: boolean; onAnswer: (output: unknown) => void }) {
  const card = TOOL_LOOKS[part.name]?.card;
  const input = part.input as never;
  const output = part.output as object | undefined;
  const answered = (part.state === "complete" ? output : undefined) as never;
  const answer = live && !answered ? onAnswer : undefined;
  if (part.state === 'input-streaming' || part.state === 'awaiting-input' || !input) {
    if (!isQuestion(part)) return null;
    return (
      <div className="nl-surface nl-pending" aria-busy="true">
        <span className="nl-skeleton" />
        <span className="nl-skeleton nl-skeleton-short" />
      </div>
    );
  }
  switch (card) {
    case 'option-list':
      return <OptionList {...(input as ComponentProps<typeof OptionList>)} answer={answered} onAnswer={answer} />;
    case 'question-flow':
      return <QuestionFlow {...(input as ComponentProps<typeof QuestionFlow>)} answer={answered} onAnswer={answer} />;
    case 'single-choice':
      return <SingleChoice {...(input as ComponentProps<typeof SingleChoice>)} answer={answered} onAnswer={answer} />;
    case 'multi-choice':
      return <MultiChoice {...(input as ComponentProps<typeof MultiChoice>)} answer={answered} onAnswer={answer} />;
    case 'text-input':
      return <TextQuestion {...(input as ComponentProps<typeof TextQuestion>)} answer={answered} onAnswer={answer} />;
  }
  if (!output) return null;
  switch (card) {
    case 'data-table':
      return <DataTable {...(output as ComponentProps<typeof DataTable>)} />;
    case 'code-diff':
      return <CodeDiff {...(output as ComponentProps<typeof CodeDiff>)} />;
    case 'chart':
      return <Chart {...(output as ComponentProps<typeof Chart>)} />;
    case 'plan':
      return <Plan {...(output as ComponentProps<typeof Plan>)} />;
    case 'link-list':
      return <LinkList {...(output as ComponentProps<typeof LinkList>)} />;
    case 'stats':
      return <Stats {...(output as ComponentProps<typeof Stats>)} />;
    case 'walkthrough':
      return <WalkthroughCard id={part.id} output={output} />;
    case 'page':
      return <PageCard output={output as ComponentProps<typeof PageCard>["output"]} />;
    default:
      return null;
  }
}

/** The lookups that were steps toward something else: while the message
 * streams, every lookup; after, those followed by another tool's card or a
 * question. Two calls of one lookup are both the result. */
function intermediateLookups(parts: readonly Part[], streaming: boolean) {
  const intermediate = new Set<number>();
  const cardsAfter = new Set<string>();
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index]!;
    if (part.type !== 'tool-call') continue;
    if (TOOL_LOOKS[part.name]?.lookup && (streaming || [...cardsAfter].some((other) => other !== part.name))) intermediate.add(index);
    if (hasCard(part) && !intermediate.has(index)) cardsAfter.add(part.name);
  }
  return intermediate;
}

type Block = { kind: 'steps'; index: number; entries: { key: string; part: StepPart; running: boolean }[] } | { kind: 'part'; index: number; part: Part };

/** A message's parts in order: runs of steps fold into one steps line,
 * followed by the cards of the run's finished card tools; text and
 * questions sit between runs. */
function blocksOf(message: UIMessage, streaming: boolean): Block[] {
  const parts = message.parts;
  const intermediate = intermediateLookups(parts, streaming);
  const lastIndex = parts.length - 1;
  const blocks: Block[] = [];
  let run: Extract<Block, { kind: 'steps' }> | undefined;
  let cards: Block[] = [];
  const endRun = () => {
    blocks.push(...cards);
    cards = [];
    run = undefined;
  };
  parts.forEach((part, index) => {
    if (part.type === 'tool-result' || part.type === 'image') return;
    if ((part.type === 'text' || part.type === 'thinking') && !part.content.trim()) return;
    let step: StepPart | undefined;
    let card = false;
    if (part.type === 'thinking') step = part;
    else if (part.type === 'tool-call' && !isQuestion(part)) {
      step = part;
      card = hasCard(part) && statusOf(part) === 'done' && !intermediate.has(index);
    }
    if (!step) {
      endRun();
      blocks.push({ kind: 'part', index, part });
      return;
    }
    if (!run) {
      run = { kind: 'steps', index, entries: [] };
      blocks.push(run);
    }
    const running = step.type === 'thinking' ? streaming && index === lastIndex : statusOf(step) === 'pending';
    const key = step.type === 'thinking' ? 'reasoning' : step.id;
    // A repeated key moves to where it ran; a retried failure isn't shown.
    if (step.type === 'tool-call' && statusOf(step) === 'failed' && parts.slice(index + 1).some((p) => p.type === 'tool-call' && p.name === step.name)) return;
    run.entries = run.entries.filter((entry) => entry.key !== key);
    run.entries.push({ key, part: step, running });
    if (card) cards.push({ kind: 'part', index, part });
  });
  endRun();
  return blocks;
}

function renderLine(part: StepPart, running: boolean) {
  if (part.type === 'thinking') return <StatusLine icon="sparkle" label={running ? 'Thinking...' : 'Thought it through'} pending={running} />;
  const status = statusOf(part);
  return <StatusLine icon={toolIcon(part.name)} label={toolLabel(part.name, status, part.input)} pending={status === 'pending'} failed={status === 'failed'} />;
}

/** Nothing of the reply on screen yet. */
function isAwaiting(status: string, messages: readonly UIMessage[]) {
  if (status === 'submitted') return true;
  if (status !== 'streaming') return false;
  const last = messages.at(-1);
  if (!last || last.role !== 'assistant') return true;
  return !last.parts.some((part) => (part.type === 'text' && part.content.trim()) || part.type === 'thinking' || part.type === 'tool-call');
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

export interface ThreadProps {
  messages: readonly UIMessage[];
  status: string;
  /** The command the last send forced, for the thinking line. */
  commandLabel?: string;
  onEdit: (messageId: string, text: string) => void;
  onAnswer: (part: ToolPart, output: unknown) => void;
}

/** The conversation: bubbles, replies, steps, cards and questions. */
export function Thread({ messages, status, commandLabel, onEdit, onAnswer }: ThreadProps) {
  const { scrollRef, contentRef, atBottom, toBottom } = useStickToBottom(messages.length, messages.at(-1)?.role);
  // One reply is one assistant message per model call: they show as one turn,
  // so its steps fold into one line.
  const turns = messages.reduce<UIMessage[]>((acc, m) => {
    const prev = acc.at(-1);
    if (prev?.role === 'assistant' && m.role === 'assistant') acc[acc.length - 1] = { ...prev, parts: [...prev.parts, ...m.parts] };
    else acc.push(m);
    return acc;
  }, []);
  const lastUser = turns.findLastIndex((m) => m.role === 'user');
  const lastAssistant = turns.findLastIndex((m) => m.role === 'assistant');
  return (
    <div className="nl-thread">
      <div ref={scrollRef} className="nl-messages">
        <div ref={contentRef} className="nl-messages-inner">
          {turns.map((message, messageIndex) => {
            const streaming = status === 'streaming' && messageIndex === turns.length - 1;
            const mentions = (message.metadata?.mentions ?? []) as { id: string; title: string }[];
            const images = message.parts.flatMap((part, i) => (part.type === 'image' ? [{ i, part }] : []));
            const lastPart = message.parts.length - 1;
            return (
              <div key={message.id} className="nl-message" data-role={message.role}>
                {message.role === 'user' && mentions.length > 0 && (
                  <div className="nl-turn-mentions">
                    {mentions.map((mention) => (
                      <MentionChip key={mention.id} title={mention.title} />
                    ))}
                  </div>
                )}
                {images.length > 0 && (
                  <div className="nl-turn-files" data-role={message.role}>
                    <div className="nl-attachments" data-variant="grid">
                      {images.map(({ i, part }) => {
                        const url = part.source.type === 'url' ? part.source.value : `data:${part.source.mimeType};base64,${part.source.value}`;
                        const name = String((part.metadata as { filename?: string } | undefined)?.filename ?? 'image');
                        return (
                          <div key={i} className="nl-attachment" data-variant="grid">
                            <div className="nl-attachment-preview" data-variant="grid">
                              <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${name}`} className="nl-attachment-open">
                                <img src={url} alt={name} className="nl-attachment-image" />
                              </a>
                            </div>
                            <span title={name} className="nl-attachment-badge">
                              {name.length > 10 ? `${name.slice(0, 10)}...` : name}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {blocksOf(message, streaming).map((block) => {
                  if (block.kind === 'steps') {
                    return (
                      <div key={`steps-${block.index}`} className="nl-turn-tool nl-turn-lines">
                        <Steps entries={block.entries} renderLine={renderLine} />
                      </div>
                    );
                  }
                  const { part, index } = block;
                  if (part.type === 'text') {
                    if (message.role === 'user') {
                      const editable = messageIndex === lastUser && status === 'ready';
                      return <UserText key={index} text={part.content} onEdit={editable ? (text) => onEdit(message.id, text) : undefined} />;
                    }
                    const typing = streaming && index === lastPart;
                    return (
                      <div key={index} className="nl-turn" data-role="assistant">
                        <TextPart content={part.content} className="nl-markdown" highlighter={highlighter} components={MARKDOWN_COMPONENTS} />
                        {typing && <TypingDots />}
                        {!typing && (
                          <div className="nl-turn-actions">
                            <CopyButton text={part.content} />
                          </div>
                        )}
                      </div>
                    );
                  }
                  if (part.type !== 'tool-call') return null;
                  return (
                    <div key={index} className="nl-turn-tool">
                      <ToolCard part={part} live={messageIndex === lastAssistant} onAnswer={(output) => onAnswer(part, output)} />
                    </div>
                  );
                })}
              </div>
            );
          })}
          {isAwaiting(status, messages) && <ThinkingIndicator label={commandLabel} />}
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
