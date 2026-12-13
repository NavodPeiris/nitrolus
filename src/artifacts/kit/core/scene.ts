/**
 * The scene kit's scene script: structure checks, reference checks, computed
 * tables and the timeline. `compileScript` is the single authority used by
 * the API validator and the browser runtime alike, so both accept exactly
 * the same scripts. Nothing that affects results is truncated: a script over
 * a limit is rejected with a path and a fix.
 */
import { computeMs, runningMs, joinBeatMs, joinTailMs, morphMs, MOTION, verdictMs } from './timing.js';
import {
  ALIAS,
  escapedJson,
  guardJson,
  ID,
  KitError,
  LIMITS,
  NAME,
  utf8Length,
} from './limits.js';
import { parseColumnSpec } from './datasets.js';
import { activeKit, type ActiveKit, type KitPackConfig } from './packs.js';
import { compareOf, FORMATS, identities, rowsOnlyIn, type Compare, type Format } from './formats.js';
import { columnFormula, parseExpr, type Dialect, type Expr } from './expr.js';
import {
  checkWhere,
  columnIndex,
  formatCell,
  compute,
  distinct,
  evaluate,
  pivot,
  union,
  windowed,
  filter,
  group,
  join,
  limit,
  rank,
  select,
  sort,
  type Agg,
  type AggFn,
  type Cell,
  type ColType,
  type OrderKey,
  type Table,
  type Where,
  type WindowFn,
} from './sql.js';

export type Tone = 'left' | 'right' | 'both' | 'drop' | 'warn' | 'accent';
const TONES = ['left', 'right', 'both', 'drop', 'warn', 'accent'] as const;

export type Population =
  | { kind: 'normal'; mean: number; sd: number }
  | { kind: 'uniform'; min: number; max: number }
  | { kind: 'exponential'; rate: number }
  | { kind: 'binomial'; n: number; p: number };

export type Derive =
  | { op: 'join'; left: string; right: string; on: [string, string]; kind: 'inner' | 'left' | 'right' | 'full' }
  | { op: 'cross'; left: string; right: string }
  | { op: 'filter'; source: string; where: Where }
  /** `dropna`: leave out rows whose keys are NULL, as pandas groupby does by default (defaults to true beside python code). */
  | { op: 'group'; source: string; by: string[]; aggs: Agg[]; having?: Where; dropna?: boolean }
  | { op: 'rank'; source: string; fn: 'row_number' | 'rank' | 'dense_rank'; partitionBy: string[]; orderBy: OrderKey[]; as: string }
  | { op: 'sort'; source: string; by: OrderKey[] }
  | { op: 'limit'; source: string; n: number }
  | { op: 'select'; source: string; columns: string[] }
  | { op: 'compute'; source: string; as: string; expr: Expr; formula?: Dialect }
  | { op: 'pivot'; source: string; rows: string; columns: string; value: string; fn: AggFn }
  | { op: 'window'; source: string; fn: WindowFn; col?: string; partitionBy: string[]; orderBy: OrderKey[]; offset: number; as: string }
  | { op: 'union' | 'union_all'; left: string; right: string }
  | { op: 'distinct'; source: string };

export type TableObject = {
  id: string;
  type: 'table';
  title: string;
  /** Present on source tables. */
  alias?: string;
  derive?: Derive;
  /** Ids of the tables this one is computed from. */
  inputs: string[];
  data: Table;
  /**
   * "sheet": a spreadsheet look (column letters, row numbers, a formula bar).
   * Computed tables take their input's look unless they set one.
   */
  look?: 'table' | 'sheet';
  /** A compute step's formula as the learner sees it, generated from its expression. */
  formula?: string;
  /** NULL shows as an empty cell, as in Excel and Power BI (a sheet, or a lesson with Excel or DAX code). */
  blanks?: true;
};
export type ChartObject = {
  id: string;
  type: 'chart';
  title?: string;
  /** The table it plots; its rows are computed, never typed. */
  source: string;
  /** Full column names in the source. */
  x: string;
  y: string[];
  kind: 'bar' | 'line';
};
/** A language the core or an enabled pack defines (`core/languages.ts`). */
export type CodeLanguage = string;
export type CodeObject = { id: string; type: 'code'; title?: string; language: CodeLanguage; lines: string[] };
export type DistObject = { id: string; type: 'dist'; title: string; population: Population; seed: number; unit?: string; domain: [number, number] };
export type StageObject = { id: string; type: 'custom' | 'three'; title?: string; height: number };
export type KitObject = TableObject | CodeObject | DistObject | StageObject | ChartObject;

export type Action =
  | { do: 'highlight'; target: string; keys?: string[]; columns?: string[]; tone: Tone }
  | { do: 'clear'; target?: string }
  | { do: 'build'; target: string; chain: string[]; mode: 'all' | 'stepwise' }
  | { do: 'lines'; target: string; lines: number[]; tone: Tone }
  | { do: 'note'; target: string; key?: string; column?: string; text: string; tone: Tone }
  | { do: 'focus'; target: string }
  | { do: 'sample'; target: string; n: number; repeats: number; stat: 'mean' | 'value' }
  | { do: 'fit'; target: string }
  | { do: 'call'; target: string; fn: string; args: unknown }
  /** Narration alone: a flat format's build of a result already on screen, kept for its say (never written by a script). */
  | { do: 'say' };

export type Scene = {
  /** A few words naming the step; `Step n` when the script gives none. */
  title: string;
  /** What happens and why: the step's description. */
  caption: string;
  show: string[];
  layout: 'auto' | 'row' | 'stack';
  /**
   * Each action may narrate itself: `say` shows when it finishes. `read` is the
   * time the player then waits, already counted in `ms` (0 or absent for the
   * computed fallback, which is read during time the scene already has).
   */
  actions: (Action & { ms: number; beats: number; say?: string; read?: number })[];
  hold: number;
  ms: number;
  /** A film scene's one big answer, computed from placeholders, and what it counts. */
  answer?: { text: string; label?: string };
  /** Why the step matters, shown once its actions have run and kept in the notes. */
  why?: string;
};

export type CompiledScript = {
  title: string;
  takeaway: string;
  objects: Map<string, KitObject>;
  scenes: Scene[];
  totalMs: number;
  /** Registered-function names the script calls, for the validator. */
  calls: Set<string>;
  /** Whether any object needs the Three.js extension. */
  three: boolean;
  /** The optional "try it" control shown after playback. */
  vary?: Vary;
  /** walkthrough: the stepped presentation; snapshot: one final result; compare: results side by side; explorer: one result under a "try it" control. */
  format: Format;
  compare?: Compare;
  /** The notes view: two to four key ideas and one common mistake. */
  ideas?: string[];
  pitfall?: string;
  /** A snapshot's headline numbers, computed from placeholders. */
  facts?: { label: string; text: string }[];
};

/**
 * One learner control after autoplay: switch one field of one computed table
 * (join kind, a filter value, a LIMIT, a sort direction) and watch the result
 * change. Every option is compiled when the page is saved, so nothing can run
 * in the browser that the server hasn't checked.
 */
export type Vary = {
  target: string;
  field: VaryField;
  label: string;
  /** Index of the option the script itself uses. */
  selected: number;
  options: VaryOption[];
};
export type VaryOption = {
  value: Cell;
  label: string;
  tables: Map<string, Table>;
  /** An explorer's facts and narration, computed for this option: text that counts rows must not keep the script's own numbers. */
  facts?: { label: string; text: string }[];
  caption?: string;
  takeaway?: string;
  why?: string;
  ideas?: string[];
  pitfall?: string;
  /** An explorer's rows against the script's own option: keys of the target's rows this option adds, and how many it removes (by source rows). */
  added?: string[];
  removed?: number;
};
export const VARY_FIELDS = ['kind', 'where.value', 'n', 'by.0.dir'] as const;
type VaryField = (typeof VARY_FIELDS)[number];

export type CompileResult =
  | { ok: true; compiled: CompiledScript }
  | { ok: false; diagnostics: string[] };

// ---------- structural helpers ----------

type Json = Record<string, unknown>;

function record(value: unknown, path: string, required: string[], optional: string[] = []): Json {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new KitError(path, 'expected an object');
  const object = value as Json;
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(object))
    if (!allowed.has(key))
      throw new KitError(`${path}.${key}`, `unknown field; allowed fields are ${[...allowed].join(', ')}`);
  for (const key of required)
    if (!Object.hasOwn(object, key)) throw new KitError(`${path}.${key}`, 'missing required field');
  return object;
}

function text(value: unknown, path: string, max: number, min = 1): string {
  if (typeof value !== 'string') throw new KitError(path, 'expected a string');
  if ([...value].length < min) throw new KitError(path, 'must not be empty');
  if ([...value].length > max) throw new KitError(path, `longer than ${max} characters`);
  if (/[\ud800-\udfff]/.test(value.replace(/[\ud800-\udbff][\udc00-\udfff]/g, '')))
    throw new KitError(path, 'contains invalid Unicode');
  return value;
}

function pattern(value: unknown, path: string, regex: RegExp, what: string): string {
  if (typeof value !== 'string' || !regex.test(value))
    throw new KitError(path, `expected ${what} matching ${regex}`);
  return value;
}

function int(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new KitError(path, `expected a whole number from ${min} to ${max}`);
  return value;
}

function num(value: unknown, path: string, min = -1e12, max = 1e12): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new KitError(path, `expected a number from ${min} to ${max}`);
  return value;
}

function oneOf<T extends string>(value: unknown, path: string, options: readonly T[]): T {
  if (typeof value !== 'string' || !(options as readonly string[]).includes(value))
    throw new KitError(path, `expected one of ${options.join(', ')}`);
  return value as T;
}

function list(value: unknown, path: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value)) throw new KitError(path, 'expected an array');
  if (value.length < min || value.length > max)
    throw new KitError(path, min === max ? `expected exactly ${min} items` : `expected ${min} to ${max} items`);
  return value;
}

function unique(values: string[], path: string) {
  const seen = new Set<string>();
  values.forEach((value, i) => {
    if (seen.has(value)) throw new KitError(`${path}.${i}`, `"${value}" appears twice`);
    seen.add(value);
  });
  return values;
}

function cell(value: unknown, path: string): Cell {
  if (value === null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return num(value, path, -Number.MAX_VALUE, Number.MAX_VALUE);
  return text(value, path, LIMITS.cellText, 0);
}

const columnRef = (value: unknown, path: string) => text(value, path, 33);

function where(value: unknown, path: string): Where {
  const object = record(value, path, [], ['col', 'op', 'value', 'all', 'any']);
  if ('all' in object || 'any' in object) {
    const key = 'all' in object ? 'all' : 'any';
    record(value, path, [key]);
    const items = list(object[key], `${path}.${key}`, 1, 4);
    // A group of one condition is that condition.
    if (items.length === 1) return where(items[0], `${path}.${key}.0`);
    return { [key]: items.map((item, i) => where(item, `${path}.${key}.${i}`)) } as Where;
  }
  const col = columnRef(object.col, `${path}.col`);
  const op = oneOf(object.op, `${path}.op`, ['=', '!=', '<', '<=', '>', '>=', 'in', 'not_in', 'is_null', 'not_null'] as const);
  if (op === 'is_null' || op === 'not_null') {
    record(value, path, ['col', 'op']);
    return { col, op };
  }
  record(value, path, ['col', 'op', 'value']);
  if (op === 'in' || op === 'not_in')
    return { col, op, value: list(object.value, `${path}.value`, 1, LIMITS.predicate.inList).map((v, i) => cell(v, `${path}.value.${i}`)) };
  return { col, op, value: cell(object.value, `${path}.value`) };
}

function leaves(w: Where): number {
  return 'all' in w ? w.all.reduce((n, x) => n + leaves(x), 0) : 'any' in w ? w.any.reduce((n, x) => n + leaves(x), 0) : 1;
}

const orderKeys = (value: unknown, path: string): OrderKey[] =>
  list(value, path, 1, 2).map((item, i) => {
    const object = record(item, `${path}.${i}`, ['col', 'dir']);
    return { col: columnRef(object.col, `${path}.${i}.col`), dir: oneOf(object.dir, `${path}.${i}.dir`, ['asc', 'desc'] as const) };
  });

function derive(value: unknown, path: string): Derive {
  const op = oneOf((value as Json)?.op, `${path}.op`, ['join', 'cross', 'filter', 'group', 'rank', 'sort', 'limit', 'select', 'compute', 'pivot', 'window', 'union', 'union_all', 'distinct'] as const);
  const id = (v: unknown, at: string) => pattern(v, at, ID, 'an object id');
  switch (op) {
    case 'join': {
      const o = record(value, path, ['op', 'left', 'right', 'on', 'kind']);
      const on = list(o.on, `${path}.on`, 2, 2).map((c, i) => columnRef(c, `${path}.on.${i}`)) as [string, string];
      return { op, left: id(o.left, `${path}.left`), right: id(o.right, `${path}.right`), on, kind: oneOf(o.kind, `${path}.kind`, ['inner', 'left', 'right', 'full'] as const) };
    }
    case 'cross': {
      const o = record(value, path, ['op', 'left', 'right']);
      return { op, left: id(o.left, `${path}.left`), right: id(o.right, `${path}.right`) };
    }
    case 'filter': {
      const o = record(value, path, ['op', 'source', 'where']);
      const w = where(o.where, `${path}.where`);
      if (leaves(w) > LIMITS.predicate.leaves) throw new KitError(`${path}.where`, `more than ${LIMITS.predicate.leaves} conditions`);
      return { op, source: id(o.source, `${path}.source`), where: w };
    }
    case 'group': {
      const o = record(value, path, ['op', 'source', 'by', 'aggs'], ['having', 'dropna']);
      if (o.dropna !== undefined && typeof o.dropna !== 'boolean') throw new KitError(`${path}.dropna`, 'expected true or false');
      const aggs = list(o.aggs, `${path}.aggs`, 1, 3).map((item, i): Agg => {
        const at = `${path}.aggs.${i}`;
        const fn = oneOf((item as Json)?.fn, `${at}.fn`, ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'] as const);
        if (fn === 'count') {
          const a = record(item, at, ['fn', 'as'], ['col']);
          return { fn, as: pattern(a.as, `${at}.as`, NAME, 'a column name'), ...(a.col !== undefined && { col: columnRef(a.col, `${at}.col`) }) };
        }
        const a = record(item, at, ['fn', 'col', 'as']);
        return { fn, col: columnRef(a.col, `${at}.col`), as: pattern(a.as, `${at}.as`, NAME, 'a column name') };
      });
      const having = o.having === undefined ? undefined : where(o.having, `${path}.having`);
      if (having && leaves(having) > LIMITS.predicate.leaves) throw new KitError(`${path}.having`, `more than ${LIMITS.predicate.leaves} conditions`);
      return {
        op,
        source: id(o.source, `${path}.source`),
        by: unique(list(o.by, `${path}.by`, 0, 2).map((c, i) => columnRef(c, `${path}.by.${i}`)), `${path}.by`),
        aggs,
        ...(having && { having }),
        ...(o.dropna !== undefined && { dropna: o.dropna as boolean }),
      };
    }
    case 'rank': {
      // No partitionBy ranks the whole table, as in SQL.
      const o = record(value, path, ['op', 'source', 'fn', 'orderBy', 'as'], ['partitionBy']);
      return {
        op,
        source: id(o.source, `${path}.source`),
        fn: oneOf(o.fn, `${path}.fn`, ['row_number', 'rank', 'dense_rank'] as const),
        partitionBy: o.partitionBy === undefined ? [] : list(o.partitionBy, `${path}.partitionBy`, 0, 2).map((c, i) => columnRef(c, `${path}.partitionBy.${i}`)),
        orderBy: orderKeys(o.orderBy, `${path}.orderBy`),
        as: pattern(o.as, `${path}.as`, NAME, 'a column name'),
      };
    }
    case 'sort': {
      const o = record(value, path, ['op', 'source', 'by']);
      return { op, source: id(o.source, `${path}.source`), by: orderKeys(o.by, `${path}.by`) };
    }
    case 'limit': {
      const o = record(value, path, ['op', 'source', 'n']);
      return { op, source: id(o.source, `${path}.source`), n: int(o.n, `${path}.n`, 1, 20) };
    }
    case 'select': {
      const o = record(value, path, ['op', 'source', 'columns']);
      const columns = list(o.columns, `${path}.columns`, 1, LIMITS.derived.columns).map((c, i) => columnRef(c, `${path}.columns.${i}`));
      return { op, source: id(o.source, `${path}.source`), columns: unique(columns, `${path}.columns`) };
    }
    case 'pivot': {
      const o = record(value, path, ['op', 'source', 'rows', 'columns', 'value', 'fn']);
      return {
        op,
        source: id(o.source, `${path}.source`),
        rows: columnRef(o.rows, `${path}.rows`),
        columns: columnRef(o.columns, `${path}.columns`),
        value: columnRef(o.value, `${path}.value`),
        fn: oneOf(o.fn, `${path}.fn`, ['sum', 'avg', 'count', 'count_distinct', 'min', 'max'] as const),
      };
    }
    case 'window': {
      const o = record(value, path, ['op', 'source', 'fn', 'as'], ['col', 'partitionBy', 'orderBy', 'offset']);
      return {
        op,
        source: id(o.source, `${path}.source`),
        fn: oneOf(o.fn, `${path}.fn`, ['sum', 'avg', 'count', 'min', 'max', 'lag', 'lead'] as const),
        ...(o.col !== undefined && { col: columnRef(o.col, `${path}.col`) }),
        partitionBy: o.partitionBy === undefined ? [] : list(o.partitionBy, `${path}.partitionBy`, 0, 2).map((c, i) => columnRef(c, `${path}.partitionBy.${i}`)),
        orderBy: o.orderBy === undefined ? [] : orderKeys(o.orderBy, `${path}.orderBy`),
        offset: o.offset === undefined ? 1 : int(o.offset, `${path}.offset`, 1, 3),
        as: pattern(o.as, `${path}.as`, NAME, 'a column name'),
      };
    }
    case 'union':
    case 'union_all': {
      const o = record(value, path, ['op', 'left', 'right']);
      return { op, left: id(o.left, `${path}.left`), right: id(o.right, `${path}.right`) };
    }
    case 'distinct': {
      const o = record(value, path, ['op', 'source']);
      return { op, source: id(o.source, `${path}.source`) };
    }
    case 'compute': {
      const o = record(value, path, ['op', 'source', 'as', 'expr'], ['formula']);
      return {
        op,
        source: id(o.source, `${path}.source`),
        as: pattern(o.as, `${path}.as`, NAME, 'a column name'),
        expr: parseExpr(o.expr, `${path}.expr`, where),
        ...(o.formula !== undefined && { formula: oneOf(o.formula, `${path}.formula`, ['sql', 'excel', 'pandas'] as const) }),
      };
    }
  }
}

/** A computed table's title when the script gives none. */
function defaultTitle(d: Derive) {
  switch (d.op) {
    case 'join':
      return `${d.kind.toUpperCase()} JOIN result`;
    case 'cross':
      return 'CROSS JOIN result';
    case 'filter':
      return 'Filtered';
    case 'group':
      return d.by.length ? `Grouped by ${d.by.map((c) => c.slice(c.indexOf('.') + 1)).join(', ')}` : 'Totals';
    case 'rank':
      return 'Ranked';
    case 'sort':
      return 'Sorted';
    case 'limit':
      return `First ${d.n}`;
    case 'select':
      return 'Selected columns';
    case 'compute':
      return `With ${d.as}`;
    case 'pivot':
      return `${d.value.slice(d.value.indexOf('.') + 1)} by ${d.rows.slice(d.rows.indexOf('.') + 1)} and ${d.columns.slice(d.columns.indexOf('.') + 1)}`;
    case 'window':
      return d.fn === 'lag' || d.fn === 'lead' ? `With ${d.fn.toUpperCase()}` : d.orderBy.length ? `Running ${d.fn}` : `${d.fn.toUpperCase()} per group`;
    case 'union':
      return 'UNION result';
    case 'union_all':
      return 'UNION ALL result';
    case 'distinct':
      return 'Distinct rows';
  }
}

/** One column, as { name, type } or the compact "name:type". */
function columnSpec(value: unknown, path: string): { name: string; type: ColType } {
  if (typeof value === 'string') {
    const parsed = parseColumnSpec(value);
    if (!parsed) throw new KitError(path, 'expected "name:type" with type int, number, text or bool, e.g. "salary:int"');
    return parsed;
  }
  const column = record(value, path, ['name', 'type']);
  return {
    name: pattern(column.name, `${path}.name`, NAME, 'a column name'),
    type: oneOf(column.type, `${path}.type`, ['int', 'number', 'text', 'bool'] as const),
  };
}

/** A typed source row: one cell per column, each its column's type or null. */
function typedRow(value: unknown, path: string, columns: { name: string; type: ColType }[]): Cell[] {
  return list(value, path, columns.length, columns.length).map((v, k) => {
    const cellValue = cell(v, `${path}.${k}`);
    const type = columns[k].type;
    const fits =
      cellValue === null ||
      (type === 'int' && Number.isSafeInteger(cellValue)) ||
      (type === 'number' && typeof cellValue === 'number') ||
      (type === 'text' && typeof cellValue === 'string') ||
      (type === 'bool' && typeof cellValue === 'boolean');
    if (!fits) throw new KitError(`${path}.${k}`, `expected a ${type} or null for column ${columns[k].name}`);
    return cellValue;
  });
}

const inputsOf = (d: Derive) => ('left' in d ? [d.left, d.right] : [d.source]);

function population(value: unknown, path: string): Population {
  const kind = oneOf((value as Json)?.kind, `${path}.kind`, ['normal', 'uniform', 'exponential', 'binomial'] as const);
  switch (kind) {
    case 'normal': {
      const o = record(value, path, ['kind', 'mean', 'sd']);
      return { kind, mean: num(o.mean, `${path}.mean`), sd: num(o.sd, `${path}.sd`, 1e-9) };
    }
    case 'uniform': {
      const o = record(value, path, ['kind', 'min', 'max']);
      const min = num(o.min, `${path}.min`);
      const max = num(o.max, `${path}.max`);
      if (max <= min) throw new KitError(`${path}.max`, 'must be greater than min');
      return { kind, min, max };
    }
    case 'exponential': {
      const o = record(value, path, ['kind', 'rate']);
      return { kind, rate: num(o.rate, `${path}.rate`, 1e-6, 1e6) };
    }
    case 'binomial': {
      const o = record(value, path, ['kind', 'n', 'p']);
      return { kind, n: int(o.n, `${path}.n`, 1, LIMITS.dist.binomialN), p: num(o.p, `${path}.p`, 0, 1) };
    }
  }
}

/** Population mean and standard deviation, for domains and the CLT curve. */
export function moments(p: Population): { mean: number; sd: number } {
  switch (p.kind) {
    case 'normal':
      return { mean: p.mean, sd: p.sd };
    case 'uniform':
      return { mean: (p.min + p.max) / 2, sd: (p.max - p.min) / Math.sqrt(12) };
    case 'exponential':
      return { mean: 1 / p.rate, sd: 1 / p.rate };
    case 'binomial':
      return { mean: p.n * p.p, sd: Math.sqrt(p.n * p.p * (1 - p.p)) };
  }
}

function domainOf(p: Population): [number, number] {
  const { mean, sd } = moments(p);
  switch (p.kind) {
    case 'uniform':
      return [p.min, p.max];
    case 'exponential':
      return [0, mean + 5 * sd];
    case 'binomial':
      return [Math.max(0, Math.floor(mean - 4 * sd)), Math.min(p.n, Math.ceil(mean + 4 * sd))];
    default:
      return [mean - 4 * sd, mean + 4 * sd];
  }
}

// ---------- compile ----------

/** Every caption placeholder, matched in one pass: {rows:t}, {diff:a:b}, {value:t:col:label}, {row:t:col:n}, {max|min:t:col:by}. */
const PLACEHOLDER = new RegExp(
  [
    String.raw`\{rows:([a-z][a-z0-9_]{0,23})\}`,
    String.raw`\{diff:([a-z][a-z0-9_]{0,23}):([a-z][a-z0-9_]{0,23})\}`,
    String.raw`\{value:([a-z][a-z0-9_]{0,23}):([\w.-]{1,40}):([^{}]{1,40})\}`,
    String.raw`\{row:([a-z][a-z0-9_]{0,23}):([\w.-]{1,40}):([0-9]{1,4})\}`,
    String.raw`\{(max|min):([a-z][a-z0-9_]{0,23}):([\w.-]{1,40}):([\w.-]{1,40})\}`,
  ].join('|'),
  'g',
);
const ACTION_MS = { highlight: 400, clear: 400, lines: 400, focus: 400, note: 500, sample: 2400, fit: 900, call: 1500 };

export const defaultHold = (caption: string) =>
  Math.min(LIMITS.hold.max, Math.max(LIMITS.hold.min, 1800 + 40 * [...caption].length));

/** How long a narration line stays before the next action: time to read it. */
export const readMs = (line: string) => Math.min(4_500, 900 + 35 * [...line].length);

/**
 * Computed text only: placeholders joined by at most a few words or signs
 * ("{min} to {max}"), never a typed number (a film answer, a snapshot fact).
 */
const COMPUTED = /^\0(?:\s*[/\u2013-]\s*\0|\s+(?:to|and|of|vs)\s+\0)*$/i;

/** The packs the script being compiled may use (compiling is synchronous). */
let kit: ActiveKit = activeKit();
/** Object ids a script wrote: a chart's own data table (`<id>.data`) is internal. */
const authoredIds = (objects: Map<string, KitObject>) => [...objects.keys()].filter((id) => !id.includes('.')).join(', ');

/**
 * Compiles a scene script for the core plus the packs in `packs` (none by
 * default): a script that uses a pack's object, action, format or text
 * feature without it gets a diagnostic that names the pack.
 */
export function compileScript(input: unknown, packs: KitPackConfig = {}): CompileResult {
  const previous = kit;
  kit = activeKit(packs);
  try {
    return { ok: true, compiled: compile(input) };
  } catch (error) {
    if (error instanceof KitError) return { ok: false, diagnostics: [error.message] };
    throw error;
  } finally {
    kit = previous;
  }
}

/** Parses and compiles the stored `#<prefix>-scenes` text, enforcing the size rules first. */
export function compileStoredScript(stored: string, packs: KitPackConfig = {}): CompileResult {
  if (utf8Length(stored) > LIMITS.escapedBytes)
    return { ok: false, diagnostics: [`the stored scene script exceeds ${LIMITS.escapedBytes / 1024} KiB; shorten text and data`] };
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return { ok: false, diagnostics: ['the scene script is not valid JSON'] };
  }
  return compileScript(value, packs);
}

function compile(input: unknown): CompiledScript {
  guardJson(input);
  if (utf8Length(JSON.stringify(input)) > LIMITS.scriptBytes)
    throw new KitError('(root)', `the scene script exceeds ${LIMITS.scriptBytes / 1024} KiB; shorten text and data`);
  if (utf8Length(escapedJson(input)) > LIMITS.escapedBytes)
    throw new KitError('(root)', `the escaped scene script exceeds ${LIMITS.escapedBytes / 1024} KiB; use fewer <, > and & characters`);
  const root = record(input, '(root)', ['version', 'title', 'takeaway', 'objects'], ['scenes', 'vary', 'format', 'compare', 'ideas', 'pitfall', 'facts']);
  if (root.version !== 1) throw new KitError('version', 'this runtime supports version 1');
  const format: Format = root.format === undefined ? 'walkthrough' : oneOf(root.format, 'format', FORMATS);
  if (!kit.formats.has(format)) throw new KitError('format', kit.missing(`the ${format} format`, { format }));
  if (root.vary !== undefined && !kit.features.has('vary')) throw new KitError('vary', kit.missing('a "try it" control', { feature: 'vary' }));
  if (root.facts !== undefined && !kit.features.has('facts')) throw new KitError('facts', kit.missing('computed facts', { feature: 'facts' }));
  if (format !== 'compare' && root.scenes === undefined) throw new KitError('scenes', 'missing required field');
  if (format === 'compare' && root.compare === undefined) throw new KitError('compare', 'a compare format needs a compare block: { "inputs", "sides" }');
  if (format !== 'compare' && root.compare !== undefined) throw new KitError('compare', 'only a compare format has a compare block');
  // A snapshot, compare or explorer shows final results; a film and a walkthrough play.
  const flat = format === 'compare' || format === 'snapshot' || format === 'explorer';
  if ((format === 'compare' || format === 'snapshot') && root.vary !== undefined) throw new KitError('vary', `a ${format} has no "try it" control; it shows final results (an explorer has one)`);
  if (format === 'explorer' && root.vary === undefined) throw new KitError('vary', 'an explorer needs a "vary" control: { "target", "field", "options" }');
  const objects = new Map<string, KitObject>();
  const rawObjects = list(root.objects, 'objects', 1, LIMITS.objects);
  const aliases = new Set<string>();
  // pandas formulas when the explainer's code is Python, SQL otherwise.
  const codeLanguage = (rawObjects.find((o) => (o as Json)?.type === 'code' && ['python', 'excel', 'sql'].includes((o as Json).language as string)) as Json | undefined)?.language;
  const codeDialect: Dialect = codeLanguage === 'python' ? 'pandas' : codeLanguage === 'excel' ? 'excel' : 'sql';
  let three = false;
  // First pass: shapes and ids; derived tables are computed in dependency order below.
  const pending: { object: TableObject; at: string }[] = [];
  rawObjects.forEach((raw, i) => {
    const at = `objects.${i}`;
    const type = oneOf((raw as Json)?.type, `${at}.type`, ['table', 'code', 'dist', 'custom', 'three', 'chart'] as const);
    if (!kit.objectTypes.has(type))
      throw new KitError(`${at}.type`, `${kit.missing(`a "${type}" object`, { objectType: type })}; for a few numbers use a chart with its own "columns" and "rows"`);
    const id = pattern((raw as Json)?.id, `${at}.id`, ID, 'an id');
    if (objects.has(id)) throw new KitError(`${at}.id`, `"${id}" is used by another object`);
    if (type === 'table') {
      const look = (raw as Json)?.look === undefined ? undefined : oneOf((raw as Json).look, `${at}.look`, ['table', 'sheet'] as const);
      const sheet = look ? { look } : {};
      if ((raw as Json).derive !== undefined) {
        const o = record(raw, at, ['id', 'type', 'derive'], ['title', 'look']);
        const d = derive(o.derive, `${at}.derive`);
        const object: TableObject = {
          id,
          type,
          title: o.title === undefined ? defaultTitle(d) : text(o.title, `${at}.title`, LIMITS.objectTitle),
          derive: d,
          inputs: inputsOf(d),
          data: { columns: [], rows: [] },
          ...sheet,
        };
        objects.set(id, object);
        pending.push({ object, at });
        return;
      }
      const fromDataset = (raw as Json).dataset !== undefined;
      const o = fromDataset
        ? record(raw, at, ['id', 'type', 'dataset'], ['alias', 'title', 'columns', 'rows', 'add', 'look'])
        : record(raw, at, ['id', 'type', 'columns', 'rows'], ['alias', 'title', 'look']);
      // A table without an alias is known by its id, when the id makes a valid alias.
      const alias = pattern(o.alias === undefined && ALIAS.test(id) && !aliases.has(id) ? id : o.alias, `${at}.alias`, ALIAS, 'a short alias');
      if (aliases.has(alias)) throw new KitError(`${at}.alias`, `alias "${alias}" is used twice`);
      aliases.add(alias);
      let columns: { name: string; type: ColType }[];
      let rows: Table['rows'];
      let title: string;
      if (fromDataset) {
        const name = oneOf(o.dataset, `${at}.dataset`, Object.keys(kit.datasets));
        const dataset = kit.datasets[name];
        const all = dataset.columns.map((spec) => parseColumnSpec(spec)!);
        // `columns` keeps only the named columns, in that order, so a join stays within its column limit.
        const keep =
          o.columns === undefined
            ? all.map((_, k) => k)
            : unique(list(o.columns, `${at}.columns`, 1, all.length).map((c, k) => pattern(c, `${at}.columns.${k}`, NAME, 'a column name')), `${at}.columns`).map((c, k) => {
                const index = all.findIndex((column) => column.name === c);
                if (index < 0) throw new KitError(`${at}.columns.${k}`, `${name} has no column "${c}"; its columns are ${all.map((column) => column.name).join(', ')}`);
                return index;
              });
        columns = keep.map((k) => all[k]);
        // `rows` keeps listed rows (by index, in that order); `add` appends a few for an edge case.
        const picked =
          o.rows === undefined
            ? dataset.rows.map((_, j) => j)
            : unique(list(o.rows, `${at}.rows`, 1, LIMITS.table.rows).map((r, j) => String(int(r, `${at}.rows.${j}`, 0, dataset.rows.length - 1))), `${at}.rows`).map(Number);
        rows = picked.map((j) => ({ key: `${id}:${j}`, from: [], cells: keep.map((k) => dataset.rows[j][k]) }));
        if (o.add !== undefined)
          list(o.add, `${at}.add`, 1, 4).forEach((r, j) => rows.push({ key: `${id}:a${j}`, from: [], cells: typedRow(r, `${at}.add.${j}`, columns) }));
        if (rows.length > LIMITS.table.rows) throw new KitError(at, `more than ${LIMITS.table.rows} rows; pick fewer with "rows"`);
        title = o.title === undefined ? name : text(o.title, `${at}.title`, LIMITS.objectTitle);
      } else {
        columns = list(o.columns, `${at}.columns`, 1, LIMITS.table.columns).map((c, j) => columnSpec(c, `${at}.columns.${j}`));
        unique(columns.map((c) => c.name), `${at}.columns`);
        rows = list(o.rows, `${at}.rows`, 0, LIMITS.table.rows).map((r, j) => ({ key: `${id}:${j}`, from: [], cells: typedRow(r, `${at}.rows.${j}`, columns) }));
        title = o.title === undefined ? id : text(o.title, `${at}.title`, LIMITS.objectTitle);
      }
      objects.set(id, {
        id,
        type,
        title,
        alias,
        inputs: [],
        // Source columns are shown and joined as alias.name.
        data: { columns: columns.map((c) => ({ name: `${alias}.${c.name}`, type: c.type })), rows },
        ...sheet,
      });
      return;
    }
    if (type === 'chart' && (raw as Json).columns !== undefined) {
      // A chart of declared numbers: its rows become an internal table (`<id>.data`) the chart plots.
      const o = record(raw, at, ['id', 'type', 'x', 'y', 'columns', 'rows'], ['kind', 'title']);
      const columns = list(o.columns, `${at}.columns`, 2, LIMITS.table.columns).map((c, j) => columnSpec(c, `${at}.columns.${j}`));
      unique(columns.map((c) => c.name), `${at}.columns`);
      const dataId = `${id}.data`;
      const rows = list(o.rows, `${at}.rows`, 1, LIMITS.chart.points).map((r, j) => ({ key: `${dataId}:${j}`, from: [], cells: typedRow(r, `${at}.rows.${j}`, columns) }));
      const title = o.title === undefined ? undefined : text(o.title, `${at}.title`, LIMITS.objectTitle);
      objects.set(dataId, { id: dataId, type: 'table', title: title ?? id, inputs: [], data: { columns, rows } });
      const y = typeof o.y === 'string' ? [o.y] : list(o.y, `${at}.y`, 1, 2);
      objects.set(id, {
        id,
        type,
        source: dataId,
        x: columnRef(o.x, `${at}.x`),
        y: y.map((c, i) => columnRef(c, `${at}.y${typeof o.y === 'string' ? '' : `.${i}`}`)),
        kind: o.kind === undefined ? 'bar' : oneOf(o.kind, `${at}.kind`, ['bar', 'line'] as const),
        ...(title !== undefined && { title }),
      });
      return;
    }
    if (type === 'chart') {
      if (!kit.features.has('chart-source'))
        throw new KitError(`${at}.columns`, `${kit.missing('a chart of a table', { feature: 'chart-source' })}; give the chart its own "columns" and "rows"`);
      const o = record(raw, at, ['id', 'type', 'source', 'x', 'y'], ['kind', 'title']);
      const y = typeof o.y === 'string' ? [o.y] : list(o.y, `${at}.y`, 1, 2);
      objects.set(id, {
        id,
        type,
        source: pattern(o.source, `${at}.source`, ID, 'a table id'),
        x: columnRef(o.x, `${at}.x`),
        y: y.map((c, i) => columnRef(c, `${at}.y${typeof o.y === 'string' ? '' : `.${i}`}`)),
        kind: o.kind === undefined ? 'bar' : oneOf(o.kind, `${at}.kind`, ['bar', 'line'] as const),
        ...(o.title !== undefined && { title: text(o.title, `${at}.title`, LIMITS.objectTitle) }),
      });
      return;
    }
    if (type === 'code') {
      const o = record(raw, at, ['id', 'type', 'language', 'code'], ['title']);
      const code = text(o.code, `${at}.code`, LIMITS.code.chars);
      const lines = code.split('\n');
      if (lines.length > LIMITS.code.lines) throw new KitError(`${at}.code`, `more than ${LIMITS.code.lines} lines`);
      objects.set(id, { id, type, language: oneOf(o.language, `${at}.language`, Object.keys(kit.languages)), lines, ...(o.title !== undefined && { title: text(o.title, `${at}.title`, LIMITS.objectTitle) }) });
      return;
    }
    if (type === 'dist') {
      const o = record(raw, at, ['id', 'type', 'title', 'population'], ['seed', 'unit', 'domain']);
      const p = population(o.population, `${at}.population`);
      let domain = domainOf(p);
      if (o.domain !== undefined) {
        // A narrower axis shows a tight distribution (e.g. sample means) in more detail.
        const [lo, hi] = list(o.domain, `${at}.domain`, 2, 2).map((v, i) => num(v, `${at}.domain.${i}`));
        if (hi <= lo) throw new KitError(`${at}.domain`, 'the second value must be greater than the first');
        domain = [lo, hi];
      }
      objects.set(id, {
        id,
        type,
        title: text(o.title, `${at}.title`, LIMITS.objectTitle),
        population: p,
        seed: o.seed === undefined ? 1 : int(o.seed, `${at}.seed`, 0, 2 ** 31 - 1),
        domain,
        ...(o.unit !== undefined && { unit: text(o.unit, `${at}.unit`, 16) }),
      });
      return;
    }
    const o = record(raw, at, ['id', 'type'], ['title', 'height']);
    if (type === 'three') three = true;
    objects.set(id, {
      id,
      type,
      height: o.height === undefined ? 320 : int(o.height, `${at}.height`, LIMITS.custom.height.min, LIMITS.custom.height.max),
      ...(o.title !== undefined && { title: text(o.title, `${at}.title`, LIMITS.objectTitle) }),
    });
  });

  // Derived tables: dependency order, cycle and depth checks, each computed once.
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const computeTable = (id: string, path: string): TableObject => {
    const object = objects.get(id);
    if (!object) throw new KitError(path, `"${id}" is not an object; objects are ${authoredIds(objects)}`);
    if (object.type !== 'table') throw new KitError(path, `"${id}" is not a table`);
    if (!object.derive || depth.has(id)) return object;
    if (visiting.has(id)) throw new KitError(path, `"${id}" depends on itself`);
    visiting.add(id);
    const entry = pending.find((p) => p.object === object)!;
    const at = `${entry.at}.derive`;
    const d = object.derive;
    const inputs = object.inputs.map((input, i) => computeTable(input, `${at}.${'left' in d ? (i ? 'right' : 'left') : 'source'}`));
    const level = 1 + Math.max(...inputs.map((input) => depth.get(input.id) ?? 0));
    if (level > LIMITS.derived.depth) throw new KitError(at, `computed tables chain more than ${LIMITS.derived.depth} steps`);
    const [first, second] = inputs.map((input) => input.data);
    let data: Table;
    switch (d.op) {
      case 'join':
        data = join(id, first, second, d.on, d.kind, at);
        break;
      case 'cross':
        data = join(id, first, second, undefined, 'cross', at);
        break;
      case 'filter':
        data = filter(first, d.where, at);
        break;
      case 'group': {
        // pandas groupby drops NULL (NaN) keys by default; SQL keeps them as a group.
        // A pandas lesson (python code beside it) gets pandas' default unless it says otherwise.
        const keys = d.by.map((c) => columnIndex(first, c, at));
        const dropna = (d.dropna ?? codeDialect === 'pandas') && keys.length > 0;
        const input = dropna ? { ...first, rows: first.rows.filter((row) => keys.every((k) => row.cells[k] !== null)) } : first;
        data = group(id, input, d.by, d.aggs, d.having, at, { pandas: codeDialect === 'pandas' });
        break;
      }
      case 'rank':
        data = rank(first, d.fn, d.partitionBy, d.orderBy, d.as, at);
        break;
      case 'sort':
        data = sort(first, d.by, at);
        break;
      case 'limit':
        data = limit(first, d.n);
        break;
      case 'select':
        data = select(first, d.columns, at);
        break;
      case 'pivot':
        data = pivot(id, first, d.rows, d.columns, d.value, d.fn, at);
        break;
      case 'window':
        data = windowed(first, d.fn, d.col, d.partitionBy, d.orderBy, d.offset, d.as, at);
        break;
      case 'union':
      case 'union_all':
        data = union(id, first, second, d.op === 'union_all', at);
        break;
      case 'distinct':
        data = distinct(first);
        break;
      case 'compute': {
        const dialect = (d.formula ??= object.look === 'sheet' || (object.look === undefined && inputs[0].look === 'sheet') ? 'excel' : codeDialect);
        data = compute(first, d.expr, d.as, dialect, at);
        object.formula = columnFormula(d.expr, dialect, d.as, data);
        // The code a scene shows must compute the same column: a query that
        // never mentions it contradicts the table beside it.
        // An Excel sheet names columns by letter, so only SQL and pandas code
        // must name the computed column.
        const language = dialect === 'pandas' ? 'python' : dialect;
        const code = [...objects.values()].filter((o): o is CodeObject => o.type === 'code' && o.language === language);
        if (dialect !== 'excel' && code.length && !code.some((c) => c.lines.some((line) => new RegExp(`\\b${d.as}\\b`).test(line))))
          throw new KitError(`${at}.as`, `the ${language === 'python' ? 'pandas' : language.toUpperCase()} code never mentions "${d.as}"; show how the code computes it, or name the column as the code does`);
        break;
      }
    }
    // A step looks like what it was computed from (a sheet stays a sheet).
    if (object.look === undefined && inputs.length === 1 && inputs[0].look) object.look = inputs[0].look;
    if (data.columns.length > LIMITS.derived.columns) throw new KitError(at, `more than ${LIMITS.derived.columns} columns`);
    object.data = data;
    depth.set(id, level);
    visiting.delete(id);
    return object;
  };
  for (const { object, at } of pending) computeTable(object.id, `${at}.id`);

  // Charts plot a table's computed rows: one point per row, x unique.
  rawObjects.forEach((_, i) => {
    const chart = objects.get((rawObjects[i] as Json).id as string);
    if (chart?.type !== 'chart') return;
    const at = `objects.${i}`;
    const source = objects.get(chart.source);
    if (!source) throw new KitError(`${at}.source`, `"${chart.source}" is not an object; objects are ${authoredIds(objects)}`);
    if (source.type !== 'table') throw new KitError(`${at}.source`, `"${chart.source}" is a ${source.type}; a chart plots a table`);
    const data = source.data;
    chart.x = data.columns[columnIndex(data, chart.x, `${at}.x`)].name;
    chart.y = unique(
      chart.y.map((c, j) => {
        const column = data.columns[columnIndex(data, c, `${at}.y.${j}`)];
        if (column.type !== 'int' && column.type !== 'number') throw new KitError(`${at}.y.${j}`, `"${c}" is ${column.type}; a chart plots numbers`);
        return column.name;
      }),
      `${at}.y`,
    );
    if (data.rows.length > LIMITS.chart.points)
      throw new KitError(`${at}.source`, `the chart would have ${data.rows.length} points; at most ${LIMITS.chart.points}: filter or group first`);
    if (chart.y.length === 2) {
      // Two series share one axis: if one is ten times the other, the smaller
      // is a flat line along the bottom and teaches nothing.
      const peak = (name: string) => {
        const i = data.columns.findIndex((c) => c.name === name);
        return Math.max(0, ...data.rows.map((row) => Math.abs((row.cells[i] as number | null) ?? 0)));
      };
      const [a, b] = chart.y.map(peak);
      if (Math.min(a, b) * 10 < Math.max(a, b))
        throw new KitError(`${at}.y`, `${chart.y[0]} and ${chart.y[1]} differ more than tenfold, so one would be a flat line; plot them in two charts`);
    }
    const xi = data.columns.findIndex((c) => c.name === chart.x);
    const seen = new Set<string>();
    for (const row of data.rows) {
      const label = JSON.stringify(row.cells[xi]);
      if (seen.has(label)) throw new KitError(`${at}.x`, `x has the value ${row.cells[xi] === null ? 'NULL' : label} twice; group by it first so each point is one row`);
      seen.add(label);
    }
  });

  // Scenes: references, cumulative build state, beats and durations.
  const built = new Set<string>();
  const calls = new Set<string>();
  let draws = 0;
  let totalMs = 0;
  // Custom functions pace like ACTION_MS.call, but may run up to LIMITS.callMs
  // before the player stops them; the time limit holds for that worst case.
  let callOverrunMs = 0;
  const lastSample = new Map<string, number>();
  const get = (id: unknown, path: string, types?: KitObject['type'][]) => {
    const key = pattern(id, path, ID, 'an object id');
    const object = objects.get(key);
    if (!object) throw new KitError(path, `"${key}" is not an object; objects are ${authoredIds(objects)}`);
    if (types && !types.includes(object.type)) throw new KitError(path, `"${key}" is a ${object.type}; expected ${types.join(' or ')}`);
    return object;
  };
  const isBuilt = (object: TableObject) => !object.derive || built.has(object.id);
  /** A chart's source table, or the table itself: what highlights, notes and builds act on. */
  const dataOf = (object: KitObject) => (object.type === 'chart' ? (objects.get(object.source) as TableObject) : (object as TableObject));
  const unbuiltChain = (object: TableObject): string[] => {
    if (isBuilt(object)) return [];
    const chain: string[] = [];
    for (const input of object.inputs) for (const id of unbuiltChain(objects.get(input) as TableObject)) if (!chain.includes(id)) chain.push(id);
    chain.push(object.id);
    return chain;
  };
  // Excel and Power BI show an empty cell where SQL shows NULL.
  const spreadsheetLesson = rawObjects.some((o) => (o as Json)?.type === 'code' && ['excel', 'dax'].includes((o as Json).language as string));
  for (const object of objects.values())
    if (object.type === 'table' && (spreadsheetLesson || object.look === 'sheet')) object.blanks = true;
  // A snapshot or compare shows final results: every computed table is built
  // up front, scenes only point at things, and nothing samples or draws.
  let compare: Compare | undefined;
  if (flat) {
    for (const object of objects.values()) {
      if (object.type === 'dist' || object.type === 'custom' || object.type === 'three')
        throw new KitError(`objects`, `"${object.id}" (${object.type}) plays over time; use a walkthrough for it`);
      if (object.type === 'table' && object.derive) built.add(object.id);
    }
    if (format === 'compare') compare = compareOf(root.compare, objects, { record, list, text, get });
  }
  const extremeRows = (data: Table, col: string, pick: 'max' | 'min', path: string, token: string) => {
    const ci = columnIndex(data, col, path);
    const numbers = data.rows.map((r) => r.cells[ci]).filter((v): v is number => typeof v === 'number');
    if (!numbers.length) throw new KitError(path, `${token}: "${col}" has no numbers to compare`);
    const best = pick === 'max' ? Math.max(...numbers) : Math.min(...numbers);
    return data.rows.filter((r) => r.cells[ci] === best);
  };
  /** One column of the given rows as caption text (distinct values joined, a missing value as NULL or blank). */
  const cellText = (table: TableObject, rows: Table['rows'], col: string, path: string) => {
    const ci = columnIndex(table.data, col, path);
    const cells = rows.map((row) => (row.cells[ci] === null ? (table.blanks ? 'blank' : 'NULL') : formatCell(row.cells[ci])));
    return [...new Set(cells)].join(' and ');
  };
  /** Placeholders in a caption or the takeaway, against tables built so far. */
  const expand = (raw: string, path: string, isReady: (id: string) => boolean) => {
    const builtTable = (id: string, token: string, source = false) => {
      const table = objects.get(id);
      if (!table || table.type !== 'table' || (!table.derive && !source)) throw new KitError(path, `${token} needs a computed table`);
      if (table.derive && !isReady(id)) throw new KitError(path, `${token} is used before "${id}" is built`);
      return table;
    };
    // One pass over the original text: an inserted cell is never read again as a placeholder.
    return raw.replace(PLACEHOLDER, (token, ...g: (string | undefined)[]) => {
      if (!kit.features.has('placeholders'))
        throw new KitError(path, `${kit.missing(`${token}`, { feature: 'placeholders' })}; write the text without placeholders`);
      const [rowsId, diffA, diffB, valueId, valueCol, label, rowId, rowCol, n, pick, extremeId, extremeCol, by] = g;
      // {rows:table}: the row count of a built table, or of a source table.
      if (rowsId) return String(builtTable(rowsId, token, true).data.rows.length);
      // {diff:a:b}: how many rows of a that b does not have (by the source rows they come from).
      if (diffA && diffB) {
        builtTable(diffA, token);
        builtTable(diffB, token);
        return String(rowsOnlyIn(objects, diffA, diffB));
      }
      // {value:table:column:row}: a computed cell, so the text's numbers always match the table.
      // The row is always the one whose first cell reads `row` (case ignored), so a label like "#2" keeps its meaning.
      if (valueId && valueCol && label !== undefined) {
        const table = builtTable(valueId, token);
        const wanted = label.trim().toLowerCase();
        // A row number on a one-row table (a total) can only mean that row.
        const row = table.data.rows.find((r) => formatCell(r.cells[0]).toLowerCase() === wanted) ?? (table.data.rows.length === 1 && /^\d+$/.test(wanted) ? table.data.rows[0] : undefined);
        if (!row)
          throw new KitError(
            path,
            `${token}: no row of "${valueId}" starts with "${label}"; rows start with ${table.data.rows.slice(0, 8).map((r) => formatCell(r.cells[0])).join(', ')} (use {row:${valueId}:${valueCol}:n} for the nth row, {max:${valueId}:${valueCol}:column} or {min:...} for the highest or lowest)`,
          );
        return cellText(table, [row], valueCol, path);
      }
      // {row:table:column:n}: the cell of the nth row (from 1).
      if (rowId && rowCol && n) {
        const table = builtTable(rowId, token);
        const row = table.data.rows[Number(n) - 1];
        if (!row) throw new KitError(path, `${token}: there is no row ${n}; "${rowId}" has ${table.data.rows.length} rows (counting from 1)`);
        return cellText(table, [row], rowCol, path);
      }
      // {max:table:column:by} / {min:...}: the cell of the row with the highest or lowest `by` (every tied row), so
      // "which month was best" is computed, never typed.
      const table = builtTable(extremeId as string, token);
      return cellText(table, extremeRows(table.data, by as string, pick as 'max' | 'min', path, token), extremeCol as string, path);
    });
  };
  /** Narration (a why, a note, the notes): placeholders filled in against the tables built so far, then held to its limit. */
  const narrated = (raw: unknown, path: string, max: number) => {
    const value = expand(text(raw, path, max + 40), path, (id) => built.has(id));
    if ([...value].length > max) throw new KitError(path, `longer than ${max} characters`);
    return value;
  };
  // Every computed table is built up front in a compare, so a side's why sees them all.
  compare?.sides.forEach((side, s) => side.why !== undefined && (side.why = narrated(side.why, `compare.sides.${s}.why`, LIMITS.sideWhy)));
  const sceneRange = format === 'walkthrough' ? LIMITS.scenes : format === 'film' ? LIMITS.film.scenes : format === 'snapshot' || format === 'explorer' ? { min: 1, max: 1 } : { min: 0, max: 3 };
  const rawScenes = root.scenes === undefined ? [] : list(root.scenes, 'scenes', sceneRange.min, sceneRange.max);
  const pointing = ['highlight', 'note', 'lines', 'focus', 'clear'];
  const scenes = rawScenes.map((raw, s): Scene => {
    const at = `scenes.${s}`;
    const o = record(raw, at, ['caption', 'show', 'actions'], ['title', 'layout', 'hold', 'answer', 'why']);
    const show = unique(list(o.show, `${at}.show`, 1, LIMITS.sceneShow).map((id, i) => get(id, `${at}.show.${i}`).id), `${at}.show`);
    // A compare draws only its inputs and sides; a point can't show anything else.
    if (compare) {
      const placed = new Set([...compare.inputs, ...compare.sides.flatMap((side) => side.show)]);
      show.forEach((id, i) => {
        if (!placed.has(id)) throw new KitError(`${at}.show.${i}`, `"${id}" is not on the page; a compare point shows objects placed in compare.inputs or a side's show`);
      });
    }
    const visible = new Set(show);
    let callCount = 0;
    const actions = list(o.actions, `${at}.actions`, 0, LIMITS.sceneActions).map((rawInput, a) => {
      const ap = `${at}.actions.${a}`;
      // An action's narration is read here and checked once the action has compiled (a build's say sees its result).
      const object = rawInput !== null && typeof rawInput === 'object' && !Array.isArray(rawInput) ? (rawInput as Json) : undefined;
      const { say: rawSay, ...rest } = object ?? {};
      const action = actionOf(object ? rest : rawInput, ap);
      if (rawSay === undefined) return action;
      const say = expand(text(rawSay, `${ap}.say`, LIMITS.say + 40), `${ap}.say`, (id) => built.has(id));
      if ([...say].length > LIMITS.say) throw new KitError(`${ap}.say`, `longer than ${LIMITS.say} characters; narrate in one short sentence`);
      // A flat format drops a build of a result already shown; its narration stays, as a line of its own.
      if (!action) return { do: 'say' as const, say, ms: 0, beats: 0 };
      const read = readMs(say);
      return { ...action, say, read, ms: action.ms + read };
    }).filter((action) => action !== undefined);
    function actionOf(rawAction: unknown, ap: string) {
      const kind = oneOf((rawAction as Json)?.do, `${ap}.do`, ['highlight', 'clear', 'build', 'lines', 'note', 'focus', 'sample', 'fit', 'call'] as const);
      if (!kit.actions.has(kind)) throw new KitError(`${ap}.do`, kit.missing(`"${kind}"`, { action: kind }));
      // In a snapshot or compare every result is already built: building one on screen changes nothing.
      if (flat && kind === 'build') {
        const target = get((rawAction as Json).target, `${ap}.target`, ['table', 'chart']);
        if (visible.has(target.id)) return undefined;
      }
      if (flat && !pointing.includes(kind))
        throw new KitError(`${ap}.do`, `a ${format} shows final results; its scenes only highlight, note, focus or clear (not "${kind}")`);
      const needVisible = (id: string, path: string) => {
        if (!visible.has(id)) throw new KitError(path, `"${id}" is not in this scene's show list`);
      };
      const tone = (v: unknown, path: string, fallback: Tone = 'accent') => (v === undefined ? fallback : oneOf(v, path, TONES));
      switch (kind) {
        case 'highlight': {
          const h = record(rawAction, ap, ['do', 'target', 'tone'], ['rows', 'where', 'columns', 'max', 'min']);
          const selectors = ['rows', 'where', 'columns', 'max', 'min'].filter((k) => h[k] !== undefined);
          if (selectors.length !== 1) throw new KitError(ap, 'give exactly one of rows, where, columns, max or min');
          const shown = get(h.target, `${ap}.target`, ['table', 'chart']);
          needVisible(shown.id, `${ap}.target`);
          const table = dataOf(shown);
          if (!isBuilt(table)) throw new KitError(`${ap}.target`, `"${table.id}" is not built yet; build it first`);
          const t = tone(h.tone, `${ap}.tone`);
          if (h.columns !== undefined && shown.type === 'chart') throw new KitError(`${ap}.columns`, 'a chart highlights rows (its points); use rows or where');
          if (h.columns !== undefined) {
            const columns = list(h.columns, `${ap}.columns`, 1, LIMITS.derived.columns).map(
              (c, i) => table.data.columns[columnIndex(table.data, columnRef(c, `${ap}.columns.${i}`), `${ap}.columns.${i}`)].name,
            );
            return { do: kind, target: table.id, columns, tone: t, ms: ACTION_MS.highlight, beats: 1 };
          }
          if (h.max !== undefined || h.min !== undefined) {
            const pick = h.max !== undefined ? 'max' : 'min';
            const rows = extremeRows(table.data, columnRef(h[pick], `${ap}.${pick}`), pick, `${ap}.${pick}`, `"${pick}"`);
            return { do: kind, target: shown.id, keys: rows.map((row) => row.key), tone: t, ms: ACTION_MS.highlight, beats: 1 };
          }
          if (h.rows !== undefined) {
            const indexes = list(h.rows, `${ap}.rows`, 1, LIMITS.derived.rows).map((r, i) => int(r, `${ap}.rows.${i}`, 0, table.data.rows.length - 1));
            return { do: kind, target: shown.id, keys: indexes.map((i) => table.data.rows[i].key), tone: t, ms: ACTION_MS.highlight, beats: 1 };
          }
          const w = where(h.where, `${ap}.where`);
          checkWhere(table.data, w, `${ap}.where`);
          if (leaves(w) > LIMITS.predicate.leaves) throw new KitError(`${ap}.where`, `more than ${LIMITS.predicate.leaves} conditions`);
          return { do: kind, target: shown.id, keys: table.data.rows.filter((row) => evaluate(table.data, row, w) === true).map((row) => row.key), tone: t, ms: ACTION_MS.highlight, beats: 1 };
        }
        case 'clear': {
          const c = record(rawAction, ap, ['do'], ['target']);
          const target = c.target === undefined ? undefined : get(c.target, `${ap}.target`).id;
          return { do: kind, ...(target && { target }), ms: ACTION_MS.clear, beats: 1 };
        }
        case 'build': {
          const b = record(rawAction, ap, ['do', 'target'], ['mode']);
          const subject = get(b.target, `${ap}.target`, ['table', 'chart']);
          const chartTarget = subject.type === 'chart';
          const table = dataOf(subject);
          // A source table (or a chart of one) is already complete: building it just brings it into focus.
          if (!table.derive) {
            needVisible(subject.id, `${ap}.target`);
            return { do: 'focus' as const, target: subject.id, ms: ACTION_MS.focus, beats: 1 };
          }
          const mode = b.mode === undefined ? 'all' : oneOf(b.mode, `${ap}.mode`, ['all', 'stepwise'] as const);
          if (!visible.has(subject.id)) {
            visible.add(subject.id);
            if (visible.size > LIMITS.sceneShow) throw new KitError(`${ap}.target`, `building "${subject.id}" would show more than ${LIMITS.sceneShow} objects; add it to show instead of another`);
          }
          const chain = unbuiltChain(table);
          // Building it again means "show it again": focus it rather than reject the page.
          if (!chain.length) return { do: 'focus' as const, target: subject.id, ms: ACTION_MS.focus, beats: 1 };
          let beats = 0;
          let ms = 0;
          // Budgeted from the same motion constants the player animates with
          // (core/timing.ts), so the budget bounds what actually plays.
          // What each frame shows as the chain runs, mirroring the player: a
          // step runs in its own card when that card is on screen, otherwise in
          // the target's, and plays its input arriving whenever that frame
          // isn't already showing the input.
          const shown = new Map<string, string>();
          for (const id of chain) {
            const step = objects.get(id) as TableObject;
            // Building a chart runs the steps whose tables are on screen; the
            // rest are computed silently and the chart draws the result.
            const frame = visible.has(id) ? id : chartTarget ? undefined : table.id;
            const op = step.derive!.op;
            if (frame === undefined) {
              built.add(id);
              continue;
            }
            // A film shows each step and its inputs on the way, so they too stay small.
            if (format === 'film') for (const shown of [id, ...step.inputs]) filmTable(objects.get(shown)!, `${ap}.target`, `while building "${subject.id}", `);
            if (mode === 'stepwise' && (op === 'join' || op === 'cross')) {
              const left = objects.get(step.inputs[0]) as TableObject;
              const results = new Map<string, number>();
              let tail = 0;
              for (const row of step.data.rows) {
                if (row.side === 'right') tail++;
                else results.set(row.from[0], (results.get(row.from[0]) ?? 0) + 1);
              }
              beats += left.data.rows.length + (tail ? 1 : 0);
              for (const row of left.data.rows) ms += joinBeatMs(results.get(row.key) ?? 0);
              if (tail) ms += joinTailMs(tail);
            } else if (op === 'join' || op === 'cross' || op === 'union' || op === 'union_all') {
              beats += 1;
              ms += morphMs();
            } else {
              beats += 1;
              if (shown.get(frame) !== step.inputs[0]) ms += morphMs() + MOTION.inputPause;
              if (op === 'filter') ms += verdictMs((objects.get(step.inputs[0]) as TableObject).data.rows.length);
              if (op === 'compute') ms += computeMs(step.data.rows.length, mode === 'stepwise');
              else ms += morphMs();
              if (op === 'window' && mode === 'stepwise') ms += runningMs(step.data.rows.length);
              if (op === 'group') ms += MOTION.countUp;
            }
            shown.set(frame, id);
            built.add(id);
          }
          // The target ends on its own result (the player's final morph).
          if (!chartTarget && shown.get(table.id) !== table.id) ms += morphMs();
          // Charts on screen draw in once their table is built.
          const charts = [...visible].map((v) => objects.get(v)!).filter((o) => o.type === 'chart' && chain.includes(o.source));
          if (charts.length) {
            ms += MOTION.chartGrow;
            beats += 1;
          }
          return { do: kind, target: subject.id, chain, mode, ms, beats };
        }
        case 'lines': {
          const l = record(rawAction, ap, ['do', 'target', 'lines'], ['tone']);
          const code = get(l.target, `${ap}.target`, ['code']) as CodeObject;
          needVisible(code.id, `${ap}.target`);
          const lines = list(l.lines, `${ap}.lines`, 1, 6).map((n, i) => int(n, `${ap}.lines.${i}`, 1, code.lines.length));
          return { do: kind, target: code.id, lines, tone: tone(l.tone, `${ap}.tone`), ms: ACTION_MS.lines, beats: 1 };
        }
        case 'note': {
          const n = record(rawAction, ap, ['do', 'target', 'text'], ['row', 'column', 'tone', 'max', 'min']);
          if ([n.row, n.max, n.min].filter((v) => v !== undefined).length > 1) throw new KitError(ap, 'give at most one of row, max or min');
          const object = get(n.target, `${ap}.target`);
          needVisible(object.id, `${ap}.target`);
          let key: string | undefined;
          let column: string | undefined;
          if (n.row !== undefined || n.column !== undefined || n.max !== undefined || n.min !== undefined) {
            if (object.type !== 'table' && object.type !== 'chart') throw new KitError(`${ap}.target`, 'row and column notes need a table or chart');
            if (object.type === 'chart' && n.column !== undefined) throw new KitError(`${ap}.column`, 'a chart note points at a row (a bar or point)');
            const table = dataOf(object);
            if (!isBuilt(table)) throw new KitError(`${ap}.target`, `"${table.id}" is not built yet`);
            if (n.row !== undefined) key = table.data.rows[int(n.row, `${ap}.row`, 0, table.data.rows.length - 1)].key;
            const pick = n.max !== undefined ? 'max' : n.min !== undefined ? 'min' : undefined;
            if (pick) key = extremeRows(table.data, columnRef(n[pick], `${ap}.${pick}`), pick, `${ap}.${pick}`, `"${pick}"`)[0].key;
            if (n.column !== undefined)
              column = table.data.columns[columnIndex(table.data, columnRef(n.column, `${ap}.column`), `${ap}.column`)].name;
          }
          return { do: kind, target: object.id, text: narrated(n.text, `${ap}.text`, LIMITS.note), tone: tone(n.tone, `${ap}.tone`, 'warn'), ...(key && { key }), ...(column && { column }), ms: ACTION_MS.note, beats: 1 };
        }
        case 'focus': {
          const f = record(rawAction, ap, ['do', 'target']);
          const object = get(f.target, `${ap}.target`);
          needVisible(object.id, `${ap}.target`);
          return { do: kind, target: object.id, ms: ACTION_MS.focus, beats: 1 };
        }
        case 'sample': {
          const sp = record(rawAction, ap, ['do', 'target', 'n', 'repeats'], ['stat']);
          const dist = get(sp.target, `${ap}.target`, ['dist']) as DistObject;
          needVisible(dist.id, `${ap}.target`);
          const n = int(sp.n, `${ap}.n`, 1, 1_000);
          const repeats = int(sp.repeats, `${ap}.repeats`, 1, 20_000);
          if (n * repeats > LIMITS.dist.drawsPerAction) throw new KitError(ap, `n × repeats exceeds ${LIMITS.dist.drawsPerAction} draws`);
          draws += n * repeats;
          lastSample.set(dist.id, n);
          return { do: kind, target: dist.id, n, repeats, stat: sp.stat === undefined ? (n === 1 ? 'value' : 'mean') : oneOf(sp.stat, `${ap}.stat`, ['mean', 'value'] as const), ms: ACTION_MS.sample, beats: 1 };
        }
        case 'fit': {
          const fp = record(rawAction, ap, ['do', 'target']);
          const dist = get(fp.target, `${ap}.target`, ['dist']) as DistObject;
          needVisible(dist.id, `${ap}.target`);
          if (!lastSample.has(dist.id)) throw new KitError(`${ap}.target`, `sample "${dist.id}" before fitting it`);
          return { do: kind, target: dist.id, ms: ACTION_MS.fit, beats: 1 };
        }
        case 'call': {
          const cp = record(rawAction, ap, ['do', 'target', 'fn'], ['args']);
          const stage = get(cp.target, `${ap}.target`, ['custom', 'three']);
          needVisible(stage.id, `${ap}.target`);
          const fn = pattern(cp.fn, `${ap}.fn`, /^[A-Za-z_$][\w$]{0,39}$/, 'a function name');
          if (cp.args !== undefined && utf8Length(JSON.stringify(cp.args)) > LIMITS.callArgsBytes)
            throw new KitError(`${ap}.args`, `larger than ${LIMITS.callArgsBytes} bytes`);
          if (++callCount > LIMITS.callsPerScene) throw new KitError(ap, `more than ${LIMITS.callsPerScene} calls in one scene`);
          calls.add(fn);
          callOverrunMs += LIMITS.callMs - ACTION_MS.call;
          return { do: kind, target: stage.id, fn, args: cp.args ?? null, ms: ACTION_MS.call, beats: 1 };
        }
      }
    }
    if (draws > LIMITS.dist.drawsPerScript) throw new KitError(at, `the script draws more than ${LIMITS.dist.drawsPerScript} samples in total`);
    const beats = actions.reduce((n, a) => n + a.beats, 0);
    if (beats > LIMITS.sceneBeats) throw new KitError(`${at}.actions`, `${beats} animation steps; at most ${LIMITS.sceneBeats} per scene`);
    // Placeholders count only once their table is built in or before this scene.
    const caption = expand(text(o.caption, `${at}.caption`, LIMITS.caption + 40), `${at}.caption`, (id) => built.has(id));
    if ([...caption].length > LIMITS.caption) throw new KitError(`${at}.caption`, `longer than ${LIMITS.caption} characters`);
    const why = o.why === undefined ? undefined : narrated(o.why, `${at}.why`, LIMITS.why);
    // What moves on screen is always put into words: a played step the script left unnarrated
    // states its last build's computed result (no extra time, so older scripts keep their length).
    const lastBuild = flat || actions.some((action) => 'say' in action) ? undefined : actions.findLast((action) => action.do === 'build');
    if (lastBuild) {
      const object = objects.get(lastBuild.target)!;
      Object.assign(lastBuild, { say: resultSay(objects, (object.type === 'chart' ? objects.get(object.source) : object) as TableObject) });
    }
    // The why is read during the hold, after the caption.
    const hold = o.hold === undefined ? defaultHold(`${caption}${why ?? ''}`) : int(o.hold, `${at}.hold`, LIMITS.hold.min, LIMITS.hold.max);
    const ms = actions.reduce((n, a) => n + a.ms, 0) + hold;
    totalMs += ms;
    const title = o.title === undefined ? `Step ${s + 1}` : text(o.title, `${at}.title`, LIMITS.stepTitle);
    if (format === 'film') filmScene(at, title, caption, [...visible].map((id) => objects.get(id)!), actions.length);
    let answer: Scene['answer'];
    // Only a film shows an answer; elsewhere it is left out rather than sent back.
    if (o.answer !== undefined && format === 'film' && !kit.features.has('answer'))
      throw new KitError(`${at}.answer`, `${kit.missing('a computed answer', { feature: 'answer' })}; say the value in the caption`);
    if (o.answer !== undefined && format === 'film') {
      const a = record(o.answer, `${at}.answer`, ['text'], ['label']);
      const raw = text(a.text, `${at}.answer.text`, 120);
      // Computed only: placeholders, joined by at most a few words or signs ("{min} to {max}"), never a typed number.
      // The whole text: a placeholder, then any number of separator + placeholder; nothing before, after or between.
      if (raw.includes('\0') || !COMPUTED.test(raw.replace(PLACEHOLDER, '\0')))
        throw new KitError(`${at}.answer.text`, `"${raw}" is typed; compute it with placeholders like {rows:t}, joined only by "to", "and", "of", "vs", "/" or "-" (words go in "label")`);
      const value = expand(raw, `${at}.answer.text`, (id) => built.has(id));
      if ([...value].length > LIMITS.film.answer)
        throw new KitError(`${at}.answer.text`, `"${value}" is longer than ${LIMITS.film.answer} characters; an answer is one value`);
      answer = { text: value, ...(a.label !== undefined && { label: text(a.label, `${at}.answer.label`, 24) }) };
    }
    return {
      title,
      caption,
      show: [...visible],
      layout: o.layout === undefined ? 'auto' : oneOf(o.layout, `${at}.layout`, ['auto', 'row', 'stack'] as const),
      actions,
      hold,
      ms,
      ...(answer && { answer }),
      ...(why && { why }),
    };
  });
  // The takeaway is read after the last scene, so it sees every table built by then.
  const takeaway = narrated(root.takeaway, 'takeaway', LIMITS.takeaway);
  // The notes: key ideas and a pitfall, read after the last scene like the takeaway.
  const ideas = root.ideas === undefined ? undefined : list(root.ideas, 'ideas', LIMITS.ideas.min, LIMITS.ideas.max).map((idea, i) => narrated(idea, `ideas.${i}`, LIMITS.ideas.text));
  const pitfall = root.pitfall === undefined ? undefined : narrated(root.pitfall, 'pitfall', LIMITS.pitfall);
  if (root.facts !== undefined && format !== 'snapshot' && format !== 'explorer') throw new KitError('facts', 'only a snapshot or an explorer has facts');
  const facts = root.facts === undefined ? undefined : list(root.facts, 'facts', 1, LIMITS.facts.max).map((raw, i) => {
    const f = record(raw, `facts.${i}`, ['label', 'text']);
    const value = text(f.text, `facts.${i}.text`, 120);
    if (value.includes('\0') || !COMPUTED.test(value.replace(PLACEHOLDER, '\0')))
      throw new KitError(`facts.${i}.text`, `"${value}" is typed; compute it with a placeholder like {max:t:col:by} or {rows:t} (words go in "label")`);
    const shown = expand(value, `facts.${i}.text`, (id) => built.has(id));
    if ([...shown].length > LIMITS.film.answer) throw new KitError(`facts.${i}.text`, `"${shown}" is longer than ${LIMITS.film.answer} characters; a fact is one value`);
    return { label: text(f.label, `facts.${i}.label`, LIMITS.facts.label), text: shown };
  });
  if (totalMs > LIMITS.totalMs) throw new KitError('scenes', `the presentation runs ${Math.round(totalMs / 1000)} s; at most ${LIMITS.totalMs / 1000} s`);
  if (totalMs + callOverrunMs > LIMITS.totalMs)
    throw new KitError('scenes', `with every call at its ${LIMITS.callMs / 1000} s maximum the presentation could run ${Math.round((totalMs + callOverrunMs) / 1000)} s; at most ${LIMITS.totalMs / 1000} s: use fewer calls or shorter holds`);
  return {
    title: text(root.title, 'title', LIMITS.title),
    takeaway,
    objects,
    scenes,
    totalMs,
    calls,
    three,
    ...(root.vary !== undefined && { vary: varyOf(root, objects, format === 'explorer' ? scenes[0] : undefined) }),
    format,
    ...(compare && { compare }),
    ...(ideas && { ideas }),
    ...(pitfall && { pitfall }),
    ...(facts && { facts }),
  };
}

/** A build's result in words, from computed counts only: the narration when a script gives none. */
function resultSay(objects: Map<string, KitObject>, table: TableObject) {
  const d = table.derive!;
  const count = (n: number, one = 'row', many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const out = table.data.rows.length;
  const before = (objects.get(table.inputs[0]) as TableObject).data.rows.length;
  switch (d.op) {
    case 'filter':
      return `${out} of ${count(before)} pass; ${before - out} dropped.`;
    case 'group': {
      // `out` counts what is left after HAVING; the words never claim more than that.
      if (!d.by.length) {
        if (!d.having) return `${count(before)} collapse into one row.`;
        return out ? `${count(before)} collapse into one row, which passes HAVING.` : 'HAVING removes the one total row: 0 rows.';
      }
      if (!d.having) return `${count(before)} become ${count(out, 'group')}, one row each.`;
      return `${count(before)} are grouped; ${count(out, 'group')} ${out === 1 ? 'passes' : 'pass'} HAVING.`;
    }
    case 'join':
      return `The ${d.kind.toUpperCase()} JOIN on ${d.on[0]} = ${d.on[1]} gives ${count(out)}.`;
    case 'limit':
      return `Only the first ${count(out)} are kept.`;
    case 'distinct':
      return `${count(before)} become ${count(out, 'distinct row')}.`;
    case 'compute':
    case 'rank':
    case 'window':
      return `Each row gets its ${d.as}.`;
    default:
      return `${table.title}: ${count(out)}.`;
  }
}

/** A table a film shows stays small enough to read at a glance. */
function filmTable(table: KitObject, at: string, how = '') {
  const f = LIMITS.film;
  if (table.type === 'table' && (table.data.rows.length > f.rows || table.data.columns.length > f.columns))
    throw new KitError(at, `${how}"${table.id}" has ${table.data.rows.length} rows and ${table.data.columns.length} columns; a film shows at most ${f.rows} rows and ${f.columns} columns, inputs included: trim ${table.derive ? 'its source tables' : 'it'} with "columns" and "rows", or type fewer`);
}

/**
 * A film shows one idea per scene, so the learner can watch without reading
 * much: one visual and at most a short piece of code, a short headline and
 * caption, small tables and few actions.
 */
function filmScene(at: string, title: string, caption: string, shown: KitObject[], actions: number) {
  const f = LIMITS.film;
  const visuals = shown.filter((object) => object.type !== 'code');
  const code = shown.filter((object) => object.type === 'code') as CodeObject[];
  if (!visuals.length || visuals.length > f.visuals || code.length > 1)
    throw new KitError(`${at}.show`, `a film scene shows 1 or ${f.visuals} visuals (an input and its result) and at most one code object, not ${shown.map((object) => `"${object.id}"`).join(', ')}; split it into scenes`);
  if (code[0] && code[0].lines.length > f.codeLines) throw new KitError(`${at}.show`, `"${code[0].id}" has ${code[0].lines.length} lines; film code is at most ${f.codeLines} lines`);
  for (const visual of visuals) filmTable(visual, `${at}.show`);
  if ([...title].length > f.title) throw new KitError(`${at}.title`, `longer than ${f.title} characters; a film headline is a few words`);
  if ([...caption].length > f.caption) throw new KitError(`${at}.caption`, `longer than ${f.caption} characters (one short line)`);
  if (actions > f.actions) throw new KitError(`${at}.actions`, `${actions} actions; a film scene has at most ${f.actions}`);
}

const VARY_LABELS: Record<VaryField, string> = { kind: 'Join type', 'where.value': 'Filter value', n: 'Rows kept', 'by.0.dir': 'Sort order' };
const VARY_OPS: Record<VaryField, Derive['op']> = { kind: 'join', 'where.value': 'filter', n: 'limit', 'by.0.dir': 'sort' };

/**
 * Compiles every option of the "try it" control; any option that fails rejects
 * the page. An explorer's options also get their own facts and caption, and
 * the rows each adds or removes against the script's own option.
 */
function varyOf(root: Json, objects: Map<string, KitObject>, explorer?: Scene): Vary {
  const v = record(root.vary, 'vary', ['target', 'field', 'options'], ['label']);
  const target = pattern(v.target, 'vary.target', ID, 'a table id');
  const object = objects.get(target);
  if (object?.type !== 'table' || !object.derive) throw new KitError('vary.target', `"${target}" is not a computed table`);
  const field = oneOf(v.field, 'vary.field', VARY_FIELDS);
  const d = object.derive;
  if (d.op !== VARY_OPS[field]) throw new KitError('vary.field', `${field} applies to a ${VARY_OPS[field]} step; "${target}" is a ${d.op}`);
  if (field === 'where.value' && (!('col' in (d as { where: Where }).where) || !('value' in (d as { where: Where }).where) || Array.isArray(((d as { where: Where }).where as { value: unknown }).value)))
    throw new KitError('vary.field', 'where.value needs a filter with one simple condition, like { "col", "op": ">", "value" }');
  const options = list(v.options, 'vary.options', 2, 4).map((o, i) => cell(o, `vary.options.${i}`));
  unique(options.map((o) => JSON.stringify(o)), 'vary.options');
  // The condition a filter's value sits in: a one-item all/any group is that item, as `where` compiles it.
  const single = (w: Json): Json => {
    const items = (w.all ?? w.any) as Json[] | undefined;
    return Array.isArray(items) && items.length === 1 ? single(items[0]) : w;
  };
  // The value the script uses now, read back from the raw script (the field's path).
  const rawObject = (root.objects as Json[]).find((o) => o?.id === target) as Json;
  const read = (derive: Json): unknown => (field === 'kind' ? derive.kind : field === 'n' ? derive.n : field === 'by.0.dir' ? (derive.by as Json[])[0].dir : single(derive.where as Json).value);
  const current = JSON.stringify(read(rawObject.derive as Json));
  const selected = options.findIndex((o) => JSON.stringify(o) === current);
  if (selected < 0) throw new KitError('vary.options', `include the value the script uses (${current})`);
  // An explorer shows the varied table, or a chart of it, in its scene.
  if (explorer && !explorer.show.some((id) => id === target || (objects.get(id)?.type === 'chart' && (objects.get(id) as { source: string }).source === target)))
    throw new KitError('scenes.0.show', `an explorer's scene shows "${target}" (the vary target) or a chart of it`);
  // Row identities (their source rows), to count what each option adds and removes.
  const own = [...identities(objects, target).values()];
  return {
    target,
    field,
    label: v.label === undefined ? VARY_LABELS[field] : text(v.label, 'vary.label', 30),
    selected,
    options: options.map((value, i) => {
      // A variant is the same objects with one field changed, compiled on
      // its own (scenes reduced to showing the target, since captions and
      // highlights describe the original).
      // Compiled as a walkthrough: only its tables are used.
      // An explorer's variant is a snapshot keeping its facts and narration
      // (caption, why, takeaway, ideas, pitfall), so their placeholders are
      // computed for this option.
      const variant = JSON.parse(
        JSON.stringify(explorer ? { ...root, vary: undefined, format: 'snapshot' } : { ...root, vary: undefined, format: undefined, ideas: undefined, pitfall: undefined }),
      ) as Json;
      const derive = ((variant.objects as Json[]).find((o) => o?.id === target) as Json).derive as Json;
      if (field === 'kind') derive.kind = value;
      else if (field === 'n') derive.n = value;
      else if (field === 'by.0.dir') (derive.by as Json[])[0].dir = value;
      else single(derive.where as Json).value = value;
      // Text describes the original, so the variant gets neutral text: its placeholders were checked once already.
      const rawScene = (root.scenes as Json[])[0] as Json | undefined;
      if (explorer) variant.scenes = [{ caption: rawScene?.caption, ...(rawScene?.why !== undefined && { why: rawScene.why }), show: [target], actions: [] }];
      else {
        variant.scenes = [0, 1].map(() => ({ caption: 'Variant', show: [target], actions: [] }));
        variant.takeaway = 'Variant';
      }
      let compiledVariant: CompiledScript;
      try {
        compiledVariant = compile(variant);
      } catch (error) {
        if (error instanceof KitError) throw new KitError(`vary.options.${i}`, `with ${JSON.stringify(value)}: ${error.message}`);
        throw error;
      }
      const tables = new Map<string, Table>();
      for (const [id, o] of compiledVariant.objects) if (o.type === 'table' && o.derive) tables.set(id, o.data);
      const label = typeof value === 'string' ? (field === 'kind' || field === 'by.0.dir' ? value.toUpperCase() : value) : value === null ? 'NULL' : String(value);
      if (!explorer) return { value, label, tables };
      // Rows matched by identity, counting duplicates: what this option adds and drops.
      const left = [...own];
      const added: string[] = [];
      for (const [key, id] of identities(compiledVariant.objects, target)) {
        const at = left.indexOf(id);
        if (at >= 0) left.splice(at, 1);
        else added.push(key);
      }
      return {
        value,
        label,
        tables,
        ...(compiledVariant.facts && { facts: compiledVariant.facts }),
        caption: compiledVariant.scenes[0].caption,
        takeaway: compiledVariant.takeaway,
        // Declared text stays, even empty (a blank cell): the view hides it rather than keep another option's.
        ...(rawScene?.why !== undefined && { why: compiledVariant.scenes[0].why ?? '' }),
        ...(compiledVariant.ideas && { ideas: compiledVariant.ideas }),
        ...(root.pitfall !== undefined && { pitfall: compiledVariant.pitfall ?? '' }),
        added: i === selected ? [] : added,
        removed: i === selected ? 0 : left.length,
      };
    }),
  };
}
