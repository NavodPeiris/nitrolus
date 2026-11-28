/**
 * Syntax colouring for code panels, so kit code reads like a chat's code
 * walkthrough card. Languages come from `core/languages.ts` (the core's and
 * the enabled packs'). Linear regex scan of one line at a time; no
 * backtracking-heavy patterns.
 */
import { CORE_LANGUAGES, DATA_LANGUAGES, type LanguageDef } from '../core/languages.js';

export type TokenKind = 'keyword' | 'function' | 'string' | 'number' | 'comment' | 'plain';

type Compiled = { keywords: Set<string>; comment: string };
const compiled = new Map<string, Compiled>();
let languages: Record<string, LanguageDef> = { ...CORE_LANGUAGES, ...DATA_LANGUAGES };

/** The languages this page colours (set by `install` from its packs). */
export function setLanguages(defs: Record<string, LanguageDef>) {
  languages = defs;
  compiled.clear();
}

function languageOf(name: string): Compiled | undefined {
  if (name === 'text') return undefined;
  const def = languages[name];
  if (!def) return undefined;
  let entry = compiled.get(name);
  // (?!) never matches: a language without comments.
  if (!entry) compiled.set(name, (entry = { keywords: new Set(def.keywords.map((k) => k.toLowerCase())), comment: def.comment ?? '(?!)' }));
  return entry;
}

export function tokenize(line: string, language: string): { text: string; kind: TokenKind }[] {
  const lang = languageOf(language);
  if (!lang) return [{ text: line, kind: 'plain' }];
  const pattern = new RegExp(
    `(${lang.comment})|('(?:[^'\\\\]|\\\\.)*'?|"(?:[^"\\\\]|\\\\.)*"?)|(\\b\\d+(?:\\.\\d+)?\\b)|([A-Za-z_][\\w.]*)|([\\s\\S])`,
    'g',
  );
  const tokens: { text: string; kind: TokenKind }[] = [];
  for (const match of line.matchAll(pattern)) {
    const [text, comment, string, number, word] = match;
    const kind: TokenKind = comment
      ? 'comment'
      : string
        ? 'string'
        : number
          ? 'number'
          : word
            ? lang.keywords.has(word.toLowerCase())
              ? 'keyword'
              : line.slice((match.index ?? 0) + text.length).trimStart()[0] === '('
                ? 'function'
                : 'plain'
            : 'plain';
    const last = tokens.at(-1);
    // Runs of plain text (spaces, punctuation) as one token.
    if (last && last.kind === 'plain' && kind === 'plain') last.text += text;
    else tokens.push({ text, kind });
  }
  return tokens;
}
