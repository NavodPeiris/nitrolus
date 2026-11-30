import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { COMMANDS, type Command } from '../shared/tools-meta';
import { KitIcon } from './icons';
import { MentionChip } from './Thread';
import type { Mention, Suggestion, Tutor } from './use-tutor';

/** What `@` can add to a message. */
const MENTIONS: Mention[] = [
  { id: 'orders', title: 'orders table', source: 'table' },
  { id: 'customers', title: 'customers table', source: 'table' },
];

/** The menu `/` or `@` opens, from what's typed so far. */
function menuFor(value: string) {
  const slash = /^\/(\S*)$/.exec(value);
  if (slash) return { kind: 'command' as const, query: slash[1]!.toLowerCase(), start: 0 };
  const at = /(^|\s)@(\S*)$/.exec(value);
  if (at) return { kind: 'mention' as const, query: at[2]!.toLowerCase(), start: value.length - at[2]!.length - 1 };
  return undefined;
}

/** Next steps after a reply, as a row of chips. */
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

/**
 * The message box: text that grows (its buttons stack once it wraps), `/`
 * commands and `@` tables with a menu and chips, attached images, the
 * suggestions above it, and Send (Stop while a reply streams).
 */
export function Composer({ tutor }: { tutor: Tutor }) {
  const [value, setValue] = useState('');
  const [command, setCommand] = useState<Command>();
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const disabled = tutor.waiting;

  const menu = dismissed ? undefined : menuFor(value);
  const items = useMemo(
    () =>
      menu?.kind === 'command'
        ? COMMANDS.filter((c) => c.label.slice(1).startsWith(menu.query))
        : menu?.kind === 'mention'
          ? MENTIONS.filter((m) => m.title.toLowerCase().includes(menu.query) && !mentions.some((x) => x.id === m.id))
          : [],
    [menu?.kind, menu?.query, mentions],
  );
  useEffect(() => setHighlight(0), [menu?.kind, menu?.query]);

  // Grows with the text up to six lines; the buttons stack once it wraps.
  useLayoutEffect(() => {
    const el = textRef.current;
    const row = rowRef.current;
    if (!el || !row) return;
    const style = getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 20;
    const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    el.style.height = 'auto';
    const height = value ? Math.min(Math.max(el.scrollHeight, line + pad), line * 6 + pad) : line + pad;
    el.style.height = `${height}px`;
    el.style.overflowY = height >= line * 6 + pad ? 'auto' : 'hidden';
    row.dataset.stacked = String(!!value && (row.dataset.stacked === 'true' || height > line + pad));
  }, [value]);

  const pick = (item: Command | Mention) => {
    if ('hint' in item) {
      setCommand(item);
      setValue('');
    } else {
      setMentions([...mentions, item]);
      setValue(value.slice(0, menu!.start));
    }
    textRef.current?.focus();
  };

  const canSubmit = !disabled && !tutor.streaming && (!!value.trim() || files.length > 0 || !!command);
  const submit = async () => {
    if (!canSubmit) return;
    const text = value.trim() || command?.label || '';
    const sent = await tutor.send(text, { toolChoice: command?.name, files, mentions });
    if (sent) {
      setValue('');
      setCommand(undefined);
      setMentions([]);
      setFiles([]);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu && items.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setHighlight((highlight + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pick(items[highlight]!);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissed(true);
        return;
      }
    }
    if (event.key === 'Backspace' && !value && command) setCommand(undefined);
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  const previews = useMemo(() => files.map((file) => URL.createObjectURL(file)), [files]);
  useEffect(() => () => previews.forEach((url) => URL.revokeObjectURL(url)), [previews]);

  return (
    <div className="nl-composer-wrap">
      {!!tutor.suggestions?.length && !disabled && (
        <SuggestionChips chips={tutor.suggestions} disabled={tutor.streaming} onPick={(chip) => void tutor.send(chip.label, { toolChoice: chip.toolChoice })} />
      )}
      <div className="nl-composer-box">
        {menu && items.length > 0 && (
          <div className="nl-composer-menu">
            {items.map((item, i) =>
              'hint' in item ? (
                <button key={item.name} type="button" data-command-index={i} data-highlighted={i === highlight || undefined} onClick={() => pick(item)} onMouseEnter={() => setHighlight(i)} className="nl-menu-row">
                  <KitIcon name={item.icon} className="nl-menu-row-icon" tone={item.tone} />
                  <span className="nl-menu-row-name">{item.label}</span>
                  <span className="nl-menu-row-meta">{item.hint}</span>
                </button>
              ) : (
                <button key={item.id} type="button" data-command-index={i} data-highlighted={i === highlight || undefined} onClick={() => pick(item)} onMouseEnter={() => setHighlight(i)} className="nl-menu-row">
                  <KitIcon name="table" className="nl-menu-row-icon" tone="accent" />
                  <span className="nl-menu-row-name nl-menu-row-title">{item.title}</span>
                  <span className="nl-menu-row-meta nl-menu-row-kind">{item.source}</span>
                </button>
              ),
            )}
          </div>
        )}
        {(command || mentions.length > 0) && (
          <div className="nl-composer-chips">
            {command && (
              <span className="nl-command-chip" data-tone={command.tone}>
                <KitIcon name={command.icon} className="nl-command-chip-icon" />
                {command.label.slice(1)}
                <button type="button" aria-label={`Remove ${command.label}`} onClick={() => setCommand(undefined)} className="nl-chip-remove">
                  <KitIcon name="close" className="nl-chip-remove-icon" />
                </button>
              </span>
            )}
            {mentions.map((mention) => (
              <MentionChip key={mention.id} title={mention.title} onRemove={() => setMentions(mentions.filter((m) => m.id !== mention.id))} />
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div className="nl-composer-files">
            <div className="nl-attachments" data-variant="inline">
              {files.map((file, i) => (
                <div key={`${file.name}-${i}`} className="nl-attachment" data-variant="inline">
                  <div className="nl-attachment-preview" data-variant="inline">
                    <img src={previews[i]} alt={file.name} className="nl-attachment-image" />
                  </div>
                  <div className="nl-attachment-info">
                    <span className="nl-attachment-name">{file.name}</span>
                  </div>
                  <button type="button" aria-label="Remove" className="nl-attachment-remove" data-variant="inline" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    <KitIcon name="close" className="nl-attachment-remove-icon" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        <div ref={rowRef} className="nl-composer-row">
          <div className="nl-composer-text">
            <textarea
              ref={textRef}
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                setDismissed(false);
              }}
              onKeyDown={onKeyDown}
              aria-label="Message"
              disabled={disabled}
              autoFocus
              rows={1}
              className="nl-composer-textarea"
            />
            {!value && (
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
              <KitIcon name="attach" className="nl-composer-icon" />
            </button>
            {tutor.streaming ? (
              <button type="button" aria-label="Stop generating" onClick={() => void tutor.stop()} className="nl-composer-stop">
                <span className="nl-composer-stop-square" />
              </button>
            ) : (
              <button type="button" aria-label="Send message" disabled={!canSubmit} onClick={() => void submit()} className="nl-composer-send">
                <KitIcon name="send" className="nl-composer-send-icon" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
