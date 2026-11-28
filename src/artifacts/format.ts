/**
 * A way for the model to write an artifact other than raw HTML, such as a
 * compact UI language rendered by a reviewed runtime (`nitrolus/openui`).
 * The model writes a program; `check` validates it; `toDocument` turns it
 * into the self-contained page that is stored, served and downloaded;
 * `fromDocument` gets the program back for a revision.
 */
export interface ArtifactFormat {
  /** Recorded in the revision's runtime version, e.g. `openui:1`. */
  id: string;
  /** The system prompt for writing in this format. */
  instructions: string;
  /** The program from the model's reply (without fences or prose). */
  extract(reply: string): string;
  /** Merges a reply into a base program, for formats where the model
   * answers revisions and repairs with patches (OpenUI's Edit Mode). */
  merge?(base: string, patch: string): string;
  /** What's wrong with a program; empty when it can be shown. `previous` is
   * the program a revision or repair patched, `title` the page's name. */
  check(program: string, context?: { previous?: string; title?: string }): string[];
  /** The stored page. Built from trusted parts only (the program as data
   * plus a reviewed runtime), so it isn't run through the HTML validator. */
  toDocument(program: string, meta: { title: string }): { html: string; runtimeVersion: string };
  /** The program from a stored page of this format. */
  fromDocument(html: string): string;
  /** Whether a revision's runtime version is this format's. */
  isVersion(runtimeVersion: string | undefined): boolean;
  /** The repair instruction sent with the problems. */
  repairInstruction?: string;
}

/**
 * Markdown code fences in a model reply. Scanned once, line by line,
 * CommonMark style: an opener inside an open fence is content, and only a
 * run of the same marker character at least as long closes it. Lines are
 * parsed by hand, never with a backtracking regex, so the scan is linear in
 * the reply's length however its lines are shaped.
 */
export type FencedBlock = { label: string; body: string };

/** Every closed fence in `source`; an unclosed one at the end is ignored. */
export function fencedBlocks(source: string): FencedBlock[] {
  return scanFences(source).blocks;
}

/** The lines of `source` outside every closed fence (fence lines excluded),
 * joined: the reply's own text, such as prose or an unfenced document. */
export function unfencedText(source: string) {
  return scanFences(source).outside.join('\n');
}

const stripCr = (line: string) => (line.endsWith('\r') ? line.slice(0, -1) : line);

function scanFences(source: string) {
  const blocks: FencedBlock[] = [];
  const outside: string[] = [];
  let fence: { marker: string; label: string; opener: string; body: string[] } | undefined;
  for (const raw of source.split('\n')) {
    const line = stripCr(raw);
    if (!fence) {
      const opener = fenceOpener(line);
      if (opener) fence = { ...opener, opener: line, body: [] };
      else outside.push(line);
      continue;
    }
    if (closesFence(line, fence.marker)) {
      blocks.push({ label: fence.label, body: fence.body.join('\n') });
      fence = undefined;
    } else fence.body.push(line);
  }
  // An unclosed fence is not a fence: its lines are the reply's own text.
  if (fence) outside.push(fence.opener, ...fence.body);
  return { blocks, outside };
}

function runLength(line: string, char: string) {
  let length = 0;
  while (line[length] === char) length++;
  return length;
}

/** Three or more backticks or tildes, then an info string whose first word is
 * the label. A backtick info string can't contain a backtick, so inline code
 * spans are not openers. */
function fenceOpener(line: string) {
  const char = line[0];
  if (char !== '`' && char !== '~') return undefined;
  const length = runLength(line, char);
  if (length < 3) return undefined;
  const info = line.slice(length).trim();
  if (char === '`' && info.includes('`')) return undefined;
  const space = info.search(/\s/);
  const label = (space === -1 ? info : info.slice(0, space)).toLowerCase();
  return { marker: char.repeat(length), label };
}

function closesFence(line: string, marker: string) {
  const trimmed = line.trimEnd();
  return trimmed.length >= marker.length && runLength(trimmed, marker[0]) === trimmed.length;
}

/**
 * The body when the whole reply is one fence (with no label, or one matching
 * `labels`), even if a bare fence line appears inside it, or undefined. Only a
 * fallback, which callers check further: a reply that starts and ends with
 * fences can also be several fences with prose between them.
 */
export function wholeFence(source: string, labels: RegExp) {
  const lines = source.trim().split('\n');
  if (lines.length < 2) return undefined;
  const opener = fenceOpener(stripCr(lines[0]));
  if (!opener || (opener.label !== '' && !labels.test(opener.label))) return undefined;
  if (!closesFence(stripCr(lines.at(-1)!), opener.marker)) return undefined;
  return lines.slice(1, -1).map(stripCr).join('\n');
}

/**
 * The answer without the prose a model sometimes wraps around it: the only
 * fenced block, or with several the only unlabelled one or one labelled with
 * one of `labels`, else a whole-reply fence, else the reply itself.
 */
export function extractFenced(text: string, labels: readonly string[] = []): string {
  const reply = text.trim();
  const blocks = fencedBlocks(reply);
  const wanted = blocks.length === 1 ? blocks : blocks.filter((block) => block.label === '' || labels.includes(block.label));
  if (wanted.length === 1) return wanted[0].body.trim();
  return (wholeFence(reply, /^[\w-]+$/) ?? reply).trim();
}

/** Words that mean a page computes numbers (statistics, finance, formulas).
 * A model writing without reasoning tends to get those wrong, so keep some
 * reasoning on for such requests. Plain SQL aggregates (SUM, AVG, COUNT)
 * don't count: those come out right without reasoning. A heuristic for
 * numeric pages, the default of `GenerateArtifactOptions.needsReasoning`;
 * other domains pass their own test. */
const CALCULATION =
  /\b(mean vs\.? median|median|outliers?|weighted (average|mean)|lift|a\/b|conversion rate|break-?even|profit margin|margin|percent(age)? change|ratio|odds|margin of error|confidence (interval|level)|standard (deviation|error)|std\.? ?dev|variance|sample size|probabilit|p-?value|z-?score|t-?test|chi-?squared?|hypothesis|significan|distribution|regression|correlation|percentile|quantile|statistic|formula|calculat|comput(e|ing) (the )?(value|result)|square root|sqrt|exponent|logarithm|compound (interest|growth)|interest rate|growth rate|cagr|npv|irr|roi|amortization|expected value|simulat|forecast|bayes)/i;

export const needsCalculation = (text: string) => CALCULATION.test(text);
