import type { ChatStatus, UIMessage } from 'ai';
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { createToolRegistry, isToolStates, stateOf, toolNameOf, type ToolDesign, type ToolPartLike } from '../react/registry.js';
import { ChatTranscript } from '../react/transcript.js';
import type { Assistant } from '../react/use-assistant.js';
import { inputCollectionManifest } from '../builtins/tools.js';
import { labelFor, toolStatus } from '../core/status.js';
import { fillTemplate } from '../core/template.js';
import { StatusLine, StepsGroup, ThinkingIndicator, TypingDots, uniqueSteps, type StepEntry } from './activity.js';
import { Attachment, AttachmentInfo, AttachmentPreview, Attachments } from './attachments.js';
import { MentionChip } from './composer.js';
import { KitIcon } from './kit.js';
import { defaultToolLabels, kitIconComponent, mentionLook, toolIcon } from './looks.js';
import { Markdown } from './markdown.js';
// A cycle with the index, read only at render time.
import { builtinRenderers, ToolApproval } from './index.js';

type Part = UIMessage['parts'][number];
type FilePart = Extract<Part, { type: 'file' }>;

/** What a message shows, in order: a run of tool lines, or one part. */
type Block = { kind: 'lines'; index: number; entries: StepEntry<ToolPartLike>[] } | { kind: 'part'; index: number; part: Part };

/** One line per call; a call without an id keeps its place. */
const stepKey = ({ part, idx }: StepEntry<ToolPartLike>) =>
  // Every reasoning pass is one line, at the latest pass.
  part.type === 'reasoning' ? 'reasoning' : (part.toolCallId ?? `part-${idx}`);
const isRunningPart = (part: ToolPartLike) =>
  part.state === 'input-streaming' || part.state === 'input-available' || (part.type === 'reasoning' && part.state === 'streaming');
/** A failed call that the same tool ran again after: only the retry shows. */
const isRetriedFailure = (part: ToolPartLike, later: ToolPartLike[]) =>
  part.state === 'output-error' && later.some((next) => toolNameOf(next) === toolNameOf(part));

/** The `@` items a sent message carries (`metadata.mentions`). */
function mentionsOf(message: UIMessage): { id: string; title: string; source?: string }[] {
  const mentions = (message.metadata as { mentions?: unknown } | undefined)?.mentions;
  if (!Array.isArray(mentions)) return [];
  return mentions.filter((m): m is { id: string; title: string; source?: string } => typeof m?.id === 'string' && typeof m?.title === 'string');
}

/** The assistant's mark: a spark in a lit, accent-tinted disc. */
export function AssistantAvatar({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  return (
    <span className="nl-avatar" data-size={size} aria-hidden="true">
      <svg viewBox="0 0 24 24" className="nl-avatar-mark">
        <path d="M12 3.5c.5 3.9 2.6 6 6.5 6.5-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5 3.9-.5 6-2.6 6.5-6.5Z" />
        <path d="M18.5 15.5c.2 1.4.9 2.1 2.3 2.3-1.4.2-2.1.9-2.3 2.3-.2-1.4-.9-2.1-2.3-2.3 1.4-.2 2.1-.9 2.3-2.3Z" />
      </svg>
    </span>
  );
}

/** Keeps a scroll container at its end while content grows, unless the
 * reader has scrolled up; says whether it's at the end. */
function useStickToBottom(messageCount: number, lastRole?: string) {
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
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
      if (stick.current) scroller.scrollTop = scroller.scrollHeight;
    });
    resize?.observe(content);
    scroller.scrollTop = scroller.scrollHeight;
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      resize?.disconnect();
    };
  }, []);
  // A message the user just sent brings the thread back to its end.
  useEffect(() => {
    if (lastRole === 'user') toBottom();
  }, [messageCount, lastRole]);
  return { scrollRef, contentRef, atBottom, toBottom };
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
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined);
      }}
    >
      <KitIcon name={copied ? 'check' : 'copy'} className="nl-turn-action-icon" />
    </button>
  );
}

/** A sent message, edited in place: Enter sends it again, Escape cancels. */
function EditBox({ text, onSave, onCancel }: { text: string; onSave: (text: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(text);
  const save = () => {
    if (value.trim()) onSave(value.trim());
  };
  return (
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
            // Handled here, so a sheet around the chat stays open.
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <div className="nl-turn-edit-actions">
        <button type="button" className="nl-turn-edit-cancel" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="nl-turn-edit-send" disabled={!value.trim()} onClick={save}>
          Send
        </button>
      </div>
    </div>
  );
}

/** What the user wrote: a lit bubble at the end, with copy and (on the
 * latest message) edit below it. */
function UserText({ text, onEdit }: { text: string; onEdit?: (text: string) => void }) {
  const [editing, setEditing] = useState(false);
  if (editing && onEdit) {
    return (
      <div className="nl-turn" data-role="user" data-editing="true">
        <EditBox
          text={text}
          onCancel={() => setEditing(false)}
          onSave={(next) => {
            setEditing(false);
            onEdit(next);
          }}
        />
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
          <button type="button" className="nl-turn-action" aria-label="Edit" title="Edit" onClick={() => setEditing(true)}>
            <KitIcon name="edit" className="nl-turn-action-icon" />
          </button>
        )}
      </div>
    </div>
  );
}

/** A reply: open text on the panel, dots while it's still coming, then
 * copy below. */
function AssistantText({ text, streaming, Text }: { text: string; streaming: boolean; Text: ComponentType<{ value: string }> }) {
  return (
    <div className="nl-turn" data-role="assistant">
      <Text value={text} />
      {streaming && <TypingDots />}
      {!streaming && text.trim() && (
        <div className="nl-turn-actions">
          <CopyButton text={text} />
        </div>
      )}
    </div>
  );
}

function Files({
  messageId,
  files,
  role,
  fileUrl,
}: {
  messageId: string;
  files: { index: number; part: FilePart }[];
  role: string;
  fileUrl: (url: string) => string;
}) {
  return (
    <div className="nl-turn-files" data-role={role}>
      <Attachments variant="grid">
        {files.map(({ index, part }) => (
          <Attachment
            key={index}
            data={{ id: `${messageId}-${index}`, type: 'file', filename: part.filename, mediaType: part.mediaType, url: fileUrl(part.url) }}
          >
            <AttachmentPreview />
            <AttachmentInfo />
          </Attachment>
        ))}
      </Attachments>
    </div>
  );
}

/** Nothing of the reply on screen yet: it was just sent, or the reply so
 * far has no text, no tool calls and no reasoning (each shows on its own). */
export function isAwaitingReply(status: ChatStatus, messages: readonly UIMessage[]) {
  if (status === 'submitted') return true;
  if (status !== 'streaming') return false;
  const last = messages.at(-1);
  if (!last || last.role !== 'assistant') return true;
  return !last.parts.some(
    (part) => (part.type === 'text' && part.text.trim() !== '') || part.type === 'reasoning' || toolNameOf(part as ToolPartLike),
  );
}

export interface AssistantThreadProps<M extends UIMessage> {
  assistant: Assistant<M, unknown>;
  /** Your own components for tools, by tool name. */
  renderers?: Record<string, ToolDesign<any, any>>;
  /** Renders the assistant's text; the built-in `Markdown` by default. */
  Markdown?: ComponentType<{ value: string }>;
  /** Beside "Thinking..." while a reply is on its way. */
  avatar?: ReactNode;
  /** After the messages, e.g. a notice that the chat can't send. */
  footer?: ReactNode;
  /** Only shows the conversation: no edit, answers, approvals or retries. */
  readOnly?: boolean;
}

/**
 * The conversation, as `AssistantPanel` shows it by default: the user's
 * messages as bubbles with copy and edit, the assistant's replies as open
 * markdown with copy, tool calls through the built-in UIs or `renderers`,
 * attached files, a thinking line while a reply is on its way, and a
 * button back to the latest message after scrolling up.
 */
export function AssistantThread<M extends UIMessage>({
  assistant,
  renderers,
  Markdown: Text = Markdown,
  avatar = <AssistantAvatar />,
  footer,
  readOnly = false,
}: AssistantThreadProps<M>) {
  const { tools, messages, status } = assistant;
  const registry = useMemo(
    () => createToolRegistry(tools ?? { version: 1, tools: [] }, renderers ?? {}, { builtins: builtinRenderers, Approval: ToolApproval }),
    [tools, renderers],
  );
  const { scrollRef, contentRef, atBottom, toBottom } = useStickToBottom(messages.length, messages.at(-1)?.role);
  const awaiting = isAwaitingReply(status, messages);
  const command = assistant.lastToolChoice && assistant.commands.find((c) => c.name === assistant.lastToolChoice);
  // With the question tools every createChat chat has, as the registry knows them.
  const toolsByName = useMemo(
    () => new Map([...inputCollectionManifest(), ...(tools?.tools ?? [])].map((tool) => [tool.name, tool])),
    [tools],
  );

  /**
   * Whether a tool part shows as a line, as AB's chat does: an activity
   * tool always (`alone` when it's `standalone`), any other tool while it
   * runs or when it fails, then as its card once done. Questions and
   * approvals are always cards; hidden tools show nothing. A finished card
   * tool keeps its line in the steps (`card`), and its card follows them,
   * unless it was a step toward something else (`intermediate`): then only
   * its line shows.
   */
  /** Whether this client draws a card for a tool: the app's renderer, or a
   * built-in it has. Anything else would only show its name and status. */
  const drawsCard = (tool: { ui?: { kind?: string; component?: string } }, name: string) =>
    !!renderers?.[name] || (tool.ui?.kind === 'builtin' && !!tool.ui.component && tool.ui.component in builtinRenderers);
  const lineKind = (part: ToolPartLike, intermediate = false): 'grouped' | 'alone' | 'card' | undefined => {
    const name = toolNameOf(part);
    if (!name) return undefined;
    const tool = toolsByName.get(name);
    const status = toolStatus(part.state ?? '', tool?.execution);
    if (status === 'awaiting-approval' || tool?.execution === 'human' || tool?.ui?.kind === 'hidden') return undefined;
    // No card to show (an activity, or a card this client can't draw): only its step.
    if (!tool || !drawsCard(tool, name)) return tool?.ui?.display === 'standalone' ? 'alone' : 'grouped';
    // A tool designed state by state shows the states it designs as cards.
    const own = renderers?.[name];
    if (own && isToolStates(own)) {
      if (status !== 'done') return own[stateOf(status)] ? 'card' : 'grouped';
      if (!own.done) return 'grouped';
    }
    return status === 'done' && !intermediate ? 'card' : 'grouped';
  };
  /** Whether a part shows a card once done: a built-in or custom card, a
   * question or an approval, not an activity line or a hidden tool. */
  const showsCard = (part: ToolPartLike) => {
    const name = toolNameOf(part);
    const tool = name ? toolsByName.get(name) : undefined;
    if (!name || !tool || tool.ui?.kind === 'hidden') return false;
    return drawsCard(tool, name);
  };
  /**
   * The lookups in a message that were steps toward something else, as AB
   * decides: while the message streams, every lookup; after, those followed
   * by another tool's card or a question. A lookup that is the final result
   * ("show me both tables": two calls of one tool) keeps its card.
   */
  const intermediateLookups = (parts: readonly ToolPartLike[], streaming: boolean) => {
    const intermediate = new Set<number>();
    const cardsAfter = new Set<string>();
    for (let index = parts.length - 1; index >= 0; index--) {
      const part = parts[index]!;
      const name = toolNameOf(part);
      if (!name) continue;
      const lookup = toolsByName.get(name)?.ui?.lookup;
      if (lookup && (streaming || [...cardsAfter].some((other) => other !== name))) intermediate.add(index);
      // A lookup that turned into a line isn't a card that hides others.
      if (showsCard(part) && !intermediate.has(index)) cardsAfter.add(name);
    }
    return intermediate;
  };
  /** A program's tool calls (a tool with `ui.innerCalls`), as tool parts. */
  const innerCallsOf = (part: ToolPartLike): ToolPartLike[] => {
    const name = toolNameOf(part);
    if (!name || !toolsByName.get(name)?.ui?.innerCalls) return [];
    const calls = (part.output as { calls?: { id: string; name: string; input: unknown; status: string; error?: string }[] } | undefined)?.calls;
    return (calls ?? []).map((call) => ({
      type: `tool-${call.name}`,
      toolCallId: call.id,
      state: call.status === 'done' ? 'output-available' : call.status === 'failed' ? 'output-error' : 'input-available',
      input: call.input,
      ...(call.error && { errorText: call.error }),
    }));
  };
  const renderLine = ({ part }: StepEntry<ToolPartLike>) => {
    // The model thinking before it acts: a long pass shows as a live step.
    if (part.type === 'reasoning') {
      const thinking = part.state === 'streaming';
      return <StatusLine icon={kitIconComponent('sparkle')} label={thinking ? 'Thinking...' : 'Thought it through'} pending={thinking} />;
    }
    const call = registry.callOf(part);
    if (!call) return null;
    // A result that says it didn't work (`success: false`, e.g. sent back
    // to fix) is a failed step, not a done one.
    const result = call.output as { success?: unknown; skipped?: unknown } | undefined;
    const refused = call.status === 'done' && result?.success === false && !result.skipped;
    const which = refused ? 'failed' : labelFor(call.status);
    const template = refused ? toolsByName.get(call.name)?.ui?.labels?.failed : undefined;
    const label = refused
      ? (template ? fillTemplate(template, { input: call.input, output: call.output }) : defaultToolLabels(call.name).failed)
      : (call.label ?? defaultToolLabels(call.name)[which]);
    return <StatusLine icon={toolIcon(toolsByName.get(call.name))} label={label} pending={which === 'pending'} failed={which === 'failed'} />;
  };

  return (
    <div className="nl-thread">
      <div ref={scrollRef} className="nl-messages">
        <div ref={contentRef} className="nl-messages-inner">
          <ChatTranscript
            messages={messages}
            status={status}
            renderMessage={(message, { isStreaming, isLastUserMessage }) => {
              const lastPart = message.parts.length - 1;
              const files: { index: number; part: FilePart }[] = [];
              message.parts.forEach((part, index) => {
                if (part.type === 'file') files.push({ index, part });
              });
              // Runs of steps (reasoning and tool lines) fold into one steps
              // line, and the cards of finished tools in the run follow it;
              // text and questions sit between runs. Step marks, empty text
              // and files (shown above) don't break a run.
              const intermediate = intermediateLookups(message.parts as ToolPartLike[], isStreaming);
              const blocks: Block[] = [];
              let run: StepEntry<ToolPartLike>[] | undefined;
              let cards: Block[] = [];
              const endRun = () => {
                blocks.push(...cards);
                cards = [];
                run = undefined;
              };
              message.parts.forEach((part, index) => {
                if (part.type === 'step-start' || part.type === 'file') return;
                if (part.type === 'text' && !part.text.trim()) return;
                const line = part.type === 'reasoning' ? 'grouped' : lineKind(part as ToolPartLike, intermediate.has(index));
                if (line) {
                  if (!run || line === 'alone') {
                    if (run) endRun();
                    run = [];
                    blocks.push({ kind: 'lines', index, entries: run });
                  }
                  run.push({ idx: index, part: part as ToolPartLike });
                  // Code mode: the calls a program made are steps of their own.
                  for (const inner of innerCallsOf(part as ToolPartLike)) run.push({ idx: index, part: inner });
                  if (line === 'card') cards.push({ kind: 'part', index, part });
                  if (line === 'alone') endRun();
                  return;
                }
                endRun();
                blocks.push({ kind: 'part', index, part });
              });
              endRun();
              return (
                <div className="nl-message" data-role={message.role}>
                  {message.role === 'user' && mentionsOf(message).length > 0 && (
                    <div className="nl-turn-mentions">
                      {mentionsOf(message).map((mention) => (
                        <MentionChip key={`${mention.source ?? ''}:${mention.id}`} title={mention.title} look={mentionLook(mention)} />
                      ))}
                    </div>
                  )}
                  {files.length > 0 && <Files messageId={message.id} files={files} role={message.role} fileUrl={assistant.fileUrl} />}
                  {blocks.map((block) => {
                    if (block.kind === 'lines') {
                      return (
                        <div key={`steps-${block.index}`} className="nl-turn-tool nl-turn-lines">
                          <StepsGroup
                            entries={uniqueSteps(block.entries, { keyOf: stepKey, isRunning: isRunningPart, isRetriedFailure })}
                            keyOf={stepKey}
                            isRunning={isRunningPart}
                            renderLine={renderLine}
                          />
                        </div>
                      );
                    }
                    const { part, index } = block;
                    if (part.type === 'text') {
                      if (message.role === 'user') {
                        const editable = !readOnly && isLastUserMessage && status === 'ready';
                        return <UserText key={index} text={part.text} onEdit={editable ? (text) => assistant.edit(message.id, text) : undefined} />;
                      }
                      return <AssistantText key={index} text={part.text} streaming={isStreaming && index === lastPart} Text={Text} />;
                    }
                    const tool = toolNameOf(part as ToolPartLike);
                    if (!tool) return null;
                    return (
                      <div key={index} className="nl-turn-tool">
                        <registry.ToolPart
                          part={part as ToolPartLike}
                          onAnswer={readOnly ? undefined : (toolCallId, output) => assistant.answer({ tool, toolCallId, output })}
                          onApprove={readOnly ? undefined : (approval) => void assistant.chat.addToolApprovalResponse(approval as never)}
                          onRetry={
                            !readOnly && message.id === messages.at(-1)?.id && status === 'ready'
                              ? (call) => void assistant.send('Try that again.', { toolChoice: call.name })
                              : undefined
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              );
            }}
          />
          {footer}
          {awaiting && <ThinkingIndicator streaming={false} label={command ? command.label : undefined} avatar={avatar} />}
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
