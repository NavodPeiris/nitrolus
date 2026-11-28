import { describe, expect, it } from 'vitest';
import { KitError } from './limits.js';
import {
  checkWhere,
  compareText,
  evaluate,
  filter,
  group,
  join,
  rank,
  select,
  sort,
  type Cell,
  type ColType,
  type Table,
  type Where,
} from './sql.js';

const table = (id: string, columns: [string, ColType][], rows: Cell[][]): Table => ({
  columns: columns.map(([name, type]) => ({ name, type })),
  rows: rows.map((cells, i) => ({ key: `${id}:${i}`, from: [], cells })),
});
const cells = (t: Table) => t.rows.map((row) => row.cells);

const employees = table('e', [['e.id', 'int'], ['e.name', 'text'], ['e.dept', 'int']], [
  [1, 'Ana', 10],
  [2, 'Ben', 20],
  [3, 'Dee', null],
  [4, 'Eli', 40],
]);
const departments = table('d', [['d.id', 'int'], ['d.name', 'text']], [
  [10, 'Sales'],
  [20, 'Ops'],
  [20, 'Ops 2'],
  [30, 'HR'],
]);

describe('join', () => {
  it('INNER keeps only matches, multiplies duplicate keys and never matches NULL', () => {
    const result = join('j', employees, departments, ['dept', 'id'], 'inner', 'j');
    expect(cells(result).map((row) => [row[1], row[4]])).toEqual([
      ['Ana', 'Sales'],
      ['Ben', 'Ops'],
      ['Ben', 'Ops 2'],
    ]);
    expect(result.rows[1].from).toEqual(['e:1', 'd:1']);
  });

  it('LEFT keeps unmatched left rows with NULLs and marks their side', () => {
    const result = join('j', employees, departments, ['dept', 'id'], 'left', 'j');
    expect(cells(result).map((row) => [row[1], row[4]])).toEqual([
      ['Ana', 'Sales'],
      ['Ben', 'Ops'],
      ['Ben', 'Ops 2'],
      ['Dee', null],
      ['Eli', null],
    ]);
    expect(result.rows.filter((row) => row.side === 'left').map((row) => row.from)).toEqual([['e:2'], ['e:3']]);
  });

  it('RIGHT and FULL append unmatched right rows last', () => {
    const right = join('j', employees, departments, ['dept', 'id'], 'right', 'j');
    expect(cells(right).at(-1)).toEqual([null, null, null, 30, 'HR']);
    expect(right.rows.at(-1)!.side).toBe('right');
    const full = join('j', employees, departments, ['dept', 'id'], 'full', 'j');
    expect(full.rows).toHaveLength(6);
  });

  it('RIGHT join with an empty left side still returns every right row', () => {
    const empty = table('x', [['x.k', 'int']], []);
    expect(join('j', empty, departments, ['k', 'id'], 'right', 'j').rows).toHaveLength(4);
  });

  it('CROSS pairs every row and refuses more than 400 pairs instead of truncating', () => {
    expect(join('j', employees, departments, undefined, 'cross', 'j').rows).toHaveLength(16);
    const big = table('b', [['b.n', 'int']], Array.from({ length: 21 }, (_, i) => [i]));
    const other = table('c', [['c.n', 'int']], Array.from({ length: 20 }, (_, i) => [i]));
    expect(() => join('j', big, other, undefined, 'cross', 'j')).toThrow(KitError);
  });

  it('rejects incompatible key types and colliding column names', () => {
    const text = table('t', [['t.id', 'text']], [['10']]);
    expect(() => join('j', employees, text, ['dept', 'id'], 'inner', 'j')).toThrow(/can't join/);
    expect(() => join('j', employees, employees, ['dept', 'dept'], 'inner', 'j')).toThrow(/both sides/);
  });
});

describe('predicates (three-valued)', () => {
  const t = table('t', [['t.v', 'int']], [[1], [null]]);
  const holds = (where: Where, row = 1) => evaluate(t, t.rows[row], where);

  it('a comparison with NULL is unknown, including !=', () => {
    expect(holds({ col: 'v', op: '=', value: 1 })).toBeNull();
    expect(holds({ col: 'v', op: '!=', value: 1 })).toBeNull();
    expect(holds({ col: 'v', op: 'in', value: [1, 2] })).toBeNull();
    expect(holds({ col: 'v', op: 'is_null' })).toBe(true);
  });

  it('NOT IN keeps values outside the list, and a NULL value stays unknown', () => {
    expect(holds({ col: 'v', op: 'not_in', value: [2, 3] }, 0)).toBe(true);
    expect(holds({ col: 'v', op: 'not_in', value: [1, 2] }, 0)).toBe(false);
    expect(holds({ col: 'v', op: 'not_in', value: [2, 3] })).toBeNull();
    expect(() => checkWhere(t, { col: 'v', op: 'not_in', value: [1, null] }, 'w')).toThrow(/is_null or not_null/);
  });

  it('AND/OR follow SQL truth tables', () => {
    const unknown: Where = { col: 'v', op: '=', value: 1 };
    const isFalse: Where = { col: 'v', op: 'not_null' };
    const isTrue: Where = { col: 'v', op: 'is_null' };
    expect(holds({ all: [isFalse, unknown] })).toBe(false);
    expect(holds({ all: [isTrue, unknown] })).toBeNull();
    expect(holds({ any: [isTrue, unknown] })).toBe(true);
    expect(holds({ any: [isFalse, unknown] })).toBeNull();
  });

  it('WHERE keeps only true rows and resolves bare column names', () => {
    expect(cells(filter(employees, { col: 'dept', op: '!=', value: 10 }, 'f'))).toEqual([
      [2, 'Ben', 20],
      [4, 'Eli', 40],
    ]);
  });

  it('rejects ambiguous bare names', () => {
    const both = join('j', employees, departments, ['dept', 'id'], 'inner', 'j');
    expect(() => filter(both, { col: 'name', op: '=', value: 'Ana' }, 'f')).toThrow(/ambiguous/);
  });
});

describe('group', () => {
  const sales = table('s', [['s.region', 'text'], ['s.amount', 'int']], [
    ['N', 10],
    [null, 5],
    ['N', null],
    [null, 7],
  ]);

  it('puts NULL keys in one group, in order of first appearance', () => {
    const result = group('g', sales, ['region'], [{ fn: 'count', as: 'n' }, { fn: 'count', col: 'amount', as: 'non_null' }, { fn: 'sum', col: 'amount', as: 'total' }], undefined, 'g');
    expect(cells(result)).toEqual([
      ['N', 2, 1, 10],
      [null, 2, 2, 12],
    ]);
    expect(result.rows[0].from).toEqual(['s:0', 's:2']);
  });

  it('aggregates over only NULLs give NULL, and empty input differs with and without GROUP BY', () => {
    const nulls = table('n', [['n.v', 'int']], [[null]]);
    expect(cells(group('g', nulls, [], [{ fn: 'sum', col: 'v', as: 's' }], undefined, 'g'))).toEqual([[null]]);
    const empty = table('n', [['n.k', 'text'], ['n.v', 'int']], []);
    expect(cells(group('g', empty, [], [{ fn: 'count', as: 'c' }, { fn: 'max', col: 'v', as: 'm' }], undefined, 'g'))).toEqual([[0, null]]);
    expect(group('g', empty, ['k'], [{ fn: 'count', as: 'c' }], undefined, 'g').rows).toEqual([]);
  });

  it('HAVING filters groups by aggregate aliases', () => {
    const result = group('g', sales, ['region'], [{ fn: 'sum', col: 'amount', as: 'total' }], { col: 'total', op: '>', value: 10 }, 'g');
    expect(cells(result)).toEqual([[null, 12]]);
  });

  it('rejects an int sum that is not a safe integer, at exactly 2^53', () => {
    const big = table('b', [['b.v', 'int']], [[2 ** 53 - 1], [1]]);
    expect(() => group('g', big, [], [{ fn: 'sum', col: 'v', as: 's' }], undefined, 'g')).toThrow(/too large/);
    const fits = table('b', [['b.v', 'int']], [[2 ** 53 - 2], [1]]);
    expect(cells(group('g', fits, [], [{ fn: 'sum', col: 'v', as: 's' }], undefined, 'g'))).toEqual([[2 ** 53 - 1]]);
  });
});

describe('sort and rank', () => {
  const scores = table('s', [['s.name', 'text'], ['s.team', 'text'], ['s.score', 'int']], [
    ['A', 'x', 90],
    ['B', 'x', null],
    ['C', 'x', 90],
    ['D', 'x', 70],
    ['E', 'y', null],
  ]);

  it('ASC puts NULLs last, DESC puts them first, and ties keep input order', () => {
    expect(cells(sort(scores, [{ col: 'score', dir: 'asc' }], 's')).map((r) => r[0])).toEqual(['D', 'A', 'C', 'B', 'E']);
    expect(cells(sort(scores, [{ col: 'score', dir: 'desc' }], 's')).map((r) => r[0])).toEqual(['B', 'E', 'A', 'C', 'D']);
  });

  it('ROW_NUMBER, RANK and DENSE_RANK handle ties and treat NULLs as peers', () => {
    const order = [{ col: 'score', dir: 'desc' as const }];
    const ranked = (fn: 'row_number' | 'rank' | 'dense_rank') =>
      cells(rank(scores, fn, ['team'], order, 'r', 'r')).map((r) => `${r[0]}${r[3]}`);
    expect(ranked('row_number')).toEqual(['B1', 'A2', 'C3', 'D4', 'E1']);
    expect(ranked('rank')).toEqual(['B1', 'A2', 'C2', 'D4', 'E1']);
    expect(ranked('dense_rank')).toEqual(['B1', 'A2', 'C2', 'D3', 'E1']);
  });

  it('select projects by name and keeps row identity', () => {
    const projected = select(employees, ['name'], 's');
    expect(projected.columns.map((c) => c.name)).toEqual(['e.name']);
    expect(projected.rows[0]).toMatchObject({ key: 'e:0', from: ['e:0'] });
  });
});

describe('compareText', () => {
  it('orders by code point, so an astral character sorts after U+FFFD (unlike UTF-16 comparison)', () => {
    const astral = String.fromCodePoint(0x1f600);
    const replacement = String.fromCodePoint(0xfffd);
    expect(astral < replacement).toBe(true); // what plain JS (UTF-16 units) does
    expect(compareText(astral, replacement)).toBe(1);
    expect(compareText('a', 'ab')).toBe(-1);
    expect(compareText('B', 'a')).toBe(-1); // byte order, not locale order
  });
});
