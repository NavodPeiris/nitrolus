import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

/** A `/` command: matched by its name or label. */
export interface ComposerCommand {
  name: string;
  label: string;
  /** Listed but not pickable yet. */
  comingSoon?: boolean;
  /** What it does, beside its name in the menu (the tool's `command.hint`). */
  description?: string;
  /** A `nitrolus/ui` icon name for the menu (the tool's `command.icon`). */
  iconName?: string;
  /** The icon's colour (the tool's `command.tone`). */
  tone?: 'neutral' | 'brand' | 'success' | 'warning' | 'error' | 'info' | 'accent';
  /** The tool's UI component, for a fitting default icon. */
  component?: string;
}

/** Something `@` can attach, matched by its title. `source` says what kind
 * of item it is (e.g. `file`, `lesson`); the server gets all three. */
export interface ComposerMention {
  id: string;
  title: string;
  source?: string;
}

/** What the `@` at the end of the text (at the start or after a space)
 * lists: what it can attach and isn't attached yet, matching what's typed
 * after it. `match` is null without an `@` there. */
function useMentionQuery<M extends ComposerMention>(
  value: string,
  mentionOptions: Array<M> | undefined,
  mentions: Array<M>,
  same: (a: M, b: M) => boolean,
) {
  const match =
    mentionOptions && !value.startsWith('/')
      ? /(?:^|\s)@([^@\n]{0,40})$/.exec(value)
      : null;
  const query = match?.[1]?.toLowerCase() ?? '';
  const options = useMemo(
    () =>
      match && mentionOptions
        ? mentionOptions
            .filter(
              (option) =>
                !mentions.some((m) => same(m, option)) &&
                option.title.toLowerCase().includes(query.trim()),
            )
            .slice(0, 8)
        : [],
    [match, mentionOptions, mentions, query, same],
  );
  return { match, query, options };
}

/**
 * The composer's menu: `/` (the whole text) lists the commands, `@` what it
 * can attach. Its filtering, the highlighted row, the keys that move
 * through it, picking a row, and closing it on a tap outside (until the text
 * changes or the box is tapped again).
 */
export function useComposerMenu<C extends ComposerCommand, M extends ComposerMention>({
  value,
  onChange,
  commands: availableCommands,
  onCommand: onToolChoiceChange,
  mentionOptions,
  mentions,
  onMentionsChange,
  sameMention = (a, b) => a.id === b.id,
  composerRef,
  focusInput,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The commands `/` lists here (already filtered for the page). */
  commands: Array<C>;
  onCommand: (command: C) => void;
  /** What `@` can attach; without it, `@` is just text. */
  mentionOptions: Array<M> | undefined;
  mentions: Array<M>;
  onMentionsChange?: (mentions: Array<M>) => void;
  sameMention?: (a: M, b: M) => boolean;
  /** The composer: a tap outside it closes the menu. */
  composerRef: RefObject<HTMLElement | null>;
  focusInput: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  const isSlashQuery = value.startsWith('/');
  const query = isSlashQuery ? value.slice(1).toLowerCase() : '';
  const filteredCommands = useMemo(
    () =>
      isSlashQuery
        ? availableCommands.filter(
            (command) =>
              command.name.toLowerCase().includes(query) ||
              command.label.toLowerCase().includes(query),
          )
        : [],
    [isSlashQuery, query, availableCommands],
  );
  const mention = useMentionQuery(value, mentionOptions, mentions, sameMention);
  const isMentionQuery = !!mention.match;
  const menuLength = isSlashQuery
    ? filteredCommands.length
    : mention.options.length;

  // A tap outside closes it until the text changes or the box is tapped
  // again. Forgotten as soon as the text moves on, so deleting the `/` and
  // typing it again opens the menu.
  const [dismissedAt, setDismissedAt] = useState<string>();
  if (dismissedAt !== undefined && dismissedAt !== value) {
    setDismissedAt(undefined);
  }
  const menuOpen =
    (isSlashQuery || isMentionQuery) && menuLength > 0 && dismissedAt !== value;

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnOutsideTap = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && composerRef.current?.contains(target)) return;
      setDismissedAt(value);
    };
    document.addEventListener('pointerdown', closeOnOutsideTap);
    return () => document.removeEventListener('pointerdown', closeOnOutsideTap);
  }, [menuOpen, value, composerRef]);

  // The highlighted row belongs to the menu it was picked in: once the menu
  // opens, closes or its filter changes, it's the first row again. Derived,
  // so there's never a frame with a stale row from the previous filter.
  const menuKey = `${menuOpen}:${query}:${mention.query}`;
  const [highlight, setHighlight] = useState({ key: menuKey, index: 0 });
  const highlightedIndex = highlight.key === menuKey ? highlight.index : 0;
  const highlightAt = (index: number) => setHighlight({ key: menuKey, index });

  // The menu scrolls once it's taller than its cap: keep the row the arrow
  // keys moved to in view.
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current
      ?.querySelector(`[data-command-index="${highlightedIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [menuOpen, highlightedIndex]);

  const selectCommand = (command: C) => {
    if (command.comingSoon) return;
    onToolChoiceChange(command);
    onChange('');
    focusInput();
  };

  // The pick becomes a chip; the `@…` typed for it leaves the text.
  const selectMention = (picked: M) => {
    if (!mention.match) return;
    onMentionsChange?.([...mentions, picked]);
    onChange(
      value.slice(0, value.length - (mention.match[1]?.length ?? 0) - 1),
    );
    focusInput();
  };

  const selectHighlighted = () => {
    if (isSlashQuery) {
      const command = filteredCommands[highlightedIndex];
      if (command) selectCommand(command);
      return;
    }
    const option = mention.options[highlightedIndex];
    if (option) selectMention(option);
  };

  /** The keys the open menu takes; true when it took this one. */
  const handleMenuKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!menuOpen) return false;
    switch (e.key) {
      case 'ArrowDown':
        highlightAt((highlightedIndex + 1) % menuLength);
        break;
      case 'ArrowUp':
        highlightAt((highlightedIndex - 1 + menuLength) % menuLength);
        break;
      case 'Enter':
        selectHighlighted();
        break;
      case 'Tab':
        if (!isMentionQuery) return false;
        selectHighlighted();
        break;
      case 'Escape':
        // A `/` command is the whole text; an `@` is mid-message, so only
        // its menu closes.
        if (isSlashQuery) onChange('');
        else setDismissedAt(value);
        break;
      default:
        return false;
    }
    e.preventDefault();
    return true;
  };

  return {
    menuOpen,
    menuRef,
    filteredCommands,
    filteredMentions: mention.options,
    highlightedIndex,
    highlightAt,
    selectCommand,
    selectMention,
    handleMenuKey,
    /** The box was tapped: a menu closed by a tap outside opens again. */
    reopen: () => setDismissedAt(undefined),
  };
}

/**
 * Sizes the box to its text (one line, like a command bar, growing to six).
 * Once the text wraps, the buttons move to a row of their own under it, so
 * the text gets the full width instead of leaving a gap beside them. Back to
 * one row only when the text is cleared, or shorter than it was when it
 * first wrapped (a line holds more once the buttons have moved, so measuring
 * alone would flip back and forth at the edge). Layout only, so it's set on
 * the row (`data-stacked`, styled by its classes) like the box's height, not
 * held in state: no extra render when it flips. Returns the row's ref.
 */
export function useComposerFit(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  value: string,
) {
  const rowRef = useRef<HTMLDivElement>(null);
  const wrappedAtRef = useRef(0);

  /** Sizes the box to its text, and stacks or unstacks the row. Kept in a
   * ref, so the effects below always run the latest one. */
  const fitRef = useRef<() => void>(() => undefined);
  const fit = () => fitRef.current();
  fitRef.current = () => {
    const el = textareaRef.current;
    const row = rowRef.current;
    // Hidden (a closed panel): nothing to measure yet.
    if (!el || !row || el.clientWidth === 0) return;
    const s = window.getComputedStyle(el);
    const lh = parseFloat(s.lineHeight) || 20;
    const py = parseFloat(s.paddingTop) + parseFloat(s.paddingBottom);
    const minH = lh + py;
    const maxH = lh * 6 + py;
    const size = () => {
      el.style.height = 'auto';
      const height =
        value.length === 0
          ? minH
          : Math.min(Math.max(el.scrollHeight, minH), maxH);
      el.style.height = `${height}px`;
      el.style.overflowY = height >= maxH ? 'auto' : 'hidden';
      return height;
    };

    const height = size();
    const stacked = row.dataset.stacked === 'true';
    const next = stacked
      ? !!value &&
        (value.includes('\n') || value.length >= wrappedAtRef.current)
      : height > minH;
    if (next === stacked) return;
    if (next) wrappedAtRef.current = value.length;
    row.dataset.stacked = String(next);
    // The text's width changed with the layout.
    size();
  };
  // Before paint, so a line that wraps never shows a frame at the old size.
  useLayoutEffect(() => {
    fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  // And whenever the box's size changes: text put in while the panel is
  // closed (a page's "Ask Alyx" card) is laid out at no width, and nothing
  // else changes when the panel then opens.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fit());
    observer.observe(el);
    return () => observer.disconnect();
  }, [textareaRef]);

  return rowRef;
}

/** Each change of `focusRequest` (after a suggestion fills the box) focuses
 * it, cursor at the end, ready to edit or send. Not on mount (`autoFocus`
 * covers that). */
export function useFocusRequest(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  focusRequest: number,
) {
  useEffect(() => {
    const el = textareaRef.current;
    if (!focusRequest || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [textareaRef, focusRequest]);
}

/** A block of code or markdown pasted into the message box, kept as a card
 * above the text rather than as raw lines in it. SQL, Python and R are
 * recognised by name; other code is plain `code`. */
export interface PastedSnippet {
  id: string;
  kind: 'code' | 'markdown';
  /** For code: `sql`, `python` or `r` when recognised (they're coloured),
   * else undefined (shown plain). */
  language?: 'sql' | 'python' | 'r';
  text: string;
}

/** Pastes this long become cards: code from two lines (a single line is
 * as easy to edit in the box), markdown from three. */
const MIN_CODE_LINES = 2;
const MIN_MARKDOWN_LINES = 3;

const SQL_LINE =
  /^\s*(select|from|where|join|left join|right join|inner join|group by|order by|having|limit|with|insert|update|delete|create|union|on)\b/i;
/** Comment lines say nothing either way (and `# step 1` is not a heading). */
const COMMENT_LINE = /^\s*(#|--|\/\/)/;
/** A line of code in general: a call, an assignment (also to `x['col']`),
 * a keyword that starts a statement, or ending in a bracket, brace or
 * semicolon. */
const CODE_LINE =
  /[{};]\s*$|^\s*[}\])]|[\])]\s*$|^\s*[\w.]+(\[[^\]]*\])*\s*[-+*/%]?=\s*\S|=>|\.\w+\(|^\s*(import|from|def|class|return|const|let|var|function|if|for|while|library)\b/;
/** Across the whole paste, what says which language it is. */
const R_HINT = /<-|%>%|\|>|\blibrary\(|\bggplot\(/;
const PYTHON_HINT =
  /(^|\n)\s*(import |from \S+ import |def |class )|\b(pd|np|df)\.|\.(groupby|merge|apply|loc|iloc|sort_values|rename|read_csv|agg)\b|\bprint\(/;
const MARKDOWN_LINE = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|\||```)/;

/** One line that is a whole statement, not prose that mentions code: a
 * query, an assignment, an import, or a bare call chain. */
const CODE_STATEMENT =
  /^\s*((select|with)\b.+\bfrom\b|insert\s+into\b|update\s+\w+\s+set\b|delete\s+from\b|[\w.]+(\[[^\]]*\])*\s*[-+*/%]?=\s*\S|(import|def|library)\b|from\s+\S+\s+import\b|[\w.]+\.\w+\(.*\)\s*;?\s*$)/i;

function share(lines: Array<string>, pattern: RegExp): number {
  return lines.filter((line) => pattern.test(line)).length / lines.length;
}

function nonEmptyLines(text: string): Array<string> {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => line.trim());
}

/** Whether `lines` read as code (needing `minShare` of them to be code
 * lines), and which language: judged on the lines other than comments,
 * named by what the whole `text` uses. */
function codeKind(
  lines: Array<string>,
  text: string,
  minShare: number,
): Pick<PastedSnippet, 'kind' | 'language'> | undefined {
  const code = lines.filter((line) => !COMMENT_LINE.test(line));
  if (code.length === 0) return undefined;
  if (code.length === 1 && !CODE_STATEMENT.test(code[0] ?? '')) {
    return undefined;
  }
  const codeShare =
    code.filter((line) => SQL_LINE.test(line) || CODE_LINE.test(line)).length /
    code.length;
  // SQL's column lists and conditions run over lines that start with no
  // keyword, so a query needs only some keyword lines; but code that must be
  // code throughout (`minShare` 1) gets no such allowance.
  if (share(code, SQL_LINE) >= 0.4 && (minShare < 1 || codeShare === 1)) {
    return { kind: 'code', language: 'sql' };
  }
  if (codeShare < minShare) return undefined;
  if (R_HINT.test(text)) return { kind: 'code', language: 'r' };
  if (PYTHON_HINT.test(text)) return { kind: 'code', language: 'python' };
  return { kind: 'code' };
}

/**
 * Whether pasted text is a block of code (and which language) or of
 * markdown, worth a card; `undefined` for prose or a short paste, which
 * goes into the box as typed. A two-line paste must be code throughout.
 */
export function classifyPaste(
  text: string,
): Pick<PastedSnippet, 'kind' | 'language'> | undefined {
  const lines = nonEmptyLines(text);
  if (lines.length >= MIN_CODE_LINES) {
    const kind = codeKind(lines, text, lines.length === 2 ? 1 : 0.5);
    if (kind) return kind;
  }
  if (
    lines.length >= MIN_MARKDOWN_LINES &&
    share(lines, MARKDOWN_LINE) >= 0.4
  ) {
    return { kind: 'markdown' };
  }
  return undefined;
}

/** Whether the message box holds code (typed or pasted), so it shows in
 * monospace without spellcheck. A single line counts only as a whole
 * statement (`SELECT * FROM t`), not a sentence that mentions code. */
export function looksLikeCode(text: string): boolean {
  const lines = nonEmptyLines(text);
  if (lines.length === 0) return false;
  return codeKind(lines, text, 0.6) !== undefined;
}

/** A fence longer than any backtick run inside, so the code can't close it. */
function fence(text: string): string {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map((match) => match[0].length),
  );
  return '`'.repeat(Math.max(3, longest + 1));
}

/** The message to send: what was typed, then each snippet, code fenced
 * with its language so it renders as a code block. */
export function messageWithSnippets(
  text: string,
  snippets: Array<PastedSnippet>,
): string {
  const blocks = snippets.map((snippet) => {
    const body = snippet.text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    if (snippet.kind === 'markdown') return body;
    const marks = fence(body);
    return `${marks}${snippet.language ?? ''}\n${body}\n${marks}`;
  });
  return [text.trim(), ...blocks].filter(Boolean).join('\n\n');
}

/**
 * Code and markdown as cards instead of raw lines: a
 * pasted block becomes one at once, and code typed (or edited) in the box
 * can, from two lines, with the Snippet button. Without `onSnippetAdd`,
 * a paste goes into the box as typed.
 */
export function useComposerSnippets({
  value,
  onChange,
  onSnippetAdd,
  focusInput,
}: {
  value: string;
  onChange: (value: string) => void;
  onSnippetAdd?: (snippet: PastedSnippet) => void;
  focusInput: () => void;
}) {
  const snippetCount = useRef(0);
  const nextId = () => {
    snippetCount.current += 1;
    return `snippet-${snippetCount.current}`;
  };
  /** Code (typed, or a line pasted) shows as code: monospace, no spellcheck
   * squiggles under identifiers. */
  const codeMode = useMemo(() => looksLikeCode(value), [value]);

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onSnippetAdd) return;
    const text = e.clipboardData.getData('text/plain');
    const kind = classifyPaste(text);
    if (!kind) return;
    e.preventDefault();
    onSnippetAdd({ id: nextId(), ...kind, text });
  };

  const canMakeSnippet =
    !!onSnippetAdd && codeMode && value.trim().split('\n').length >= 2;
  const makeSnippet = () => {
    if (!onSnippetAdd) return;
    onSnippetAdd({
      id: nextId(),
      ...(classifyPaste(value) ?? { kind: 'code' }),
      text: value,
    });
    onChange('');
    focusInput();
  };

  return { codeMode, handlePaste, canMakeSnippet, makeSnippet };
}

/**
 * Files dropped on the composer are attached. Only reacts to a file drag
 * (`dataTransfer.types` includes `'Files'`): dragging selected text into the
 * textarea has its own native drop behavior that this shouldn't interfere
 * with.
 */
export function useFileDrop(enabled: boolean, onFileAdd: (file: File) => void) {
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const isFileDrag = (e: DragEvent) =>
    enabled && e.dataTransfer.types.includes('Files');

  return {
    isDraggingOver,
    dropHandlers: {
      onDragOver: (e: DragEvent) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        setIsDraggingOver(true);
      },
      onDragLeave: () => setIsDraggingOver(false),
      onDrop: (e: DragEvent) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        setIsDraggingOver(false);
        Array.from(e.dataTransfer.files).forEach(onFileAdd);
      },
    },
  };
}
