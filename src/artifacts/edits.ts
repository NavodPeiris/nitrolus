/**
 * Repairs come back as SEARCH/REPLACE edit blocks instead of a whole new
 * document, so fixing one bad attribute costs a few hundred output tokens
 * rather than the full page again, and the fix can't disturb the rest.
 */
export const EDIT_BLOCK_FORMAT = `<<<<<<< SEARCH
lines copied exactly from invalidHtml, enough of them to match one place
=======
the replacement lines
>>>>>>> REPLACE`;

// Bounds on what one repair reply can make the API do synchronously: the
// reply is read once, line by line, and each edit's fuzzy match compares at
// most MAX_SEARCH_LINES lines per position.
const MAX_REPLY_BYTES = 256 * 1024;
const MAX_EDITS = 50;
const MAX_SEARCH_LINES = 200;

type EditBlock = { search: string; replace: string };

/**
 * The reply's edit blocks, read line by line: a `<<<<<<< SEARCH` line opens
 * one, the first `=======` line after it starts the replacement, and a
 * `>>>>>>> REPLACE` line closes it. An unclosed block is ignored.
 */
function editBlocks(reply: string): EditBlock[] {
  const blocks: EditBlock[] = [];
  let search: string[] | undefined;
  let replace: string[] | undefined;
  for (const raw of reply.split('\n')) {
    const line = (raw.endsWith('\r') ? raw.slice(0, -1) : raw).trimEnd();
    if (replace) {
      if (line === '>>>>>>> REPLACE') {
        blocks.push({
          search: search!.join('\n'),
          replace: replace.join('\n'),
        });
        search = replace = undefined;
      } else replace.push(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
    } else if (search) {
      if (line === '=======') replace = [];
      else search.push(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
    } else if (line === '<<<<<<< SEARCH') search = [];
  }
  return blocks;
}

type Range = { start: number; end: number };

/**
 * Line comparisons a whole reply's fuzzy matches may make. A repetitive page
 * and many near-miss edits otherwise multiply into seconds of synchronous
 * work; past the budget an edit is reported as not found.
 */
const MAX_FUZZY_COMPARISONS = 2_000_000;
type Budget = { comparisons: number };

/**
 * Where `search` occurs in `source`: exactly, or else line by line ignoring
 * indentation and trailing spaces, which models often get wrong. Linear in
 * both texts apart from the budgeted line comparisons.
 */
function locate(
  source: string,
  search: string,
  budget: Budget,
): Range | 'missing' | 'ambiguous' {
  const first = source.indexOf(search);
  if (first !== -1)
    return source.indexOf(search, first + 1) === -1
      ? { start: first, end: first + search.length }
      : 'ambiguous';
  // Blank lines around the search are dropped by index, never one at a time.
  const searchLines = search.split('\n');
  let from = 0;
  let to = searchLines.length;
  while (from < to && !searchLines[from].trim()) from++;
  while (to > from && !searchLines[to - 1].trim()) to--;
  if (from === to || to - from > MAX_SEARCH_LINES) return 'missing';
  const wanted = searchLines.slice(from, to).map((line) => line.trim());
  const lines = source.split('\n');
  const trimmed = lines.map((line) => line.trim());
  const matches: number[] = [];
  // Two matches are already ambiguous, so the scan stops there.
  for (
    let i = 0;
    i + wanted.length <= trimmed.length && matches.length < 2;
    i++
  ) {
    if (trimmed[i] !== wanted[0]) continue;
    let j = 1;
    while (j < wanted.length && trimmed[i + j] === wanted[j]) j++;
    budget.comparisons += j;
    if (budget.comparisons > MAX_FUZZY_COMPARISONS) return 'missing';
    if (j === wanted.length) matches.push(i);
  }
  if (matches.length !== 1) return matches.length ? 'ambiguous' : 'missing';
  let start = 0;
  for (let i = 0; i < matches[0]; i++) start += lines[i].length + 1;
  const last = matches[0] + wanted.length - 1;
  let end = start;
  for (let i = matches[0]; i < last; i++) end += lines[i].length + 1;
  return { start, end: end + lines[last].replace(/\r$/, '').length };
}

/** Edits made in one generation, by `search\0replace`, with where each
 * one's replacement now sits in the page. */
export type AppliedEdits = Map<string, Range>;

/**
 * Keeps `applied` in step with an edit that replaced `range` by `length`
 * characters: later records shift with it, and a record the edit overlaps is
 * dropped, since its result may no longer be there.
 */
function moveApplied(applied: AppliedEdits, range: Range, length: number) {
  // A placed edit's range is never empty: its SEARCH has text.
  const shift = length - (range.end - range.start);
  for (const [key, written] of applied) {
    if (written.end <= range.start) continue;
    if (written.start >= range.end)
      applied.set(key, {
        start: written.start + shift,
        end: written.end + shift,
      });
    else applied.delete(key);
  }
}

/**
 * Applies a repair's edit blocks to `source` in order. Undefined when the
 * reply has no edit blocks (the model resent a whole document instead).
 * Edits that can't be placed are skipped and reported, positioned by their
 * number only so the problems never quote page text. Any problem fails the
 * repair, even when the partly edited page validates (the caller checks).
 * `applied` records the edits already made in this generation and where
 * their results are in `source` (`AppliedEdits`), so a resent one is skipped
 * instead of reported; each edit placed here updates it.
 */
export function applyEdits(
  source: string,
  reply: string,
  applied: AppliedEdits = new Map(),
) {
  // Larger than any page: taken as a whole document, which the validator's
  // size limit then rejects.
  if (Buffer.byteLength(reply) > MAX_REPLY_BYTES) return undefined;
  const blocks = editBlocks(reply);
  if (!blocks.length) return undefined;
  // Applying only some of them could leave a valid but incomplete page, so
  // an over-limit batch is rejected whole.
  if (blocks.length > MAX_EDITS)
    return {
      html: source,
      problems: [
        `Edit ${MAX_EDITS + 1}: ${blocks.length} edits is more than ${MAX_EDITS}, so none was applied; send at most ${MAX_EDITS}, combining nearby changes`,
      ],
      edits: blocks.length,
    };
  const problems: string[] = [];
  const budget: Budget = { comparisons: 0 };
  let html = source;
  blocks.forEach(({ search, replace }, index) => {
    const range = search.trim() ? locate(html, search, budget) : 'missing';
    // An edit this generation already applied (earlier in this reply, or in
    // an earlier attempt whose page is invalidHtml) is resent, not missing,
    // while the place it wrote still holds its replacement. Replacement text
    // found anywhere else proves nothing about this edit.
    const key = `${search}\0${replace}`;
    const written = applied.get(key);
    if (
      range === 'missing' &&
      written &&
      html.slice(written.start, written.end) === replace
    )
      return;
    if (range === 'missing')
      problems.push(
        `Edit ${index + 1}: its SEARCH text is not in invalidHtml; copy at most ${MAX_SEARCH_LINES} lines exactly`,
      );
    else if (range === 'ambiguous')
      problems.push(
        `Edit ${index + 1}: its SEARCH text matches more than one place; include more surrounding lines`,
      );
    else {
      html = html.slice(0, range.start) + replace + html.slice(range.end);
      moveApplied(applied, range, replace.length);
      applied.set(key, {
        start: range.start,
        end: range.start + replace.length,
      });
    }
  });
  return { html, problems, edits: blocks.length };
}
