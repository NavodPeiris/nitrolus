/**
 * A bounded subset of PostgreSQL semantics for tables shown in artifacts.
 * Results are computed, never written by the model. Display order follows
 * documented conventions where SQL leaves it unspecified (join: left rows in
 * order with their matches; group: first appearance; ties: input order).
 * Every operation stops with an error at its cap, never a truncated result.
 */
import { KitError, LIMITS } from './limits.js';
import { checkExpr, evalExpr, type Dialect, type Expr } from './expr.js';

export type ColType = 'int' | 'number' | 'text' | 'bool';
export type Cell = string | number | boolean | null;
/** `label`: how the header reads when it differs from the name (a pivot column "East" is named east). */
export type Column = { name: string; type: ColType; label?: string };
/** `from`: the input-row keys a row came from (empty for source rows). */
export type Row = { key: string; from: string[]; cells: Cell[]; side?: "left" | "right" };
export type Table = { columns: Column[]; rows: Row[] };

export type Where =
  | { col: string; op: '=' | '!=' | '<' | '<=' | '>' | '>='; value: Cell }
  | { col: string; op: 'in' | 'not_in'; value: Cell[] }
  | { col: string; op: 'is_null' | 'not_null' }
  | { all: Where[] }
  | { any: Where[] };

export type AggFn = 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max';
export type Agg =
  | { fn: 'count'; col?: string; as: string }
  | { fn: 'count_distinct' | 'sum' | 'avg' | 'min' | 'max'; col: string; as: string };

export type OrderKey = { col: string; dir: 'asc' | 'desc' };

const numeric = (type: ColType) => type === 'int' || type === 'number';
export const compatible = (a: ColType, b: ColType) =>
  a === b || (numeric(a) && numeric(b));

/** Code-point order (= UTF-8 byte order = COLLATE "C"), not UTF-16 units. */
export function compareText(a: string, b: string) {
  const left = a[Symbol.iterator]();
  const right = b[Symbol.iterator]();
  for (;;) {
    const x = left.next();
    const y = right.next();
    if (x.done) return y.done ? 0 : -1;
    if (y.done) return 1;
    const diff = x.value.codePointAt(0)! - y.value.codePointAt(0)!;
    if (diff) return diff < 0 ? -1 : 1;
  }
}

/** Compares two non-null values of compatible types. */
export function compareValues(a: Cell, b: Cell) {
  if (typeof a === 'number' && typeof b === 'number')
    return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'string' && typeof b === 'string') return compareText(a, b);
  return Number(a) - Number(b);
}

/** ORDER BY comparison: ASC puts NULLs last, DESC first (PostgreSQL defaults). */
function compareOrdered(a: Cell, b: Cell, dir: 'asc' | 'desc') {
  if (a === null || b === null) {
    if (a === b) return 0;
    // NULL sorts as larger than every value in both directions.
    const nullLarger = a === null ? 1 : -1;
    return dir === 'asc' ? nullLarger : -nullLarger;
  }
  const result = compareValues(a, b);
  return dir === 'asc' ? result : -result;
}

/**
 * A column by its full name (`e.dept_id`), or by its bare name (`dept_id`)
 * when exactly one column ends with it.
 */
export function columnIndex(table: Table, name: string, path: string) {
  const exact = table.columns.findIndex((column) => column.name === name);
  if (exact >= 0) return exact;
  const suffixed = table.columns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => column.name.endsWith(`.${name}`));
  if (suffixed.length === 1) return suffixed[0].index;
  // SQL identifiers ignore case, and pivot columns are named in lower case
  // (East becomes east): accept a reference that matches one column ignoring case.
  if (!suffixed.length) {
    const lower = name.toLowerCase();
    const folded = table.columns
      .map((column, index) => ({ column: column.name.toLowerCase(), index }))
      .filter(({ column }) => column === lower || column.endsWith(`.${lower}`));
    if (folded.length === 1) return folded[0].index;
    // A pivot column by the header the learner sees ("2024-02" for v2024_02).
    const labelled = table.columns.filter((column) => column.label?.toLowerCase() === lower);
    if (labelled.length === 1) return table.columns.indexOf(labelled[0]);
    suffixed.push(...labelled.map((column) => ({ column, index: table.columns.indexOf(column) })));
  }
  throw new KitError(
    path,
    suffixed.length > 1
      ? `"${name}" is ambiguous; use one of ${suffixed.map(({ column }) => column.name).join(', ')}`
      : `unknown column "${name}"; columns are ${table.columns.map((c) => c.name + (c.label ? ` (${c.label})` : '')).join(', ')}`,
  );
}

/** Checks a predicate against a table's columns (types, arity, depth). */
export function checkWhere(table: Table, where: Where, path: string, depth = 0): number {
  if ('all' in where || 'any' in where) {
    const list = 'all' in where ? where.all : where.any;
    if (depth >= LIMITS.predicate.depth)
      throw new KitError(path, `conditions nest more than ${LIMITS.predicate.depth} levels`);
    return list.reduce(
      (leaves, item, i) =>
        leaves + checkWhere(table, item, `${path}.${'all' in where ? 'all' : 'any'}.${i}`, depth + 1),
      0,
    );
  }
  const index = columnIndex(table, where.col, `${path}.col`);
  const type = table.columns[index].type;
  if (where.op === 'is_null' || where.op === 'not_null') return 1;
  const list = where.op === 'in' || where.op === 'not_in';
  const values = list ? (where.value as Cell[]) : [(where as { value: Cell }).value];
  values.forEach((value, i) => {
    const at = list ? `${path}.value.${i}` : `${path}.value`;
    if (value === null)
      throw new KitError(at, 'compare with NULL using is_null or not_null');
    if (!compatible(type, cellType(value)))
      throw new KitError(at, `a ${cellType(value)} can't be compared with ${where.col} (${type})`);
  });
  return 1;
}

export const cellType = (value: Cell): ColType =>
  typeof value === 'number'
    ? Number.isInteger(value)
      ? 'int'
      : 'number'
    : typeof value === 'boolean'
      ? 'bool'
      : 'text';

/** Three-valued: true, false or null (unknown). */
export function evaluate(table: Table, row: Row, where: Where): boolean | null {
  if ('all' in where) {
    let unknown = false;
    for (const item of where.all) {
      const result = evaluate(table, row, item);
      if (result === false) return false;
      if (result === null) unknown = true;
    }
    return unknown ? null : true;
  }
  if ('any' in where) {
    let unknown = false;
    for (const item of where.any) {
      const result = evaluate(table, row, item);
      if (result === true) return true;
      if (result === null) unknown = true;
    }
    return unknown ? null : false;
  }
  // Same resolution as checkWhere (full or unambiguous bare name), so a
  // checked predicate always reads the column it was checked against.
  const value = row.cells[columnIndex(table, where.col, where.col)];
  if (where.op === 'is_null') return value === null;
  if (where.op === 'not_null') return value !== null;
  if (value === null) return null;
  if (where.op === 'in')
    return (where.value as Cell[]).some((item) => compareValues(value, item) === 0);
  // NOT IN: the list holds no NULLs (checked), so a non-NULL value is simply
  // not among them; a NULL value stays unknown, as in SQL.
  if (where.op === 'not_in')
    return !(where.value as Cell[]).some((item) => compareValues(value, item) === 0);
  const order = compareValues(value, (where as { value: Cell }).value);
  switch (where.op) {
    case '=':
      return order === 0;
    case '!=':
      return order !== 0;
    case '<':
      return order < 0;
    case '<=':
      return order <= 0;
    case '>':
      return order > 0;
    case '>=':
      return order >= 0;
  }
}

const capRows = (rows: Row[], path: string) => {
  if (rows.length > LIMITS.derived.rows)
    throw new KitError(path, `the result has more than ${LIMITS.derived.rows} rows; use smaller example data`);
};

export function join(
  id: string,
  left: Table,
  right: Table,
  on: [string, string] | undefined,
  kind: 'inner' | 'left' | 'right' | 'full' | 'cross',
  path: string,
): Table {
  if (left.rows.length * right.rows.length > LIMITS.joinPairs)
    throw new KitError(path, `joining ${left.rows.length} × ${right.rows.length} rows exceeds ${LIMITS.joinPairs} pairs; use smaller example data`);
  const columns = [...left.columns, ...right.columns];
  const names = new Set<string>();
  for (const column of columns) {
    if (names.has(column.name))
      throw new KitError(path, `both sides have a column named "${column.name}"; select or alias the inputs first`);
    names.add(column.name);
  }
  if (columns.length > LIMITS.derived.columns)
    throw new KitError(path, `the result has more than ${LIMITS.derived.columns} columns; select fewer columns first`);
  let li = -1;
  let ri = -1;
  if (kind !== 'cross') {
    li = columnIndex(left, on![0], `${path}.on.0`);
    ri = columnIndex(right, on![1], `${path}.on.1`);
    if (!compatible(left.columns[li].type, right.columns[ri].type))
      throw new KitError(path, `can't join ${on![0]} (${left.columns[li].type}) with ${on![1]} (${right.columns[ri].type})`);
  }
  const nulls = (count: number) => Array<Cell>(count).fill(null);
  const rows: Row[] = [];
  const matchedRight = new Set<number>();
  for (const l of left.rows) {
    let matched = false;
    right.rows.forEach((r, index) => {
      const match =
        kind === 'cross' ||
        (l.cells[li] !== null &&
          r.cells[ri] !== null &&
          compareValues(l.cells[li], r.cells[ri]) === 0);
      if (!match) return;
      matched = true;
      matchedRight.add(index);
      rows.push({ key: `${id}:${l.key}|${r.key}`, from: [l.key, r.key], cells: [...l.cells, ...r.cells] });
    });
    if (!matched && (kind === 'left' || kind === 'full'))
      rows.push({ key: `${id}:${l.key}|-`, from: [l.key], side: "left", cells: [...l.cells, ...nulls(right.columns.length)] });
  }
  if (kind === 'right' || kind === 'full')
    right.rows.forEach((r, index) => {
      if (!matchedRight.has(index))
        rows.push({ key: `${id}:-|${r.key}`, from: [r.key], side: "right", cells: [...nulls(left.columns.length), ...r.cells] });
    });
  capRows(rows, path);
  return { columns, rows };
}

export function filter(input: Table, where: Where, path: string): Table {
  checkWhere(input, where, `${path}.where`);
  return {
    columns: input.columns,
    rows: input.rows
      .filter((row) => evaluate(input, row, where) === true)
      .map((row) => ({ ...row, from: [row.key] })),
  };
}

const finite = (value: number, path: string, int: boolean) => {
  if (!Number.isFinite(value) || (int && !Number.isSafeInteger(value)))
    throw new KitError(path, 'a computed value is too large; use smaller example numbers');
  return value;
};

/** An aggregate's result type, checking it applies to the column's type. */
function aggType(fn: AggFn, type: ColType, at: string): ColType {
  if ((fn === 'sum' || fn === 'avg') && !numeric(type)) throw new KitError(at, `${fn} needs a numeric column`);
  if ((fn === 'min' || fn === 'max') && type === 'bool') throw new KitError(at, `${fn} doesn't apply to a bool column`);
  return fn === 'count' || fn === 'count_distinct' ? 'int' : fn === 'avg' ? 'number' : type;
}

/** Type-tagged, so 1 and "1" stay different and NULLs compare equal (GROUP BY, DISTINCT). */
const signature = (cells: Cell[]) => JSON.stringify(cells.map((value) => [typeof value, value]));

/**
 * One aggregate over a group's values; NULLs are ignored, as in SQL. `pandas`:
 * a sum of no values is 0, as pandas' sum gives (SQL's SUM gives NULL); its
 * mean, min and max of no values are NaN, which matches SQL's NULL.
 */
function aggregate(fn: AggFn, raw: Cell[], result: ColType, at: string, pandas = false): Cell {
  const values = raw.filter((v) => v !== null);
  if (fn === 'count') return values.length;
  if (fn === 'count_distinct') return new Set(values.map((v) => signature([v]))).size;
  if (!values.length) return fn === 'sum' && pandas ? 0 : null;
  if (fn === 'sum' || fn === 'avg') {
    let total = 0;
    for (const value of values) total = finite(total + (value as number), at, result === 'int');
    return fn === 'sum' ? total : finite(total / values.length, at, false);
  }
  return values.reduce((best, value) => (compareValues(value, best) * (fn === 'min' ? -1 : 1) > 0 ? value : best));
}

export function group(
  id: string,
  input: Table,
  by: string[],
  aggs: Agg[],
  having: Where | undefined,
  path: string,
  options: { pandas?: boolean } = {},
): Table {
  const keys = by.map((name, i) => columnIndex(input, name, `${path}.by.${i}`));
  const specs = aggs.map((agg, i) => {
    const at = `${path}.aggs.${i}`;
    const index = agg.col === undefined ? -1 : columnIndex(input, agg.col, `${at}.col`);
    return { agg, index, result: aggType(agg.fn, index < 0 ? 'int' : input.columns[index].type, at), at };
  });
  const columns: Column[] = [
    ...keys.map((index) => input.columns[index]),
    ...specs.map(({ agg, result }) => ({ name: agg.as, type: result })),
  ];
  const seen = new Set<string>();
  for (const column of columns) {
    if (seen.has(column.name)) throw new KitError(path, `two output columns are named "${column.name}"`);
    seen.add(column.name);
  }
  // Groups by value; NULL keys form one group. Map keyed by a type-tagged
  // encoding, never a plain object, so any column value is a safe key.
  const groups = new Map<string, Row[]>();
  for (const row of input.rows) {
    const signature = JSON.stringify(keys.map((index) => [typeof row.cells[index], row.cells[index]]));
    const members = groups.get(signature);
    if (members) members.push(row);
    else groups.set(signature, [row]);
  }
  if (keys.length === 0 && groups.size === 0) groups.set('[]', []);
  const rows: Row[] = [];
  let n = 0;
  for (const members of groups.values()) {
    const cells: Cell[] = keys.map((index) => members[0]?.cells[index] ?? null);
    for (const { agg, index, result, at } of specs)
      cells.push(aggregate(agg.fn, index < 0 ? members.map(() => 1 as Cell) : members.map((row) => row.cells[index]), result, at, options.pandas));
    rows.push({ key: `${id}:g${n++}`, from: members.map((row) => row.key), cells });
  }
  const output = { columns, rows };
  if (having) {
    checkWhere(output, having, `${path}.having`);
    output.rows = rows.filter((row) => evaluate(output, row, having) === true);
  }
  capRows(output.rows, path);
  return output;
}

function orderIndexes(input: Table, orderBy: OrderKey[], path: string) {
  return orderBy.map((key, i) => ({
    index: columnIndex(input, key.col, `${path}.${i}.col`),
    dir: key.dir,
  }));
}

const byOrder = (order: { index: number; dir: 'asc' | 'desc' }[]) => (a: Row, b: Row) => {
  for (const { index, dir } of order) {
    const result = compareOrdered(a.cells[index], b.cells[index], dir);
    if (result) return result;
  }
  return 0;
};

export function sort(input: Table, by: OrderKey[], path: string): Table {
  const order = orderIndexes(input, by, `${path}.by`);
  // Array.prototype.sort is stable, so ties keep input order.
  return {
    columns: input.columns,
    rows: [...input.rows].sort(byOrder(order)).map((row) => ({ ...row, from: [row.key] })),
  };
}

export function limit(input: Table, n: number): Table {
  return { columns: input.columns, rows: input.rows.slice(0, n).map((row) => ({ ...row, from: [row.key] })) };
}

export function select(input: Table, names: string[], path: string): Table {
  const indexes = names.map((name, i) => columnIndex(input, name, `${path}.columns.${i}`));
  return {
    columns: indexes.map((index) => input.columns[index]),
    rows: input.rows.map((row) => ({ key: row.key, from: [row.key], cells: indexes.map((index) => row.cells[index]) })),
  };
}

export function rank(
  input: Table,
  fn: 'row_number' | 'rank' | 'dense_rank',
  partitionBy: string[],
  orderBy: OrderKey[],
  as: string,
  path: string,
): Table {
  if (input.columns.some((column) => column.name === as))
    throw new KitError(`${path}.as`, `a column named "${as}" already exists`);
  if (input.columns.length + 1 > LIMITS.derived.columns)
    throw new KitError(path, `the result has more than ${LIMITS.derived.columns} columns`);
  const parts = partitionBy.map((name, i) => columnIndex(input, name, `${path}.partitionBy.${i}`));
  const order = orderIndexes(input, orderBy, `${path}.orderBy`);
  const compare = byOrder(order);
  const partitions = new Map<string, Row[]>();
  for (const row of input.rows) {
    const signature = JSON.stringify(parts.map((index) => [typeof row.cells[index], row.cells[index]]));
    const members = partitions.get(signature);
    if (members) members.push(row);
    else partitions.set(signature, [row]);
  }
  const rows: Row[] = [];
  for (const members of partitions.values()) {
    const sorted = [...members].sort(compare);
    let rankValue = 0;
    let dense = 0;
    sorted.forEach((row, i) => {
      // Peers: equal ORDER BY values, with two NULLs counting as equal.
      const peer = i > 0 && compare(sorted[i - 1], row) === 0;
      if (!peer) {
        rankValue = i + 1;
        dense++;
      }
      const value = fn === 'row_number' ? i + 1 : fn === 'rank' ? rankValue : dense;
      rows.push({ key: row.key, from: [row.key], cells: [...row.cells, value] });
    });
  }
  return { columns: [...input.columns, { name: as, type: 'int' }], rows };
}

/**
 * Adds one column computed per row from a structured expression (`expr.ts`).
 * Rows keep their keys, so the new column fills in place.
 */
export function compute(input: Table, expr: Expr, as: string, dialect: Dialect, path: string): Table {
  if (input.columns.some((column) => column.name === as || column.name.endsWith(`.${as}`)))
    throw new KitError(`${path}.as`, `a column named "${as}" already exists`);
  if (input.columns.length + 1 > LIMITS.derived.columns)
    throw new KitError(path, `the result has more than ${LIMITS.derived.columns} columns; select fewer columns first`);
  const type = checkExpr(expr, input, dialect, `${path}.expr`);
  if (type === 'null') throw new KitError(`${path}.expr`, 'the expression is always NULL');
  const rows = input.rows.map((row, i) => {
    const value = evalExpr(expr, input, row, dialect, `${path}.expr`, `row ${i + 1}`);
    return { ...row, from: [row.key], cells: [...row.cells, value] };
  });
  return { columns: [...input.columns, { name: as, type }], rows };
}

/** Groups rows by the values of `indexes`, in first-appearance order. */
function partition(rows: Row[], indexes: number[]) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = signature(indexes.map((index) => row.cells[index]));
    const members = groups.get(key);
    if (members) members.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
/** A cell as tables and captions show it. */
export function formatCell(value: Cell) {
  if (value === null) return 'NULL';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : numberFormat.format(value);
  return String(value);
}

/** A pivot column's name from a value: "Q1" → q1, NULL → null, 2024 → v2024. */
export function pivotName(value: Cell) {
  if (value === null) return 'null';
  const name = String(value).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'blank';
  return /^[0-9]/.test(name) ? `v${name}` : name;
}

/**
 * PIVOT (an Excel PivotTable, a Power BI matrix, pandas pivot_table): one row
 * per value of `rows`, one column per value of `columns`, each cell the
 * aggregate of `value` over the source rows with both values. Count cells
 * with no rows are 0, other empty cells NULL.
 */
export function pivot(id: string, input: Table, rowsCol: string, columnsCol: string, valueCol: string, fn: AggFn, path: string): Table {
  const ri = columnIndex(input, rowsCol, `${path}.rows`);
  const ci = columnIndex(input, columnsCol, `${path}.columns`);
  const vi = columnIndex(input, valueCol, `${path}.value`);
  const result = aggType(fn, input.columns[vi].type, `${path}.fn`);
  const across = [...partition(input.rows, [ci]).values()].map((members) => members[0].cells[ci]);
  if (1 + across.length > LIMITS.table.columns)
    throw new KitError(path, `the pivot makes ${1 + across.length} columns (1 + ${across.length} values of ${columnsCol}); at most ${LIMITS.table.columns}. Filter first`);
  const names = across.map(pivotName);
  const rowName = input.columns[ri].name;
  const bare = rowName.slice(rowName.indexOf('.') + 1);
  names.forEach((name, i) => {
    if (name === bare || names.indexOf(name) !== i) throw new KitError(`${path}.columns`, `two pivot columns would both be named "${name}"`);
  });
  const rows: Row[] = [];
  let n = 0;
  for (const members of partition(input.rows, [ri]).values()) {
    const cells: Cell[] = [members[0].cells[ri]];
    for (const value of across) {
      const inCell = members.filter((row) => signature([row.cells[ci]]) === signature([value]));
      cells.push(inCell.length || fn === 'count' || fn === 'count_distinct' ? aggregate(fn, inCell.map((row) => row.cells[vi]), result, path) : null);
    }
    rows.push({ key: `${id}:p${n++}`, from: members.map((row) => row.key), cells });
  }
  capRows(rows, path);
  // The header reads as the value itself (East, not east); a NULL value's column reads (blank).
  const label = (value: Cell, name: string) => {
    const text = value === null ? '(blank)' : formatCell(value);
    return text === name ? {} : { label: text };
  };
  return { columns: [input.columns[ri], ...names.map((name, i) => ({ name, type: result, ...label(across[i], name) }))], rows };
}

export type WindowFn = 'sum' | 'avg' | 'count' | 'min' | 'max' | 'lag' | 'lead';

/**
 * A window function. With orderBy, aggregates run over SQL's default frame:
 * from the partition's first row to the current row AND its peers (rows that
 * tie on the order key), so tied rows share a running total. Without
 * orderBy, every row gets its partition's total. lag/lead read the row
 * `offset` places before/after; past the edge they are NULL.
 */
export function windowed(input: Table, fn: WindowFn, col: string | undefined, partitionBy: string[], orderBy: OrderKey[], offset: number, as: string, path: string): Table {
  if (input.columns.some((column) => column.name === as || column.name.endsWith(`.${as}`)))
    throw new KitError(`${path}.as`, `a column named "${as}" already exists`);
  if (input.columns.length + 1 > LIMITS.derived.columns)
    throw new KitError(path, `the result has more than ${LIMITS.derived.columns} columns; select fewer columns first`);
  if (col === undefined && fn !== 'count') throw new KitError(`${path}.col`, `${fn} needs a column`);
  if ((fn === 'lag' || fn === 'lead') && !orderBy.length) throw new KitError(`${path}.orderBy`, `${fn} needs orderBy: "previous" only means something in an order`);
  const index = col === undefined ? -1 : columnIndex(input, col, `${path}.col`);
  const type = index < 0 ? 'int' : input.columns[index].type;
  const result: ColType = fn === 'lag' || fn === 'lead' ? type : aggType(fn, type, `${path}.fn`);
  const parts = partitionBy.map((name, i) => columnIndex(input, name, `${path}.partitionBy.${i}`));
  const compare = byOrder(orderIndexes(input, orderBy, `${path}.orderBy`));
  const rows: Row[] = [];
  for (const members of partition(input.rows, parts).values()) {
    const sorted = orderBy.length ? [...members].sort(compare) : members;
    sorted.forEach((row, i) => {
      let value: Cell;
      if (fn === 'lag' || fn === 'lead') {
        const other = sorted[fn === 'lag' ? i - offset : i + offset];
        value = other ? other.cells[index] : null;
      } else {
        let end = sorted.length - 1;
        if (orderBy.length) {
          end = i;
          while (end + 1 < sorted.length && compare(sorted[end + 1], row) === 0) end++;
        }
        const frame = sorted.slice(0, end + 1);
        value = aggregate(fn, index < 0 ? frame.map(() => 1 as Cell) : frame.map((r) => r.cells[index]), result, path);
      }
      rows.push({ key: row.key, from: [row.key], cells: [...row.cells, value] });
    });
  }
  return { columns: [...input.columns, { name: as, type: result }], rows };
}

/**
 * UNION ALL keeps every row of both inputs; UNION removes duplicates (NULLs
 * count as equal). Inputs need the same number of columns with compatible
 * types; the result takes the left input's column names. Keys are new per
 * side and position, so a table unioned with itself keeps distinct rows.
 */
export function union(id: string, left: Table, right: Table, all: boolean, path: string): Table {
  if (left.columns.length !== right.columns.length)
    throw new KitError(path, `the inputs have ${left.columns.length} and ${right.columns.length} columns; UNION needs the same number`);
  const columns = left.columns.map((column, i) => {
    const other = right.columns[i];
    if (!compatible(column.type, other.type)) throw new KitError(path, `column ${i + 1} is ${column.type} on the left and ${other.type} on the right`);
    return { name: column.name, type: column.type === other.type ? column.type : ('number' as ColType) };
  });
  const rows: Row[] = [
    ...left.rows.map((row, i) => ({ key: `${id}:L${i}`, from: [row.key], cells: row.cells })),
    ...right.rows.map((row, i) => ({ key: `${id}:R${i}`, from: [row.key], cells: row.cells })),
  ];
  const kept = all ? rows : dedupe(rows);
  capRows(kept, path);
  return { columns, rows: kept };
}

/** SELECT DISTINCT: the first row of each set of equal rows (NULLs count as equal). */
export function distinct(input: Table): Table {
  return { columns: input.columns, rows: dedupe(input.rows).map((row) => ({ ...row, from: [row.key] })) };
}

function dedupe(rows: Row[]) {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = signature(row.cells);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
