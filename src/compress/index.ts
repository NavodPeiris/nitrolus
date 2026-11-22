import { createHash } from 'node:crypto';
import type { LanguageModelMiddleware } from 'ai';

/** The kind of content a compressor handled. */
export type ContentKind = 'json' | 'log' | 'search' | 'diff' | 'html' | 'table' | 'text';

export interface CompressOptions {
  /** Content smaller than this (estimated tokens) is left alone. Default 250. */
  minTokens?: number;
  /** A result must save at least this share, or the original is kept.
   * Default 0.1. */
  minSavings?: number;
  json?: {
    /** Items kept from a long array. Default 15. */
    maxItems?: number;
    /** Share of `maxItems` taken from the start and the end. Defaults 0.3
     * and 0.15. */
    firstFraction?: number;
    lastFraction?: number;
    /** Items with a numeric field this many standard deviations from the
     * mean are kept as outliers. Default 2. */
    varianceThreshold?: number;
    /** Longer strings are cut, with a note. Default 300 characters. */
    maxString?: number;
  };
  log?: { head?: number; tail?: number; context?: number };
  search?: { maxFiles?: number; perFile?: number };
  /** Plain text over this is cut in the middle. Default 6,000 characters. */
  text?: { maxChars?: number };
}

export interface Compressed {
  text: string;
  kind: ContentKind;
  /** Estimated tokens before and after. */
  before: number;
  after: number;
  compressed: boolean;
}

/** Rough token count: about four characters per token. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

const ERRORISH = /error|exception|fail|fatal|panic|traceback|denied|refused|timeout|timed out|warn|critical|assert|invalid|unauthori[sz]ed|forbidden|\b[45]\d\d\b/i;

/** How the model gets the full content back. */
const retrieval = (ref?: string, hint = 'read the rest') =>
  ref ? ` To ${hint}, call inspect with ref "${ref}" (optionally path, offset, limit or find).` : '';

// ── JSON ──────────────────────────────────────────────────────────────────

function isErrorItem(item: unknown) {
  if (!item || typeof item !== 'object') return false;
  const record = item as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (/^(error|errors|exception|failure)$/i.test(key) && value) return true;
    if (/^(status|level|severity|state|result)$/i.test(key) && typeof value === 'string' && /error|fail|fatal|critical/i.test(value)) return true;
    if (/^(status|statusCode|code)$/i.test(key) && typeof value === 'number' && value >= 400) return true;
    if (key === 'ok' && value === false) return true;
  }
  return false;
}

/** Per-field summaries of an array of objects: ranges for numbers, the
 * commonest values for text. */
function fieldStats(items: unknown[]) {
  const stats: Record<string, unknown> = {};
  const objects = items.filter((i): i is Record<string, unknown> => !!i && typeof i === 'object' && !Array.isArray(i));
  if (objects.length < items.length * 0.8) return undefined;
  const keys = [...new Set(objects.flatMap((o) => Object.keys(o)))].slice(0, 30);
  for (const key of keys) {
    const values = objects.map((o) => o[key]).filter((v) => v !== undefined && v !== null);
    const numbers = values.filter((v): v is number => typeof v === 'number');
    if (numbers.length && numbers.length === values.length) {
      const mean = numbers.reduce((a, b) => a + b, 0) / numbers.length;
      stats[key] = { min: Math.min(...numbers), max: Math.max(...numbers), mean: Math.round(mean * 100) / 100 };
    } else if (values.every((v) => typeof v === 'string' && v.length <= 60)) {
      const counts = new Map<string, number>();
      for (const v of values as string[]) counts.set(v, (counts.get(v) ?? 0) + 1);
      if (counts.size < values.length)
        stats[key] = { distinct: counts.size, top: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([v, n]) => `${v} (${n})`) };
    }
  }
  return Object.keys(stats).length ? stats : undefined;
}

/** Indexes of items with a numeric field far from the mean. */
function outliers(items: unknown[], threshold: number) {
  const found = new Set<number>();
  const objects = items.map((i) => (i && typeof i === 'object' && !Array.isArray(i) ? (i as Record<string, unknown>) : undefined));
  const keys = new Set(objects.flatMap((o) => (o ? Object.keys(o) : [])));
  for (const key of keys) {
    const values = objects.map((o) => (typeof o?.[key] === 'number' ? (o[key] as number) : undefined));
    const numbers = values.filter((v): v is number => v !== undefined);
    if (numbers.length < 5) continue;
    const mean = numbers.reduce((a, b) => a + b, 0) / numbers.length;
    const std = Math.sqrt(numbers.reduce((a, b) => a + (b - mean) ** 2, 0) / numbers.length);
    if (!std) continue;
    values.forEach((v, i) => {
      if (v !== undefined && Math.abs(v - mean) / std > threshold) found.add(i);
    });
  }
  return found;
}

function crush(value: unknown, options: Required<NonNullable<CompressOptions['json']>>, ref: string | undefined, path: string): unknown {
  if (typeof value === 'string')
    return value.length > options.maxString ? `${value.slice(0, Math.floor(options.maxString * 0.66))}… [+${value.length - Math.floor(options.maxString * 0.66)} chars]` : value;
  if (Array.isArray(value)) {
    // Identical items are counted once.
    const seen = new Map<string, number>();
    const unique: unknown[] = [];
    for (const item of value) {
      const key = JSON.stringify(item);
      if (seen.has(key)) seen.set(key, seen.get(key)! + 1);
      else {
        seen.set(key, 1);
        unique.push(item);
      }
    }
    const duplicates = value.length - unique.length;
    if (unique.length <= options.maxItems) {
      const items = unique.map((item, i) => crush(item, options, ref, `${path}.${i}`));
      return duplicates ? [...items, { _note: `${duplicates} duplicate items removed` }] : items;
    }
    const keep = new Set<number>();
    const first = Math.ceil(options.maxItems * options.firstFraction);
    const last = Math.ceil(options.maxItems * options.lastFraction);
    for (let i = 0; i < first; i++) keep.add(i);
    for (let i = unique.length - last; i < unique.length; i++) keep.add(i);
    const errors = unique.map((item, i) => (isErrorItem(item) ? i : -1)).filter((i) => i >= 0);
    for (const i of errors.slice(0, Math.ceil(options.maxItems / 3))) keep.add(i);
    for (const i of [...outliers(unique, options.varianceThreshold)].slice(0, Math.ceil(options.maxItems / 4))) keep.add(i);
    // Fill what's left of the budget with evenly spaced items.
    const room = options.maxItems - keep.size;
    if (room > 0) {
      const step = unique.length / (room + 1);
      for (let k = 1; k <= room; k++) keep.add(Math.floor(k * step));
    }
    const kept = [...keep].sort((a, b) => a - b);
    const items = kept.map((i) => crush(unique[i], options, ref, `${path}.${i}`));
    const stats = fieldStats(unique);
    return [
      ...items,
      {
        _omitted: `${value.length - kept.length} of ${value.length} items not shown (kept the first and last, ${errors.length ? 'errors, ' : ''}outliers and a sample${duplicates ? `; ${duplicates} duplicates removed` : ''}).${retrieval(ref, `see more of ${path || 'this list'}`)}`,
        _keptIndexes: kept,
        ...(stats && { _fields: stats }),
      },
    ];
  }
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, crush(item, options, ref, path ? `${path}.${key}` : key)]));
  return value;
}

// ── Text formats ──────────────────────────────────────────────────────────

/** A log line with its variable parts (times, numbers, ids) masked, so
 * repeats of the same message match. */
const template = (line: string) =>
  line
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<time>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{12,}\b/gi, '<hex>')
    .replace(/\d+(\.\d+)?/g, '<n>');

function compressLog(text: string, options: CompressOptions['log'] = {}, ref?: string) {
  const head = options.head ?? 20;
  const tail = options.tail ?? 30;
  const context = options.context ?? 2;
  // Collapse runs of the same message.
  const collapsed: string[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; ) {
    let j = i + 1;
    const shape = template(lines[i]);
    while (j < lines.length && template(lines[j]) === shape) j++;
    collapsed.push(lines[i]);
    if (j - i > 1) collapsed.push(`  … ×${j - i - 1} more like the line above`);
    i = j;
  }
  if (collapsed.length <= head + tail + 10) return collapsed.join('\n');
  const keep = new Set<number>();
  for (let i = 0; i < head; i++) keep.add(i);
  for (let i = collapsed.length - tail; i < collapsed.length; i++) keep.add(i);
  collapsed.forEach((line, i) => {
    if (ERRORISH.test(line) || /^\s+at\s|^\s+File "/.test(line))
      for (let k = Math.max(0, i - context); k <= Math.min(collapsed.length - 1, i + context); k++) keep.add(k);
  });
  const out: string[] = [];
  let skipped = 0;
  collapsed.forEach((line, i) => {
    if (keep.has(i)) {
      if (skipped) out.push(`[… ${skipped} lines …]`);
      skipped = 0;
      out.push(line);
    } else skipped++;
  });
  if (skipped) out.push(`[… ${skipped} lines …]`);
  out.push(`[Log shortened from ${lines.length} lines: kept the start, the end, and errors and warnings with context.${retrieval(ref, 'read other lines')}]`);
  return out.join('\n');
}

/** `path/to/file.ext:42:text` (grep, ripgrep). The extension keeps
 * timestamps from looking like paths. */
const SEARCH_LINE = /^((?:[\w.@-]+\/)*[\w@-][\w.@-]*\.[A-Za-z0-9]{1,8}):(\d+)[:-](.*)$/;

function compressSearch(text: string, options: CompressOptions['search'] = {}, ref?: string) {
  const maxFiles = options.maxFiles ?? 20;
  const perFile = options.perFile ?? 3;
  const files = new Map<string, string[]>();
  const other: string[] = [];
  for (const line of text.split('\n')) {
    const match = SEARCH_LINE.exec(line);
    if (!match) {
      if (line.trim()) other.push(line);
      continue;
    }
    if (!files.has(match[1])) files.set(match[1], []);
    files.get(match[1])!.push(`${match[2]}: ${match[3].trim().slice(0, 200)}`);
  }
  const out: string[] = [];
  let shown = 0;
  for (const [file, matches] of files) {
    if (shown++ >= maxFiles) break;
    out.push(file);
    for (const match of matches.slice(0, perFile)) out.push(`  ${match}`);
    if (matches.length > perFile) out.push(`  … ${matches.length - perFile} more matches`);
  }
  const total = [...files.values()].reduce((sum, m) => sum + m.length, 0);
  if (files.size > maxFiles) out.push(`… ${files.size - maxFiles} more files`);
  out.push(...other.slice(0, 5));
  out.push(`[${total} matches in ${files.size} files, grouped by file.${retrieval(ref, 'see every match')}]`);
  return out.join('\n');
}

function compressDiff(text: string, ref?: string) {
  const out: string[] = [];
  let unchanged: string[] = [];
  const flush = () => {
    if (unchanged.length > 2) out.push(unchanged[0], `  … ${unchanged.length - 2} unchanged lines`, unchanged.at(-1)!);
    else out.push(...unchanged);
    unchanged = [];
  };
  for (const line of text.split('\n')) {
    if (line.startsWith(' ') || line === '') unchanged.push(line);
    else {
      flush();
      out.push(line);
    }
  }
  flush();
  out.push(`[Unchanged context shortened.${retrieval(ref, 'see the full diff')}]`);
  return out.join('\n');
}

function compressHtml(text: string, ref?: string) {
  const plain = text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<a\b[^>]*href="([^"#][^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return `${plain}\n[Page text only: markup, scripts and styles removed.${retrieval(ref, 'see the HTML')}]`;
}

function compressTable(text: string, options: Required<NonNullable<CompressOptions['json']>>, ref?: string) {
  const lines = text.split('\n').filter((l) => l.trim());
  const markdown = lines[0].trim().startsWith('|');
  const split = (line: string) =>
    markdown ? line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()) : line.split(',').map((c) => c.trim());
  const header = split(lines[0]);
  const body = lines.slice(markdown ? 2 : 1);
  const rows = body.map((line) => {
    const cells = split(line);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] !== undefined && cells[i] !== '' && !isNaN(Number(cells[i])) ? Number(cells[i]) : cells[i]]));
  });
  const crushed = crush(rows, options, ref, 'rows') as unknown[];
  const shown = crushed.filter((r) => !(r && typeof r === 'object' && '_omitted' in (r as object)));
  const note = crushed.find((r) => r && typeof r === 'object' && '_omitted' in (r as object));
  const toLine = (row: Record<string, unknown>) => header.map((h) => String(row[h] ?? '')).join(markdown ? ' | ' : ',');
  return [
    markdown ? `| ${header.join(' | ')} |` : header.join(','),
    ...shown.map((r) => (markdown ? `| ${toLine(r as Record<string, unknown>)} |` : toLine(r as Record<string, unknown>))),
    ...(note ? [`[${(note as { _omitted: string })._omitted}${(note as { _fields?: unknown })._fields ? ` Columns: ${JSON.stringify((note as { _fields?: unknown })._fields)}` : ''}]`] : []),
  ].join('\n');
}

function compressText(text: string, maxChars: number, ref?: string) {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head;
  // Cut at line breaks where possible.
  const start = text.slice(0, head).replace(/\n[^\n]*$/, '');
  const end = text.slice(-tail).replace(/^[^\n]*\n/, '');
  return `${start}\n[… ${text.length - start.length - end.length} characters omitted.${retrieval(ref, 'read the middle')}]\n${end}`;
}

// ── Routing ───────────────────────────────────────────────────────────────

/** What kind of content `text` is, from its structure. */
export function detectKind(text: string): ContentKind {
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      // not JSON after all
    }
  }
  const lines = trimmed.split('\n');
  const share = (test: (line: string) => boolean) => lines.filter(test).length / lines.length;
  if (/^diff --git |^--- \S/m.test(trimmed) && /^@@ /m.test(trimmed)) return 'diff';
  if (/<(html|body|div|p|table|section|article|span|ul)\b/i.test(trimmed) && (trimmed.match(/<[a-z/][^>]*>/gi)?.length ?? 0) > 10) return 'html';
  if (lines.length >= 5 && share((l) => SEARCH_LINE.test(l)) > 0.6) return 'search';
  if (lines.length >= 4 && share((l) => /^\s*\|.*\|\s*$/.test(l)) > 0.8) return 'table';
  if (lines.length >= 5) {
    const commas = lines.slice(0, 20).map((l) => l.split(',').length);
    if (commas[0] >= 3 && commas.every((c) => c === commas[0])) return 'table';
  }
  if (lines.length >= 20 && share((l) => /\d{2}:\d{2}:\d{2}|\b(INFO|DEBUG|WARN|WARNING|ERROR|TRACE|FATAL)\b|^\s+at\s|^\[\d/.test(l)) > 0.3) return 'log';
  if (lines.length >= 40) return 'log'; // long line-oriented output collapses well the same way
  return 'text';
}

/**
 * Compresses one piece of content for the model, by kind: long JSON arrays
 * keep their first and last items, errors, outliers and a sample, plus field
 * statistics; logs collapse repeated lines and keep errors with context;
 * search results group by file; diffs drop unchanged context; HTML becomes
 * text; tables keep representative rows; plain text keeps its start and
 * end. With a `ref`, each result says how to read the rest (the `inspect`
 * tool). Deterministic: the same input always gives the same output, so a
 * compressed history stays byte-identical turn after turn and keeps the
 * prompt cache.
 */
export function compressContent(content: unknown, { ref, options = {} }: { ref?: string; options?: CompressOptions } = {}): Compressed {
  if (content === undefined || content === null) return { text: '', kind: 'text', before: 0, after: 0, compressed: false };
  const raw = typeof content === 'string' ? content : JSON.stringify(content);
  const before = estimateTokens(raw);
  const json = {
    maxItems: 15,
    firstFraction: 0.3,
    lastFraction: 0.15,
    varianceThreshold: 2,
    maxString: 300,
    ...options.json,
  };
  const unchanged = (kind: ContentKind): Compressed => ({ text: raw, kind, before, after: before, compressed: false });
  const kind = typeof content === 'string' ? detectKind(content) : 'json';
  if (before < (options.minTokens ?? 250)) return unchanged(kind);
  let text: string;
  switch (kind) {
    case 'json':
      text = JSON.stringify(crush(typeof content === 'string' ? JSON.parse(content) : content, json, ref, ''));
      break;
    case 'log':
      text = compressLog(raw, options.log, ref);
      break;
    case 'search':
      text = compressSearch(raw, options.search, ref);
      break;
    case 'diff':
      text = compressDiff(raw, ref);
      break;
    case 'html':
      text = compressHtml(raw, ref);
      break;
    case 'table':
      text = compressTable(raw, json, ref);
      break;
    default:
      text = compressText(raw, options.text?.maxChars ?? 6000, ref);
  }
  // Long results of any kind are still capped.
  text = compressText(text, Math.max(options.text?.maxChars ?? 6000, 2000) * 2, ref);
  const after = estimateTokens(text);
  if (after > before * (1 - (options.minSavings ?? 0.1))) return unchanged(kind);
  return { text, kind, before, after, compressed: true };
}

// ── Use with plain AI SDK calls ───────────────────────────────────────────

/** Originals of compressed content, by ref, for a retrieval tool. */
export interface CompressionStore {
  put(ref: string, original: unknown): void;
  get(ref: string): unknown;
}

/** Keeps originals in memory, least recently used out first. Defaults:
 * 1,000 entries, one hour. */
export function memoryCompressionStore({ maxEntries = 1000, ttlMs = 3600_000 } = {}): CompressionStore {
  const entries = new Map<string, { at: number; value: unknown }>();
  return {
    put(ref, original) {
      entries.delete(ref);
      if (entries.size >= maxEntries) entries.delete(entries.keys().next().value!);
      entries.set(ref, { at: Date.now(), value: original });
    },
    get(ref) {
      const entry = entries.get(ref);
      if (!entry || Date.now() - entry.at > ttlMs) return undefined;
      entries.delete(ref);
      entries.set(ref, entry); // most recently used last
      return entry.value;
    },
  };
}

/** A stable ref for content: the same content gets the same ref every
 * turn, so compressed history doesn't change. */
export const contentRef = (content: unknown) =>
  `c_${createHash('sha256').update(typeof content === 'string' ? content : JSON.stringify(content)).digest('hex').slice(0, 12)}`;

export interface CompressionStats {
  tool: string;
  kind: ContentKind;
  before: number;
  after: number;
}

/**
 * A model middleware that compresses tool results in the prompt, for apps
 * calling `generateText`/`streamText` directly. Originals go to `store`;
 * add `inspectTool((ref) => store.get(ref))` to the app's tools so the model
 * can read them. Every request compresses the same results the same way,
 * so the prompt prefix stays cacheable. (`createChat({ compress })` does
 * this for you, with the thread as the store.)
 */
export function compressToolResults({
  store,
  options,
  skipTools = [],
  onCompress,
}: {
  store: CompressionStore;
  options?: CompressOptions;
  skipTools?: readonly string[];
  onCompress?: (stats: CompressionStats) => void;
}): LanguageModelMiddleware {
  return {
    specificationVersion: 'v4',
    async transformParams({ params }) {
      const prompt = params.prompt.map((message) => {
        if (message.role !== 'tool') return message;
        return {
          ...message,
          content: message.content.map((part) => {
            if (part.type !== 'tool-result' || skipTools.includes(part.toolName)) return part;
            const output = part.output as { type: string; value: unknown };
            if (output.type !== 'text' && output.type !== 'json') return part;
            const ref = contentRef(output.value);
            const result = compressContent(output.value, { ref, options });
            if (!result.compressed) return part;
            store.put(ref, output.value);
            onCompress?.({ tool: part.toolName, kind: result.kind, before: result.before, after: result.after });
            return { ...part, output: { type: 'text' as const, value: result.text } };
          }),
        };
      });
      return { ...params, prompt } as typeof params;
    },
  };
}
