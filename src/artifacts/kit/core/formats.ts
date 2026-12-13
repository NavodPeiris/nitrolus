/**
 * Formats other than the step-by-step walkthrough. A "compare" shows two or
 * three results of the same inputs side by side; which rows differ is
 * computed here from row provenance, never written by the model.
 *
 * A row's identity is the set of source rows it came from (its `from` keys,
 * followed back through every derive step), so the INNER and LEFT JOIN rows
 * for the same employee and department are the same row, and a LEFT JOIN
 * row with no department is a row the INNER JOIN does not have.
 */
import { KitError, LIMITS } from './limits.js';
import { columnIndex, type Cell, type Row, type Table } from './sql.js';
import type { KitObject, TableObject } from './scene.js';

export const FORMATS = ['walkthrough', 'film', 'compare', 'snapshot', 'explorer'] as const;
export type Format = (typeof FORMATS)[number];

export type CompareSide = {
  label: string;
  /** Why this side's rows differ from the others, in a sentence. */
  why?: string;
  /** Objects on this side (a result table or chart, and optionally its code). */
  show: string[];
  /** The table whose rows are compared. */
  table: string;
  /** Row key → labels of the other sides that lack that row. */
  missing: Record<string, string[]>;
  /** Row key → columns whose value differs on another side that has the row. */
  changed: Record<string, string[]>;
};
export type Compare = { inputs: string[]; sides: CompareSide[] };

/** Row key → identity (sorted source row keys), for one table. */
export function identities(objects: Map<string, KitObject>, tableId: string): Map<string, string> {
  return memoized(objects, `i${tableId}`, () => {
    const table = objects.get(tableId) as TableObject;
    const result = new Map<string, string>();
    const inputs = table.inputs.map((id) => identities(objects, id));
    for (const row of table.data.rows) {
      const sources = new Set<string>();
      for (const key of row.from)
        for (const ids of inputs) {
          const id = ids.get(key);
          if (id !== undefined) {
            for (const part of id.split('\u0000')) if (part) sources.add(part);
            break;
          }
        }
      result.set(row.key, table.derive ? [...sources].sort().join('\u0000') : row.key);
    }
    return result;
  });
}

const bare = (name: string) => name.slice(name.indexOf('.') + 1);

/**
 * Which column of `b` holds each column of `a`, one to one. Exact names pair
 * first; then a column pairs by its bare name (e.name with name) only when
 * exactly one free column of `b` and one unpaired column of `a` have it. When
 * each side has exactly one column the other lacks (RANK's `rank` and
 * DENSE_RANK's `dense_rank`), those two are the computed result and pair with
 * each other. Any other mismatch, a different column count included, is
 * rejected: a column left out or read twice would make rows look the same
 * when they are not.
 */
export function columnPairs(a: { id: string; data: Table }, b: { id: string; data: Table }, at: string): number[] {
  const pairs = a.data.columns.map(() => -1);
  const taken = new Set<number>();
  a.data.columns.forEach((column, i) => {
    const j = b.data.columns.findIndex((other) => other.name === column.name);
    if (j >= 0) {
      pairs[i] = j;
      taken.add(j);
    }
  });
  a.data.columns.forEach((column, i) => {
    if (pairs[i] >= 0) return;
    const name = bare(column.name);
    const free = b.data.columns.flatMap((other, j) => (!taken.has(j) && bare(other.name) === name ? [j] : []));
    const rivals = a.data.columns.filter((other, k) => pairs[k] < 0 && bare(other.name) === name).length;
    if (free.length === 1 && rivals === 1) {
      pairs[i] = free[0];
      taken.add(free[0]);
    }
  });
  const onlyA = pairs.flatMap((p, i) => (p < 0 ? [i] : []));
  const onlyB = b.data.columns.flatMap((_, i) => (taken.has(i) ? [] : [i]));
  if (!onlyA.length && !onlyB.length) return pairs;
  const numeric = (t: string) => t === 'int' || t === 'number';
  const kind = (t: Table, i: number) => (numeric(t.columns[i].type) ? 'number' : t.columns[i].type);
  if (onlyA.length === 1 && onlyB.length === 1 && kind(a.data, onlyA[0]) === kind(b.data, onlyB[0])) {
    pairs[onlyA[0]] = onlyB[0];
    return pairs;
  }
  const names = (t: Table, list: number[]) => list.map((i) => `"${bare(t.columns[i].name)}"`).join(', ');
  const detail = [onlyA.length && `"${a.id}" has ${names(a.data, onlyA)}`, onlyB.length && `"${b.id}" has ${names(b.data, onlyB)}`].filter(Boolean).join('; ');
  throw new KitError(at, `the sides' columns differ (${detail}); compare results with the same columns, naming the computed column the same on every side (for example "as": "position")`);
}

/** Row identity → that table's rows with it, in order (duplicates are separate occurrences). */
function buckets(data: Table, ids: Map<string, string>) {
  const out = new Map<string, Row[]>();
  for (const row of data.rows) {
    const id = ids.get(row.key)!;
    const list = out.get(id);
    if (list) list.push(row);
    else out.set(id, [row]);
  }
  return out;
}

/**
 * Pairs each row of `a` with at most one row of `b` of the same identity,
 * occurrence by occurrence: equal rows first, then the rest in order. A
 * UNION ALL's second copy of a row has no partner in the UNION.
 */
function match(a: Map<string, Row[]>, b: Map<string, Row[]>, same: (x: Row, y: Row) => boolean) {
  const partner = new Map<string, Row>();
  for (const [id, rows] of a) {
    const free = [...(b.get(id) ?? [])];
    const left: Row[] = [];
    for (const row of rows) {
      const i = free.findIndex((other) => same(row, other));
      if (i >= 0) partner.set(row.key, free.splice(i, 1)[0]);
      else left.push(row);
    }
    for (const row of left) if (free.length) partner.set(row.key, free.shift()!);
  }
  return partner;
}

/**
 * Two cells hold the same value: exact and typed, never by how they display.
 * A SQL NULL differs from the text "NULL", and 0.001 from 0.002 even where
 * both are shown rounded. Both sides are computed by the same engine from the
 * same inputs, so equal results are equal exactly and need no tolerance.
 */
const sameCell = (x: Cell, y: Cell) => x === y || (typeof x === 'number' && typeof y === 'number' && Number.isNaN(x) && Number.isNaN(y));

type Side = { id: string; data: Table };
const sideOf = (objects: Map<string, KitObject>, id: string): Side => ({ id, data: (objects.get(id) as TableObject).data });

/**
 * Per compilation, by key: "i" + a table's row identities, "c" + a column's identity, "r" + a relation's token,
 * "j" + an interned text's token.
 */
const identityMemo = new WeakMap<Map<string, KitObject>, Map<string, unknown>>();
/** Looks `key` up in this compilation's memo, computing it once. */
function memoized<T>(objects: Map<string, KitObject>, key: string, make: (memo: Map<string, unknown>) => T): T {
  let memo = identityMemo.get(objects);
  if (!memo) identityMemo.set(objects, (memo = new Map()));
  if (!memo.has(key)) memo.set(key, make(memo));
  return memo.get(key) as T;
}
/** Column `name` of table `id`, as `ident`. */
const identOf = (objects: Map<string, KitObject>, id: string, name: string) => ident(objects, id, columnIndex((objects.get(id) as TableObject).data, name, ''));

/**
 * Which column column `i` of a table is, followed back through the steps that made it, never by what a step or
 * column is called: a source column as "alias.name"; a UNION's column as the list of every source column across the
 * whole tree of set operations, in no order; a copy (select, a compute of one column) as the column it copies; a pivot
 * value column as the pivot and the value it spreads (January is January wherever it lands); any other computed column
 * (an expression, a rank, a running total, an aggregate) as its definition over the relation it reads (see `rel`). So
 * home city and work city differ even when both are called "place", and the same RANK over the same filter is one
 * column however the steps are named.
 */
function ident(objects: Map<string, KitObject>, id: string, i: number): string {
  return memoized(objects, `c${id}#${i}`, () => {
    const table = objects.get(id) as TableObject;
    const d = table.derive;
    if (!d) return `${table.alias ?? id}.${table.data.columns[i].name}`;
    const [first, second] = table.inputs;
    const input = (objects.get(first) as TableObject).data;
    const width = input.columns.length;
    const of = (ref: string) => identOf(objects, first, ref);
    const own = (tag: unknown = i) => `${rel(objects, id)}#${tag}`;
    switch (d.op) {
      case 'join':
      case 'cross':
        return i < width ? ident(objects, first, i) : ident(objects, second, i - width);
      case 'union':
      case 'union_all':
        return JSON.stringify(
          [...new Set(table.inputs.flatMap((from) => [ident(objects, from, i)].flatMap((v) => (v[0] === '[' ? JSON.parse(v) : v))))].sort(),
        );
      case 'select':
        return of(d.columns[i]);
      case 'group':
        return i < d.by.length ? of(d.by[i]) : own();
      case 'pivot': {
        if (!i) return of(d.rows);
        // Value columns follow the first-seen order of the spread values, which changes with input order.
        const c = columnIndex(input, d.columns, '');
        return own(`v${[...new Set(input.rows.map((row) => JSON.stringify(row.cells[c])))][i - 1]}`);
      }
      case 'compute':
      case 'rank':
      case 'window':
        if (i >= width) return d.op === 'compute' && 'col' in d.expr ? of(d.expr.col) : own();
    }
    return ident(objects, first, i);
  });
}

/**
 * What a table computes, independent of names, as a short token interned per compilation: its step with every input
 * replaced by that input's token, every column reference by `{ref}` of the column it names (`ident`), literals kept as
 * typed data (so the text "id" is never the column id), output names left out and fields in a fixed order. A join key
 * resolves against its own side. Two steps that filter the same source the same way are the same relation; HAVING
 * naming the step's own aggregate reads it by position; IN with one value is "=".
 */
function rel(objects: Map<string, KitObject>, id: string): string {
  return memoized(objects, `r${id}`, (memo) => {
    const table = objects.get(id) as TableObject;
    const d = table.derive;
    // Fields that name columns; every other string in a step is literal data or a setting.
    const refs = (key: string, o: object) => /^(col|by|partitionBy|rows)$/.test(key) || (o === d && (key === 'columns' || (d.op === 'pivot' && key === 'value')));
    const walk = (value: unknown, key = '', having = false): unknown => {
      if (typeof value === 'string') return !key ? value : having ? { own: columnIndex(table.data, value, '') } : { ref: identOf(objects, table.inputs[0], value) };
      if (Array.isArray(value)) return value.map((v) => walk(v, key, having));
      if (!value || typeof value !== 'object') return value;
      let o = value as Record<string, unknown>;
      const one = /^(not_)?in$/.test(`${o.op}`) && (o.value as unknown[]).length === 1;
      if (one) o = { ...o, op: o.op === 'in' ? '=' : '!=', value: (o.value as unknown[])[0] };
      return Object.fromEntries(
        Object.keys(o)
          .sort()
          .map((k) => [
            k,
            // Output names are left out (JSON drops undefined).
            k === 'as'
              ? undefined
              : o === d && /^(source|left|right)$/.test(k)
              ? rel(objects, o[k] as string)
              : o === d && d.op === 'join' && k === 'on'
                ? [identOf(objects, d.left, d.on[0]), identOf(objects, d.right, d.on[1])].map((ref) => ({ ref }))
                : walk(o[k], refs(k, o) ? k : '', having || k === 'having'),
          ]),
      );
    };
    // A UNION is the same relation with its inputs in either order.
    const text = JSON.stringify(!d ? (table.alias ?? id) : d.op.includes('union') ? [d.op, ...table.inputs.map((input) => rel(objects, input)).sort()] : walk(d));
    return memoized(objects, `j${text}`, () => `@${memo.size}`);
  });
}

/**
 * Where a result's rows got their identity, followed back through steps that
 * keep each row (filter, sort, limit, select, compute, rank, window):
 * - "set": a UNION, UNION ALL or DISTINCT, which keeps the first of equal rows,
 *   so X UNION Y and Y UNION X hold the same row from different sources;
 * - a GROUP BY or pivot: a row per key, given as its key columns' names;
 * - "rows": a source table or a join, where which source row a result row
 *   came from is the lesson, even when an input was a set operation's result.
 */
function origin(objects: Map<string, KitObject>, id: string): 'set' | 'rows' | [string, string][] {
  const table = objects.get(id) as TableObject;
  const op = table.derive?.op ?? '';
  if (['filter', 'sort', 'limit', 'select', 'compute', 'rank', 'window'].includes(op)) return origin(objects, table.inputs[0]);
  if (op === 'group' || op === 'pivot')
    return table.data.columns.slice(0, op === 'pivot' ? 1 : (table.derive as { by: string[] }).by.length).map(({ name }, i) => [name, ident(objects, id, i)]);
  return ['union', 'union_all', 'distinct'].includes(op) ? 'set' : 'rows';
}

/**
 * Pairs the rows of two results one to one, the single matching that badges,
 * row marks, chart points and {diff} all read. Rows first pair by provenance
 * (`match`). When both results got their rows the same way (see `origin`), a
 * row still alone then pairs with the other result's row of equal values (a
 * set's rows) or of the same group key (a group's, whose totals may differ:
 * WHERE before GROUP BY against HAVING). Joins and filters pair by provenance
 * only: two employees who are both "Alex" are not the same match.
 * `pairs` is which column of `b` holds each column of `a`; without it (tables
 * with different columns) rows pair by provenance only.
 */
function pairRows(objects: Map<string, KitObject>, a: Side, b: Side, pairs: number[] | undefined) {
  const x = origin(objects, a.id);
  const y = origin(objects, b.id);
  const same = pairs ? (p: Row, q: Row) => a.data.columns.every((_, c) => sameCell(p.cells[c], q.cells[pairs[c]])) : () => false;
  let alike = x === 'set' && y === 'set' ? same : undefined;
  if (Array.isArray(x) && Array.isArray(y)) {
    // Grouped by different columns (home city vs work city): no group is the same one, even when the labels match.
    if (`${x.map((key) => key[1]).sort()}` !== `${y.map((key) => key[1]).sort()}`) return new Map<string, Row>();
    // Each key column of `a` pairs with a key column of `b`; a key dropped by a later select leaves provenance only.
    const keys = x.map(([name]) => a.data.columns.findIndex((column) => column.name === name));
    if (pairs && keys.every((c) => c >= 0 && y.some(([name]) => name === b.data.columns[pairs[c]].name)))
      alike = (p: Row, q: Row) => keys.every((c) => sameCell(p.cells[c], q.cells[pairs[c]]));
  }
  const partner = match(buckets(a.data, identities(objects, a.id)), buckets(b.data, identities(objects, b.id)), same);
  if (alike) {
    const taken = new Set([...partner.values()].map((row) => row.key));
    const free = b.data.rows.filter((row) => !taken.has(row.key));
    for (const row of a.data.rows) {
      if (partner.has(row.key)) continue;
      const i = free.findIndex((other) => alike(row, other));
      if (i >= 0) partner.set(row.key, free.splice(i, 1)[0]);
    }
  }
  return partner;
}

/** Adds `value` to `record[key]` once. */
function add(record: Record<string, string[]>, key: string, value: string) {
  const list = (record[key] ??= []);
  if (!list.includes(value)) list.push(value);
}

/** How each side's rows relate to the other sides' (each pair matched once, so both sides agree). */
function relate(objects: Map<string, KitObject>, sides: { label: string; table: string }[]) {
  const tables = sides.map(({ table }) => sideOf(objects, table));
  const result = tables.map(() => ({ missing: {} as Record<string, string[]>, changed: {} as Record<string, string[]> }));
  for (let i = 0; i < tables.length; i++)
    for (let j = i + 1; j < tables.length; j++) {
      const pairs = columnPairs(tables[i], tables[j], `compare.sides.${j}.show`);
      const partner = pairRows(objects, tables[i], tables[j], pairs);
      const partnered = new Set<string>();
      for (const row of tables[i].data.rows) {
        const found = partner.get(row.key);
        if (!found) {
          add(result[i].missing, row.key, sides[j].label);
          continue;
        }
        partnered.add(found.key);
        tables[i].data.columns.forEach((column, c) => {
          if (sameCell(row.cells[c], found.cells[pairs[c]])) return;
          add(result[i].changed, row.key, column.name);
          add(result[j].changed, found.key, tables[j].data.columns[pairs[c]].name);
        });
      }
      for (const row of tables[j].data.rows) if (!partnered.has(row.key)) add(result[j].missing, row.key, sides[i].label);
    }
  return result;
}

type Json = Record<string, unknown>;
type Helpers = {
  record: (value: unknown, path: string, required: string[], optional?: string[]) => Json;
  list: (value: unknown, path: string, min: number, max: number) => unknown[];
  text: (value: unknown, path: string, max: number) => string;
  get: (id: unknown, path: string, types?: KitObject['type'][]) => KitObject;
};

/** Parses and checks a compare block, then computes how its sides differ. */
export function compareOf(raw: unknown, objects: Map<string, KitObject>, h: Helpers): Compare {
  const c = h.record(raw, 'compare', ['inputs', 'sides']);
  const inputs = h.list(c.inputs, 'compare.inputs', 1, 2).map((id, i) => h.get(id, `compare.inputs.${i}`, ['table']).id);
  const ancestors = (id: string, seen = new Set<string>()): Set<string> => {
    seen.add(id);
    for (const input of (objects.get(id) as TableObject).inputs) ancestors(input, seen);
    return seen;
  };
  const labels = new Set<string>();
  const sides = h.list(c.sides, 'compare.sides', 2, 3).map((rawSide, s) => {
    const at = `compare.sides.${s}`;
    const o = h.record(rawSide, at, ['label', 'show'], ['why']);
    const label = h.text(o.label, `${at}.label`, 40);
    if (labels.has(label.toLowerCase())) throw new KitError(`${at}.label`, `two sides are labelled "${label}"`);
    labels.add(label.toLowerCase());
    const show = h.list(o.show, `${at}.show`, 1, 2).map((id, i) => h.get(id, `${at}.show.${i}`, ['table', 'chart', 'code']).id);
    if (new Set(show).size !== show.length) throw new KitError(`${at}.show`, `"${show[0]}" is listed twice`);
    // One result per side: a table, a chart of it, or both, plus at most its code.
    const results = show.map((id) => objects.get(id)!).filter((object) => object.type !== 'code');
    if (!results.length) throw new KitError(`${at}.show`, 'a side shows its result: a computed table or a chart of one');
    const tableOf = (object: KitObject) => (object.type === 'chart' ? object.source : object.id);
    const table = objects.get(tableOf(results[0])) as TableObject;
    const stray = results.find((object) => tableOf(object) !== table.id);
    if (stray)
      throw new KitError(`${at}.show`, `"${stray.id}" is a second result; a side shows one result (a table, a chart of it, or both) and optionally its code`);
    if (!table.derive) throw new KitError(`${at}.show`, `"${table.id}" is a source table; a side shows a result computed from the inputs`);
    const from = ancestors(table.id);
    for (const input of inputs)
      if (!from.has(input)) throw new KitError(`${at}.show`, `"${table.id}" is not computed from "${input}"; every side is computed from the same inputs`);
    return { label, show, table: table.id, ...(o.why !== undefined && { why: h.text(o.why, `${at}.why`, LIMITS.sideWhy + 40) }) };
  });
  sides.forEach((side, s) => {
    const twin = sides.findIndex((other, o) => o < s && other.table === side.table);
    if (twin >= 0) throw new KitError(`compare.sides.${s}.show`, `"${side.table}" is already the result of side ${twin}; each side shows its own result`);
  });
  const relations = relate(objects, sides);
  return { inputs, sides: sides.map((side, i) => ({ ...side, ...relations[i] })) };
}

/**
 * Rows of `a` that `b` does not have (for a caption's {diff:a:b}), by the same
 * pairing as the compare marks; a duplicate counts once per extra copy.
 */
export function rowsOnlyIn(objects: Map<string, KitObject>, a: string, b: string) {
  const side = (id: string) => sideOf(objects, id);
  let pairs: number[] | undefined;
  try {
    pairs = columnPairs(side(a), side(b), '');
  } catch {
    // Different columns: rows pair by provenance only.
  }
  const partner = pairRows(objects, side(a), side(b), pairs);
  return side(a).data.rows.filter((row) => !partner.has(row.key)).length;
}
