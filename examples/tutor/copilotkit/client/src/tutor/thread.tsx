import { useRenderToolCall } from '@copilotkit/react-core/v2';
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Avatar, Icon, type IconName } from './icons';
import { Markdown } from './markdown';
import { TOOLS, toolIcon, toolLabel } from './tools';

/** The conversation as CopilotKit keeps it (AG-UI messages), loosely typed:
 * only the fields the thread reads. */
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export interface ChatMessage {
  id: string;
  role: string;
  content?: unknown;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  metadata?: Record<string, unknown>;
}
export interface Mention {
  id: string;
  title: string;
  source?: string;
}

/** What a reply shows, in order. */
type Part =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'reasoning'; id: string; streaming: boolean }
  | { kind: 'tool'; id: string; call: ToolCall; result?: ChatMessage; state: 'pending' | 'done' | 'failed' };
type Block = { kind: 'lines'; key: string; entries: Part[] } | { kind: 'part'; part: Part };

const nameOf = (part: Part) => (part.kind === 'tool' ? part.call.function.name : undefined);
const argsOf = (call: ToolCall): Record<string, unknown> => {
  try {
    return JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
};
const isRunning = (part: Part) => (part.kind === 'tool' && part.state === 'pending') || (part.kind === 'reasoning' && part.streaming);
const stepKey = (part: Part) => (part.kind === 'reasoning' ? 'reasoning' : part.id);
const showsCard = (part: Part) => {
  const look = TOOLS[nameOf(part) ?? ''];
  return look?.shows === 'card' || look?.shows === 'question';
};

/** A reply's parts from its AG-UI messages: reasoning, text, then the tool
 * calls each message carries, with their results looked up by id. */
function partsOf(messages: ChatMessage[], results: Map<string, ChatMessage>, live: boolean): Part[] {
  const parts: Part[] = [];
  messages.forEach((message, index) => {
    if (message.role === 'reasoning') parts.push({ kind: 'reasoning', id: message.id, streaming: live && index === messages.length - 1 });
    if (message.role !== 'assistant') return;
    if (typeof message.content === 'string' && message.content.trim()) parts.push({ kind: 'text', id: message.id, text: message.content });
    for (const call of message.toolCalls ?? []) {
      const result = results.get(call.id);
      const content = typeof result?.content === 'string' ? result.content : '';
      // A walkthrough sent back to the model to fix counts as a failed step.
      const failed = content.startsWith('Error:') || (call.function.name === 'code-walkthrough' && content.includes('"success":false'));
      parts.push({ kind: 'tool', id: call.id, call, result, state: !result ? 'pending' : failed ? 'failed' : 'done' });
    }
  });
  return parts;
}

/** The lookups that were steps toward something else: while the reply
 * streams, every lookup; after, those followed by another tool's card. */
function intermediateLookups(parts: Part[], streaming: boolean) {
  const intermediate = new Set<number>();
  const cardsAfter = new Set<string>();
  for (let index = parts.length - 1; index >= 0; index--) {
    const name = nameOf(parts[index]!);
    if (!name) continue;
    if (TOOLS[name]?.lookup && (streaming || [...cardsAfter].some((other) => other !== name))) intermediate.add(index);
    if (showsCard(parts[index]!) && !intermediate.has(index)) cardsAfter.add(name);
  }
  return intermediate;
}

/** Runs of lines (reasoning, tool calls) fold into one steps line, with the
 * cards of finished tools after it; text and questions sit between runs. */
function blocksOf(parts: Part[], streaming: boolean): Block[] {
  const intermediate = intermediateLookups(parts, streaming);
  const blocks: Block[] = [];
  let run: Part[] | undefined;
  let cards: Block[] = [];
  const endRun = () => {
    blocks.push(...cards);
    cards = [];
    run = undefined;
  };
  parts.forEach((part, index) => {
    const look = TOOLS[nameOf(part) ?? ''];
    const line =
      part.kind === 'reasoning'
        ? 'grouped'
        : part.kind === 'text' || look?.shows === 'question'
          ? undefined
          : look?.shows === 'card' && part.state === 'done' && !intermediate.has(index)
            ? 'card'
            : 'grouped';
    if (!line) {
      endRun();
      blocks.push({ kind: 'part', part });
      return;
    }
    if (!run) {
      run = [];
      blocks.push({ kind: 'lines', key: part.id, entries: run });
    }
    run.push(part);
    if (line === 'card') cards.push({ kind: 'part', part });
  });
  endRun();
  return blocks;
}

/** One line per step: a repeated step moves to where it last ran; a retried
 * failure isn't shown. */
function uniqueSteps(entries: Part[]) {
  const byKey = new Map<string, Part>();
  entries.forEach((entry, i) => {
    if (entry.kind === 'tool' && entry.state === 'failed' && entries.slice(i + 1).some((next) => nameOf(next) === nameOf(entry))) return;
    const key = stepKey(entry);
    const previous = byKey.get(key);
    byKey.delete(key);
    byKey.set(key, previous && isRunning(previous) && !isRunning(entry) ? previous : entry);
  });
  return [...byKey.values()];
}

function StatusLine({ icon, label, pending, failed }: { icon: IconName; label: string; pending?: boolean; failed?: boolean }) {
  return (
    <div className="nl-status-line" data-failed={failed || undefined} data-pending={pending || undefined}>
      <Icon name={icon} className="nl-status-line-icon" />
      <span className="nl-status-line-label">{label}</span>
    </div>
  );
}

function Line({ part }: { part: Part }) {
  if (part.kind === 'reasoning')
    return <StatusLine icon="sparkle" label={part.streaming ? 'Thinking...' : 'Thought it through'} pending={part.streaming} />;
  if (part.kind !== 'tool') return null;
  const name = part.call.function.name;
  return <StatusLine icon={toolIcon(name)} label={toolLabel(name, part.state, argsOf(part.call))} pending={part.state === 'pending'} failed={part.state === 'failed'} />;
}

/** The latest step, "+N" and a chevron that expands every step. */
function Steps({ entries }: { entries: Part[] }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const latest = entries.at(-1);
  if (!latest) return null;
  const canExpand = entries.length > 1;
  const expanded = open && canExpand;
  return (
    <div className="nl-steps">
      <div className="nl-steps-head" data-expandable={canExpand || undefined}>
        <span className="nl-steps-current" key={expanded ? 'summary' : stepKey(latest)}>
          {expanded ? <StatusLine icon="list" label={`${entries.length} steps`} pending={entries.some(isRunning)} /> : <Line part={latest} />}
        </span>
        {canExpand && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            aria-label={expanded ? 'Hide steps' : `Show all ${entries.length} steps`}
            onClick={() => setOpen((value) => !value)}
            className="nl-steps-toggle"
          >
            {!expanded && <span className="nl-steps-more">+{entries.length - 1}</span>}
            <Icon name="chevron-down" className="nl-steps-chevron" />
          </button>
        )}
      </div>
      {expanded && (
        <div id={panelId} className="nl-steps-panel">
          <div className="nl-steps-list">
            {entries.map((entry) => (
              <div key={stepKey(entry)}>
                <Line part={entry} />
              </div>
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

const TypingDots = () => (
  <span className="nl-typing-dots" aria-hidden="true">
    <span />
    <span />
    <span />
  </span>
);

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

export const MentionChip = ({ title, onRemove }: { title: string; onRemove?: () => void }) => (
  <span className="nl-mention-chip" data-removable={!!onRemove || undefined}>
    <Icon name="table" className="nl-mention-chip-icon nl-tone-text-accent" />
    <span className="nl-mention-chip-title">{title}</span>
    {onRemove && (
      <button type="button" aria-label={`Remove ${title}`} onClick={onRemove} className="nl-chip-remove">
        <Icon name="close" className="nl-chip-remove-icon" />
      </button>
    )}
  </span>
);

/** A user message's text and images. */
function userContent(message: ChatMessage) {
  if (typeof message.content === 'string') return { text: message.content, images: [] as { url: string; name: string }[] };
  const parts = (Array.isArray(message.content) ? message.content : []) as {
    type: string;
    text?: string;
    source?: { type: string; value: string; mimeType?: string };
    metadata?: { filename?: string };
  }[];
  return {
    text: parts.flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('\n'),
    images: parts.flatMap((part) =>
      part.type === 'image' && part.source
        ? [{ url: part.source.type === 'url' ? part.source.value : `data:${part.source.mimeType};base64,${part.source.value}`, name: part.metadata?.filename ?? 'image' }]
        : [],
    ),
  };
}

function Images({ images }: { images: { url: string; name: string }[] }) {
  return (
    <div className="nl-turn-files" data-role="user">
      <div className="nl-attachments" data-variant="grid">
        {images.map((image, index) => (
          <div key={index} className="nl-attachment" data-variant="grid">
            <div className="nl-attachment-preview" data-variant="grid">
              <a href={image.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${image.name}`} className="nl-attachment-open">
                <img src={image.url} alt={image.name} className="nl-attachment-image" />
              </a>
            </div>
            <span title={image.name} className="nl-attachment-badge">
              {image.name.length > 10 ? `${image.name.slice(0, 10)}...` : image.name}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const THINKING_WORDS = ['Thinking', 'Cooking', 'Tackling', 'Solving', 'Cracking', 'Persuading', 'Brainstorming'];

/** While a reply is on its way: the avatar and a rotating word, or the
 * forced command's label. */
function Thinking({ label }: { label?: string }) {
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
    // Only scrolling up lets go; content or the box changing size doesn't.
    let last = scroller.scrollTop;
    const onScroll = () => {
      const at = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 32;
      if (at) stick.current = true;
      else if (scroller.scrollTop < last - 2) stick.current = false;
      last = scroller.scrollTop;
      setAtBottom(at || stick.current);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const resize = new ResizeObserver(() => {
      if (stick.current) scroller.scrollTop = scroller.scrollHeight;
    });
    resize.observe(content);
    resize.observe(scroller);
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

/**
 * The thread, rendered headlessly from `agent.messages`: user bubbles,
 * replies as markdown, tool calls folded into steps lines, and each card or
 * question drawn by the renderer registered with CopilotKit for its tool
 * (`useRenderToolCall`).
 */
export function Thread({
  messages,
  running,
  commandLabel,
  onEdit,
}: {
  messages: ChatMessage[];
  running: boolean;
  /** The forced command of the latest send, shown while waiting. */
  commandLabel?: string;
  onEdit: (messageId: string, text: string) => void;
}) {
  const renderToolCall = useRenderToolCall();
  const { scrollRef, contentRef, atBottom, toBottom } = useStickToBottom(messages.length, messages.at(-1)?.role);
  const results = useMemo(() => new Map(messages.filter((m) => m.role === 'tool' && m.toolCallId).map((m) => [m.toolCallId!, m])), [messages]);

  // A user message, then its reply: every message up to the next user message.
  const turns: { user?: ChatMessage; reply: ChatMessage[] }[] = [];
  for (const message of messages) {
    if (message.role === 'user') turns.push({ user: message, reply: [] });
    else if (turns.length) turns.at(-1)!.reply.push(message);
    else turns.push({ reply: [message] });
  }
  const lastUserId = messages.findLast((m) => m.role === 'user')?.id;
  const lastParts = turns.length ? partsOf(turns.at(-1)!.reply, results, running) : [];
  const awaiting = running && !lastParts.length;

  const card = (part: Extract<Part, { kind: 'tool' }>) => (
    <div key={part.id} className="nl-turn-tool">
      {renderToolCall({ toolCall: part.call, toolMessage: part.result as never })}
    </div>
  );

  return (
    <div className="nl-thread">
      <div ref={scrollRef} className="nl-messages">
        <div ref={contentRef} className="nl-messages-inner">
          {turns.map((turn, index) => {
            const live = running && index === turns.length - 1;
            const parts = partsOf(turn.reply, results, live);
            const user = turn.user && userContent(turn.user);
            const mentions = ((turn.user?.metadata?.mentions as Mention[] | undefined) ?? []).filter((m) => m?.id && m?.title);
            return (
              <Fragment key={turn.user?.id ?? turn.reply[0]?.id}>
                {turn.user && user && (
                  <div className="nl-message" data-role="user">
                    {mentions.length > 0 && (
                      <div className="nl-turn-mentions">
                        {mentions.map((mention) => (
                          <MentionChip key={`${mention.source ?? ''}:${mention.id}`} title={mention.title} />
                        ))}
                      </div>
                    )}
                    {user.images.length > 0 && <Images images={user.images} />}
                    {user.text && (
                      <UserText
                        text={user.text}
                        onEdit={turn.user.id === lastUserId && !running ? (text) => onEdit(turn.user!.id, text) : undefined}
                      />
                    )}
                  </div>
                )}
                {parts.length > 0 && (
                  <div className="nl-message" data-role="assistant">
                    {blocksOf(parts, live).map((block): ReactNode => {
                      if (block.kind === 'lines')
                        return (
                          <div key={`steps-${block.key}`} className="nl-turn-tool nl-turn-lines">
                            <Steps entries={uniqueSteps(block.entries)} />
                          </div>
                        );
                      const { part } = block;
                      if (part.kind === 'text') {
                        const streaming = live && part === parts.at(-1);
                        return (
                          <div key={part.id} className="nl-turn" data-role="assistant">
                            <Markdown value={part.text} />
                            {streaming && <TypingDots />}
                            {!streaming && (
                              <div className="nl-turn-actions">
                                <CopyButton text={part.text} />
                              </div>
                            )}
                          </div>
                        );
                      }
                      return part.kind === 'tool' ? card(part) : null;
                    })}
                  </div>
                )}
              </Fragment>
            );
          })}
          {awaiting && <Thinking label={commandLabel} />}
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
