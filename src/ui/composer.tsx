import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  useComposerFit,
  useComposerMenu,
  useComposerSnippets,
  useFileDrop,
  useFocusRequest,
  type ComposerCommand,
  type ComposerMention,
  type PastedSnippet,
} from '../react/composer-input.js';
import type { ComposerState } from '../react/composer-state.js';
import { useSpeechInput } from '../react/speech.js';
import type { AttachmentData } from '../client/attachments.js';
import { Attachment, AttachmentInfo, AttachmentPreview, AttachmentRemove, Attachments } from './attachments.js';
import type { ChipTone } from './card.js';
import { KitIcon, cx, usePart, useUiKit, type IconComponent } from './kit.js';

/** A `/` command as the composer shows it. */
export interface ComposerCommandItem extends ComposerCommand {
  icon?: IconComponent;
  tone?: ChipTone;
  /** What it does, after its name in the menu. */
  description?: string;
}

/** How a mention shows: its kind's icon and tone, and a word on the right
 * of its menu row. */
export interface MentionLook {
  icon?: IconComponent;
  tone?: ChipTone;
  meta?: string;
}

/** A next step offered above the message box. */
export interface SuggestionChip {
  label: string;
  icon?: IconComponent;
  tone?: ChipTone;
  onClick: () => void;
}

const sameById = (a: ComposerMention, b: ComposerMention) => a.id === b.id;
const noLook = (): MentionLook => ({});

function ToneIcon({ icon: Icon, tone = 'neutral', className }: { icon?: IconComponent; tone?: ChipTone; className: string }) {
  if (!Icon) return null;
  return <Icon className={cx(className, `nl-tone-text-${tone}`)} aria-hidden="true" />;
}

/**
 * Next steps as one row of chips. A row that doesn't fit scrolls sideways:
 * arrows at the ends, and the side with chips out of view fades out.
 * `centered` centres them while they fit.
 */
export function SuggestionChips({
  chips,
  disabled = false,
  centered = false,
  className,
}: {
  chips: SuggestionChip[];
  disabled?: boolean;
  centered?: boolean;
  className?: string;
}) {
  const part = usePart();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [hidden, setHidden] = useState({ start: false, end: false });

  const updateHidden = () => {
    const el = scrollRef.current;
    if (!el) return;
    // 1px slack: fractional widths can leave scrollLeft just shy of the end.
    const start = el.scrollLeft > 1;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setHidden((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  };

  const labels = chips.map((chip) => chip.label).join('\n');
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const check = () => {
      setOverflow(el.scrollWidth > el.clientWidth);
      updateHidden();
    };
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [labels]);

  const scroll = (direction: 1 | -1) => scrollRef.current?.scrollBy({ left: direction * 160, behavior: 'smooth' });
  if (!chips.length) return null;

  return (
    <div className={part('suggestions', 'nl-suggestions', className)}>
      {overflow && (
        <button type="button" aria-label="Scroll suggestions left" onClick={() => scroll(-1)} className="nl-suggestions-arrow">
          <KitIcon name="chevron-left" className="nl-suggestions-arrow-icon" />
        </button>
      )}
      <div
        ref={scrollRef}
        onScroll={updateHidden}
        className="nl-suggestions-row"
        data-centered={centered || undefined}
        style={{
          maskImage: `linear-gradient(to right, ${hidden.start ? 'transparent' : 'black'}, black 24px, black calc(100% - 24px), ${hidden.end ? 'transparent' : 'black'})`,
        }}
      >
        {chips.map(({ label, icon, tone, onClick }) => (
          <button key={label} type="button" disabled={disabled} onClick={onClick} className={part('suggestion', 'nl-suggestion')}>
            <ToneIcon icon={icon} tone={tone} className="nl-suggestion-icon" />
            {label}
          </button>
        ))}
      </div>
      {overflow && (
        <button type="button" aria-label="Scroll suggestions right" onClick={() => scroll(1)} className="nl-suggestions-arrow">
          <KitIcon name="chevron-right" className="nl-suggestions-arrow-icon" />
        </button>
      )}
    </div>
  );
}

/** Something attached with `@`, and in the message box a button to take it
 * off again. */
export function MentionChip({ title, look = {}, onRemove }: { title: string; look?: MentionLook; onRemove?: () => void }) {
  return (
    <span className="nl-mention-chip" data-removable={!!onRemove || undefined}>
      <ToneIcon icon={look.icon} tone={look.tone} className="nl-mention-chip-icon" />
      <span className="nl-mention-chip-title">{title}</span>
      {onRemove && (
        <button type="button" aria-label={`Remove ${title}`} onClick={onRemove} className="nl-chip-remove">
          <KitIcon name="close" className="nl-chip-remove-icon" />
        </button>
      )}
    </span>
  );
}

/** The menu above the box: `/` commands or what `@` can attach. Inline,
 * not portalled, so a scroll-locked sheet can't freeze its list. */
function ComposerMenu<C extends ComposerCommandItem, M extends ComposerMention>({
  menuRef,
  commands,
  mentions,
  mentionLook,
  highlightedIndex,
  onHighlight,
  onSelectCommand,
  onSelectMention,
}: {
  menuRef: RefObject<HTMLDivElement | null>;
  commands: C[];
  mentions: M[];
  mentionLook: (mention: M) => MentionLook;
  highlightedIndex: number;
  onHighlight: (index: number) => void;
  onSelectCommand: (command: C) => void;
  onSelectMention: (mention: M) => void;
}) {
  const part = usePart();
  return (
    <div ref={menuRef} className={part('composer.menu', 'nl-composer-menu')}>
      {commands.map((command, i) => (
        <button
          key={command.name}
          type="button"
          data-command-index={i}
          data-highlighted={i === highlightedIndex || undefined}
          // Not `disabled`: still reachable with the arrow keys, so it's read
          // out; picking it does nothing.
          aria-disabled={command.comingSoon || undefined}
          onClick={() => onSelectCommand(command)}
          onMouseEnter={() => onHighlight(i)}
          className="nl-menu-row"
        >
          <ToneIcon icon={command.icon} tone={command.tone} className="nl-menu-row-icon" />
          <span className="nl-menu-row-name">{command.label}</span>
          <span className="nl-menu-row-meta">{command.description}</span>
          {command.comingSoon && <span className="nl-menu-row-soon">Coming soon</span>}
        </button>
      ))}
      {mentions.map((mention, i) => {
        const look = mentionLook(mention);
        return (
          <button
            // Ids can repeat across kinds of things.
            key={`${i}:${mention.id}`}
            type="button"
            data-command-index={i}
            data-highlighted={i === highlightedIndex || undefined}
            onClick={() => onSelectMention(mention)}
            onMouseEnter={() => onHighlight(i)}
            className="nl-menu-row"
          >
            <ToneIcon icon={look.icon} tone={look.tone} className="nl-menu-row-icon" />
            <span className="nl-menu-row-name nl-menu-row-title">{mention.title}</span>
            {look.meta && <span className="nl-menu-row-meta nl-menu-row-kind">{look.meta}</span>}
          </button>
        );
      })}
    </div>
  );
}

const LANGUAGE_LABELS: Record<NonNullable<PastedSnippet['language']>, string> = { sql: 'SQL', python: 'Python', r: 'R' };
const PREVIEW_LINES = 4;
const MAX_EDIT_ROWS = 12;

/**
 * A pasted block of code or markdown in the message box: what it is and how
 * long, its first lines (coloured through the kit's `codeLines`), and all of
 * it on expanding. Edited in place; emptied, it goes.
 */
export function PastedSnippetCard({
  snippet,
  onRemove,
  onChange,
}: {
  snippet: PastedSnippet;
  onRemove: () => void;
  onChange: (text: string) => void;
}) {
  const kit = useUiKit();
  const part = usePart();
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const lines = snippet.text.replace(/\n+$/, '').split('\n');
  const label = snippet.kind === 'markdown' ? 'Markdown' : snippet.language ? LANGUAGE_LABELS[snippet.language] : 'Code';
  const name = label.toLowerCase();
  const long = lines.length > PREVIEW_LINES;
  const shown = expanded ? lines : lines.slice(0, PREVIEW_LINES);
  const colour = snippet.kind === 'code' && snippet.language ? (kit.codeLines ?? kit.explainer?.codeLines) : undefined;
  const coloured = useMemo(
    () => (colour ? colour(shown.join('\n'), snippet.language!) : undefined),
    [colour, shown.join('\n'), snippet.language],
  );

  const finish = () => {
    setEditing(false);
    if (!snippet.text.trim()) onRemove();
  };

  return (
    <div className={part('snippet', 'nl-snippet')}>
      <div className="nl-snippet-head">
        <KitIcon name={snippet.kind === 'code' ? 'snippet' : 'document'} className="nl-snippet-kind-icon" />
        <span className="nl-snippet-label">{label}</span>
        <span className="nl-snippet-lines">
          {lines.length} line{lines.length === 1 ? '' : 's'}
        </span>
        {editing ? (
          <button type="button" onClick={finish} className="nl-snippet-done">
            <KitIcon name="check" className="nl-snippet-button-icon" />
            Done
          </button>
        ) : (
          <button type="button" onClick={() => setEditing(true)} aria-label={`Edit the pasted ${name}`} title="Edit" className="nl-snippet-button">
            <KitIcon name="edit" className="nl-snippet-button-icon" />
          </button>
        )}
        <button type="button" onClick={onRemove} aria-label={`Remove the pasted ${name}`} title="Remove" className="nl-snippet-button">
          <KitIcon name="close" className="nl-snippet-close-icon" />
        </button>
      </div>
      {editing ? (
        <textarea
          value={snippet.text}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            finish();
          }}
          aria-label={`The pasted ${name}`}
          spellCheck={false}
          autoFocus
          rows={Math.min(Math.max(lines.length, 2), MAX_EDIT_ROWS)}
          className="nl-snippet-editor"
          data-kind={snippet.kind}
        />
      ) : (
        <>
          <div className="nl-snippet-body">
            <pre className="nl-snippet-preview" data-kind={snippet.kind} data-expanded={expanded || undefined}>
              {shown.map((line, i) => (
                <div key={i} className="nl-snippet-line">
                  {coloured?.[i]
                    ? coloured[i]!.map((token, j) => (
                        <span key={j} className={token.className}>
                          {token.text}
                        </span>
                      ))
                    : line}
                  {!line && ' '}
                </div>
              ))}
            </pre>
            {long && !expanded && <div className="nl-snippet-fade" />}
          </div>
          {long && (
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)} className="nl-snippet-toggle">
              {expanded ? 'Show less' : `Show all ${lines.length} lines`}
              <KitIcon name="chevron-down" className="nl-snippet-toggle-icon" />
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** A key for each file: the same file attached twice gets a second one. */
function fileKeys(files: File[]) {
  const seen = new Map<string, number>();
  return files.map((file) => {
    const base = `${file.name}:${file.size}:${file.lastModified}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return `${base}:${count}`;
  });
}

function FileChips({ files, onRemove }: { files: File[]; onRemove: (index: number) => void }) {
  const urls = useMemo(() => files.map((file) => URL.createObjectURL(file)), [files]);
  useEffect(() => () => urls.forEach((url) => URL.revokeObjectURL(url)), [urls]);
  const keys = useMemo(() => fileKeys(files), [files]);
  if (!files.length) return null;
  return (
    <div className="nl-composer-files">
      <Attachments variant="inline">
        {files.map((file, i) => {
          const data: AttachmentData = { id: String(i), type: 'file', filename: file.name, mediaType: file.type, url: urls[i] };
          return (
            <Attachment key={keys[i]} data={data} onRemove={() => onRemove(i)}>
              <AttachmentPreview />
              <AttachmentInfo />
              <AttachmentRemove />
            </Attachment>
          );
        })}
      </Attachments>
    </div>
  );
}

export interface MessageComposerProps<C extends ComposerCommandItem, M extends ComposerMention> {
  /** The box's state (`useComposerState`, or `useAssistant().composer`). */
  composer: ComposerState<C, M>;
  onSubmit: () => void;
  /** Off while the user can't write (signed out, a question waiting). */
  disabled?: boolean;
  /** While a reply streams, send becomes Stop; typing stays on. */
  streaming?: boolean;
  onStop?: () => void;
  /** The `/` commands. */
  commands?: C[];
  /** What `@` can attach; without it, `@` is just text. */
  mentionOptions?: M[];
  /** Default: the same id. */
  sameMention?: (a: M, b: M) => boolean;
  mentionLook?: (mention: M) => MentionLook;
  /** Next steps after a reply, as chips above the box. */
  suggestions?: SuggestionChip[];
  /** Whether files can be attached (the button, drag and drop). Default true. */
  attach?: boolean;
  /** The file picker's `accept`; files are checked when the turn goes out. */
  accept?: string;
  /** The box's accessible name. */
  label?: string;
  /** The words in the empty box's hint: "Ask · / commands · @ add". */
  hint?: { ask?: string; commands?: string; mentions?: string };
  /** Dictation, where the browser has it (default on). */
  voice?: boolean;
  /** Extra controls before the attach button. */
  extra?: ReactNode;
}

/**
 * The message box: the text (it grows, then stacks its buttons once it
 * wraps), `/` commands and `@` mentions with their menu and chips, pasted
 * code and markdown as cards, attached files, dictation, and send (Stop
 * while a reply streams). Next steps sit above it as chips.
 */
export function MessageComposer<C extends ComposerCommandItem, M extends ComposerMention>({
  composer,
  onSubmit,
  disabled = false,
  streaming = false,
  onStop,
  commands = [],
  mentionOptions,
  sameMention = sameById,
  mentionLook = noLook,
  suggestions,
  attach = true,
  accept,
  label = 'Message',
  hint = {},
  voice = true,
  extra,
}: MessageComposerProps<C, M>) {
  const part = usePart();
  const allowed = !disabled;
  const { input: value, setInput: onChange, snippets, mentions, command } = composer;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const focusInput = () => textareaRef.current?.focus();
  const speech = useSpeechInput(onChange);
  const rowRef = useComposerFit(textareaRef, value);
  useFocusRequest(textareaRef, composer.focusRequest);
  const menu = useComposerMenu<C, M>({
    value,
    onChange,
    commands,
    onCommand: composer.setCommand,
    mentionOptions,
    mentions,
    onMentionsChange: composer.setMentions,
    sameMention,
    composerRef: boxRef,
    focusInput,
  });
  const snippetInput = useComposerSnippets({ value, onChange, onSnippetAdd: composer.addSnippet, focusInput });
  const { isDraggingOver, dropHandlers } = useFileDrop(allowed && attach, composer.addFile);
  const canSubmit = allowed && !streaming && (!!value.trim() || snippets.length > 0 || composer.files.length > 0);
  const withMentions = !!mentionOptions;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu.handleMenuKey(event)) return;
    if (event.key === 'Enter' && !event.shiftKey && canSubmit) {
      event.preventDefault();
      onSubmit();
    }
  };

  return (
    // Room round the box for its shadow and focus ring.
    <div className={part('composer', 'nl-composer-wrap')}>
      {!!suggestions?.length && <SuggestionChips disabled={!allowed} chips={suggestions} />}
      <div ref={boxRef} {...dropHandlers} className={part('composer.box', 'nl-composer-box')} data-dragging={isDraggingOver || undefined}>
        {menu.menuOpen && (
          <ComposerMenu
            menuRef={menu.menuRef}
            commands={menu.filteredCommands}
            mentions={menu.filteredMentions}
            mentionLook={mentionLook}
            highlightedIndex={menu.highlightedIndex}
            onHighlight={menu.highlightAt}
            onSelectCommand={menu.selectCommand}
            onSelectMention={menu.selectMention}
          />
        )}
        {(command || mentions.length > 0) && (
          // Their own row, so the text never shifts sideways as they come and go.
          <div className="nl-composer-chips">
            {command && (
              <span
                className="nl-command-chip"
                // A prefilled command may come without its look: the menu's has it.
                data-tone={command.tone ?? commands.find((c) => c.name === command.name)?.tone ?? 'neutral'}
              >
                <ToneIcon icon={command.icon} className="nl-command-chip-icon" />
                {command.label.replace(/^\//, '')}
                <button type="button" aria-label={`Remove ${command.label}`} onClick={() => composer.setCommand(undefined)} className="nl-chip-remove">
                  <KitIcon name="close" className="nl-chip-remove-icon" />
                </button>
              </span>
            )}
            {mentions.map((mention, i) => (
              <MentionChip
                key={`${i}:${mention.id}`}
                title={mention.title}
                look={mentionLook(mention)}
                onRemove={() => composer.setMentions(mentions.filter((m) => !sameMention(m, mention)))}
              />
            ))}
          </div>
        )}
        {snippets.length > 0 && (
          <div className="nl-composer-snippets">
            {snippets.map((snippet) => (
              <PastedSnippetCard
                key={snippet.id}
                snippet={snippet}
                onRemove={() => composer.removeSnippet(snippet.id)}
                onChange={(text) => composer.updateSnippet(snippet.id, text)}
              />
            ))}
          </div>
        )}
        <FileChips files={composer.files} onRemove={composer.removeFile} />

        {/* One line: the text, then the buttons; stacked once it wraps. */}
        <div ref={rowRef} className="nl-composer-row">
          <div className="nl-composer-text">
            <textarea
              ref={textareaRef}
              value={value}
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={onKeyDown}
              onPaste={snippetInput.handlePaste as (event: ClipboardEvent<HTMLTextAreaElement>) => void}
              onFocus={menu.reopen}
              // Code reads as code: monospace, no spellcheck squiggles.
              spellCheck={!snippetInput.codeMode}
              aria-label={label}
              placeholder={speech.listening ? 'Listening...' : undefined}
              disabled={!allowed || speech.listening}
              autoFocus
              rows={1}
              className={part('composer.input', 'nl-composer-textarea')}
              data-code={snippetInput.codeMode || undefined}
            />
            {!value && !speech.listening && (
              // A placeholder can't hold markup, so the hint sits where it would.
              <span aria-hidden="true" className="nl-composer-hint" data-dimmed={!allowed || undefined}>
                {hint.ask ?? 'Ask'}
                {commands.length > 0 && (
                  <>
                    <span className="nl-composer-hint-dot">·</span>
                    <kbd className={part('composer.key', 'nl-composer-key')}>/</kbd>
                    {hint.commands ?? 'commands'}
                  </>
                )}
                {withMentions && (
                  <>
                    <span className="nl-composer-hint-dot">·</span>
                    <kbd className={part('composer.key', 'nl-composer-key')}>@</kbd>
                    {hint.mentions ?? 'add'}
                  </>
                )}
              </span>
            )}
          </div>
          <div className="nl-composer-actions">
            {attach && (
              <input
                ref={fileRef}
                aria-label="Attach files"
                type="file"
                multiple
                accept={accept}
                hidden
                onChange={(event) => {
                  // Checked when the turn goes out, so files can come and go freely before.
                  Array.from(event.target.files ?? []).forEach(composer.addFile);
                  event.target.value = '';
                }}
              />
            )}
            {snippetInput.canMakeSnippet && (
              <button type="button" onClick={snippetInput.makeSnippet} className="nl-composer-make-snippet">
                <KitIcon name="snippet" className="nl-composer-small-icon" />
                Snippet
              </button>
            )}
            {extra}
            {attach && (
              <button
                type="button"
                aria-label="Attach file"
                title="Attach file"
                disabled={!allowed}
                onClick={() => fileRef.current?.click()}
                className="nl-composer-icon-button"
              >
                <KitIcon name="attach" className="nl-composer-icon" />
              </button>
            )}
            {voice && (
              <button
                type="button"
                aria-label={speech.listening ? 'Stop recording' : 'Voice input'}
                title={speech.listening ? 'Stop recording' : 'Voice input'}
                disabled={!allowed || !speech.available}
                onClick={() => (speech.listening ? speech.stop() : speech.start())}
                className="nl-composer-icon-button nl-composer-voice"
                data-listening={speech.listening || undefined}
              >
                {speech.listening ? (
                  <KitIcon name="stop" className="nl-composer-icon nl-composer-recording" />
                ) : (
                  <>
                    <KitIcon name="mic" className="nl-composer-icon nl-composer-mic" />
                    <KitIcon name="mic-active" className="nl-composer-icon nl-composer-mic-hover" />
                  </>
                )}
              </button>
            )}
            {streaming ? (
              <button type="button" aria-label="Stop generating" onClick={onStop} className="nl-composer-stop">
                <span className="nl-composer-stop-square" />
              </button>
            ) : (
              <button type="button" aria-label="Send message" disabled={!canSubmit} onClick={onSubmit} className={part('composer.send', 'nl-composer-send')}>
                <KitIcon name="send" className="nl-composer-send-icon" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
