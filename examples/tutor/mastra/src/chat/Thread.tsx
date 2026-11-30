import type { UIMessage } from 'ai';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import * as z from 'zod';
import {
  chartSchema,
  codeDiffSchema,
  dataTableSchema,
  linkListSchema,
  multiChoiceSchema,
  optionListSchema,
  pageResultSchema,
  planSchema,
  questionFlowSchema,
  singleChoiceSchema,
  statsSchema,
  textInputSchema,
  walkthroughResultSchema,
} from '../shared/schemas';
import { COMMANDS, toolIcon, toolLabel, toolMeta, type CardKind } from '../shared/tools-meta';
import { Chart, CodeDiff, DataTable, Invalid, LinkList, PageCard, Pending, Plan, Stats } from './cards';
import { Avatar, KitIcon, type Icon } from './icons';
import { Markdown } from './Markdown';
import { MultiChoice, OptionList, QuestionFlow, SingleChoice, TextQuestion } from './questions';
import { toolNameOf, type Mention, type Tutor } from './use-tutor';
import { WalkthroughCard } from './Walkthrough';

type Part = UIMessage['parts'][number];
type ToolPart = Part & { toolCallId: string; state: string; input?: unknown; output?: unknown; errorText?: string };
type Step = { index: number; part: Part };
type Block = { kind: 'lines'; index: number; steps: Step[] } | { kind: 'part'; index: number; part: Part };

const asTool = (part: Part) => (toolNameOf(part) ? (part as ToolPart) : undefined);
const stepKey = ({ part, index }: Step) => (part.type === 'reasoning' ? 'reasoning' : (asTool(part)?.toolCallId ?? `part-${index}`));
const isRunning = (part: Part) => {
  const state = (part as { state?: string }).state;
  return part.type === 'reasoning' ? state === 'streaming' : state === 'input-streaming' || state === 'input-available';
};

/** One line per call: a repeat replaces the earlier one; a retried failure goes. */
function uniqueSteps(steps: Step[]) {
  const byKey = new Map<string, Step>();
  steps.forEach((step, i) => {
    const tool = asTool(step.part);
    if (tool?.state === 'output-error' && steps.slice(i + 1).some((next) => toolNameOf(next.part) === toolNameOf(step.part))) return;
    const key = stepKey(step);
    const previous = byKey.get(key);
    byKey.delete(key);
    byKey.set(key, previous && isRunning(previous.part) && !isRunning(step.part) ? previous : step);
  });
  return [...byKey.values()];
}

/** Whether a finished tool shows a card (questions always do). */
const showsCard = (name: string) => {
  const card = toolMeta(name)?.card;
  return !!card && card !== 'line';
};

/** The lookups that were steps toward something else: while streaming,
 * every lookup; after, those followed by another tool's card or a question. */
function intermediateLookups(parts: Part[], streaming: boolean) {
  const intermediate = new Set<number>();
  const cardsAfter = new Set<string>();
  for (let index = parts.length - 1; index >= 0; index--) {
    const name = toolNameOf(parts[index]!);
    if (!name) continue;
    if (toolMeta(name)?.lookup && (streaming || [...cardsAfter].some((other) => other !== name))) intermediate.add(index);
    if (showsCard(name) && !intermediate.has(index)) cardsAfter.add(name);
  }
  return intermediate;
}

/** A tool part as a line in the steps (`grouped`), a line plus its card
 * after the steps (`card`), or a card alone (a question: undefined). */
function lineKind(part: ToolPart, intermediate: boolean): 'grouped' | 'card' | undefined {
  const meta = toolMeta(toolNameOf(part)!);
  if (meta?.question) return undefined;
  if (!meta || meta.card === 'line') return 'grouped';
  return part.state === 'output-available' && !intermediate ? 'card' : 'grouped';
}

function StatusLine({ icon, label, pending, failed }: { icon: Icon; label: string; pending?: boolean; failed?: boolean }) {
  return (
    <div className="nl-status-line" data-failed={failed || undefined} data-pending={pending || undefined}>
      <KitIcon name={icon} className="nl-status-line-icon" />
      <span className="nl-status-line-label">{label}</span>
    </div>
  );
}

function renderLine({ part }: Step) {
  if (part.type === 'reasoning') {
    const thinking = (part as { state?: string }).state === 'streaming';
    return <StatusLine icon="sparkle" label={thinking ? 'Thinking...' : 'Thought it through'} pending={thinking} />;
  }
  const tool = part as ToolPart;
  const name = toolNameOf(part)!;
  const which = tool.state === 'output-error' ? 'failed' : tool.state === 'output-available' ? 'done' : 'pending';
  return <StatusLine icon={toolIcon(name)} label={toolLabel(name, which, tool.input)} pending={which === 'pending'} failed={which === 'failed'} />;
}

/** The steps line: the latest step, "+N" and a chevron that lists them all. */
function StepsGroup({ steps }: { steps: Step[] }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const latest = steps.at(-1);
  if (!latest) return null;
  const canExpand = steps.length > 1;
  const expanded = open && canExpand;
  return (
    <div className="nl-steps">
      <div className="nl-steps-head" data-expandable={canExpand || undefined}>
        <span className="nl-steps-current" key={expanded ? 'summary' : stepKey(latest)}>
          {expanded ? <StatusLine icon="list" label={`${steps.length} steps`} pending={steps.some((s) => isRunning(s.part))} /> : renderLine(latest)}
        </span>
        {canExpand && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            aria-label={expanded ? 'Hide steps' : `Show all ${steps.length} steps`}
            onClick={() => setOpen(!open)}
            className="nl-steps-toggle"
          >
            {!expanded && <span className="nl-steps-more">+{steps.length - 1}</span>}
            <KitIcon name="chevron-down" className="nl-steps-chevron" />
          </button>
        )}
      </div>
      {expanded && (
        <div id={panelId} className="nl-steps-panel">
          <div className="nl-steps-list">
            {steps.map((step) => (
              <div key={stepKey(step)}>{renderLine(step)}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const CARD_SCHEMAS: Partial<Record<CardKind, z.ZodType>> = {
  table: dataTableSchema,
  diff: codeDiffSchema,
  chart: chartSchema,
  plan: planSchema,
  links: linkListSchema,
  stats: statsSchema,
  page: pageResultSchema,
};
const CARD_CLASS: Partial<Record<CardKind, string>> = { table: 'data-table', diff: 'code-diff', links: 'link-list', page: 'artifact' };

/** A finished tool's card, from its output. */
function ResultCard({ kind, output }: { kind: CardKind; output: unknown }) {
  const parsed = CARD_SCHEMAS[kind]?.safeParse(output);
  if (!parsed?.success) return <Invalid kind={CARD_CLASS[kind] ?? kind} />;
  // Checked against the card's schema just above.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props = parsed.data as any;
  if (kind === 'table') return <DataTable {...props} />;
  if (kind === 'diff') return <CodeDiff {...props} />;
  if (kind === 'chart') return <Chart {...props} />;
  if (kind === 'plan') return <Plan {...props} />;
  if (kind === 'links') return <LinkList {...props} />;
  if (kind === 'stats') return <Stats {...props} />;
  return <PageCard output={props} />;
}

/** A walkthrough's card; one sent back to the model to fix shows nothing. */
function WalkthroughPart({ part, tutor }: { part: ToolPart; tutor: Tutor }) {
  const parsed = walkthroughResultSchema.safeParse(part.output);
  if (!parsed.success || !parsed.data.success) return null;
  const { success: _, ...walkthrough } = parsed.data;
  return <WalkthroughCard walkthrough={walkthrough} open={tutor.stage?.id === part.toolCallId} mobile={tutor.mobile} onOpen={() => tutor.openStage(part.toolCallId, walkthrough)} />;
}

const QUESTION_SCHEMAS: Partial<Record<CardKind, z.ZodType>> = {
  'option-list': optionListSchema,
  'question-flow': questionFlowSchema,
  'single-choice': singleChoiceSchema,
  'multi-choice': multiChoiceSchema,
  'text-input': textInputSchema,
};

/** A question's card: its controls while the run waits on it, then the answer. */
function QuestionPart({ part, tutor }: { part: ToolPart; tutor: Tutor }) {
  const name = toolNameOf(part)!;
  const kind = toolMeta(name)!.card;
  if (part.state === 'input-streaming') return <Pending kind={kind} />;
  const parsed = QUESTION_SCHEMAS[kind]!.safeParse(part.input);
  if (!parsed.success) return <Invalid kind={kind} />;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const input = parsed.data as any;
  const output = part.output as Record<string, never> | undefined;
  const open = part.state === 'input-available' && tutor.suspended.has(part.toolCallId);
  const onAnswer = open ? (result: unknown) => void tutor.answer(name, part.toolCallId, result) : undefined;
  if (kind === 'option-list') return <OptionList {...input} selected={output?.selected} onConfirm={onAnswer && ((selected) => onAnswer({ selected }))} />;
  if (kind === 'question-flow') return <QuestionFlow {...input} answers={output?.answers} onComplete={onAnswer && ((answers) => onAnswer({ answers }))} />;
  if (kind === 'single-choice') return <SingleChoice {...input} value={output?.value} onAnswer={onAnswer} />;
  if (kind === 'multi-choice') return <MultiChoice {...input} values={output?.values} onAnswer={onAnswer} />;
  return <TextQuestion {...input} text={output?.text} onAnswer={onAnswer} />;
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
      <KitIcon name={copied ? 'check' : 'copy'} className="nl-turn-action-icon" />
    </button>
  );
}

/** What the learner wrote: a lit bubble, copy, and edit on the latest. */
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
            <KitIcon name="edit" className="nl-turn-action-icon" />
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

export function MentionChip({ title, onRemove }: { title: string; onRemove?: () => void }) {
  return (
    <span className="nl-mention-chip" data-removable={!!onRemove || undefined}>
      <KitIcon name="table" className="nl-mention-chip-icon" tone="accent" />
      <span className="nl-mention-chip-title">{title}</span>
      {onRemove && (
        <button type="button" aria-label={`Remove ${title}`} onClick={onRemove} className="nl-chip-remove">
          <KitIcon name="close" className="nl-chip-remove-icon" />
        </button>
      )}
    </span>
  );
}

const THINKING_WORDS = ['Thinking', 'Cooking', 'Tackling', 'Solving', 'Cracking', 'Persuading', 'Brainstorming'];
function ThinkingIndicator({ label }: { label?: string }) {
  const [index, setIndex] = useState(() => Math.floor(Math.random() * THINKING_WORDS.length));
  useEffect(() => {
    if (label) return;
    const id = setInterval(() => setIndex((i) => (i + 1) % THINKING_WORDS.length), 2000);
    return () => clearInterval(id);
  }, [label]);
  return (
    <div className="nl-thinking">
      <Avatar />
      <span key={label ?? index} className="nl-thinking-word">
        <span className="nl-shimmer">{label ?? THINKING_WORDS[index]}...</span>
      </span>
    </div>
  );
}

/** Folds a message's parts into blocks: runs of steps (with the cards of
 * finished tools after them), text and questions between runs. */
function blocksOf(message: UIMessage, streaming: boolean): Block[] {
  const intermediate = intermediateLookups(message.parts, streaming);
  const blocks: Block[] = [];
  let run: Step[] | undefined;
  let cards: Block[] = [];
  const endRun = () => {
    blocks.push(...cards);
    cards = [];
    run = undefined;
  };
  message.parts.forEach((part, index) => {
    if (part.type === 'step-start' || part.type === 'file' || part.type.startsWith('data-')) return;
    if (part.type === 'text' && !part.text.trim()) return;
    if (part.type === 'reasoning' && !part.text.trim() && (part as { state?: string }).state !== 'streaming') return;
    const tool = asTool(part);
    const line = part.type === 'reasoning' ? 'grouped' : tool ? lineKind(tool, intermediate.has(index)) : undefined;
    if (line) {
      if (!run) {
        run = [];
        blocks.push({ kind: 'lines', index, steps: run });
      }
      run.push({ index, part });
      if (line === 'card') cards.push({ kind: 'part', index, part });
      return;
    }
    endRun();
    blocks.push({ kind: 'part', index, part });
  });
  endRun();
  return blocks;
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
    const scroller = scrollRef.current!;
    const onScroll = () => {
      const at = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 32;
      stick.current = at;
      setAtBottom(at);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const resize = new ResizeObserver(() => {
      if (stick.current) scroller.scrollTop = scroller.scrollHeight;
    });
    resize.observe(contentRef.current!);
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

/** The conversation: bubbles, replies, steps lines, cards and questions. */
export function Thread({ tutor }: { tutor: Tutor }) {
  const { messages, status } = tutor;
  const { scrollRef, contentRef, atBottom, toBottom } = useStickToBottom(messages.length, messages.at(-1)?.role);
  const last = messages.at(-1);
  const awaiting =
    status === 'submitted' ||
    (status === 'streaming' &&
      (last?.role !== 'assistant' || !last.parts.some((p) => (p.type === 'text' && p.text.trim()) || p.type === 'reasoning' || toolNameOf(p))));
  const command = COMMANDS.find((c) => c.name === tutor.lastToolChoice);
  const lastUserIndex = messages.findLastIndex((m) => m.role === 'user');

  return (
    <div className="nl-thread">
      <div ref={scrollRef} className="nl-messages">
        <div ref={contentRef} className="nl-messages-inner">
          {messages.map((message, messageIndex) => {
            const streaming = status === 'streaming' && messageIndex === messages.length - 1 && message.role === 'assistant';
            const mentions = ((message.metadata as { mentions?: Mention[] } | undefined)?.mentions ?? []).filter((m) => m?.title);
            const files = message.parts.filter((p) => p.type === 'file');
            const lastPart = message.parts.length - 1;
            return (
              <div key={message.id} className="nl-message" data-role={message.role}>
                {message.role === 'user' && mentions.length > 0 && (
                  <div className="nl-turn-mentions">
                    {mentions.map((m) => (
                      <MentionChip key={m.id} title={m.title} />
                    ))}
                  </div>
                )}
                {files.length > 0 && (
                  <div className="nl-turn-files" data-role={message.role}>
                    <div className="nl-attachments" data-variant="grid">
                      {files.map((file, i) => (
                        <div key={i} className="nl-attachment" data-variant="grid">
                          <div className="nl-attachment-preview" data-variant="grid">
                            <a href={file.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${file.filename ?? 'image'}`} className="nl-attachment-open">
                              <img src={file.url} alt={file.filename ?? 'image'} className="nl-attachment-image" />
                            </a>
                          </div>
                          {file.filename && (
                            <span title={file.filename} className="nl-attachment-badge">
                              {file.filename.length > 10 ? `${file.filename.slice(0, 10)}...` : file.filename}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {blocksOf(message, streaming).map((block): ReactNode => {
                  if (block.kind === 'lines')
                    return (
                      <div key={`steps-${block.index}`} className="nl-turn-tool nl-turn-lines">
                        <StepsGroup steps={uniqueSteps(block.steps)} />
                      </div>
                    );
                  const { part, index } = block;
                  if (part.type === 'text') {
                    if (message.role === 'user') {
                      const editable = messageIndex === lastUserIndex && status === 'ready';
                      return <UserText key={index} text={part.text} onEdit={editable ? (text) => tutor.edit(message.id, text) : undefined} />;
                    }
                    const typing = streaming && index === lastPart;
                    return (
                      <div key={index} className="nl-turn" data-role="assistant">
                        <Markdown value={part.text} />
                        {typing && <TypingDots />}
                        {!typing && (
                          <div className="nl-turn-actions">
                            <CopyButton text={part.text} />
                          </div>
                        )}
                      </div>
                    );
                  }
                  const tool = asTool(part);
                  if (!tool) return null;
                  const meta = toolMeta(toolNameOf(part)!);
                  return (
                    <div key={index} className="nl-turn-tool">
                      {meta?.question ? (
                        <QuestionPart part={tool} tutor={tutor} />
                      ) : meta?.card === 'walkthrough' ? (
                        <WalkthroughPart part={tool} tutor={tutor} />
                      ) : (
                        <ResultCard kind={meta!.card} output={tool.output} />
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {tutor.error && (
            <div className="nl-surface nl-invalid" role="alert">
              {tutor.error}
            </div>
          )}
          {awaiting && <ThinkingIndicator label={command?.label} />}
        </div>
      </div>
      {!atBottom && (
        <button type="button" className="nl-scroll-latest" aria-label="Scroll to latest" onClick={toBottom}>
          <KitIcon name="chevron-down" className="nl-scroll-latest-icon" />
        </button>
      )}
    </div>
  );
}
