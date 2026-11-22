/** A problem in generated HTML, phrased for the model to fix. */
export interface Diagnostic {
  rule: string;
  message: string;
  line?: number;
}

export interface ArtifactPolicy {
  /** Largest source, in bytes. Default 256 KiB. */
  maxSourceBytes?: number;
  /** The prefix reserved for the runtime (`--<prefix>-*` variables,
   * `data-<prefix>-*` attributes). Default `nl`. */
  prefix?: string;
  /** Extra elements to refuse. */
  blockElements?: readonly string[];
  /** Globals scripts may not use (network, navigation, storage...). */
  blockGlobals?: readonly string[];
  /** Your own checks, e.g. a full JS parser. */
  extraChecks?: (html: string) => Diagnostic[];
  /** Most diagnostics reported. Default 25. */
  maxDiagnostics?: number;
}

export const BLOCKED_ELEMENTS = ['iframe', 'frame', 'frameset', 'object', 'embed', 'form', 'base', 'link', 'template', 'portal'];
export const BLOCKED_GLOBALS = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'Worker',
  'SharedWorker',
  'importScripts',
  'eval',
  'Function',
  'location',
  'open',
  'parent',
  'top',
  'opener',
  'navigator',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'RTCPeerConnection',
];
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const URL_ATTRIBUTES = new Set(['src', 'href', 'action', 'formaction', 'poster', 'data', 'xlink:href', 'srcset', 'ping', 'background']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
const SAFE_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const SCRIPT_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'application/json']);

export type Token =
  | { type: 'doctype'; offset: number }
  | { type: 'start'; name: string; attrs: { name: string; value: string }[]; selfClosing: boolean; offset: number }
  | { type: 'end'; name: string; offset: number }
  | { type: 'text'; value: string; offset: number; parent?: string };

/** A forgiving HTML tokenizer: enough to check structure and attributes. */
export function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const pushText = (from: number, to: number, parent?: string) => {
    if (to > from) tokens.push({ type: 'text', value: html.slice(from, to), offset: from, parent });
  };
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      pushText(i, html.length);
      break;
    }
    pushText(i, lt);
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (/^<!doctype/i.test(html.slice(lt, lt + 9))) {
      tokens.push({ type: 'doctype', offset: lt });
      i = html.indexOf('>', lt) + 1 || html.length;
      continue;
    }
    const end = /^<\/([a-zA-Z][\w:-]*)\s*>/.exec(html.slice(lt, lt + 100));
    if (end) {
      tokens.push({ type: 'end', name: end[1].toLowerCase(), offset: lt });
      i = lt + end[0].length;
      continue;
    }
    const open = /^<([a-zA-Z][\w:-]*)/.exec(html.slice(lt, lt + 100));
    if (!open) {
      pushText(lt, lt + 1);
      i = lt + 1;
      continue;
    }
    const name = open[1].toLowerCase();
    let j = lt + open[0].length;
    const attrs: { name: string; value: string }[] = [];
    let selfClosing = false;
    while (j < html.length) {
      while (/\s/.test(html[j] ?? '')) j++;
      if (html[j] === '>') {
        j++;
        break;
      }
      if (html.startsWith('/>', j)) {
        selfClosing = true;
        j += 2;
        break;
      }
      const attr = /^([^\s"'>/=]+)/.exec(html.slice(j, j + 200));
      if (!attr) {
        j++;
        continue;
      }
      j += attr[0].length;
      let value = '';
      while (/\s/.test(html[j] ?? '')) j++;
      if (html[j] === '=') {
        j++;
        while (/\s/.test(html[j] ?? '')) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, j + 1);
          value = html.slice(j + 1, close === -1 ? html.length : close);
          j = close === -1 ? html.length : close + 1;
        } else {
          const bare = /^[^\s>]+/.exec(html.slice(j)) ?? [''];
          value = bare[0];
          j += value.length;
        }
      }
      attrs.push({ name: attr[1].toLowerCase(), value });
    }
    tokens.push({ type: 'start', name, attrs, selfClosing, offset: lt });
    i = j;
    if (RAW_TEXT.has(name) && !selfClosing) {
      const close = html.toLowerCase().indexOf(`</${name}`, i);
      const stop = close === -1 ? html.length : close;
      pushText(i, stop, name);
      i = stop;
    }
  }
  return tokens;
}

/** Script text without strings and comments, for scanning identifiers. */
function codeOnly(script: string): string {
  return script
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/`(?:\\[\s\S]|\$\{[^}]*\}|[^`\\])*`/g, '``')
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''");
}

function checkScript(code: string, blocked: readonly string[]): string[] {
  const found = new Set<string>();
  const clean = codeOnly(code);
  if (/\bimport\s*\(/.test(clean) || /^\s*import\s/m.test(clean)) found.add('import');
  // A local declaration of the same name is fine (e.g. `const top = 4`).
  const declared = new Set([...clean.matchAll(/\b(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  for (const name of blocked) {
    const bare = new RegExp(`(^|[^.\\w$])${name}\\b(?!\\s*:)`, 'm');
    const viaGlobal = new RegExp(`\\b(?:window|globalThis|self|document\\.defaultView)\\s*\\.\\s*${name}\\b`);
    if (viaGlobal.test(clean) || (bare.test(clean) && !declared.has(name))) found.add(name);
  }
  return [...found];
}

function checkCss(css: string, prefix: string): string[] {
  const problems: string[] = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (/@import/i.test(clean)) problems.push('@import loads outside files; put all CSS inline');
  for (const match of clean.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi))
    if (!match[2].startsWith('#') && !SAFE_IMAGE.test(match[2])) problems.push(`url(${match[2].slice(0, 40)}) loads an outside file; use inline data:image or none`);
  if (/expression\s*\(|behavior\s*:|-moz-binding/i.test(clean)) problems.push('CSS expressions and bindings are not allowed');
  if (new RegExp(`--${prefix}-[\\w-]+\\s*:`).test(clean)) problems.push(`--${prefix}-* variables belong to the theme; read them, don't redefine them`);
  if (/@media[^{]*prefers-color-scheme/i.test(clean)) problems.push(`Don't use prefers-color-scheme; the theme switches through the --${prefix}-* variables`);
  return problems;
}

const lineOf = (html: string, offset: number) => html.slice(0, offset).split('\n').length;

/**
 * Checks generated HTML before it's stored or shown: a complete standalone
 * document, no outside resources, no network, navigation or storage from
 * scripts, nothing that escapes the sandbox, and no tampering with the
 * theme runtime. Returns diagnostics the model can fix; empty when it passes.
 */
export function validateArtifact(html: string, policy: ArtifactPolicy = {}): Diagnostic[] {
  const prefix = policy.prefix ?? 'nl';
  const max = policy.maxDiagnostics ?? 25;
  const blockedElements = new Set([...BLOCKED_ELEMENTS, ...(policy.blockElements ?? [])]);
  const blockedGlobals = policy.blockGlobals ?? BLOCKED_GLOBALS;
  const out: Diagnostic[] = [];
  const add = (rule: string, message: string, offset?: number) => {
    if (out.length < max) out.push({ rule, message, ...(offset !== undefined && { line: lineOf(html, offset) }) });
  };

  const bytes = new TextEncoder().encode(html).length;
  if (bytes > (policy.maxSourceBytes ?? 256 * 1024))
    add('size', `The page is ${Math.round(bytes / 1024)} KiB; keep it under ${Math.round((policy.maxSourceBytes ?? 256 * 1024) / 1024)} KiB`);

  const tokens = tokenize(html);
  if (!tokens.some((t) => t.type === 'doctype')) add('doctype', 'Start with <!DOCTYPE html>');
  for (const required of ['html', 'head', 'body']) {
    if (!tokens.some((t) => t.type === 'start' && t.name === required)) add('structure', `Add an explicit <${required}> start tag`);
    if (!tokens.some((t) => t.type === 'end' && t.name === required)) add('structure', `Add an explicit </${required}> end tag`);
  }
  const title = tokens.find((t) => t.type === 'text' && t.parent === 'title') as { value: string } | undefined;
  if (!title?.value.trim()) add('title', 'Give the page a non-empty <title>');
  const viewport = tokens.find(
    (t) => t.type === 'start' && t.name === 'meta' && t.attrs.some((a) => a.name === 'name' && a.value.toLowerCase() === 'viewport'),
  ) as Extract<Token, { type: 'start' }> | undefined;
  if (!viewport?.attrs.some((a) => a.name === 'content' && /width\s*=\s*device-width/i.test(a.value)))
    add('viewport', 'Add <meta name="viewport" content="width=device-width, initial-scale=1">');

  const stack: { name: string; offset: number }[] = [];
  const ids = new Set<string>();
  let inBody = false;
  let visible = false;
  for (const token of tokens) {
    if (token.type === 'text') {
      if (inBody && !token.parent && token.value.trim()) visible = true;
      continue;
    }
    if (token.type === 'end') {
      if (VOID.has(token.name)) continue;
      const open = stack.findLastIndex((entry) => entry.name === token.name);
      if (open === -1) {
        add('structure', `</${token.name}> has no matching <${token.name}>`, token.offset);
        continue;
      }
      if (open !== stack.length - 1)
        add('structure', `<${stack.at(-1)!.name}> must be closed before </${token.name}>`, token.offset);
      stack.length = open;
      if (token.name === 'body') inBody = false;
      continue;
    }
    if (token.type !== 'start') continue;
    const { name, attrs, offset } = token;
    if (!VOID.has(name) && !token.selfClosing) stack.push({ name, offset });
    if (name === 'body') inBody = true;
    if (inBody && ['img', 'svg', 'canvas', 'table', 'input', 'button', 'video'].includes(name)) visible = true;
    if (blockedElements.has(name)) add('element', `<${name}> isn't allowed in a page`, offset);
    const seen = new Set<string>();
    for (const attr of attrs) {
      if (seen.has(attr.name)) add('attribute', `<${name}> has ${attr.name} twice`, offset);
      seen.add(attr.name);
      if (attr.name === 'id') {
        if (ids.has(attr.value)) add('attribute', `The id "${attr.value}" is used twice`, offset);
        ids.add(attr.value);
      }
      if (/^on/.test(attr.name)) add('attribute', `Inline event handlers (${attr.name}) aren't allowed; use addEventListener in a script`, offset);
      if (['srcdoc', 'nonce', 'is'].includes(attr.name)) add('attribute', `The ${attr.name} attribute isn't allowed`, offset);
      if (attr.name.startsWith(`data-${prefix}-`)) add('attribute', `data-${prefix}-* attributes belong to the runtime`, offset);
      if (URL_ATTRIBUTES.has(attr.name)) {
        const value = attr.value.trim();
        const okImage = name === 'img' && attr.name === 'src' && SAFE_IMAGE.test(value);
        if (!value.startsWith('#') && !okImage)
          add('url', `${name} ${attr.name}="${value.slice(0, 40)}" points outside the page; only #anchors and inline data:image are allowed`, offset);
      }
      if (attr.name === 'style') for (const problem of checkCss(attr.value, prefix)) add('css', problem, offset);
    }
    if (name === 'meta' && attrs.some((a) => a.name === 'http-equiv')) add('element', '<meta http-equiv> isn\'t allowed', offset);
    if (name === 'script') {
      const type = (attrs.find((a) => a.name === 'type')?.value ?? '').toLowerCase();
      if (!SCRIPT_TYPES.has(type)) add('script', `<script type="${type}"> isn't allowed; use a classic inline script`, offset);
      const body = tokens[tokens.indexOf(token) + 1];
      if (type !== 'application/json' && body?.type === 'text' && body.parent === 'script')
        for (const global of checkScript(body.value, blockedGlobals))
          add('script', global === 'import' ? 'Scripts may not import modules' : `Scripts may not use ${global}`, offset);
    }
    if (name === 'style') {
      const body = tokens[tokens.indexOf(token) + 1];
      if (body?.type === 'text' && body.parent === 'style') for (const problem of checkCss(body.value, prefix)) add('css', problem, offset);
    }
  }
  for (const open of stack.filter((entry) => !['html', 'head', 'body', 'p', 'li', 'td', 'th', 'tr', 'option'].includes(entry.name)))
    add('structure', `<${open.name}> is never closed`, open.offset);
  if (!visible) add('content', 'The <body> has no visible content');
  if (policy.extraChecks) for (const d of policy.extraChecks(html)) add(d.rule, d.message);
  return out;
}
