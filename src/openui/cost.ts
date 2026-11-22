import { split, tokenize } from '@openuidev/lang-core';

/**
 * An upper bound on the expression nodes one render of an OpenUI program
 * evaluates, from its parsed form, so a program too costly to render is
 * refused before it blocks the page. The renderer does no caching:
 * - a statement is evaluated again at every reference, so `x2 = x1 + x1`
 *   chains double the work per line (a 509-byte program took 10 s);
 * - @Each evaluates its template once per item, so templates nested in
 *   @Each over 500-item ranges multiply (a 274-byte program took 11 s);
 * - state initial values are expanded by the parser itself, so those are
 *   checked on the source before parsing (`sourceCost`);
 * - a Code block costs the interpreter almost nothing but renders a span per
 *   line and per coloured token, so each line counts CODE_LINE_COST (one
 *   60-line block repeated 200 times made 132,200 spans and took 5.2 s);
 * - a string costs one step however long it is, so every TEXT_CHARS_PER_COST
 *   characters count one more (500 Texts of 24,000 characters took 7 s in
 *   WebKit), and each **bold**, *italic* or `code` mark in one counts
 *   MARK_COST more, since it renders as its own element (a 1,271-byte
 *   program made 150,000 code elements);
 * - a Table draws every cell and a Chart a shape per label and series, so
 *   those count CELL_COST and POINT_COST each where both sizes are known
 *   here (400 columns over 500 empty rows made 200,000 cells and took
 *   5.8 s); the viewer counts the rest once evaluated;
 * - components nested more than MAX_NESTING deep are refused outright: React
 *   renders them recursively, and 512 nested Cards overflowed Chromium's
 *   stack.
 * Text from state or computed at runtime isn't known here; the patched
 * interpreter measures what evaluation actually produced before rendering
 * (`patches/@openuidev__lang-core@1.1.0.patch`).
 * The parser shares one node wherever a statement is referenced, so totals
 * are memoized per node and counting stays linear. Array lengths come from
 * literals, @Range and the row-limited data functions, else MAX_UNKNOWN_ITEMS.
 * The largest real programs seen cost about 30,000.
 *
 * Use the same check on the server (refuse before saving) and in the app
 * (programs saved before the check, or by an older server). Check
 * `sourceCost` first: parsing a program that fails it can itself take
 * seconds. Component and function names come from your catalog
 * (`RenderCostCatalog`).
 */
export const MAX_RENDER_COST = 500_000;
/** @Range's own cap; also assumed for arrays whose length isn't known. */
const MAX_UNKNOWN_ITEMS = 500;
/** What one rendered line of code counts for: at most 5,000 lines fit. */
const CODE_LINE_COST = 100;
/** Lines assumed for code whose text isn't known from the program. */
const UNKNOWN_CODE_LINES = 50;
/** Characters of a string literal that count as one: at most 1,000,000. */
const TEXT_CHARS_PER_COST = 2;
/** What one inline mark in a string literal counts for. */
const MARK_COST = 10;

/** **bold**, `code` and *italic* marks, each rendered as its own element. */
export const INLINE_MARK = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g;
/** How many elements a string's inline marks render as. */
export const inlineMarks = (text: string) =>
  text.match(INLINE_MARK)?.length ?? 0;

/**
 * What a catalog renders beyond the interpreter's own work:
 * - `code`: components that render a span per line, by the prop holding the
 *   code (its name and position);
 * - `drawn`: components that draw an item per pair of two sized props (a
 *   table's columns × rows, a chart's labels × series), with a cost per item;
 * - `results`: data functions with a row limit (`maxResultRows`): `join`
 *   (left × right + left + right), `max` (the longer input) or `first` (the
 *   first input's length);
 * - `sameLength`: more functions whose array result is no longer than their
 *   first argument.
 */
export interface RenderCostCatalog {
  code?: Record<string, [prop: string, position: number]>;
  drawn?: Record<string, { first: [prop: string, position: number]; second: [prop: string, position: number]; unit: number }>;
  results?: Record<string, 'join' | 'max' | 'first'>;
  maxResultRows?: number;
  sameLength?: readonly string[];
}
/** Most calls and components nested in one another. The patched viewer
 * allows 100 nested components; this also counts calls such as @Each. */
const MAX_NESTING = 100;

type Node = { k?: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node =>
  !!value && typeof value === 'object' && !Array.isArray(value);
/** Saturates just past the limit, so products of large bounds stay finite.
 * Anything not a finite number (Infinity - Infinity from a `1e309` literal)
 * counts as over the limit, never as a small estimate. */
const cap = (value: number) =>
  Number.isFinite(value)
    ? Math.min(value, MAX_RENDER_COST + 1)
    : MAX_RENDER_COST + 1;

/** Calls whose array result has at most as many items as their first
 * argument: subsets, reorderings and element-wise maps. Any other call (such
 * as @First or @Last, which return an item that may itself be an array) is
 * of unknown length. */
const SAME_LENGTH = ['Each', 'Filter', 'Sort', 'Round', 'Abs', 'Floor', 'Ceil'];

/** The arguments a call evaluates: positional, else the named ones (the
 * parser fills both with the same nodes, so only one set is counted). */
function argsOf(node: Node): Array<unknown> {
  if (Array.isArray(node.args)) return node.args;
  return isNode(node.mappedProps) ? Object.values(node.mappedProps) : [];
}

export function renderCost(
  program: {
    root: unknown;
    stateDeclarations?: Record<string, unknown>;
  },
  catalog: RenderCostCatalog = {},
) {
  const sameLength = new Set([...SAME_LENGTH, ...(catalog.sameLength ?? [])]);
  const maxResultRows = catalog.maxResultRows ?? 5_000;
  const costs = new Map<object, number>();
  const lengths = new Map<object, number>();
  const codeLines = new Map<object, number>();

  /** Most lines a code string expression can have. */
  const lines = (value: unknown): number => {
    if (typeof value === 'string') return value.split('\n').length;
    if (!isNode(value)) return UNKNOWN_CODE_LINES;
    const known = codeLines.get(value);
    if (known !== undefined) return known;
    codeLines.set(value, UNKNOWN_CODE_LINES);
    const result =
      value.k === 'Str'
        ? String(value.v).split('\n').length
        : value.k === 'BinOp' && value.op === '+'
          ? lines(value.left) + lines(value.right)
          : value.k === 'Ternary'
            ? Math.max(lines(value.then), lines(value.else))
            : UNKNOWN_CODE_LINES;
    codeLines.set(value, cap(result));
    return cap(result);
  };

  /** The code a Code component renders: a call inside a template, or an
   * element the parser has already resolved. */
  const codeOf = (node: Node) => {
    const name = node.k === 'Comp' ? node.name : node.type === 'element' ? node.typeName : undefined;
    const prop = catalog.code?.[String(name)];
    if (!prop) return undefined;
    return { code: propOf(node, prop[0], prop[1]) };
  };

  /** A component's prop: a call's argument at its position or by name, or
   * a resolved element's prop. */
  const propOf = (node: Node, name: string, position: number): unknown => {
    if (node.k === 'Comp')
      return Array.isArray(node.args)
        ? node.args[position]
        : isNode(node.mappedProps)
          ? node.mappedProps[name]
          : undefined;
    return isNode(node.props) ? node.props[name] : undefined;
  };

  const knownLengths = new Map<object, boolean>();
  /** Whether `length` knows an array's size rather than assuming
   * MAX_UNKNOWN_ITEMS, as it does for state, members and parameters. */
  const sized = (value: unknown): boolean => {
    if (!isNode(value)) return Array.isArray(value);
    const cached = knownLengths.get(value);
    if (cached !== undefined) return cached;
    knownLengths.set(value, false);
    const args = argsOf(value);
    const result =
      value.k === 'Arr'
        ? true
        : value.k === 'Ternary'
          ? sized(value.then) && sized(value.else)
          : value.k === 'Comp' && value.name === 'Range'
            ? args.every((arg) => isNode(arg) && arg.k === 'Num')
            : value.k === 'Comp' && sameLength.has(String(value.name))
              ? sized(args[0])
              : false;
    knownLengths.set(value, result);
    return result;
  };

  /** What a Table or Chart draws beyond its props, when its sizes are
   * known here. */
  const drawn = (node: Node) => {
    if (node.k !== 'Comp' && node.type !== 'element') return 0;
    const name = node.k === 'Comp' ? node.name : node.typeName;
    const draws = catalog.drawn?.[String(name)];
    if (!draws) return 0;
    const first = propOf(node, ...draws.first);
    const second = propOf(node, ...draws.second);
    const unit = draws.unit;
    if (!unit || !sized(first) || !sized(second)) return 0;
    return length(first) * Math.max(1, length(second)) * unit;
  };

  const depths = new Map<object, number>();
  /** Most calls and components nested below and including a value. */
  const nesting = (value: unknown): number => {
    if (!value || typeof value !== 'object') return 0;
    const known = depths.get(value);
    if (known !== undefined) return known;
    depths.set(value, 0);
    let most = 0;
    const children = Array.isArray(value)
      ? value
      : (value as Node).k === 'Comp'
        ? argsOf(value as Node)
        : Object.values(value);
    for (const child of children) most = Math.max(most, nesting(child));
    const node = value as Node;
    const result =
      most + (node.k === 'Comp' || node.type === 'element' ? 1 : 0);
    depths.set(value, result);
    return result;
  };

  /** Most items an expression's array value can have. */
  const length = (value: unknown): number => {
    if (!isNode(value)) return Array.isArray(value) ? value.length : 0;
    const known = lengths.get(value);
    if (known !== undefined) return known;
    lengths.set(value, MAX_UNKNOWN_ITEMS);
    const args = argsOf(value);
    let result = MAX_UNKNOWN_ITEMS;
    if (value.k === 'Arr' && Array.isArray(value.els))
      result = value.els.length;
    else if (value.k === 'Ternary')
      result = Math.max(length(value.then), length(value.else));
    else if (value.k === 'Comp')
      switch (value.name) {
        case 'Range': {
          const [start, end, step] = args.map((arg) =>
            isNode(arg) && arg.k === 'Num' ? Number(arg.v) : undefined,
          );
          result =
            start !== undefined && end !== undefined && (step ?? 1) > 0
              ? Math.max(
                  0,
                  Math.min(
                    Math.floor((end - start) / (step ?? 1)) + 1,
                    MAX_UNKNOWN_ITEMS,
                  ),
                )
              : MAX_UNKNOWN_ITEMS;
          break;
        }
        default: {
          const mode = catalog.results?.[String(value.name)];
          if (mode === 'join') {
            const left = length(args[0]);
            const right = length(args[1]);
            result = Math.min(left * right + left + right, maxResultRows);
          } else if (mode === 'max')
            result = Math.min(Math.max(length(args[0]), length(args[1])), maxResultRows);
          else if (mode === 'first') result = Math.min(length(args[0]), maxResultRows);
          else if (sameLength.has(String(value.name)) && args.length)
            result = length(args[0]);
        }
      }
    result = Number.isFinite(result) ? result : MAX_RENDER_COST + 1;
    lengths.set(value, result);
    return result;
  };

  const cost = (value: unknown): number => {
    if (!value || typeof value !== 'object') return 0;
    const known = costs.get(value);
    if (known !== undefined) return known;
    // A cycle never reaches the renderer; it counts as nothing here.
    costs.set(value, 0);
    let total = 0;
    if (Array.isArray(value)) {
      for (const item of value) total = cap(total + cost(item));
    } else {
      const node = value as Node;
      const children = node.k === 'Comp' ? argsOf(node) : Object.values(node);
      if (node.k === 'Comp' && node.name === 'Each') {
        // The template once per item, on top of the array itself.
        const [items, , template] = children;
        total = cap(1 + cost(items) + length(items) * (1 + cost(template)));
      } else {
        total = typeof node.k === 'string' ? 1 : 0;
        for (const child of children) total = cap(total + cost(child));
        if (node.k === 'Str' && typeof node.v === 'string')
          total = cap(
            total +
              Math.floor(node.v.length / TEXT_CHARS_PER_COST) +
              MARK_COST * inlineMarks(node.v),
          );
        const code = codeOf(node);
        if (code) total = cap(total + CODE_LINE_COST * lines(code.code));
        total = cap(total + drawn(node));
      }
    }
    costs.set(value, total);
    return total;
  };

  let total = cost(program.root);
  let deepest = nesting(program.root);
  for (const initial of Object.values(program.stateDeclarations ?? {})) {
    total = cap(total + cost(initial));
    deepest = Math.max(deepest, nesting(initial));
  }
  return deepest > MAX_NESTING ? MAX_RENDER_COST + 1 : total;
}

/** Token types of names a statement can reference (lang-core `tokenize`). */
const NAME_TOKENS = new Set([16, 17, 18]);

/**
 * The tokens each statement expands to when every reference to another
 * statement is replaced by that statement, as the parser does for state
 * initial values (the $x22 = x21 + x21 chain took 144 ms to parse, doubling
 * per line). Linear: statements are expanded once each, from lang-core's own
 * tokenizer and statement splitter.
 */
export function sourceCost(program: string) {
  const statements = new Map<string, Array<{ t: number; v?: unknown }>>();
  // A repeated name keeps its last definition, as a merge does.
  for (const statement of split(tokenize(program)))
    statements.set(statement.id, statement.tokens);
  const totals = new Map<string, number>();
  const expand = (id: string): number => {
    const known = totals.get(id);
    if (known !== undefined) return known;
    // A cycle is reported by the parser; it counts as nothing here.
    totals.set(id, 0);
    let total = 0;
    for (const token of statements.get(id) ?? []) {
      const name = NAME_TOKENS.has(token.t) ? String(token.v) : undefined;
      total = cap(
        total +
          (name !== undefined && name !== id && statements.has(name)
            ? expand(name)
            : 1),
      );
    }
    totals.set(id, total);
    return total;
  };
  let most = 0;
  for (const id of statements.keys()) most = Math.max(most, expand(id));
  return most;
}
