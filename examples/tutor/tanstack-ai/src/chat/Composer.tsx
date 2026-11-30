import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { COMMANDS, type Command, type Suggestion } from '../../shared/catalog';
import { Icon } from './icons';

/** What `@` can add to a message. */
export interface Mention {
  id: string;
  title: string;
  source: string;
}

export interface Draft {
  text: string;
  command?: Command;
  mentions: Mention[];
  files: File[];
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

/** Next steps as a row of chips above the box. */
function SuggestionChips({ chips, disabled, onPick }: { chips: Suggestion[]; disabled: boolean; onPick: (chip: Suggestion) => void }) {
  return (
    <div className="nl-suggestions">
      <div className="nl-suggestions-row">
        {chips.map((chip) => (
          <button key={chip.label} type="button" disabled={disabled} onClick={() => onPick(chip)} className="nl-suggestion">
            {chip.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Attached images before sending, with a remove button each. */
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
              <img src={urls[i]} alt={file.name} className="nl-attachment-image" />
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
 * The message box: the text (one line, growing to six; the buttons move
 * under it once it wraps), `/` commands and `@` mentions with their menu
 * and chips, attached images, and Send (Stop while a reply streams).
 */
export function Composer({
  onSubmit,
  onStop,
  disabled,
  streaming,
  mentionOptions,
  suggestions,
  onSuggestion,
}: {
  onSubmit: (draft: Draft) => Promise<boolean>;
  onStop: () => void;
  disabled: boolean;
  streaming: boolean;
  mentionOptions: Mention[];
  suggestions?: Suggestion[];
  onSuggestion: (chip: Suggestion) => void;
}) {
  const [text, setText] = useState('');
  const [command, setCommand] = useState<Command>();
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState<string>();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const wrappedAt = useRef(0);

  // `/` (the whole text) lists the commands; `@` at the end, what it can add.
  const slash = text.startsWith('/');
  const mentionMatch = slash ? null : /(?:^|\s)@([^@\n]{0,40})$/.exec(text);
  const commands = slash ? COMMANDS.filter((c) => c.name.includes(text.slice(1).toLowerCase()) || c.label.includes(text.toLowerCase())) : [];
  const mentionRows = mentionMatch
    ? mentionOptions.filter((m) => !mentions.some((x) => x.id === m.id) && m.title.toLowerCase().includes(mentionMatch[1]!.trim().toLowerCase()))
    : [];
  const rows = slash ? commands.length : mentionRows.length;
  const menuOpen = (slash || !!mentionMatch) && rows > 0 && dismissed !== text;
  const index = Math.min(highlight, Math.max(rows - 1, 0));
  useEffect(() => setHighlight(0), [menuOpen, text]);

  // Sizes the box to its text, and stacks the buttons once it wraps.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    const row = rowRef.current;
    if (!el || !row || !el.clientWidth) return;
    const style = getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 20;
    const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    el.style.height = 'auto';
    const height = text ? Math.min(Math.max(el.scrollHeight, line + pad), line * 6 + pad) : line + pad;
    el.style.height = `${height}px`;
    el.style.overflowY = height >= line * 6 + pad ? 'auto' : 'hidden';
    const stacked = row.dataset.stacked === 'true';
    const next = stacked ? !!text && (text.includes('\n') || text.length >= wrappedAt.current) : height > line + pad;
    if (next && !stacked) wrappedAt.current = text.length;
    row.dataset.stacked = String(next);
  }, [text]);

  const pickCommand = (picked: Command) => {
    setCommand(picked);
    setText('');
    textareaRef.current?.focus();
  };
  const pickMention = (picked: Mention) => {
    setMentions([...mentions, picked]);
    setText(text.slice(0, text.length - (mentionMatch?.[1]?.length ?? 0) - 1));
    textareaRef.current?.focus();
  };

  const canSubmit = !disabled && !streaming && (!!text.trim() || files.length > 0);
  const submit = async () => {
    if (!canSubmit) return;
    if (await onSubmit({ text: text.trim(), command, mentions, files })) {
      setText('');
      setCommand(undefined);
      setMentions([]);
      setFiles([]);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen) {
      const keys: Record<string, () => void> = {
        ArrowDown: () => setHighlight((index + 1) % rows),
        ArrowUp: () => setHighlight((index - 1 + rows) % rows),
        Enter: () => (slash ? pickCommand(commands[index]!) : pickMention(mentionRows[index]!)),
        Escape: () => (slash ? setText('') : setDismissed(text)),
        ...(!slash && { Tab: () => pickMention(mentionRows[index]!) }),
      };
      const action = keys[event.key];
      if (action) {
        event.preventDefault();
        action();
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) setDismissed(text);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menuOpen, text]);

  return (
    <div className="nl-composer-wrap">
      {!!suggestions?.length && <SuggestionChips chips={suggestions} disabled={disabled || streaming} onPick={onSuggestion} />}
      <div ref={boxRef} className="nl-composer-box">
        {menuOpen && (
          <div className="nl-composer-menu">
            {slash
              ? commands.map((c, i) => (
                  <button
                    key={c.name}
                    type="button"
                    data-command-index={i}
                    data-highlighted={i === index || undefined}
                    onClick={() => pickCommand(c)}
                    onMouseEnter={() => setHighlight(i)}
                    className="nl-menu-row"
                  >
                    <Icon name={c.icon} className={`nl-menu-row-icon nl-tone-text-${c.tone}`} />
                    <span className="nl-menu-row-name">{c.label}</span>
                    <span className="nl-menu-row-meta">{c.hint}</span>
                  </button>
                ))
              : mentionRows.map((m, i) => (
                  <button
                    key={m.id}
                    type="button"
                    data-command-index={i}
                    data-highlighted={i === index || undefined}
                    onClick={() => pickMention(m)}
                    onMouseEnter={() => setHighlight(i)}
                    className="nl-menu-row"
                  >
                    <Icon name="table" className="nl-menu-row-icon nl-tone-text-accent" />
                    <span className="nl-menu-row-name nl-menu-row-title">{m.title}</span>
                    <span className="nl-menu-row-meta nl-menu-row-kind">{m.source}</span>
                  </button>
                ))}
          </div>
        )}
        {(command || mentions.length > 0) && (
          <div className="nl-composer-chips">
            {command && (
              <span className="nl-command-chip" data-tone={command.tone}>
                <Icon name={command.icon} className="nl-command-chip-icon nl-tone-text-neutral" />
                {command.slash}
                <button type="button" aria-label={`Remove ${command.label}`} onClick={() => setCommand(undefined)} className="nl-chip-remove">
                  <Icon name="close" className="nl-chip-remove-icon" />
                </button>
              </span>
            )}
            {mentions.map((m) => (
              <MentionChip key={m.id} title={m.title} onRemove={() => setMentions(mentions.filter((x) => x.id !== m.id))} />
            ))}
          </div>
        )}
        <FileChips files={files} onRemove={(i) => setFiles(files.filter((_, j) => j !== i))} />
        <div ref={rowRef} className="nl-composer-row">
          <div className="nl-composer-text">
            <textarea
              ref={textareaRef}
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
                setFiles([...files, ...Array.from(event.target.files ?? [])]);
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
              <button type="button" aria-label="Send message" disabled={!canSubmit} onClick={() => void submit()} className="nl-composer-send">
                <Icon name="send" className="nl-composer-send-icon" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
