import { describe, expect, it } from 'vitest';
import {
  JOIN_TYPES,
  MAX_RESULT_ROWS,
  RESULT_LIMIT_MESSAGE,
  joinForRegions,
  joinRows,
  joinType,
  openuiFunctions,
} from './functions.js';

const employees = [
  { id: 1, name: 'Ada', dept: 10 },
  { id: 2, name: 'Grace', dept: 20 },
  { id: 3, name: 'Linus', dept: 10 },
  { id: 4, name: 'Margaret', dept: null },
  { id: 5, name: 'Dennis', dept: 40 },
];
const departments = [
  { id: 10, name: 'Engineering' },
  { id: 20, name: 'Design' },
  { id: 30, name: 'Sales' },
];
const join = (type: string, right: Array<object> = departments) =>
  joinRows(employees, right, 'dept', 'id', type);
const call = (name: string, args: Record<string, unknown>) =>
  openuiFunctions.find((fn) => fn.name === name)!.fn(args as never);

describe('@Join', () => {
  it.each([
    ['INNER JOIN', 3],
    ['LEFT JOIN', 5],
    ['RIGHT JOIN', 4],
    ['FULL OUTER JOIN', 6],
    ['LEFT ANTI JOIN', 2],
    ['RIGHT ANTI JOIN', 1],
    ['FULL ANTI JOIN', 3],
    ['CROSS JOIN', 15],
  ])('%s returns %i rows', (type, count) => {
    expect(join(type)).toHaveLength(count);
  });

  it('never matches a NULL key, even against NULL', () => {
    const withNull = [...departments, { id: null, name: 'Unknown' }];
    const rows = join('FULL OUTER JOIN', withNull);
    expect(rows.find((row) => row.l?.name === 'Margaret')?.kind).toBe('left');
    expect(rows.find((row) => row.r?.name === 'Unknown')?.kind).toBe('right');
  });

  it('multiplies rows for a key repeated on both sides', () => {
    const duplicated = [...departments, { id: 10, name: 'Platform' }];
    const rows = join('INNER JOIN', duplicated);
    expect(rows).toHaveLength(5);
    expect(rows.filter((row) => row.l?.name === 'Ada')).toHaveLength(2);
  });

  it('lists each left row with its matches, then unmatched right rows', () => {
    expect(join('FULL OUTER JOIN').map((row) => row.kind)).toEqual([
      'both',
      'both',
      'both',
      'left',
      'left',
      'right',
    ]);
  });

  it('accepts loose join names', () => {
    expect(joinType('left outer join')).toBe('LEFT JOIN');
    expect(joinType('Full')).toBe('FULL OUTER JOIN');
    expect(joinType('sideways')).toBeUndefined();
  });

  it('maps every non-cross join back from its regions', () => {
    for (const [name, regions] of Object.entries(JOIN_TYPES))
      if (name !== 'CROSS JOIN')
        expect(joinForRegions(new Set(regions))).toBe(name);
    expect(joinForRegions(new Set())).toBeUndefined();
  });
});

describe('@JoinMarks', () => {
  it('counts the result rows each source row produced', () => {
    const marks = call('JoinMarks', {
      left: employees,
      right: [...departments, { id: 10, name: 'Platform' }],
      leftKey: 'dept',
      rightKey: 'id',
      type: 'INNER JOIN',
      side: 'left',
    }) as Array<{ name: string; outRows: number; matched: boolean }>;
    expect(marks.map((mark) => [mark.name, mark.outRows])).toEqual([
      ['Ada', 2],
      ['Grace', 1],
      ['Linus', 2],
      ['Margaret', 0],
      ['Dennis', 0],
    ]);
    expect(marks[3]?.matched).toBe(false);
  });

  it('marks a matched row that an anti join drops', () => {
    const [ada] = call('JoinMarks', {
      left: employees,
      right: departments,
      leftKey: 'dept',
      rightKey: 'id',
      type: 'LEFT ANTI JOIN',
      side: 'left',
    }) as Array<{ outRows: number; matched: boolean }>;
    expect(ada).toMatchObject({ outRows: 0, matched: true });
  });
});

describe('other functions', () => {
  it('groups like GROUP BY, NULL keys together', () => {
    const sales = [
      { region: 'North', amount: 5 },
      { region: null, amount: 1 },
      { region: 'North', amount: 3 },
      { region: null, amount: 2 },
    ];
    expect(
      call('GroupBy', {
        items: sales,
        key: 'region',
        valueField: 'amount',
        agg: 'sum',
      }),
    ).toEqual([
      { key: 'North', value: 8, rows: 2 },
      { key: null, value: 3, rows: 2 },
    ]);
  });

  it('computes math on numbers and arrays', () => {
    expect(call('Sqrt', { value: [100, 400] })).toEqual([10, 20]);
    expect(call('Sqrt', { value: -1 })).toBeNull();
    expect(call('Pow', { base: 2, exponent: 10 })).toBe(1024);
    expect(call('Log', { value: 1000, base: 10 })).toBeCloseTo(3);
    expect(call('Range', { start: 0, end: 0.3, step: 0.1 })).toEqual([
      0, 0.1, 0.2, 0.3,
    ]);
  });
});

// Codex review: a 161-byte program cross joined 500 rows into 250,000, and a
// 214-byte one reached 1,000,000, on the app thread.
describe('result limits', () => {
  const ids = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ id: index }));

  it('refuses a cross join over the limit before allocating it', () => {
    expect(() =>
      joinRows(ids(500), ids(500), 'id', 'id', 'CROSS JOIN'),
    ).toThrow(RESULT_LIMIT_MESSAGE);
    expect(joinRows(ids(50), ids(100), 'id', 'id', 'CROSS JOIN')).toHaveLength(
      5_000,
    );
  });

  it('stops a duplicate-key join as soon as it passes the limit', () => {
    const same = Array.from({ length: 100 }, () => ({ id: 1 }));
    expect(() => joinRows(same, same, 'id', 'id', 'INNER JOIN')).toThrow(
      RESULT_LIMIT_MESSAGE,
    );
  });

  it('refuses inputs over the limit', () => {
    expect(() =>
      call('GroupBy', { items: ids(MAX_RESULT_ROWS + 1), key: 'id' }),
    ).toThrow(RESULT_LIMIT_MESSAGE);
    expect(() =>
      call('JoinMarks', {
        left: ids(MAX_RESULT_ROWS + 1),
        right: ids(1),
        leftKey: 'id',
        rightKey: 'id',
        type: 'LEFT JOIN',
        side: 'left',
      }),
    ).toThrow(RESULT_LIMIT_MESSAGE);
  });

  // Each was quadratic: JoinMarks scanned the result per row, and GroupBy
  // copied a group's rows for every row added to it.
  it('joins, marks and groups 5,000 rows in linear time', () => {
    const rows = ids(MAX_RESULT_ROWS).map((row) => ({ ...row, group: 1 }));
    const started = performance.now();
    expect(joinRows(rows, rows, 'id', 'id', 'INNER JOIN')).toHaveLength(
      MAX_RESULT_ROWS,
    );
    const marks = call('JoinMarks', {
      left: rows,
      right: rows,
      leftKey: 'id',
      rightKey: 'id',
      type: 'INNER JOIN',
      side: 'left',
    }) as Array<{ outRows: number; matched: boolean }>;
    expect(marks.every((mark) => mark.outRows === 1 && mark.matched)).toBe(
      true,
    );
    expect(call('GroupBy', { items: rows, key: 'group' })).toEqual([
      { key: 1, value: MAX_RESULT_ROWS, rows: MAX_RESULT_ROWS },
    ]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('never matches NaN keys, like NULL', () => {
    expect(
      joinRows(
        [{ id: Number.NaN }],
        [{ id: Number.NaN }],
        'id',
        'id',
        'INNER JOIN',
      ),
    ).toEqual([]);
  });
});
