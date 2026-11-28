/**
 * Data functions OpenUI programs call as `@Name(...)`, next to the built-in
 * @Filter/@Sum/@Each. They exist because the language cannot express these
 * itself: @Each makes one output per item, so a join (one row per matching
 * pair) or a grouping could only be hand-written, and without reasoning the
 * model wrote them wrong. Framework-free, like the catalog schema, so
 * `scripts/openuiSpec.ts` can put them in the spec the API prompts with.
 */
import { z } from 'zod';
import { defineFunction } from '@openuidev/react-lang';

type Row = Record<string, unknown>;
type Region = 'left' | 'overlap' | 'right';

/** Join names programs use, with the Venn regions each keeps (CROSS: none). */
export const JOIN_TYPES = {
  'INNER JOIN': ['overlap'],
  'LEFT JOIN': ['left', 'overlap'],
  'RIGHT JOIN': ['overlap', 'right'],
  'FULL OUTER JOIN': ['left', 'overlap', 'right'],
  'LEFT ANTI JOIN': ['left'],
  'RIGHT ANTI JOIN': ['right'],
  'FULL ANTI JOIN': ['left', 'right'],
  'CROSS JOIN': [],
} as const satisfies Record<string, ReadonlyArray<Region>>;
export type JoinType = keyof typeof JOIN_TYPES;

/** "left outer join", "LEFT", "Left Join" → "LEFT JOIN". */
export function joinType(value: unknown): JoinType | undefined {
  const words = String(value ?? '')
    .toUpperCase()
    .replace(/\b(OUTER|JOIN)\b/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  if (words === 'FULL') return 'FULL OUTER JOIN';
  const name = `${words} JOIN`;
  return name in JOIN_TYPES ? (name as JoinType) : undefined;
}

/** The join whose kept regions are exactly these, for a clickable Venn. */
export function joinForRegions(regions: ReadonlySet<Region>) {
  return (Object.keys(JOIN_TYPES) as Array<JoinType>).find(
    (name) =>
      name !== 'CROSS JOIN' &&
      JOIN_TYPES[name].length === regions.size &&
      JOIN_TYPES[name].every((region) => regions.has(region)),
  );
}

/**
 * Most rows one @Join, @JoinMarks or @GroupBy produces or reads. Teaching data
 * is a few dozen rows, but a 200-byte program can cross join its way to a
 * million on the app thread. Over it the function fails (the viewer says why)
 * instead of returning a silently truncated result.
 */
export const MAX_RESULT_ROWS = 5_000;
/** In every limit error, so the viewer can tell one from other errors. */
export const RESULT_LIMIT_MESSAGE = `more than ${MAX_RESULT_ROWS.toLocaleString('en-US')} rows`;
const overLimit = (name: string) =>
  new Error(`@${name} would produce ${RESULT_LIMIT_MESSAGE}`);

const isRow = (value: unknown): value is Row =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const rowsOf = (items: unknown) =>
  Array.isArray(items) ? items.filter(isRow) : [];

type JoinRow = {
  kind: 'both' | 'left' | 'right' | 'cross';
  l: Row | null;
  r: Row | null;
  li: number | null;
  ri: number | null;
};

/** A key that can match. SQL equality: NULL never equals anything, not
 * even NULL (nor NaN, which equals nothing in JavaScript). */
const isKey = (value: unknown) =>
  value !== null && value !== undefined && !Number.isNaN(value);

/** Each key's positions in `rows`, so matching is one lookup per row. */
function keyIndex(rows: Array<Row>, key: string) {
  const index = new Map<unknown, Array<number>>();
  rows.forEach((row, position) => {
    const value = row[key];
    if (!isKey(value)) return;
    const positions = index.get(value);
    if (positions) positions.push(position);
    else index.set(value, [position]);
  });
  return index;
}

/** Result rows in the order a database would produce them for teaching:
 * each left row with its matches, then the unmatched right rows. Linear in
 * the inputs and the result, which is capped at MAX_RESULT_ROWS. */
export function joinRows(
  left: unknown,
  right: unknown,
  leftKey: string,
  rightKey: string,
  type: unknown,
  name = 'Join',
): Array<JoinRow> {
  const join = joinType(type) ?? 'INNER JOIN';
  const ls = rowsOf(left);
  const rs = rowsOf(right);
  if (ls.length > MAX_RESULT_ROWS || rs.length > MAX_RESULT_ROWS)
    throw overLimit(name);
  if (join === 'CROSS JOIN') {
    // Checked before anything is allocated.
    if (ls.length * rs.length > MAX_RESULT_ROWS) throw overLimit(name);
    return ls.flatMap((l, li) =>
      rs.map((r, ri) => ({ kind: 'cross' as const, l, r, li, ri })),
    );
  }
  const keeps = new Set<Region>(JOIN_TYPES[join]);
  const index = keyIndex(rs, rightKey);
  const rightMatched = new Set<number>();
  const rows: Array<JoinRow> = [];
  const add = (row: JoinRow) => {
    // Duplicate keys multiply rows, so the cap is checked as they are made.
    if (rows.length >= MAX_RESULT_ROWS) throw overLimit(name);
    rows.push(row);
  };
  ls.forEach((l, li) => {
    const value = l[leftKey];
    const matches = (isKey(value) && index.get(value)) || [];
    matches.forEach((ri) => rightMatched.add(ri));
    if (!matches.length) {
      if (keeps.has('left')) add({ kind: 'left', l, r: null, li, ri: null });
    } else if (keeps.has('overlap'))
      matches.forEach((ri) =>
        add({ kind: 'both', l, r: rs[ri] ?? null, li, ri }),
      );
  });
  if (keeps.has('right'))
    rs.forEach((r, ri) => {
      if (!rightMatched.has(ri))
        add({ kind: 'right', l: null, r, li: null, ri });
    });
  return rows;
}

const rowList = z.array(z.any());
const joinParams = {
  left: rowList,
  right: rowList,
  leftKey: z.string(),
  rightKey: z.string(),
  type: z.string(),
};

const numeric = z.union([z.number(), z.array(z.number())]);
/** Applies a math function to a number or each number of an array; a result
 * that is not a finite number (sqrt of a negative) becomes null. */
const mapNumber =
  (fn: (value: number) => number) => (value: number | Array<number>) => {
    const one = (item: number) => {
      const result = fn(item);
      return Number.isFinite(result) ? result : null;
    };
    return Array.isArray(value) ? value.map(one) : one(value);
  };

const AGGREGATES = {
  count: (_values: Array<number>, rows: number) => rows,
  sum: (values: Array<number>) => values.reduce((a, b) => a + b, 0),
  avg: (values: Array<number>) =>
    values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
  min: (values: Array<number>) => (values.length ? Math.min(...values) : null),
  max: (values: Array<number>) => (values.length ? Math.max(...values) : null),
};

/** The data pack's functions: joins and grouping (`dataExplainerPack`). */
export const dataFunctions = [
  defineFunction({
    name: 'Join',
    description: `SQL join of two arrays of objects on leftKey = rightKey, with SQL semantics: one row per matching pair (a key repeated on both sides multiplies rows) and NULL keys never match. type is one of ${Object.keys(JOIN_TYPES).join(', ')}. Returns rows {kind, l, r}: kind is "both" (a matched pair), "left" or "right" (an unmatched row from that side, the other side null) or "cross"; l and r are the joined objects, so read fields as row.l.name.`,
    params: z.object(joinParams),
    returns: rowList,
    fn: ({ left, right, leftKey, rightKey, type }) =>
      joinRows(left, right, leftKey, rightKey, type),
  }),
  defineFunction({
    name: 'JoinMarks',
    description:
      'The items of one side of a @Join (side "left" or "right"), each with two extra fields: outRows, how many result rows it produced (0 = dropped, 2+ = multiplied by duplicate keys), and matched, whether any row on the other side has its key. Use it to build that side\'s table and its rowTones.',
    params: z.object({ ...joinParams, side: z.enum(['left', 'right']) }),
    returns: rowList,
    fn: ({ left, right, leftKey, rightKey, type, side }) => {
      const rows = joinRows(left, right, leftKey, rightKey, type, 'JoinMarks');
      const items = rowsOf(side === 'left' ? left : right);
      const others = rowsOf(side === 'left' ? right : left);
      const [key, otherKey] =
        side === 'left' ? [leftKey, rightKey] : [rightKey, leftKey];
      // One pass over the result and one key index, not a scan per item.
      const outRows = new Array<number>(items.length).fill(0);
      for (const row of rows) {
        const position = side === 'left' ? row.li : row.ri;
        if (position !== null) outRows[position] = (outRows[position] ?? 0) + 1;
      }
      const otherKeys = keyIndex(others, otherKey);
      return items.map((item, index) => ({
        ...item,
        outRows: outRows[index] ?? 0,
        matched: isKey(item[key]) && otherKeys.has(item[key]),
      }));
    },
  }),
  defineFunction({
    name: 'GroupBy',
    description:
      'Groups an array of objects by a field like SQL GROUP BY (NULL keys form one group), in order of first appearance. agg is "count" (default), "sum", "avg", "min" or "max" of valueField. Returns [{key, value, rows}], rows being the group size.',
    params: z.object({
      items: rowList,
      key: z.string(),
      valueField: z.string().optional(),
      agg: z.enum(['count', 'sum', 'avg', 'min', 'max']).optional(),
    }),
    returns: rowList,
    fn: ({ items, key, valueField, agg = 'count' }) => {
      const input = rowsOf(items);
      if (input.length > MAX_RESULT_ROWS) throw overLimit('GroupBy');
      const groups = new Map<unknown, Array<Row>>();
      for (const row of input) {
        const group = row[key] ?? null;
        const bucket = groups.get(group);
        if (bucket) bucket.push(row);
        else groups.set(group, [row]);
      }
      return [...groups].map(([group, rows]) => {
        const values = valueField
          ? rows
              .map((row) => row[valueField])
              .filter(
                (value): value is number =>
                  typeof value === 'number' && Number.isFinite(value),
              )
          : [];
        return {
          key: group,
          value: AGGREGATES[agg](values, rows.length),
          rows: rows.length,
        };
      });
    },
  }),
];

/** Number helpers every catalog gets: maths over a value or an array, and
 * ranges for chart axes. */
export const mathFunctions = [
  defineFunction({
    name: 'Sqrt',
    description: 'Square root of a number, or of each number in an array.',
    params: z.object({ value: numeric }),
    returns: z.any(),
    fn: ({ value }) => mapNumber(Math.sqrt)(value),
  }),
  defineFunction({
    name: 'Pow',
    description: 'base raised to exponent; base may be an array.',
    params: z.object({ base: numeric, exponent: z.number() }),
    returns: z.any(),
    fn: ({ base, exponent }) => mapNumber((value) => value ** exponent)(base),
  }),
  defineFunction({
    name: 'Log',
    description:
      'Logarithm of a number or array, natural unless base is given (e.g. 10).',
    params: z.object({ value: numeric, base: z.number().optional() }),
    returns: z.any(),
    fn: ({ value, base }) =>
      mapNumber((item) =>
        base === undefined ? Math.log(item) : Math.log(item) / Math.log(base),
      )(value),
  }),
  defineFunction({
    name: 'Exp',
    description: 'e raised to a number, or to each number in an array.',
    params: z.object({ value: numeric }),
    returns: z.any(),
    fn: ({ value }) => mapNumber(Math.exp)(value),
  }),
  defineFunction({
    name: 'Range',
    description:
      'Numbers from start to end inclusive, by step (default 1), at most 500 of them; e.g. x values for a chart.',
    params: z.object({
      start: z.number(),
      end: z.number(),
      step: z.number().optional(),
    }),
    returns: z.array(z.number()),
    fn: ({ start, end, step = 1 }) => {
      if (!(step > 0) || end < start) return [];
      const count = Math.min(Math.floor((end - start) / step + 1e-9) + 1, 500);
      // Rounded so 0.1 steps don't print as 0.30000000000000004.
      return Array.from(
        { length: count },
        (_, index) => Math.round((start + index * step) * 1e9) / 1e9,
      );
    },
  }),
];

/** Every function of the full catalog (data pack first, then the maths). */
export const openuiFunctions = [...dataFunctions, ...mathFunctions];
