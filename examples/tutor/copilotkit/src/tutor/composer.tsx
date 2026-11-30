import { useAttachments } from '@copilotkit/react-core/v2';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from './icons';
import { MentionChip, type Mention } from './thread';
import { COMMANDS, type Command, type Tone } from './tools';

/** What `@` can add to a message. */
export const MENTIONS: Mention[] = [
  { id: 'orders', title: 'orders table', source: 'table' },
  { id: 'customers', title: 'customers table', source: 'table' },
];

export interface Outgoing {
  text: string;
  toolChoice?: string;
  mentions: Mention[];
  images: { url: string; mimeType: string; filename: string }[];
}
export interface Suggestion {
  label: string;
  toolChoice?: string;
}

/** Images upload to the server as they're added (checked there); the model
 * gets them with the message. */
async function upload(file: File) {
  const response = await fetch('/api/upload', { method: 'POST', headers: { 'content-type': file.type }, body: file });
  const body = (await response.json()) as { url?: string; mediaType?: string; error?: string };
  if (!response.ok || !body.url) throw new Error(body.error ?? 'Upload failed');
  return { type: 'url' as const, value: body.url, mimeType: body.mediaType, metadata: { filename: file.name } };
}

const ToneIcon = ({ command, className }: { command: Command; className: string }) => <Icon name={command.icon} className={`${className} nl-tone-text-${command.tone}`} />;

/** Next steps after a reply, as one row of chips. */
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
 * The message box: the text (growing to six lines, then stacking its
 * buttons), `/` commands and `@` items with their menu and chips, attached
 * images (CopilotKit's `useAttachments`), suggestion chips, and Send, or
 * Stop while a reply streams.
 */
export function Composer({
  onSend,
  onStop,
  streaming,
  disabled,
  suggestions,
}: {
  onSend: (message: Outgoing) => void;
  onStop: () => void;
  streaming: boolean;
  disabled: boolean;
  suggestions: Suggestion[];
}) {
  const [value, setValue] = useState('');
  const [command, setCommand] = useState<Command>();
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [highlighted, setHighlighted] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);
  const [error, setError] = useState<string>();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const attachments = useAttachments({
    config: {
      enabled: true,
      accept: 'image/png,image/jpeg,image/gif,image/webp',
      maxSize: 5 * 1024 * 1024,
      onUpload: upload,
      onUploadFailed: (failure) => setError(failure.message),
    },
  });

  // `/` (the whole text) lists the commands; `@` at the end what it can add.
  const mentionMatch = !value.startsWith('/') ? /(?:^|\s)@([^@\n]{0,40})$/.exec(value) : null;
  const commandQuery = /^\/(\S*)$/.exec(value)?.[1]?.toLowerCase();
  const commands = commandQuery !== undefined ? COMMANDS.filter((c) => c.name.includes(commandQuery) || c.label.includes(commandQuery)) : [];
  const mentionOptions = mentionMatch
    ? MENTIONS.filter((m) => !mentions.some((x) => x.id === m.id) && m.title.toLowerCase().includes(mentionMatch[1]!.toLowerCase().trim()))
    : [];
  const rows = commands.length ? commands.length : mentionOptions.length;
  const menuOpen = !menuClosed && rows > 0;
  useEffect(() => {
    setHighlighted(0);
    setMenuClosed(false);
  }, [value]);

  // The box grows with its text to six lines; once it wraps, the buttons stack below.
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el || !row.current) return;
    const style = getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 20;
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    el.style.height = 'auto';
    const height = value ? Math.min(Math.max(el.scrollHeight, line + padding), line * 6 + padding) : line + padding;
    el.style.height = `${height}px`;
    el.style.overflowY = height >= line * 6 + padding ? 'auto' : 'hidden';
    row.current.dataset.stacked = String(!!value && (height > line + padding || value.includes('\n')));
  }, [value]);

  const pickCommand = (picked: Command) => {
    setCommand(picked);
    setValue('');
    textarea.current?.focus();
  };
  const pickMention = (picked: Mention) => {
    setMentions((current) => [...current, picked]);
    setValue(value.replace(/@[^@\n]*$/, ''));
    textarea.current?.focus();
  };

  const ready = attachments.attachments.filter((a) => a.status === 'ready');
  const uploading = attachments.attachments.some((a) => a.status === 'uploading');
  const canSubmit = !disabled && !streaming && !uploading && (!!value.trim() || !!command || ready.length > 0);
  const submit = () => {
    if (!canSubmit) return;
    const images = attachments.consumeAttachments().map((a) => ({
      url: a.source.value,
      mimeType: a.source.mimeType ?? 'image/png',
      filename: String(a.metadata?.filename ?? a.filename ?? 'image'),
    }));
    onSend({ text: value.trim() || (command ? command.hint : ''), toolChoice: command?.name, mentions, images });
    setValue('');
    setCommand(undefined);
    setMentions([]);
    setError(undefined);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setHighlighted((i) => (i + (event.key === 'ArrowDown' ? 1 : rows - 1)) % rows);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        if (commands.length) pickCommand(commands[highlighted]!);
        else pickMention(mentionOptions[highlighted]!);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuClosed(true);
        return;
      }
    }
    if (event.key === 'Backspace' && !value) {
      if (mentions.length) setMentions(mentions.slice(0, -1));
      else setCommand(undefined);
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const chipTone: Tone = command?.tone ?? 'neutral';
  return (
    <div className="nl-composer-wrap">
      {suggestions.length > 0 && <SuggestionChips chips={suggestions} disabled={disabled || streaming} onPick={(chip) => onSend({ text: chip.label, toolChoice: chip.toolChoice, mentions: [], images: [] })} />}
      <div
        ref={attachments.containerRef}
        className="nl-composer-box"
        data-dragging={attachments.dragOver || undefined}
        onDragOver={attachments.handleDragOver}
        onDragLeave={attachments.handleDragLeave}
        onDrop={attachments.handleDrop}
      >
        {menuOpen && (
          <div className="nl-composer-menu">
            {commands.map((item, i) => (
              <button
                key={item.name}
                type="button"
                data-command-index={i}
                data-highlighted={i === highlighted || undefined}
                onClick={() => pickCommand(item)}
                onMouseEnter={() => setHighlighted(i)}
                className="nl-menu-row"
              >
                <ToneIcon command={item} className="nl-menu-row-icon" />
                <span className="nl-menu-row-name">{item.label}</span>
                <span className="nl-menu-row-meta">{item.hint}</span>
              </button>
            ))}
            {!commands.length &&
              mentionOptions.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  data-command-index={i}
                  data-highlighted={i === highlighted || undefined}
                  onClick={() => pickMention(item)}
                  onMouseEnter={() => setHighlighted(i)}
                  className="nl-menu-row"
                >
                  <Icon name="table" className="nl-menu-row-icon nl-tone-text-accent" />
                  <span className="nl-menu-row-name nl-menu-row-title">{item.title}</span>
                  <span className="nl-menu-row-meta nl-menu-row-kind">{item.source}</span>
                </button>
              ))}
          </div>
        )}
        {(command || mentions.length > 0) && (
          <div className="nl-composer-chips">
            {command && (
              <span className="nl-command-chip" data-tone={chipTone}>
                <Icon name={command.icon} className="nl-command-chip-icon" />
                {command.label.replace(/^\//, '')}
                <button type="button" aria-label={`Remove ${command.label}`} onClick={() => setCommand(undefined)} className="nl-chip-remove">
                  <Icon name="close" className="nl-chip-remove-icon" />
                </button>
              </span>
            )}
            {mentions.map((mention) => (
              <MentionChip key={mention.id} title={mention.title} onRemove={() => setMentions(mentions.filter((m) => m.id !== mention.id))} />
            ))}
          </div>
        )}
        {attachments.attachments.length > 0 && (
          <div className="nl-composer-files">
            <div className="nl-attachments" data-variant="inline">
              {attachments.attachments.map((attachment) => {
                const name = String(attachment.metadata?.filename ?? attachment.filename ?? 'image');
                return (
                  <div key={attachment.id} className="nl-attachment" data-variant="inline">
                    <div className="nl-attachment-preview" data-variant="inline">
                      {attachment.status === 'uploading' ? (
                        <span role="status" className="nl-attachment-status">
                          Loading...
                        </span>
                      ) : (
                        <img src={attachment.thumbnail ?? attachment.source.value} alt={name} className="nl-attachment-image" />
                      )}
                    </div>
                    <div className="nl-attachment-info">
                      <span className="nl-attachment-name">{name}</span>
                    </div>
                    <button type="button" aria-label="Remove" className="nl-attachment-remove" data-variant="inline" onClick={() => attachments.removeAttachment(attachment.id)}>
                      <Icon name="close" className="nl-attachment-remove-icon" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {error && (
          <p className="nl-composer-error" role="alert" style={{ margin: '0.25rem 0.75rem', fontSize: '0.8rem', color: 'var(--nl-danger)' }}>
            {error}
          </p>
        )}
        <div ref={row} className="nl-composer-row">
          <div className="nl-composer-text">
            <textarea
              ref={textarea}
              value={value}
              onChange={(event) => setValue(event.target.value)}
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
            <input ref={attachments.fileInputRef} aria-label="Attach files" type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={attachments.handleFileUpload} />
            <button type="button" aria-label="Attach file" title="Attach file" disabled={disabled} onClick={() => attachments.fileInputRef.current?.click()} className="nl-composer-icon-button">
              <Icon name="attach" className="nl-composer-icon" />
            </button>
            {streaming ? (
              <button type="button" aria-label="Stop generating" onClick={onStop} className="nl-composer-stop">
                <span className="nl-composer-stop-square" />
              </button>
            ) : (
              <button type="button" aria-label="Send message" disabled={!canSubmit} onClick={submit} className="nl-composer-send">
                <Icon name="send" className="nl-composer-send-icon" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
