import { parse as parseJavaScript } from 'acorn';
import { tokenize as tokenizeCss, TokenType, type CSSToken } from '@csstools/css-tokenizer';
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes as Tree, type Token } from 'parse5';
import { fencedBlocks, unfencedText, wholeFence } from './format.js';
import { checkKitMeta, collectFacts, drawingFacts, kitPlan, newKitScan, type KitChecks, type KitPlan, type KitScan } from './kit/check.js';
import { scenesId, type KitNames } from './kit/core/names.js';
import type { KitPackConfig } from './kit/core/packs.js';

/**
 * A problem in generated HTML, phrased for the model to fix. `rule` is a
 * fixed vocabulary (never page text), so it is safe to log; `message` may
 * quote the page.
 */
export interface Diagnostic {
  rule: string;
  message: string;
  line?: number;
  column?: number;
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
  /** Your own checks. */
  extraChecks?: (html: string) => Diagnostic[];
  /** Most diagnostics reported. Default 25. */
  maxDiagnostics?: number;
  /** Pages may use the scene kit (`<names.global>.*` and one
   * `#<prefix>-scenes` script), and its 3D extension when `three`. Set by
   * `artifactRuntime({ kit })`. */
  kit?: { names: KitNames; three: boolean; packs?: KitPackConfig; checks?: KitChecks };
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
  'webkitRTCPeerConnection',
];
const URL_ATTRIBUTES = new Set(['src', 'href', 'action', 'formaction', 'poster', 'data', 'xlink:href', 'srcset', 'ping', 'background']);
const SAFE_ATTRIBUTE_NAMES = new Set(['srcdoc', 'nonce', 'is']);
const SAFE_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i;
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

/** The diagnostic as the model reads it: `line:column message`. */
export const formatDiagnostic = (d: Diagnostic) => (d.line !== undefined ? `${d.line}:${d.column ?? 1} ${d.message}` : d.message);

/** A log-safe form: the position and the rule, never page text. */
export const loggableDiagnostic = (d: Diagnostic) => (d.line !== undefined ? `${d.line}:${d.column ?? 1} ${d.rule}` : d.rule);

export class ArtifactValidationError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(`The page has ${diagnostics.length} problem(s): ${diagnostics.map(formatDiagnostic).join('; ')}`);
  }
}

export function elements(node: Tree.Node): Tree.Element[] {
  const result: Tree.Element[] = [];
  const pending = [node];
  while (pending.length) {
    const current = pending.pop()!;
    if ('tagName' in current) result.push(current);
    if ('childNodes' in current) pending.push(...current.childNodes);
  }
  return result;
}

export function textOf(node: Tree.ParentNode): string {
  return node.childNodes.map((child) => (child.nodeName === '#text' ? (child as Tree.TextNode).value : '')).join('');
}

function deepText(node: Tree.ParentNode): string {
  return node.childNodes
    .map((child) => (child.nodeName === '#text' ? (child as Tree.TextNode).value : 'childNodes' in child ? deepText(child) : ''))
    .join('');
}

type AstNode = Record<string, any>;
type ScriptScope = { parent?: ScriptScope; names: Set<string>; functionScope: boolean };

/**
 * The blocked globals a script uses, found with a scope-aware walk of its
 * parsed tree: a local `const top = 4` or a property named `open` is fine,
 * `window.fetch` and a bare `fetch` are not. Throws on a syntax error.
 */
function blockedCapabilities(source: string, blocked: ReadonlySet<string>, kit?: KitScan): string[] {
  const ast = parseJavaScript(source, { ecmaVersion: 'latest', sourceType: 'script' }) as unknown as AstNode;
  const scopes = new WeakMap<object, ScriptScope>();
  const bindings = new WeakSet<object>();
  const found = new Set<string>();
  const bind = (pattern: AstNode | undefined, scope: ScriptScope): void => {
    if (!pattern) return;
    if (pattern.type === 'Identifier') {
      scope.names.add(pattern.name);
      bindings.add(pattern);
    } else if (pattern.type === 'RestElement') bind(pattern.argument, scope);
    else if (pattern.type === 'AssignmentPattern') bind(pattern.left, scope);
    else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((p: AstNode) => bind(p, scope));
    else if (pattern.type === 'ObjectPattern')
      pattern.properties.forEach((p: AstNode) => bind(p.type === 'RestElement' ? p.argument : p.value, scope));
  };
  const children = (node: AstNode) =>
    Object.entries(node).flatMap(([key, value]) =>
      (Array.isArray(value) ? value : [value])
        .filter((child) => child && typeof child === 'object' && typeof child.type === 'string')
        .map((child) => ({ child: child as AstNode, key })),
    );
  const FUNCTIONS = ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'];
  const SCOPES = ['Program', 'BlockStatement', 'CatchClause', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'SwitchStatement', 'ClassExpression', 'ClassDeclaration'];
  const index = (node: AstNode, parentScope?: ScriptScope): void => {
    const isFunction = FUNCTIONS.includes(node.type);
    const scope =
      isFunction || SCOPES.includes(node.type)
        ? { parent: parentScope, names: new Set<string>(), functionScope: isFunction || node.type === 'Program' }
        : parentScope!;
    scopes.set(node, scope);
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') bind(node.id, parentScope ?? scope);
    if (isFunction) {
      bind(node.id, scope);
      node.params.forEach((p: AstNode) => bind(p, scope));
    }
    if (node.type === 'ClassExpression') bind(node.id, scope);
    if (node.type === 'CatchClause') bind(node.param, scope);
    if (node.type === 'VariableDeclaration') {
      let target = scope;
      if (node.kind === 'var') while (!target.functionScope && target.parent) target = target.parent;
      node.declarations.forEach((d: AstNode) => bind(d.id, target));
    }
    children(node).forEach(({ child }) => index(child, scope));
  };
  index(ast);
  const isBound = (name: string, scope?: ScriptScope): boolean => Boolean(scope && (scope.names.has(name) || isBound(name, scope.parent)));
  const registrations: AstNode[] = [];
  const visit = (node: AstNode, parent?: AstNode, key?: string): void => {
    const scope = scopes.get(node);
    // Property names are not references; shorthand values are visited separately.
    const propertyName =
      parent &&
      !parent.computed &&
      ((parent.type === 'MemberExpression' && key === 'property') ||
        (['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parent.type) && key === 'key'));
    const member = node.property?.name ?? node.property?.value;
    if (node.type === 'ImportExpression') found.add('ImportExpression');
    else if (
      node.type === 'MemberExpression' &&
      ['window', 'globalThis', 'self'].includes(node.object.name) &&
      !isBound(node.object.name, scope) &&
      blocked.has(member)
    )
      found.add(member);
    else if (node.type === 'Identifier' && !propertyName && !bindings.has(node) && blocked.has(node.name) && !isBound(node.name, scope))
      found.add(node.name);
    if (kit)
      collectFacts(kit.facts, kit.names, node, {
        isBound: (name) => isBound(name, scope),
        reference: !propertyName && !bindings.has(node),
        registrations,
      });
    children(node).forEach(({ child, key }) => visit(child, node, key));
  };
  visit(ast);
  if (kit) for (const [name, drawing] of drawingFacts(ast, registrations)) kit.facts.drawings.set(name, drawing);
  return [...found];
}

/** CSS tokens as the browser reads them, without whitespace and comments.
 * Values are unescaped: `--\6e l-text` is the ident `--nl-text`. */
const cssTokens = (css: string) => tokenizeCss({ css }).filter(([type]) => type !== TokenType.Whitespace && type !== TokenType.Comment);

const tokenValue = (token: CSSToken | undefined) =>
  token && (token[0] === TokenType.Ident || token[0] === TokenType.AtKeyword) ? (token[4] as { value: string }).value : undefined;

/** The token that closes a nested block opened by this token type. A `{`
 * only nests inside another block: at the top level it opens a rule's body. */
const blockCloser = (type: TokenType, nested: boolean) =>
  type === TokenType.OpenParen || type === TokenType.Function
    ? TokenType.CloseParen
    : type === TokenType.OpenSquare
      ? TokenType.CloseSquare
      : type === TokenType.OpenCurly && nested
        ? TokenType.CloseCurly
        : undefined;

const MEDIA_QUERY_AT_RULES = new Set(['media', 'import', 'custom-media']);

/** The runtime owns the theme: redefined tokens, an OS-theme media query or
 * outside resources would override it or reach the network. */
function checkCss(css: string, prefix: string, add: (rule: string, message: string) => void) {
  const tokens = cssTokens(css);
  // A custom property is defined at the start of a declaration, before a `:`.
  const definesToken = tokens.some(
    (token, index) =>
      tokenValue(token)?.startsWith(`--${prefix}-`) &&
      token[0] === TokenType.Ident &&
      tokens[index + 1]?.[0] === TokenType.Colon &&
      (index === 0 || [TokenType.OpenCurly, TokenType.Semicolon, TokenType.CloseCurly].includes(tokens[index - 1][0])),
  );
  if (definesToken) add('theme-token', `Do not define --${prefix}-* variables; use them with var(--${prefix}-...) instead`);
  // Media features only exist in media query preludes. A prelude ends only at
  // a `{`, `;` or `}` outside any parentheses, brackets or function.
  // Outside files in CSS (@import, url()) are left to the page's content
  // security policy, which allows inline data: images only.
  const closers: TokenType[] = [];
  let inMediaQuery = false;
  const usesColorScheme = tokens.some((token) => {
    const type = token[0];
    const closer = blockCloser(type, closers.length > 0);
    if (closer) closers.push(closer);
    else if (type === closers.at(-1)) closers.pop();
    else if (closers.length === 0) {
      if (type === TokenType.AtKeyword) inMediaQuery = MEDIA_QUERY_AT_RULES.has((token[4] as { value: string }).value.toLowerCase());
      else if (type === TokenType.OpenCurly || type === TokenType.CloseCurly || type === TokenType.Semicolon) inMediaQuery = false;
    }
    return inMediaQuery && tokenValue(token)?.toLowerCase() === 'prefers-color-scheme';
  });
  if (usesColorScheme) add('theme-media', 'Do not use prefers-color-scheme; the viewer switches light and dark');
}

export const MAX_NESTING_DEPTH = 256;
const TOO_DEEP = `Markup nests more than ${MAX_NESTING_DEPTH} elements deep; flatten the page`;
class DepthLimitError extends Error {}

/**
 * A tree adapter that stops the parse as soon as an element would sit deeper
 * than `MAX_NESTING_DEPTH`, measured on the tree parse5 builds, so it follows
 * the browser exactly. The parse never grows past the limit, which keeps it
 * linear: parse5's cost per element grows with the open-element stack.
 */
function depthLimitedAdapter(): typeof defaultTreeAdapter {
  const depths = new WeakMap<object, number>();
  const place = (parent: object, child: object) => {
    const depth = (depths.get(parent) ?? 0) + 1;
    if (depth > MAX_NESTING_DEPTH) throw new DepthLimitError();
    depths.set(child, depth);
  };
  return {
    ...defaultTreeAdapter,
    appendChild(parent, child) {
      place(parent, child);
      defaultTreeAdapter.appendChild(parent, child);
    },
    insertBefore(parent, child, reference) {
      place(parent, child);
      defaultTreeAdapter.insertBefore(parent, child, reference);
    },
    setTemplateContent(template, content) {
      place(template, content);
      defaultTreeAdapter.setTemplateContent(template, content);
    },
  };
}

const parseBounded = (html: string, options: { sourceCodeLocationInfo?: boolean } = {}) =>
  parse(html, { ...options, treeAdapter: depthLimitedAdapter() });

/**
 * Serialize and reparse until the markup stops changing. Mis-nested markup is
 * fixed the way a browser fixes it, and the returned tree is exactly what a
 * browser builds from the stored HTML, so checks on it can't be bypassed by
 * markup that mutates on reparse.
 */
function normalizedDocument(source: string) {
  let html = source;
  for (let pass = 0; pass < 4; pass++) {
    const doc = parseBounded(html);
    const next = serialize(doc);
    if (next === html) return doc;
    html = next;
  }
  return undefined;
}

const DOCTYPE = /<!doctype\s+html/i;
const isDocument = (body: string) =>
  body.trimStart().slice(0, 15).toLowerCase() === '<!doctype html>' && body.trimEnd().slice(-7).toLowerCase() === '</html>';

/**
 * The HTML document inside the model's Markdown fence, or undefined to
 * validate the reply as is. Exactly one unlabelled or `html` fence holding a
 * complete document is taken from the prose around it; two are ambiguous.
 * Failing that, a reply that is exactly one fence, or one whose body is a
 * complete document, is unwrapped.
 */
export function fencedDocument(source: string): string | undefined {
  // A reply that is itself a page is validated as is: a fence inside it is
  // page content, such as an example in a <pre>, never the page.
  if (DOCTYPE.test(unfencedText(source.trim()))) return undefined;
  const blocks = fencedBlocks(source);
  const documents = blocks.filter((block) => (block.label === '' || block.label === 'html') && isDocument(block.body));
  if (documents.length === 1) return documents[0].body;
  if (documents.length > 1) return undefined;
  const whole = wholeFence(source, /^html$/i);
  if (whole === undefined) return undefined;
  const onlyFence = blocks.length === 1 && blocks[0].body === whole;
  return onlyFence || isDocument(whole) ? whole : undefined;
}

/** Text with no markup and no fence lines: a fence is never half-unwrapped. */
const isProse = (text: string) => !text.includes('<') && !/^[ \t]*(```|~~~)/m.test(text);

/**
 * The page without the prose a model writes after an unfenced document. A
 * browser moves anything after </html> into <body>, where it would show as
 * raw Markdown, so plain text there is dropped. Markup there is reported.
 */
function withoutTrailingProse(source: string, add: (d: Diagnostic) => void) {
  const adapter = depthLimitedAdapter();
  let end: Token.Location | undefined;
  parse(source, {
    sourceCodeLocationInfo: true,
    treeAdapter: {
      ...adapter,
      updateNodeSourceCodeLocation(node, location) {
        if (!end && node.nodeName === 'html' && location.endTag) end = location.endTag;
        adapter.updateNodeSourceCodeLocation(node, location);
      },
    },
  });
  const after = end ? source.slice(end.endOffset) : '';
  if (!end || !after.trim()) return source;
  if (isProse(after)) return source.slice(0, end.endOffset);
  add({ rule: 'after-html', message: 'Content after </html>: move it inside <body> or remove it', line: end.endLine, column: end.endCol });
  return source;
}

/** Fills in boilerplate the model left out instead of paying for a repair. */
function completeDocument(doc: Tree.Document) {
  const nodes = elements(doc);
  const html = nodes.find((node) => node.tagName === 'html')!;
  const head = nodes.find((node) => node.tagName === 'head')!;
  if (!doc.childNodes.some((node) => node.nodeName === '#documentType')) {
    // setDocumentType appends; a doctype must come first.
    defaultTreeAdapter.setDocumentType(doc, 'html', '', '');
    doc.childNodes.unshift(doc.childNodes.pop()!);
  }
  if (!html.attrs.some((attr) => attr.name === 'lang')) html.attrs.push({ name: 'lang', value: 'en' });
  const titles = nodes.filter((node) => node.tagName === 'title');
  if (!titles.some((node) => textOf(node).trim())) {
    const heading = nodes
      .filter((node) => node.tagName === 'h1')
      .map((node) => deepText(node).replace(/\s+/g, ' ').trim())
      .findLast(Boolean); // elements() lists the document in reverse
    titles.forEach((node) => defaultTreeAdapter.detachNode(node));
    const title = defaultTreeAdapter.createElement('title', HTML_NAMESPACE as never, []);
    defaultTreeAdapter.insertText(title, heading?.slice(0, 120) || 'Interactive artifact');
    defaultTreeAdapter.appendChild(head, title);
  }
  const viewport = nodes.find(
    (node) => node.tagName === 'meta' && node.attrs.some((attr) => attr.name === 'name' && attr.value.toLowerCase() === 'viewport'),
  );
  const content = viewport?.attrs.find((attr) => attr.name === 'content');
  if (content && !content.value.includes('width=device-width')) content.value = `width=device-width, ${content.value}`;
  else if (!content) {
    if (viewport) defaultTreeAdapter.detachNode(viewport);
    defaultTreeAdapter.appendChild(
      head,
      defaultTreeAdapter.createElement('meta', HTML_NAMESPACE as never, [
        { name: 'name', value: 'viewport' },
        { name: 'content', value: 'width=device-width, initial-scale=1' },
      ]),
    );
  }
}

/** Checks on the generated text itself, positioned in it for repairs. */
function checkSource(source: string, add: (d: Diagnostic) => void) {
  const nodes = elements(parseBounded(source, { sourceCodeLocationInfo: true }));
  // Duplicate ids silently break getElementById wiring.
  const ids = nodes
    .flatMap((node) => {
      const id = node.attrs.find((attr) => attr.name === 'id')?.value;
      return id === undefined ? [] : [{ id, at: node.sourceCodeLocation?.attrs?.id }];
    })
    .sort((a, b) => (a.at?.startOffset ?? 0) - (b.at?.startOffset ?? 0));
  const seen = new Set<string>();
  for (const { id, at } of ids) {
    if (seen.has(id)) add({ rule: 'duplicate-id', message: `Duplicate ID "${id}" [no-dup-id]`, line: at?.startLine, column: at?.startCol });
    else seen.add(id);
  }
  // Without its own <html> tag the output is prose or a fragment, not a page.
  const html = nodes.find((node) => node.tagName === 'html');
  if (!html?.sourceCodeLocation?.startTag)
    add({ rule: 'missing-document', message: 'Provide one complete HTML document: <!DOCTYPE html>, then an <html> element' });
}

/** A new explainer has one render surface: the stage, and nothing the kit would draw over or beside. */
function checkKitBody(doc: Tree.Document, names: KitNames, add: (rule: string, message: string) => void) {
  const body = elements(doc).find((node) => node.tagName === 'body');
  if (!body) return;
  const content = body.childNodes.filter((node): node is Tree.Element => 'tagName' in node && !['script', 'style'].includes(node.tagName));
  const [stage] = content;
  if (
    textOf(body).trim() ||
    content.length !== 1 ||
    !stage.attrs.some(({ name, value }) => name === 'id' && value === 'stage') ||
    stage.childNodes.some((node) => 'tagName' in node)
  )
    add('kit-shell', `Use only <main id="stage">Short description</main> and the kit's scripts in <body>; put all lesson content in #${scenesId(names)}`);
}

function checkDocument(
  doc: Tree.Document,
  policy: Required<Pick<ArtifactPolicy, 'prefix'>> & ArtifactPolicy,
  add: (d: Diagnostic) => void,
): KitPlan | undefined {
  const { prefix } = policy;
  const kit = policy.kit ? newKitScan(policy.kit.names, policy.kit.three, policy.kit.packs, policy.kit.checks) : undefined;
  const blockedElements = new Set([...BLOCKED_ELEMENTS, ...(policy.blockElements ?? [])]);
  const blockedGlobals = new Set(policy.blockGlobals ?? BLOCKED_GLOBALS);
  const simple = (rule: string, message: string) => add({ rule, message });
  const nodes = elements(doc);
  const body = nodes.find((node) => node.tagName === 'body');
  if (
    !body ||
    !body.childNodes.some((node) =>
      node.nodeName === '#text' ? Boolean((node as Tree.TextNode).value.trim()) : 'tagName' in node && !['script', 'style'].includes(node.tagName),
    )
  )
    simple('empty-body', 'Body must contain visible content');
  for (const node of nodes) {
    if (blockedElements.has(node.tagName))
      simple(`unsupported-element:${BLOCKED_ELEMENTS.includes(node.tagName) ? node.tagName : 'other'}`, `Unsupported element: ${node.tagName}`);
    if (node.tagName === 'meta' && node.attrs.some((attr) => attr.name === 'http-equiv')) simple('http-equiv', 'Generated http-equiv metadata is forbidden');
    if (kit && node.tagName === 'meta' && node.attrs.some((attr) => attr.name === 'name' && attr.value === `${kit.names.prefix}-kit`))
      checkKitMeta(kit, node.attrs.find((attr) => attr.name === 'content')?.value, add);
    for (const attr of node.attrs) {
      const name = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
      if (name.startsWith('on') || SAFE_ATTRIBUTE_NAMES.has(name) || name.startsWith(`data-${prefix}-`)) {
        const kind = SAFE_ATTRIBUTE_NAMES.has(name) ? name : name.startsWith('on') ? 'on*' : `data-${prefix}-*`;
        simple(`unsupported-attribute:${kind}`, `Unsupported attribute: ${name}`);
      }
      if (name === 'style') checkCss(attr.value, prefix, simple);
      if (
        URL_ATTRIBUTES.has(name) &&
        !attr.value.startsWith('#') &&
        !(node.tagName === 'img' && name === 'src' && SAFE_IMAGE.test(attr.value))
      )
        simple('external-url', `External or unsupported URL in ${node.tagName}.${name}`);
    }
    if (node.tagName === 'style') checkCss(textOf(node), prefix, simple);
    if (node.tagName === 'script') {
      // The one data exception: a scene script, checked by the kit's compiler.
      if (
        kit &&
        node.namespaceURI === HTML_NAMESPACE &&
        node.attrs.some((attr) => attr.name === 'type' && attr.value === 'application/json') &&
        node.attrs.some((attr) => attr.name === 'id' && attr.value === scenesId(kit.names))
      ) {
        kit.scenes.push(textOf(node));
        continue;
      }
      if (
        node.namespaceURI !== HTML_NAMESPACE ||
        node.attrs.some((attr) => attr.name === 'type' && !['text/javascript', 'application/javascript'].includes(attr.value))
      )
        simple('script-type', 'Only classic inline JavaScript scripts are supported');
      try {
        for (const capability of blockedCapabilities(textOf(node), blockedGlobals, kit))
          simple(
            `unsupported-js:${BLOCKED_GLOBALS.includes(capability) || capability === 'ImportExpression' ? capability : 'other'}`,
            `Unsupported JavaScript capability: ${capability}`,
          );
      } catch (error) {
        // Acorn's syntax errors are generic text ending in "(line:column)".
        simple('script-syntax', (error as Error).message);
      }
    }
  }
  // Scene blocks were collected in reverse document order (elements()).
  kit?.scenes.reverse();
  if (kit?.checks.checkShell && kit.scenes.length) checkKitBody(doc, kit.names, simple);
  return kit ? kitPlan(kit, add) : undefined;
}

/**
 * Checks generated HTML and returns the tree a browser builds from it, with
 * missing boilerplate (doctype, lang, title, viewport) filled in:
 * - a fenced document is taken from the prose around it, and plain prose
 *   after `</html>` is dropped;
 * - markup slips are normalized the way a browser fixes them, never
 *   rejected; duplicate ids stay errors;
 * - nothing loads from outside, no frames, forms, `on*` handlers or `meta
 *   http-equiv`, scripts don't use network, navigation, storage, `eval` or
 *   `Function` (a scope-aware walk of the parsed script), and CSS doesn't
 *   redefine the theme or use `prefers-color-scheme`;
 * - with `policy.kit`, a page may use the scene kit: its scene script is
 *   compiled, its drawings checked, and `kit` says what to inject.
 */
export function parseArtifact(
  source: string,
  policy: ArtifactPolicy = {},
): { document?: Tree.Document; diagnostics: Diagnostic[]; kit?: KitPlan } {
  const prefix = policy.prefix ?? 'nl';
  const max = policy.maxDiagnostics ?? 25;
  const maxBytes = policy.maxSourceBytes ?? 256 * 1024;
  const diagnostics: Diagnostic[] = [];
  const add = (d: Diagnostic) => {
    if (diagnostics.length < max) diagnostics.push(d);
  };
  if (new TextEncoder().encode(source).length > maxBytes) {
    add({ rule: 'source-too-large', message: `Generated HTML exceeds ${Math.round(maxBytes / 1024)} KiB` });
    return { diagnostics };
  }
  source = fencedDocument(source) ?? source;
  try {
    const page = withoutTrailingProse(source, add);
    if (diagnostics.length) return { diagnostics };
    checkSource(page, add);
    const document = normalizedDocument(page);
    if (!document) {
      add({ rule: 'unstable-markup', message: 'Markup could not be normalized; simplify how svg, math, table and style elements are nested' });
      return { diagnostics };
    }
    completeDocument(document);
    const kit = checkDocument(document, { ...policy, prefix }, add);
    if (policy.extraChecks) for (const d of policy.extraChecks(page)) add(d);
    return diagnostics.length ? { diagnostics } : { document, diagnostics, ...(kit && { kit }) };
  } catch (error) {
    // The depth limit stops the parse itself; a stack overflow anywhere else
    // is reported the same way, never a crash.
    if (error instanceof DepthLimitError || error instanceof RangeError) return { diagnostics: [{ rule: 'too-deep', message: TOO_DEEP }] };
    throw error;
  }
}

/** The problems in generated HTML; empty when it passes (`parseArtifact`). */
export const validateArtifact = (html: string, policy: ArtifactPolicy = {}): Diagnostic[] => parseArtifact(html, policy).diagnostics;
