/**
 * Repairs come back as SEARCH/REPLACE edit blocks instead of a whole new
 * page, so fixing one bad attribute costs a few hundred output tokens
 * rather than the full page again, and the fix can't disturb the rest.
 */
export const EDIT_BLOCK_FORMAT = `<<<<<<< SEARCH
lines copied exactly from invalidHtml, enough of them to match one place
=======
the replacement lines
>>>>>>> REPLACE`;

const EDIT_BLOCK = /^<{7} SEARCH[ \t]*\r?\n([\s\S]*?)\r?\n={7}[ \t]*\r?\n([\s\S]*?)\r?\n?^>{7} REPLACE[ \t]*$/gm;

type Range = { start: number; end: number };

/**
 * Where `search` occurs in `source`: exactly, or else line by line ignoring
 * indentation and trailing spaces, which models often get wrong.
 */
function locate(source: string, search: string): Range | 'missing' | 'ambiguous' {
  const first = source.indexOf(search);
  if (first !== -1)
    return source.indexOf(search, first + 1) === -1 ? { start: first, end: first + search.length } : 'ambiguous';
  const wanted = search.split(/\r?\n/).map((line) => line.trim());
  while (wanted.length && !wanted.at(-1)) wanted.pop();
  while (wanted.length && !wanted[0]) wanted.shift();
  if (!wanted.length) return 'missing';
  const lines = source.split('\n');
  const offsets: number[] = [];
  lines.reduce((offset, line) => {
    offsets.push(offset);
    return offset + line.length + 1;
  }, 0);
  const matches: number[] = [];
  for (let i = 0; i + wanted.length <= lines.length; i++) if (wanted.every((line, j) => lines[i + j].trim() === line)) matches.push(i);
  if (matches.length !== 1) return matches.length ? 'ambiguous' : 'missing';
  const last = matches[0] + wanted.length - 1;
  return { start: offsets[matches[0]], end: offsets[last] + lines[last].replace(/\r$/, '').length };
}

/**
 * Applies a reply's edit blocks to `source` in order. Undefined when the
 * reply has no edit blocks (the model sent a whole page instead). Edits
 * that can't be placed are skipped and reported by number only, so the
 * problems never quote page text.
 */
export function applyEdits(source: string, reply: string): { html: string; problems: string[]; edits: number } | undefined {
  const blocks = [...reply.matchAll(EDIT_BLOCK)];
  if (!blocks.length) return undefined;
  const problems: string[] = [];
  let html = source;
  blocks.forEach(([, search, replace], index) => {
    const range = search.trim() ? locate(html, search) : 'missing';
    if (range === 'missing') problems.push(`Edit ${index + 1}: its SEARCH text is not in invalidHtml; copy the lines exactly`);
    else if (range === 'ambiguous') problems.push(`Edit ${index + 1}: its SEARCH text matches more than one place; include more surrounding lines`);
    else html = html.slice(0, range.start) + replace + html.slice(range.end);
  });
  return { html, problems, edits: blocks.length };
}
