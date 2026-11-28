/**
 * Structured expressions for the `compute` derive op: a JSON tree, never a
 * string, so nothing is parsed or evaluated as code. The same tree computes
 * the new column AND renders the formula the learner sees (SQL, Excel or
 * pandas), so the displayed formula and the result agree by construction.
 *
 * Semantics follow the formula's language, where they differ:
 * - `/` in SQL is PostgreSQL's: int / int truncates toward zero (5 / 2 = 2);
 *   in Excel and pandas it is true division. Dividing by zero is rejected at
 *   compile time (the data is known then); `safe_divide` returns NULL instead
 *   and is shown honestly (`a / NULLIF(b, 0)`, `IFERROR(a/b, "")`).
 * - NULL: arithmetic with NULL is NULL (SQL, pandas). Excel treats an empty
 *   cell as 0 in arithmetic, so in Excel formulas that case is rejected with
 *   a pointer to coalesce rather than silently computing something Excel
 *   wouldn't.
 * - concat skips NULLs (PostgreSQL's concat()); coalesce returns its first
 *   non-NULL argument; a CASE branch whose condition is NULL falls through.
 */
import { KitError, LIMITS } from './limits.js';
import {
  cellType,
  checkWhere,
  columnIndex,
  evaluate,
  type Cell,
  type ColType,
  type Row,
  type Table,
  type Where,
} from './sql.js';

export type Dialect = 'sql' | 'excel' | 'pandas';
export type Arith = '+' | '-' | '*' | '/';

export type Expr =
  /** `type` is set only on values folded for pandas: 1.5 + 1.5 is the number 3.0, not the int 3. */
  | { lit: Cell; type?: 'number' }
  | { col: string }
  | { fn: Arith | 'safe_divide'; args: [Expr, Expr] }
  | { fn: 'round'; args: [Expr]; digits: number }
  | { fn: 'coalesce' | 'concat'; args: Expr[] }
  | { case: { when: Where; result: Expr }[]; else?: Expr };

export const EXPR_LIMITS = { nodes: 12, depth: 4, args: 4, branches: 4 } as const;

type Json = Record<string, unknown>;

/**
 * Parses an expression. `where` parses a condition (the scene compiler's own
 * parser, so conditions here are exactly the ones filters accept).
 */
export function parseExpr(value: unknown, path: string, where: (value: unknown, path: string) => Where): Expr {
  let nodes = 0;
  const visit = (v: unknown, at: string, depth: number): Expr => {
    if (++nodes > EXPR_LIMITS.nodes) throw new KitError(at, `the expression has more than ${EXPR_LIMITS.nodes} parts; split it into two compute steps`);
    if (depth > EXPR_LIMITS.depth) throw new KitError(at, `the expression nests more than ${EXPR_LIMITS.depth} levels`);
    if (v === null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') {
      if (typeof v === 'number' && !Number.isFinite(v)) throw new KitError(at, 'expected a finite number');
      if (typeof v === 'string' && [...v].length > LIMITS.cellText) throw new KitError(at, `longer than ${LIMITS.cellText} characters`);
      return { lit: v as Cell };
    }
    if (typeof v !== 'object' || Array.isArray(v)) throw new KitError(at, 'expected a value, { "col" }, { "fn", "args" } or { "case" }');
    const o = v as Json;
    const allow = (keys: string[]) => {
      for (const key of Object.keys(o)) if (!keys.includes(key)) throw new KitError(`${at}.${key}`, `unknown field; allowed fields are ${keys.join(', ')}`);
    };
    if ('col' in o) {
      allow(['col']);
      if (typeof o.col !== 'string' || !o.col || o.col.length > 33) throw new KitError(`${at}.col`, 'expected a column name');
      return { col: o.col };
    }
    if ('case' in o) {
      allow(['case', 'else']);
      if (!Array.isArray(o.case) || o.case.length < 1 || o.case.length > EXPR_LIMITS.branches)
        throw new KitError(`${at}.case`, `expected 1 to ${EXPR_LIMITS.branches} { "when", "then" } branches`);
      const branches = o.case.map((b, i) => {
        const bp = `${at}.case.${i}`;
        if (!b || typeof b !== 'object' || Array.isArray(b)) throw new KitError(bp, 'expected { "when", "then" }');
        const branch = b as Json;
        for (const key of Object.keys(branch)) if (key !== 'when' && key !== 'then') throw new KitError(`${bp}.${key}`, 'unknown field; allowed fields are when, then');
        if (!('when' in branch) || !('then' in branch)) throw new KitError(bp, 'expected { "when", "then" }');
        // Stored as `result`: an object with a `then` key would be a thenable.
        return { when: where(branch.when, `${bp}.when`), result: visit(branch.then, `${bp}.then`, depth + 1) };
      });
      return { case: branches, ...(o.else !== undefined && { else: visit(o.else, `${at}.else`, depth + 1) }) };
    }
    if ('fn' in o) {
      allow(['fn', 'args', 'digits']);
      const fn = o.fn;
      const args = o.args;
      if (!Array.isArray(args)) throw new KitError(`${at}.args`, 'expected an array');
      const parsed = () => args.map((a, i) => visit(a, `${at}.args.${i}`, depth + 1));
      if (fn === '+' || fn === '-' || fn === '*' || fn === '/' || fn === 'safe_divide') {
        if (args.length !== 2) throw new KitError(`${at}.args`, 'expected exactly 2 items');
        if (o.digits !== undefined) throw new KitError(`${at}.digits`, 'only round takes digits');
        return { fn, args: parsed() as [Expr, Expr] };
      }
      if (fn === 'round') {
        if (args.length !== 1) throw new KitError(`${at}.args`, 'expected exactly 1 item');
        const digits = o.digits ?? 0;
        if (typeof digits !== 'number' || !Number.isInteger(digits) || digits < 0 || digits > 4) throw new KitError(`${at}.digits`, 'expected a whole number from 0 to 4');
        return { fn, args: parsed() as [Expr], digits };
      }
      if (fn === 'coalesce' || fn === 'concat') {
        if (args.length < 2 || args.length > EXPR_LIMITS.args) throw new KitError(`${at}.args`, `expected 2 to ${EXPR_LIMITS.args} items`);
        if (o.digits !== undefined) throw new KitError(`${at}.digits`, 'only round takes digits');
        return { fn, args: parsed() };
      }
      throw new KitError(`${at}.fn`, 'expected one of +, -, *, /, safe_divide, round, coalesce, concat');
    }
    throw new KitError(at, 'expected a value, { "col" }, { "fn", "args" } or { "case" }');
  };
  return visit(value, path, 1);
}

const numeric = (type: ColType) => type === 'int' || type === 'number';
/** `null` is the type of a NULL literal: it fits anywhere. */
export type ExprType = ColType | 'null';

/** Columns an expression reads, in first-use order (for highlighting the referenced cells). */
export function exprColumns(expr: Expr, table: Table): string[] {
  const names: string[] = [];
  const add = (name: string) => {
    const full = table.columns[columnIndex(table, name, name)].name;
    if (!names.includes(full)) names.push(full);
  };
  const whereCols = (w: Where) => {
    if ('all' in w) w.all.forEach(whereCols);
    else if ('any' in w) w.any.forEach(whereCols);
    else add(w.col);
  };
  const visit = (e: Expr) => {
    if ('col' in e) add(e.col);
    else if ('case' in e) {
      for (const branch of e.case) {
        whereCols(branch.when);
        visit(branch.result);
      }
      if (e.else) visit(e.else);
    } else if ('fn' in e) e.args.forEach(visit);
  };
  visit(expr);
  return names;
}

/** The result type, checking every column reference and operand type. */
export function checkExpr(expr: Expr, table: Table, dialect: Dialect, path: string): ExprType {
  const visit = (e: Expr, at: string): ExprType => {
    if ('lit' in e) return e.lit === null ? 'null' : (e.type ?? cellType(e.lit));
    if ('col' in e) return table.columns[columnIndex(table, e.col, `${at}.col`)].type;
    if ('case' in e) {
      let type: ExprType = 'null';
      e.case.forEach((branch, i) => {
        checkWhere(table, branch.when, `${at}.case.${i}.when`);
        type = common(type, visit(branch.result, `${at}.case.${i}.then`), `${at}.case.${i}.then`);
      });
      if (e.else) type = common(type, visit(e.else, `${at}.else`), `${at}.else`);
      return type;
    }
    const types = e.args.map((arg, i) => visit(arg, `${at}.args.${i}`));
    switch (e.fn) {
      case 'concat':
        types.forEach((type, i) => {
          if (type === 'bool') throw new KitError(`${at}.args.${i}`, 'concat joins text and numbers, not bool');
        });
        return 'text';
      case 'coalesce':
        return types.reduce<ExprType>((type, next, i) => common(type, next, `${at}.args.${i}`), 'null');
      case 'round':
        if (types[0] !== 'null' && !numeric(types[0] as ColType)) throw new KitError(`${at}.args.0`, 'round needs a number');
        return types[0] === 'int' ? 'int' : 'number';
      default: {
        types.forEach((type, i) => {
          if (type !== 'null' && !numeric(type)) throw new KitError(`${at}.args.${i}`, `${e.fn} needs numbers; use concat for text`);
        });
        const division = e.fn === '/' || e.fn === 'safe_divide';
        // Excel and pandas divide exactly; SQL keeps int / int an int.
        if (division && dialect !== 'sql') return 'number';
        return types.includes('number') ? 'number' : 'int';
      }
    }
  };
  const common = (a: ExprType, b: ExprType, at: string): ExprType => {
    if (a === 'null') return b;
    if (b === 'null' || a === b) return a;
    if (numeric(a) && numeric(b)) return 'number';
    throw new KitError(at, `mixes ${a} and ${b}; every branch must give the same type`);
  };
  return visit(expr, path);
}

/** Removes binary floating-point noise (0.1 * 3 → 0.3), as a decimal type would. */
const tidy = (value: number) => Number(value.toPrecision(15));

/** Rounds half away from zero, like PostgreSQL's round(numeric, d) and Excel's ROUND. */
function roundTo(value: number, digits: number) {
  const factor = 10 ** digits;
  return (Math.sign(value) * Math.round(Math.abs(value) * factor + 1e-9)) / factor;
}

/**
 * pandas/NumPy rounding (Series.round, np.round): scale by 10^d in binary
 * floating point, round half to even (rint), scale back. So 2.5 → 2, 3.5 → 4,
 * and 2.675 → 2.68 (2.675 × 100 is exactly 267.5 in binary). Python's own
 * round() differs on such values, so formulas use np.round for single values.
 */
export function roundHalfEven(value: number, digits: number) {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  const rounded = diff > 0.5 ? floor + 1 : diff < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
  return rounded / factor;
}

/** How pandas writes a number when a column is cast to text: floats keep ".0". */
const pandasText = (value: number, type: ExprType) => (type === 'number' && Number.isInteger(value) ? `${value}.0` : String(tidy(value)));

/**
 * The expression's value for one row. `rowLabel` names the row in errors
 * ("row 3"). Throws a KitError for cases the script must change: division by
 * zero, an Excel blank in arithmetic, values too large or too long.
 */
export function evalExpr(expr: Expr, table: Table, row: Row, dialect: Dialect, path: string, rowLabel: string): Cell {
  const visit = (e: Expr, at: string): Cell => {
    if ('lit' in e) return e.lit;
    if ('col' in e) return row.cells[columnIndex(table, e.col, at)];
    if ('case' in e) {
      for (const branch of e.case) {
        if (dialect === 'excel' && comparesBlank(branch.when))
          throw new KitError(path, `${rowLabel}: Excel compares an empty cell as 0 or "", unlike SQL's NULL; test it with is_null in an earlier branch`);
        if (evaluate(table, row, branch.when) === true) return visit(branch.result, at);
      }
      return e.else ? visit(e.else, at) : null;
    }
    switch (e.fn) {
      case 'coalesce': {
        for (const arg of e.args) {
          const value = visit(arg, at);
          // Excel can't tell empty text from an empty cell: its formula tests
          // both as "", so an empty text would be skipped there and kept here.
          if (value === '' && dialect === 'excel')
            throw new KitError(path, `${rowLabel}: Excel treats empty text like an empty cell, so coalesce can't keep it; use a non-empty value`);
          if (value !== null) return value;
        }
        return null;
      }
      case 'concat': {
        const text = e.args
          .map((arg) => [visit(arg, at), arg] as const)
          .filter(([v]) => v !== null)
          .map(([v, arg]) => (typeof v === 'number' ? (dialect === 'pandas' && !('lit' in arg) ? pandasText(v, typeOf(arg)) : String(tidy(v))) : String(v)))
          .join('');
        if ([...text].length > LIMITS.cellText) throw new KitError(path, `${rowLabel}: the text is longer than ${LIMITS.cellText} characters`);
        return text;
      }
      case 'round': {
        const value = visit(e.args[0], at);
        if (value === null) return null;
        return dialect === 'pandas' ? roundHalfEven(value as number, e.digits) : roundTo(value as number, e.digits);
      }
      default: {
        const [a, b] = e.args.map((arg) => visit(arg, at)) as [number | null, number | null];
        if (a === null || b === null) {
          if (dialect === 'excel' && e.fn !== 'safe_divide')
            throw new KitError(path, `${rowLabel}: Excel treats an empty cell as 0 in arithmetic, unlike SQL's NULL; wrap the column in coalesce to choose a value`);
          return null;
        }
        if (e.fn === 'safe_divide' || e.fn === '/') {
          if (b === 0) {
            if (e.fn === 'safe_divide') return null;
            throw new KitError(path, `${rowLabel} divides by zero; use safe_divide to get NULL instead`);
          }
          const exact = a / b;
          return dialect === 'sql' && isIntExpr(e.args[0]) && isIntExpr(e.args[1]) ? Math.trunc(exact) : tidy(exact);
        }
        const result = e.fn === '+' ? a + b : e.fn === '-' ? a - b : a * b;
        return tidy(result);
      }
    }
  };
  // Whether a condition compares an empty cell (null tests are fine: ISBLANK).
  const comparesBlank = (w: Where): boolean =>
    'all' in w ? w.all.some(comparesBlank) : 'any' in w ? w.any.some(comparesBlank) : w.op !== 'is_null' && w.op !== 'not_null' && row.cells[columnIndex(table, w.col, w.col)] === null;
  // Static int-ness of an operand: SQL truncates only when both operands are
  // integer-typed, not merely whole-valued (2.0 / 4 is 0.5).
  const typeOf = (e: Expr): ExprType => {
    try {
      return checkExpr(e, table, dialect, path);
    } catch {
      return 'null';
    }
  };
  const isIntExpr = (e: Expr) => typeOf(e) === 'int';
  const value = visit(expr, path);
  if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > 1e12))
    throw new KitError(path, `${rowLabel}: the result is too large; use smaller example numbers`);
  return value;
}

// ---------- formulas ----------

const PRECEDENCE: Record<Arith, number> = { '+': 1, '-': 1, '*': 2, '/': 2 };

/** Excel column letter for a zero-based index: 0 → A, 26 → AA. */
export const columnLetter = (index: number) => {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    letters = String.fromCharCode(65 + r) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
};

export type FormulaRefs = {
  /** How a column reference is written: `salary`, `C2`, `df["salary"]`, or a value. */
  col: (name: string) => string;
  /** A sub-expression's type, where the formula depends on it (pandas text casts). */
  type?: (e: Expr) => ExprType;
};

const sqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;
const dqText = (s: string) => `"${s.replace(/"/g, '""')}"`;
const pyText = (s: string) => JSON.stringify(s);

function literal(value: Cell, dialect: Dialect, type?: 'number') {
  if (value === null) return dialect === 'sql' ? 'NULL' : dialect === 'excel' ? '""' : 'pd.NA';
  if (typeof value === 'boolean') return dialect === 'sql' ? (value ? 'TRUE' : 'FALSE') : dialect === 'excel' ? (value ? 'TRUE' : 'FALSE') : value ? 'True' : 'False';
  // A whole float stays a float in pandas (3.0), so it never turns a Series into ints.
  if (typeof value === 'number') return dialect === 'pandas' && type === 'number' && Number.isInteger(value) ? `${value}.0` : String(value);
  return dialect === 'sql' ? sqlText(value) : dialect === 'excel' ? dqText(value) : pyText(value);
}

function condition(w: Where, dialect: Dialect, refs: FormulaRefs): string {
  if ('all' in w || 'any' in w) {
    const parts = ('all' in w ? w.all : w.any).map((x) => condition(x, dialect, refs));
    if (dialect === 'excel') return `${'all' in w ? 'AND' : 'OR'}(${parts.join(', ')})`;
    if (dialect === 'pandas') return parts.map((p) => `(${p})`).join('all' in w ? ' & ' : ' | ');
    return parts.map((p) => (/ (AND|OR) /.test(p) ? `(${p})` : p)).join('all' in w ? ' AND ' : ' OR ');
  }
  const col = refs.col(w.col);
  if (w.op === 'is_null' || w.op === 'not_null') {
    const isNull = w.op === 'is_null';
    if (dialect === 'excel') return isNull ? `ISBLANK(${col})` : `NOT(ISBLANK(${col}))`;
    if (dialect === 'pandas') return `${col}.${isNull ? 'isna' : 'notna'}()`;
    return `${col} IS ${isNull ? '' : 'NOT '}NULL`;
  }
  if (w.op === 'in' || w.op === 'not_in') {
    const values = (w.value as Cell[]).map((v) => literal(v, dialect));
    const not = w.op === 'not_in';
    if (dialect === 'excel') return `${not ? 'AND' : 'OR'}(${values.map((v) => `${col}${not ? '<>' : '='}${v}`).join(', ')})`;
    // NaN is never in a list, so pandas' NOT IN would be True for it; SQL's is NULL (not chosen).
    if (dialect === 'pandas') return not ? `~${col}.isin([${values.join(', ')}]) & ${col}.notna()` : `${col}.isin([${values.join(', ')}])`;
    return `${col} ${not ? 'NOT IN' : 'IN'} (${values.join(', ')})`;
  }
  const value = literal((w as { value: Cell }).value, dialect);
  const op = w.op === '!=' ? (dialect === 'excel' ? '<>' : dialect === 'sql' ? '<>' : '!=') : w.op === '=' ? (dialect === 'pandas' ? '==' : '=') : w.op;
  // NaN != 1 is True in pandas; in SQL a NULL compares to nothing.
  if (dialect === 'pandas' && w.op === '!=') return `(${col} != ${value}) & ${col}.notna()`;
  return dialect === 'excel' ? `${col}${op}${value}` : `${col} ${op} ${value}`;
}

/** Whether an expression reads a column (a pandas Series) rather than being one value. */
const readsColumn = (e: Expr): boolean => ('col' in e ? true : 'lit' in e ? false : 'case' in e ? true : e.args.some(readsColumn));

const NO_TABLE: Table = { columns: [], rows: [] };
const NO_ROW: Row = { key: '', from: [], cells: [] };

/**
 * pandas formulas mix Series and single values, which take different code
 * (a Series has .fillna and .round, a number doesn't). So every part that
 * reads no column is replaced by the value the evaluator computes for it,
 * the same value every row gets; nothing is ever run as code. Inside concat
 * a part becomes the exact text the evaluator joins (3 → "3", 3.0 → "3.0").
 * A part the evaluator rejects (say 1 / 0) is left as written: the compute
 * step itself fails on it, unless the table has no rows to contradict.
 */
function foldScalars(expr: Expr): Expr {
  const value = (e: Expr): Expr | undefined => {
    try {
      const lit = evalExpr(e, NO_TABLE, NO_ROW, 'pandas', 'formula', 'formula');
      // Keep the static type with the value: 1.5 + 1.5 folds to 3.0, a float.
      return typeof lit === 'number' && checkExpr(e, NO_TABLE, 'pandas', 'formula') === 'number' ? { lit, type: 'number' } : { lit };
    } catch {
      return undefined;
    }
  };
  const fold = (e: Expr): Expr => {
    if ('lit' in e || 'col' in e) return e;
    if ('case' in e) return { ...e, case: e.case.map((b) => ({ when: b.when, result: fold(b.result) })), ...(e.else && { else: fold(e.else) }) };
    if (e.fn === 'concat')
      return { ...e, args: e.args.map((arg) => (readsColumn(arg) ? fold(arg) : (value({ fn: 'concat', args: [arg] }) ?? arg))) };
    if (!readsColumn(e)) return value(e) ?? e;
    return { ...e, args: e.args.map(fold) } as Expr;
  };
  return fold(expr);
}

/**
 * coalesce's arguments as they matter: NULL literals never win, and nothing
 * after a non-NULL literal is ever reached.
 */
function coalesceArgs(args: Expr[]) {
  const kept: Expr[] = [];
  for (const arg of args) {
    if ('lit' in arg && arg.lit === null) continue;
    kept.push(arg);
    if ('lit' in arg) break;
  }
  return kept;
}

/**
 * The expression in one language. Columns are written by `refs` (names, cells
 * or values). It must mean exactly what `evalExpr` computes in that dialect:
 * grouping is kept wherever dropping it could change the result, and
 * constructs a language can't express faithfully are rejected by the
 * evaluator instead of shown wrong.
 */
export function formula(expr: Expr, dialect: Dialect, refs: FormulaRefs): string {
  if (dialect === 'pandas') expr = foldScalars(expr);
  const sp = dialect === 'excel' ? '' : ' ';
  type Context = { op: Arith; right: boolean };
  /** An operand in an arithmetic context needs parentheses when it binds looser, or equally on the right. */
  const group = (text: string, op: Arith, parent?: Context) =>
    parent && (PRECEDENCE[op] < PRECEDENCE[parent.op] || (parent.right && PRECEDENCE[op] <= PRECEDENCE[parent.op])) ? `(${text})` : text;
  // Method calls on a compound pandas expression need parentheses.
  const wrap = (s: string) => (/^[\w.]+$/.test(s) || /^df\["(?:[^"\\]|\\.)*"\]$/.test(s) ? s : `(${s})`);
  const visit = (e: Expr, parent?: Context): string => {
    if ('lit' in e) return literal(e.lit, dialect, e.type);
    if ('col' in e) return refs.col(e.col);
    if ('case' in e) {
      if (dialect === 'excel') {
        const tail = e.else ? visit(e.else) : '""';
        return e.case.reduceRight((rest, b) => `IF(${condition(b.when, dialect, refs)}, ${visit(b.result)}, ${rest})`, tail);
      }
      if (dialect === 'pandas') {
        // A NULL condition falls through, as in SQL; nullable columns compare to pd.NA.
        const conditions = e.case.map((b) => `(${condition(b.when, dialect, refs)}).fillna(False)`).join(', ');
        const choices = e.case.map((b) => visit(b.result)).join(', ');
        // np.select returns a NumPy array; a Series has .fillna and the nullable dtypes.
        return `pd.Series(np.select([${conditions}], [${choices}], default=${e.else ? visit(e.else) : 'pd.NA'}), index=df.index)`;
      }
      return `CASE ${e.case.map((b) => `WHEN ${condition(b.when, dialect, refs)} THEN ${visit(b.result)}`).join(' ')}${e.else ? ` ELSE ${visit(e.else)}` : ''} END`;
    }
    switch (e.fn) {
      case 'round': {
        const arg = e.args[0];
        if (dialect !== 'pandas') return `ROUND(${visit(arg)}, ${e.digits})`;
        // A Series rounds with .round(); a single value with np.round, the same algorithm.
        return readsColumn(arg) ? `${wrap(visit(arg))}.round(${e.digits})` : `np.round(${visit(arg)}, ${e.digits})`;
      }
      case 'coalesce': {
        const args = coalesceArgs(e.args);
        if (!args.length) return literal(null, dialect);
        if (args.length === 1) return visit(args[0], parent);
        // Excel: an empty cell and an expression giving "" both equal "" (ISBLANK
        // is true only for an empty cell); the evaluator rejects real empty text.
        if (dialect === 'excel') return args.slice(0, -1).reduceRight((rest, arg) => `IF(${visit(arg)}="", ${rest}, ${visit(arg)})`, visit(args.at(-1)!));
        if (dialect === 'pandas') {
          // An int Series can't hold a fractional fallback (Int64 refuses 3.5): promote it first.
          const promote = refs.type?.(e) === 'number' && refs.type?.(args[0]) === 'int' ? '.astype("Float64")' : '';
          return args.slice(1).reduce((acc, arg) => `${acc}.fillna(${visit(arg)})`, `${wrap(visit(args[0]))}${promote}`);
        }
        return `COALESCE(${args.map((a) => visit(a)).join(', ')})`;
      }
      case 'concat': {
        if (dialect !== 'pandas') return `CONCAT(${e.args.map((a) => visit(a)).join(', ')})`;
        const parts = e.args.filter((a) => !('lit' in a && a.lit === null));
        // Values become text the way the evaluator writes them. Numeric Series are
        // cast to the type the kit computed, never left to pandas' own dtype
        // (fillna(3.0) leaves an int column int): Int64 writes 1 as "1", Float64 as "1.0".
        const text = (a: Expr) => {
          if ('lit' in a) return pyText(typeof a.lit === 'number' ? pandasText(a.lit, a.type ?? 'int') : String(a.lit));
          const type = refs.type?.(a);
          const cast = type === 'int' ? '.astype("Int64")' : type === 'number' ? '.astype("Float64")' : '';
          return `${wrap(visit(a))}${cast}.astype("string").fillna("")`;
        };
        if (!parts.some(readsColumn)) return pyText(parts.map((a) => ('lit' in a ? (typeof a.lit === 'number' ? String(tidy(a.lit)) : String(a.lit)) : '')).join(''));
        return group(parts.map(text).join(' + '), '+', parent);
      }
      case 'safe_divide': {
        const [a, b] = e.args;
        const left = visit(a, { op: '/', right: false });
        if (dialect === 'excel') return `IFERROR(${left}/${visit(b, { op: '/', right: true })}, "")`;
        if (dialect === 'pandas') {
          if (!readsColumn(b)) return 'lit' in b && (b.lit === 0 || b.lit === null) ? 'pd.NA' : group(`${left} / ${visit(b, { op: '/', right: true })}`, '/', parent);
          return group(`${left} / ${wrap(visit(b))}.replace(0, pd.NA)`, '/', parent);
        }
        return group(`${left} / NULLIF(${visit(b)}, 0)`, '/', parent);
      }
      default:
        return group(`${visit(e.args[0], { op: e.fn, right: false })}${sp}${e.fn}${sp}${visit(e.args[1], { op: e.fn, right: true })}`, e.fn, parent);
    }
  };
  return visit(expr);
}

/** How the learner sees the whole computed column, for the card's formula line. */
export function columnFormula(expr: Expr, dialect: Dialect, as: string, table: Table, firstRow?: number): string {
  const name = (col: string) => {
    const full = table.columns[columnIndex(table, col, col)].name;
    const dot = full.indexOf('.');
    return dot < 0 ? full : full.slice(dot + 1);
  };
  if (dialect === 'excel') return `=${formula(expr, 'excel', { col: (c) => `${columnLetter(columnIndex(table, c, c))}${(firstRow ?? 0) + 2}` })}`;
  if (dialect === 'pandas') {
    const type = (e: Expr) => {
      try {
        return checkExpr(e, table, 'pandas', 'formula');
      } catch {
        return 'null' as const;
      }
    };
    return `df[${pyText(as)}] = ${formula(expr, 'pandas', { col: (c) => `df[${pyText(name(c))}]`, type })}`;
  }
  return `${formula(expr, 'sql', { col: (c) => (c.includes('.') ? c : name(c)) })} AS ${as}`;
}

/** The formula with one row's values substituted, for the step-by-step evaluation chip. */
export function rowEvaluation(expr: Expr, dialect: Dialect, table: Table, row: Row): string {
  const value = (c: string) => {
    const cell = row.cells[columnIndex(table, c, c)];
    return cell === null ? (dialect === 'sql' ? 'NULL' : dialect === 'excel' ? '""' : 'NA') : typeof cell === 'string' ? (dialect === 'sql' ? sqlText(cell) : dqText(cell)) : String(cell);
  };
  return formula(expr, dialect === 'pandas' ? 'sql' : dialect, { col: value });
}
