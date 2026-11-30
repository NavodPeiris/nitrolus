import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { COMMANDS, MENTIONS, type Command, type Mention, type Suggestion } from '../../shared/tools';
import { Icon } from './icons';

/** What the message box holds before a turn goes out. */
export interface Draft {
  text: string;
  command?: Command;
  mentions: Mention[];
  files: File[];
}
export const emptyDraft = (): Draft => ({ text: '', mentions: [], files: [] });

/** Next steps as one row of chips, scrolling sideways when they don't fit. */
function SuggestionChips({ chips, disabled, onPick }: { chips: Suggestion[]; disabled: boolean; onPick: (s: Suggestion) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [hidden, setHidden] = useState({ start: false, end: false });
  const update = () => {
    const el = ref.current;
    if (!el) return;
    setOverflow(el.scrollWidth > el.clientWidth);
    setHidden({ start: el.scrollLeft > 1, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  };
  useEffect(() => {
    update();
    const observer = new ResizeObserver(update);
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [chips]);
  const scroll = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * 160, behavior: 'smooth' });
  return (
    <div className="nl-suggestions">
      {overflow && (
        <button type="button" aria-label="Scroll suggestions left" onClick={() => scroll(-1)} className="nl-suggestions-arrow">
          <Icon name="chevron-left" className="nl-suggestions-arrow-icon" />
        </button>
      )}
      <div
        ref={ref}
        onScroll={update}
        className="nl-suggestions-row"
        style={{
          maskImage: `linear-gradient(to right, ${hidden.start ? 'transparent' : 'black'}, black 24px, black calc(100% - 24px), ${hidden.end ? 'transparent' : 'black'})`,
        }}
      >
        {chips.map((chip) => (
          <button key={chip.label} type="button" disabled={disabled} onClick={() => onPick(chip)} className="nl-suggestion">
            {chip.label}
          </button>
        ))}
      </div>
      {overflow && (
        <button type="button" aria-label="Scroll suggestions right" onClick={() => scroll(1)} className="nl-suggestions-arrow">
          <Icon name="chevron-right" className="nl-suggestions-arrow-icon" />
        </button>
      )}
    </div>
  );
}

/** An `@` item as a chip; in the box, with a button to take it off. */
export function MentionChip({ title, onRemove }: { title: string; onRemove?: () => void }) {
  return (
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
}

function FileChips({ files, onRemove }: { files: File[]; onRemove: (index: number) => void }) {
  const urls = useMemo(() => files.map((file) => URL.createObjectURL(file)), [files]);
  useEffect(() => () => urls.forEach((url) => URL.revokeObjectURL(url)), [urls]);
  if (!files.length) return null;
  return (
    <div className="nl-composer-files">
      <div className="nl-attachments" data-variant="inline">
        {files.map((file, i) => (
          <div key={`${file.name}:${i}`} className="nl-attachment" data-variant="inline">
            <div className="nl-attachment-preview" data-variant="inline">
              <a href={urls[i]} target="_blank" rel="noopener noreferrer" aria-label={`Open ${file.name}`} className="nl-attachment-open">
                <img src={urls[i]} alt={file.name} className="nl-attachment-image" />
              </a>
            </div>
            <div className="nl-attachment-info">
              <span className="nl-attachment-name">{file.name}</span>
            </div>
            <button type="button" aria-label="Remove" className="nl-attachment-remove" data-variant="inline" onClick={() => onRemove(i)}>
              <Icon name="close" className="nl-attachment-remove-icon" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The message box: the text (it grows, and its buttons move under it once
 * it wraps), `/` commands and `@` items with their menu and chips, attached
 * images, and Send (Stop while a reply streams). Suggestions sit above it.
 */
export function Composer({
  draft,
  setDraft,
  onSubmit,
  disabled,
  streaming,
  onStop,
  suggestions,
  onSuggestion,
}: {
  draft: Draft;
  setDraft: (update: (draft: Draft) => Draft) => void;
  onSubmit: () => void;
  disabled: boolean;
  streaming: boolean;
  onStop: () => void;
  suggestions?: Suggestion[];
  onSuggestion: (s: Suggestion) => void;
}) {
  const { text, command, mentions, files } = draft;
  const textRef = useRef<HTMLTextAreaElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const wrappedAt = useRef(0);
  const [dismissed, setDismissed] = useState<string>();
  const [highlight, setHighlight] = useState(0);
  const setText = (value: string) => setDraft((d) => ({ ...d, text: value }));

  // The menu: `/` as the whole text lists commands, `@` mid-text the tables.
  const slash = text.startsWith('/');
  const mentionMatch = slash ? null : /(?:^|\s)@([^@\n]{0,40})$/.exec(text);
  const commands = slash ? COMMANDS.filter((c) => c.name.includes(text.slice(1).toLowerCase()) || c.label.includes(text.toLowerCase())) : [];
  const options = mentionMatch
    ? MENTIONS.filter((m) => !mentions.some((x) => x.id === m.id) && m.title.toLowerCase().includes(mentionMatch[1]!.toLowerCase().trim()))
    : [];
  const rows = slash ? commands.length : options.length;
  const menuOpen = rows > 0 && dismissed !== text;
  const active = Math.min(highlight, Math.max(rows - 1, 0));
  useEffect(() => setHighlight(0), [menuOpen, text]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) setDismissed(text);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menuOpen, text]);

  const pickCommand = (picked: Command) => {
    setDraft((d) => ({ ...d, command: picked, text: '' }));
    textRef.current?.focus();
  };
  const pickMention = (picked: Mention) => {
    setDraft((d) => ({ ...d, mentions: [...d.mentions, picked], text: d.text.slice(0, d.text.length - (mentionMatch?.[1]?.length ?? 0) - 1) }));
    textRef.current?.focus();
  };

  // One line, growing to six; stacked once it wraps.
  useLayoutEffect(() => {
    const el = textRef.current;
    const row = rowRef.current;
    if (!el || !row || el.clientWidth === 0) return;
    const s = getComputedStyle(el);
    const lh = parseFloat(s.lineHeight) || 20;
    const py = parseFloat(s.paddingTop) + parseFloat(s.paddingBottom);
    const minH = lh + py;
    const maxH = lh * 6 + py;
    el.style.height = 'auto';
    const height = text ? Math.min(Math.max(el.scrollHeight, minH), maxH) : minH;
    el.style.height = `${height}px`;
    el.style.overflowY = height >= maxH ? 'auto' : 'hidden';
    const stacked = row.dataset.stacked === 'true';
    const next = stacked ? !!text && (text.includes('\n') || text.length >= wrappedAt.current) : height > minH;
    if (next !== stacked) {
      if (next) wrappedAt.current = text.length;
      row.dataset.stacked = String(next);
    }
  }, [text]);

  const canSubmit = !disabled && !streaming && (!!text.trim() || files.length > 0);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen) {
      const handled = ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key) || (event.key === 'Tab' && !slash);
      if (event.key === 'ArrowDown') setHighlight((active + 1) % rows);
      if (event.key === 'ArrowUp') setHighlight((active - 1 + rows) % rows);
      if (event.key === 'Enter' || (event.key === 'Tab' && !slash)) {
        if (slash) pickCommand(commands[active]!);
        else pickMention(options[active]!);
      }
      if (event.key === 'Escape') {
        if (slash) setText('');
        else setDismissed(text);
      }
      if (handled) {
        event.preventDefault();
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && canSubmit) {
      event.preventDefault();
      onSubmit();
    }
  };

  return (
    <div className="nl-composer-wrap">
      {!!suggestions?.length && <SuggestionChips chips={suggestions} disabled={disabled || streaming} onPick={onSuggestion} />}
      <div
        ref={boxRef}
        className="nl-composer-box"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (!disabled) setDraft((d) => ({ ...d, files: [...d.files, ...Array.from(e.dataTransfer.files)] }));
        }}
      >
        {menuOpen && (
          <div className="nl-composer-menu">
            {commands.map((c, i) => (
              <button
                key={c.name}
                type="button"
                data-command-index={i}
                data-highlighted={i === active || undefined}
                onClick={() => pickCommand(c)}
                onMouseEnter={() => setHighlight(i)}
                className="nl-menu-row"
              >
                <Icon name={c.icon} className={`nl-menu-row-icon nl-tone-text-${c.tone}`} />
                <span className="nl-menu-row-name">{c.label}</span>
                <span className="nl-menu-row-meta">{c.hint}</span>
              </button>
            ))}
            {options.map((m, i) => (
              <button
                key={m.id}
                type="button"
                data-command-index={i}
                data-highlighted={i === active || undefined}
                onClick={() => pickMention(m)}
                onMouseEnter={() => setHighlight(i)}
                className="nl-menu-row"
              >
                <Icon name="table" className="nl-menu-row-icon nl-tone-text-accent" />
                <span className="nl-menu-row-name nl-menu-row-title">{m.title}</span>
                {m.source && <span className="nl-menu-row-meta nl-menu-row-kind">{m.source}</span>}
              </button>
            ))}
          </div>
        )}
        {(command || mentions.length > 0) && (
          <div className="nl-composer-chips">
            {command && (
              <span className="nl-command-chip" data-tone={command.tone}>
                <Icon name={command.icon} className="nl-command-chip-icon" />
                {command.label.replace(/^\//, '')}
                <button type="button" aria-label={`Remove ${command.label}`} onClick={() => setDraft((d) => ({ ...d, command: undefined }))} className="nl-chip-remove">
                  <Icon name="close" className="nl-chip-remove-icon" />
                </button>
              </span>
            )}
            {mentions.map((m) => (
              <MentionChip key={m.id} title={m.title} onRemove={() => setDraft((d) => ({ ...d, mentions: d.mentions.filter((x) => x.id !== m.id) }))} />
            ))}
          </div>
        )}
        <FileChips files={files} onRemove={(index) => setDraft((d) => ({ ...d, files: d.files.filter((_, i) => i !== index) }))} />
        <div ref={rowRef} className="nl-composer-row">
          <div className="nl-composer-text">
            <textarea
              ref={textRef}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKeyDown}
              onFocus={() => setDismissed(undefined)}
              aria-label="Message"
              disabled={disabled}
              autoFocus
              rows={1}
              className="nl-composer-textarea"
            />
            {!text && (
              <span aria-hidden="true" className="nl-composer-hint" data-dimmed={disabled || undefined}>
                Ask
                <span className="nl-composer-hint-dot">·</span>
                <kbd className="nl-composer-key">/</kbd>
                commands
                <span className="nl-composer-hint-dot">·</span>
                <kbd className="nl-composer-key">@</kbd>
                add
              </span>
            )}
          </div>
          <div className="nl-composer-actions">
            <input
              ref={fileRef}
              aria-label="Attach files"
              type="file"
              multiple
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? []);
                setDraft((d) => ({ ...d, files: [...d.files, ...picked] }));
                event.target.value = '';
              }}
            />
            <button type="button" aria-label="Attach file" title="Attach file" disabled={disabled} onClick={() => fileRef.current?.click()} className="nl-composer-icon-button">
              <Icon name="attach" className="nl-composer-icon" />
            </button>
            {streaming ? (
              <button type="button" aria-label="Stop generating" onClick={onStop} className="nl-composer-stop">
                <span className="nl-composer-stop-square" />
              </button>
            ) : (
              <button type="button" aria-label="Send message" disabled={!canSubmit} onClick={onSubmit} className="nl-composer-send">
                <Icon name="send" className="nl-composer-send-icon" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
