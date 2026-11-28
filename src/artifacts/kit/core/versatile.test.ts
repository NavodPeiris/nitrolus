/* oxlint-disable unicorn/no-thenable -- CASE branches are { "when", "then" } in scene scripts, as in SQL */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compileScript as compileScriptWith, type ChartObject, type CompiledScript, type TableObject } from './scene.js';
import { ALL_PACKS } from './packs.js';
import { DATASETS, datasetReference } from './datasets.js';
import { columnFormula, formula, parseExpr, rowEvaluation, type Expr } from './expr.js';
import { computeMs, MOTION } from './timing.js';
import { LIMITS } from './limits.js';
/** Every pack on: these tests cover the whole compiler. */
const compileScript = (input: unknown) => compileScriptWith(input, ALL_PACKS);

const script = (objects: unknown[], scenes: unknown[]) => ({ version: 1, title: 'T', takeaway: 'Takeaway', objects, scenes });
const compiled = (s: unknown): CompiledScript => {
  const result = compileScript(s);
  if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
  return result.compiled;
};
const errors = (s: unknown) => {
  const result = compileScript(s);
  return 'diagnostics' in result ? result.diagnostics : [];
};
const table = (c: CompiledScript, id: string) => c.objects.get(id) as TableObject;
const cells = (c: CompiledScript, id: string) => table(c, id).data.rows.map((r) => r.cells);

const people = { id: 'p', type: 'table', alias: 'p', columns: ['name:text', 'salary:int', 'bonus_pct:number', 'team:text'], rows: [['Ana', 5200, 0.1, 'A'], ['Ben', 4000, null, 'B'], ['Cy', 3000, 0.05, null]] };
const computeScript = (expr: unknown, extra: Record<string, unknown> = {}, objects: unknown[] = [people]) =>
  script(
    [...objects, { id: 'c', type: 'table', derive: { op: 'compute', source: 'p', as: 'out', expr, ...extra } }],
    [{ caption: 'Compute', show: ['p', 'c'], actions: [{ do: 'build', target: 'c', mode: 'stepwise' }] }, { caption: 'Done', show: ['c'], actions: [] }],
  );
const out = (expr: unknown, extra?: Record<string, unknown>, objects?: unknown[]) => cells(compiled(computeScript(expr, extra, objects)), 'c').map((row) => row.at(-1));

describe('compact script syntax', () => {
  it('accepts "name:type" columns and compiles them like the object form', () => {
    const compact = compiled(script([people], [{ caption: 'a', show: ['p'], actions: [] }, { caption: 'b', show: ['p'], actions: [] }]));
    const long = compiled(
      script(
        [{ ...people, columns: [{ name: 'name', type: 'text' }, { name: 'salary', type: 'int' }, { name: 'bonus_pct', type: 'number' }, { name: 'team', type: 'text' }] }],
        [{ caption: 'a', show: ['p'], actions: [] }, { caption: 'b', show: ['p'], actions: [] }],
      ),
    );
    expect(table(compact, 'p').data).toEqual(table(long, 'p').data);
  });

  it('rejects a column type it does not know, with the fix', () => {
    expect(errors(script([{ ...people, columns: ['name:string', 'salary:int', 'bonus_pct:number', 'team:text'] }], []))[0]).toMatch(/objects\.0\.columns\.0: expected "name:type" with type int, number, text or bool/);
  });

  it('titles tables that give none: sources by id, computed tables by their step', () => {
    const c = compiled(computeScript({ col: 'salary' }));
    expect(table(c, 'p').title).toBe('p');
    expect(table(c, 'c').title).toBe('With out');
  });
});

describe('built-in datasets', () => {
  // Datasets are frozen once published: stored pages name them. Change one by
  // adding a new name (employees_v2), never by editing these rows.
  it('are frozen: their content never changes', () => {
    const hashes = Object.fromEntries(Object.entries(DATASETS).map(([name, d]) => [name, createHash('sha256').update(JSON.stringify([d.columns, d.rows])).digest('hex').slice(0, 16)]));
    expect(hashes).toMatchInlineSnapshot(`
      {
        "customers": "2dcf4dee66027a88",
        "departments": "28d021913e147e55",
        "employees": "575b81c301cbde6d",
        "orders": "1ba03793e22cf719",
        "products": "d125c2c822ff5335",
        "sales": "c18d9420e8d73396",
        "students": "b2af990e8378c0bc",
        "web_events": "457e38fde6d47f70",
      }
    `);
  });

  it.each(Object.keys(DATASETS))('%s fits the source table limits and compiles', (name) => {
    const d = DATASETS[name];
    expect(d.columns.length).toBeLessThanOrEqual(LIMITS.table.columns);
    expect(d.rows.length).toBeLessThanOrEqual(LIMITS.table.rows);
    const c = compiled(script([{ id: 't', type: 'table', dataset: name, alias: 't' }], [{ caption: 'a', show: ['t'], actions: [] }, { caption: 'b', show: ['t'], actions: [] }]));
    expect(table(c, 't').data.rows).toHaveLength(d.rows.length);
    expect(table(c, 't').title).toBe(name);
  });

  it('pick rows by index and add a few for an edge case, typed like source rows', () => {
    const base = { id: 'e', type: 'table', dataset: 'employees', alias: 'e' };
    const c = compiled(script([{ ...base, rows: [0, 5], add: [[11, 'Kim', null, 47000, 6, '2024-06-01']] }], [{ caption: 'a', show: ['e'], actions: [] }, { caption: 'b', show: ['e'], actions: [] }]));
    expect(cells(c, 'e').map((r) => r[1])).toEqual(['Ana', 'Farid', 'Kim']);
    expect(errors(script([{ ...base, add: [[11, 'Kim', 'x', 1, 1, 'd']] }], []))[0]).toMatch(/add\.0\.2: expected a int or null for column dept_id/);
    expect(errors(script([{ ...base, rows: [99] }], []))[0]).toMatch(/rows\.0: expected a whole number from 0 to 9/);
    expect(errors(script([{ ...base, dataset: 'payroll' }], []))[0]).toMatch(/dataset: expected one of employees, departments/);
    // A join of two whole datasets can pass the 8-column limit: keep the columns the step needs.
    expect(errors(script([{ ...base, columns: ['name', 'wage'] }], []))[0]).toMatch(/columns\.1: employees has no column "wage"; its columns are id, name/);
    const picked = compiled(script([{ ...base, columns: ['salary', 'name'] }], [{ caption: 'a', show: ['e'], actions: [] }, { caption: 'b', show: ['e'], actions: [] }]));
    expect(cells(picked, 'e')[0]).toEqual([72000, 'Ana']);
  });

  it('join with each other the way their notes promise', () => {
    const c = compiled(
      script(
        [
          { id: 'e', type: 'table', dataset: 'employees', alias: 'e', columns: ['id', 'name', 'dept_id'] },
          { id: 'd', type: 'table', dataset: 'departments', alias: 'd', columns: ['id', 'name'] },
          { id: 'j', type: 'table', derive: { op: 'join', left: 'e', right: 'd', on: ['dept_id', 'd.id'], kind: 'left' } },
          { id: 'o', type: 'table', dataset: 'orders', alias: 'o', columns: ['id', 'customer_id', 'qty'] },
          { id: 'cu', type: 'table', dataset: 'customers', alias: 'cu', columns: ['id', 'name'] },
          { id: 'oc', type: 'table', derive: { op: 'join', left: 'cu', right: 'o', on: ['cu.id', 'customer_id'], kind: 'left' } },
        ],
        [{ caption: 'a', show: ['e', 'd'], actions: [{ do: 'build', target: 'j' }] }, { caption: 'b', show: ['cu', 'o'], actions: [{ do: 'build', target: 'oc' }] }],
      ),
    );
    // Farid (NULL dept) and Hugo (dept 40) find no department.
    const unmatched = table(c, 'j').data.rows.filter((r) => r.side === 'left').map((r) => r.cells[1]);
    expect(unmatched).toEqual(['Farid', 'Hugo']);
    // Evergreen never ordered.
    expect(table(c, 'oc').data.rows.filter((r) => r.side === 'left').map((r) => r.cells[1])).toEqual(['Evergreen']);
  });

  it('give the prompt one compact line each', () => {
    const lines = datasetReference().split('\n');
    expect(lines).toHaveLength(Object.keys(DATASETS).length);
    expect(lines[0]).toMatch(/^employees\(id int, name text, dept_id int, salary int, manager_id int, hired text\): /);
  });
});

describe('compute', () => {
  const salary = { col: 'salary' };
  it('follows PostgreSQL in SQL: int / int truncates toward zero', () => {
    expect(out({ fn: '/', args: [salary, 3000] })).toEqual([1, 1, 1]);
    expect(out({ fn: '/', args: [{ fn: '-', args: [0, salary] }, 3000] })).toEqual([-1, -1, -1]);
    // A decimal operand makes it exact division.
    expect(out({ fn: '/', args: [salary, 3000.5] })).toEqual([5200, 4000, 3000].map((v) => Number((v / 3000.5).toPrecision(15))));
  });

  it('divides exactly in Excel and pandas, where / is true division', () => {
    expect(out({ fn: '/', args: [salary, 3000] }, { formula: 'pandas' })[0]).toBeCloseTo(1.7333333);
    const sheet = [{ ...people, look: 'sheet' }];
    expect(out({ fn: '/', args: [salary, 4000] }, {}, sheet)).toEqual([1.3, 1, 0.75]);
  });

  it('rejects division by zero with the row and the fix; safe_divide gives NULL', () => {
    const zero = { ...people, rows: [['Ana', 5200, 0, 'A']] };
    expect(errors(computeScript({ fn: '/', args: [salary, { col: 'bonus_pct' }] }, {}, [zero]))[0]).toMatch(/row 1 divides by zero; use safe_divide to get NULL instead/);
    expect(out({ fn: 'safe_divide', args: [salary, { col: 'bonus_pct' }] }, {}, [zero])).toEqual([null]);
  });

  it('keeps SQL NULL rules: arithmetic with NULL is NULL, concat skips NULL, coalesce picks the first value', () => {
    expect(out({ fn: '*', args: [salary, { col: 'bonus_pct' }] })).toEqual([520, null, 150]);
    expect(out({ fn: 'concat', args: [{ col: 'name' }, '-', { col: 'team' }] })).toEqual(['Ana-A', 'Ben-B', 'Cy-']);
    expect(out({ fn: 'coalesce', args: [{ col: 'bonus_pct' }, 0] })).toEqual([0.1, 0, 0.05]);
  });

  it('refuses Excel arithmetic on an empty cell, which Excel would treat as 0', () => {
    expect(errors(computeScript({ fn: '*', args: [salary, { col: 'bonus_pct' }] }, { formula: 'excel' }))[0]).toMatch(/row 2: Excel treats an empty cell as 0/);
  });

  it('evaluates CASE in order, a NULL condition falling through', () => {
    const expr = { case: [{ when: { col: 'team', op: '=', value: 'A' }, then: 'alpha' }, { when: { col: 'salary', op: '<', value: 3500 }, then: 'small' }], else: 'other' };
    // Cy's team is NULL: the first condition is unknown, the second is true.
    expect(out(expr)).toEqual(['alpha', 'other', 'small']);
  });

  it('rounds half away from zero and removes float noise', () => {
    expect(out({ fn: 'round', args: [{ fn: '*', args: [salary, 0.0125] }], digits: 1 })).toEqual([65, 50, 37.5]);
    expect(out({ fn: '*', args: [{ fn: '+', args: [0.1, 0.2] }, 1] })).toEqual([0.3, 0.3, 0.3]);
  });

  it('infers types and rejects mixed branches, bool concat and text arithmetic', () => {
    const c = compiled(computeScript({ fn: '*', args: [salary, 2] }));
    expect(table(c, 'c').data.columns.at(-1)).toEqual({ name: 'out', type: 'int' });
    expect(errors(computeScript({ case: [{ when: { col: 'team', op: '=', value: 'A' }, then: 1 }], else: 'x' }))[0]).toMatch(/mixes int and text/);
    expect(errors(computeScript({ fn: '+', args: [{ col: 'name' }, 1] }))[0]).toMatch(/\+ needs numbers; use concat for text/);
    expect(errors(computeScript(null))[0]).toMatch(/always NULL/);
  });

  it('bounds expressions: parts, nesting and unknown columns', () => {
    let deep: unknown = salary;
    for (let i = 0; i < 5; i++) deep = { fn: '+', args: [deep, 1] };
    // The JSON depth guard or the expression's own limit stops it, whichever comes first.
    expect(errors(computeScript(deep))[0]).toMatch(/nest(s|ed) more than/);
    const wide = { fn: 'coalesce', args: [1, 2, 3, { fn: 'concat', args: ['a', 'b', 'c', 'd'] }] };
    expect(errors(computeScript({ fn: '+', args: [wide, { fn: '+', args: [{ fn: '+', args: [1, 2] }, 3] }] }))[0]).toMatch(/more than 12 parts/);
    expect(errors(computeScript({ col: 'wage' }))[0]).toMatch(/unknown column "wage"/);
    expect(errors(computeScript({ fn: 'pow', args: [1, 2] }))[0]).toMatch(/expected one of \+, -, \*, \/, safe_divide/);
  });

  it('rejects a name already used and a query that never computes the column', () => {
    expect(errors(computeScript(1))).toEqual([]);
    const clash = script([people, { id: 'c', type: 'table', derive: { op: 'compute', source: 'p', as: 'salary', expr: 1 } }], [{ caption: 'a', show: ['p'], actions: [] }, { caption: 'b', show: ['p'], actions: [] }]);
    expect(errors(clash)[0]).toMatch(/a column named "salary" already exists/);
    const code = { id: 'q', type: 'code', language: 'sql', code: 'SELECT name, salary * 2 AS doubled\nFROM p;' };
    expect(errors(computeScript({ fn: '*', args: [salary, 2] }, {}, [people, code]))[0]).toMatch(/the SQL code never mentions "out"/);
  });
});

describe('formulas generated from the expression', () => {
  const expr = parseExpr(
    { case: [{ when: { all: [{ col: 'salary', op: '>', value: 5000 }, { col: 'team', op: 'in', value: ['A', 'B'] }] }, then: { fn: 'round', args: [{ fn: '*', args: [{ col: 'salary' }, 0.1] }], digits: 0 } }], else: 0 },
    'e',
    (w) => w as never,
  );
  const c = compiled(computeScript({ case: [{ when: { all: [{ col: 'salary', op: '>', value: 5000 }, { col: 'team', op: 'in', value: ['A', 'B'] }] }, then: { fn: 'round', args: [{ fn: '*', args: [{ col: 'salary' }, 0.1] }], digits: 0 } }], else: 0 }));
  const data = table(c, 'c').data;

  it('in SQL, as a column expression', () => {
    expect(columnFormula(expr, 'sql', 'bonus', data)).toBe("CASE WHEN salary > 5000 AND team IN ('A', 'B') THEN ROUND(salary * 0.1, 0) ELSE 0 END AS bonus");
  });

  it('in Excel, with this row\'s cell references', () => {
    expect(columnFormula(expr, 'excel', 'bonus', data, 1)).toBe('=IF(AND(B3>5000, OR(D3="A", D3="B")), ROUND(B3*0.1, 0), 0)');
  });

  it('in pandas', () => {
    expect(columnFormula(expr, 'pandas', 'bonus', data)).toBe('df["bonus"] = pd.Series(np.select([((df["salary"] > 5000) & (df["team"].isin(["A", "B"]))).fillna(False)], [(df["salary"] * 0.1).round(0)], default=0), index=df.index)');
  });

  it('with one row\'s values substituted, for the evaluation chip', () => {
    expect(rowEvaluation(expr, 'excel', data, data.rows[0])).toBe('IF(AND(5200>5000, OR("A"="A", "A"="B")), ROUND(5200*0.1, 0), 0)');
  });

  it('shows safe_divide honestly in each language', () => {
    const e: Expr = { fn: 'safe_divide', args: [{ col: 'salary' }, { col: 'bonus_pct' }] };
    const col = { col: (n: string) => n };
    expect(formula(e, 'sql', col)).toBe('salary / NULLIF(bonus_pct, 0)');
    expect(formula(e, 'excel', col)).toBe('IFERROR(salary/bonus_pct, "")');
  });

  it('parenthesises by precedence', () => {
    const e = (fn: string, a: unknown, b: unknown) => ({ fn, args: [a, b] }) as Expr;
    const col = { col: (n: string) => n };
    expect(formula(e('*', e('+', { col: 'a' }, { col: 'b' }), { col: 'c' }), 'sql', col)).toBe('(a + b) * c');
    expect(formula(e('-', { col: 'a' }, e('-', { col: 'b' }, { col: 'c' })), 'sql', col)).toBe('a - (b - c)');
    expect(formula(e('+', e('*', { col: 'a' }, { col: 'b' }), { col: 'c' }), 'sql', col)).toBe('a * b + c');
  });

  it('stores the card formula, defaulting to Excel on a sheet and pandas beside Python code', () => {
    expect(table(c, 'c').formula).toMatch(/^CASE WHEN .* AS out$/);
    const sheet = compiled(computeScript({ fn: '*', args: [{ col: 'salary' }, 2] }, {}, [{ ...people, look: 'sheet' }]));
    expect(table(sheet, 'c').formula).toBe('=B2*2');
    expect(table(sheet, 'c').look).toBe('sheet');
    const py = compiled(computeScript({ fn: '*', args: [{ col: 'salary' }, 2] }, {}, [people, { id: 'q', type: 'code', language: 'python', code: 'df["out"] = df["salary"] * 2' }]));
    expect(table(py, 'c').formula).toBe('df["out"] = df["salary"] * 2');
  });
});

describe('compute timing', () => {
  it('budgets the stepwise evaluation of the first rows', () => {
    const c = compiled(computeScript({ fn: '*', args: [{ col: 'salary' }, 2] }));
    const build = c.scenes[0].actions[0];
    expect(build.ms).toBeGreaterThanOrEqual(computeMs(3, true));
    expect(computeMs(40, true)).toBe(computeMs(3, true));
    expect(computeMs(3, false)).toBe(MOTION.computeRest);
  });
});

describe('chart', () => {
  const sales = { id: 's', type: 'table', dataset: 'sales', alias: 's' };
  const byMonth = { id: 'm', type: 'table', derive: { op: 'group', source: 's', by: ['month'], aggs: [{ fn: 'sum', col: 'revenue', as: 'revenue' }] } };
  const chart = (extra: Record<string, unknown> = {}) => ({ id: 'ch', type: 'chart', source: 'm', x: 'month', y: 'revenue', ...extra });
  const chartScript = (extra?: Record<string, unknown>, scenes?: unknown[]) =>
    script([sales, byMonth, chart(extra)], scenes ?? [{ caption: 'Data', show: ['s'], actions: [] }, { caption: 'Plot', show: ['m', 'ch'], actions: [{ do: 'build', target: 'm' }, { do: 'highlight', target: 'ch', where: { col: 'revenue', op: '>', value: 30000 }, tone: 'accent' }, { do: 'note', target: 'ch', row: 3, text: 'Best month' }] }]);

  it('plots a computed table and is highlighted and annotated by row', () => {
    const c = compiled(chartScript());
    const ch = c.objects.get('ch') as ChartObject;
    expect([ch.x, ch.y, ch.kind]).toEqual(['s.month', ['revenue'], 'bar']);
    const [build, highlight, note] = c.scenes[1].actions;
    // Building the table draws the chart beside it.
    expect(build.ms).toBeGreaterThanOrEqual(MOTION.chartGrow);
    expect(highlight).toMatchObject({ target: 'ch', keys: ['m:g1', 'm:g3'] });
    expect(note).toMatchObject({ target: 'ch', key: 'm:g3' });
  });

  it('can be built directly: its table is computed without being shown', () => {
    const c = compiled(chartScript({}, [{ caption: 'Data', show: ['s'], actions: [] }, { caption: 'Plot', show: ['ch'], actions: [{ do: 'build', target: 'ch' }] }]));
    expect(c.scenes[1].actions[0]).toMatchObject({ target: 'ch', chain: ['m'], ms: MOTION.chartGrow, beats: 1 });
  });

  it('rejects text y, duplicate x, too many points and highlights before the build', () => {
    expect(errors(chartScript({ y: 'month' }))[0]).toMatch(/"month" is text; a chart plots numbers/);
    const raw = script([sales, { id: 'ch', type: 'chart', source: 's', x: 'region', y: 'revenue' }], [{ caption: 'a', show: ['ch'], actions: [] }, { caption: 'b', show: ['ch'], actions: [] }]);
    expect(errors(raw)[0]).toMatch(/x has the value "North" twice; group by it first/);
    expect(errors(chartScript({}, [{ caption: 'a', show: ['ch'], actions: [{ do: 'highlight', target: 'ch', rows: [0], tone: 'accent' }] }, { caption: 'b', show: ['ch'], actions: [] }]))[0]).toMatch(/"m" is not built yet/);
    expect(errors(chartScript({ y: ['revenue', 'revenue'] }))[0]).toMatch(/appears twice/);
  });

  it('allows two series on one scale, and rejects two that differ tenfold', () => {
    const two = (b: string) => ({ id: 'm', type: 'table', derive: { op: 'group', source: 's', by: ['month'], aggs: [{ fn: 'sum', col: 'revenue', as: 'revenue' }, { fn: b === 'units' ? 'sum' : 'max', col: b === 'units' ? 'units' : 'revenue', as: b }] } });
    const scenes = [{ caption: 'a', show: ['s'], actions: [] }, { caption: 'b', show: ['ch'], actions: [{ do: 'build', target: 'ch' }] }];
    const c = compiled(script([sales, two('top'), chart({ y: ['revenue', 'top'], kind: 'line' })], scenes));
    expect((c.objects.get('ch') as ChartObject).y).toEqual(['revenue', 'top']);
    expect(errors(script([sales, two('units'), chart({ y: ['revenue', 'units'], kind: 'line' })], scenes))[0]).toMatch(/revenue and units differ more than tenfold, so one would be a flat line; plot them in two charts/);
  });
});

describe('the "try it" control', () => {
  const base = () => ({
    version: 1,
    title: 'Joins',
    takeaway: 'Takeaway',
    objects: [
      { id: 'e', type: 'table', dataset: 'employees', alias: 'e', columns: ['name', 'dept_id'] },
      { id: 'd', type: 'table', dataset: 'departments', alias: 'd', columns: ['id', 'name'] },
      { id: 'j', type: 'table', derive: { op: 'join', left: 'e', right: 'd', on: ['dept_id', 'd.id'], kind: 'inner' } },
      { id: 'top', type: 'table', derive: { op: 'limit', source: 'j', n: 3 } },
    ] as Record<string, unknown>[],
    scenes: [
      { caption: 'Join', show: ['e', 'd', 'j'], actions: [{ do: 'build', target: 'j' }, { do: 'note', target: 'j', row: 7, text: 'last' }] },
      { caption: 'Top', show: ['top'], actions: [{ do: 'build', target: 'top' }] },
    ],
  });

  it('compiles every option, keeping each one\'s tables', () => {
    const c = compiled({ ...base(), vary: { target: 'j', field: 'kind', options: ['inner', 'left', 'full'] } });
    expect(c.vary).toMatchObject({ target: 'j', field: 'kind', label: 'Join type', selected: 0 });
    expect(c.vary!.options.map((o) => [o.label, o.tables.get('j')!.rows.length, o.tables.get('top')!.rows.length])).toEqual([
      ['INNER', 8, 3],
      ['LEFT', 10, 3],
      ['FULL', 11, 3],
    ]);
  });

  it('checks options against the scenes of the variant only, not the original captions', () => {
    // The note on row 7 exists only in the original; a variant with fewer rows still compiles.
    const s = base();
    (s.objects[2] as { derive: Record<string, unknown> }).derive = { op: 'join', left: 'e', right: 'd', on: ['dept_id', 'd.id'], kind: 'left' };
    expect(errors({ ...s, vary: { target: 'j', field: 'kind', options: ['left', 'inner'] } })).toEqual([]);
  });

  // Stack review S3: the variant's scenes never build "j", but it kept the original takeaway that counts it.
  it('accepts a computed takeaway: it is checked once, against the original walkthrough', () => {
    const c = compiled({ ...base(), takeaway: 'Matched: {rows:j}.', vary: { target: 'j', field: 'kind', options: ['inner', 'left'] } });
    expect(c.takeaway).toBe('Matched: 8.');
    expect(errors({ ...base(), takeaway: 'Matched: {rows:nope}.', vary: { target: 'j', field: 'kind', options: ['inner', 'left'] } })[0]).toMatch(/^takeaway: \{rows:nope\} needs a computed table/);
  });

  it('rejects options that do not compile, naming the option', () => {
    expect(errors({ ...base(), vary: { target: 'j', field: 'kind', options: ['inner', 'sideways'] } })[0]).toMatch(/^vary\.options\.1: with "sideways": objects\.2\.derive\.kind: expected one of inner, left, right, full/);
    expect(errors({ ...base(), vary: { target: 'top', field: 'n', options: [3, 0] } })[0]).toMatch(/vary\.options\.1: with 0: .*n: expected a whole number from 1 to 20/);
  });

  it('rejects a field that does not fit the step, a missing current value and duplicates', () => {
    expect(errors({ ...base(), vary: { target: 'j', field: 'n', options: [1, 2] } })[0]).toMatch(/n applies to a limit step; "j" is a join/);
    expect(errors({ ...base(), vary: { target: 'j', field: 'kind', options: ['left', 'full'] } })[0]).toMatch(/include the value the script uses \("inner"\)/);
    expect(errors({ ...base(), vary: { target: 'j', field: 'kind', options: ['inner', 'inner'] } })[0]).toMatch(/appears twice/);
    expect(errors({ ...base(), vary: { target: 'e', field: 'kind', options: ['inner', 'left'] } })[0]).toMatch(/"e" is not a computed table/);
    expect(errors({ ...base(), vary: { target: 'j', field: 'kind', options: ['inner', 'left', 'right', 'full', 'cross'] } })[0]).toMatch(/expected 2 to 4 items/);
  });
});

describe('more ops', () => {
  const sales = { id: 's', type: 'table', dataset: 'sales', alias: 's' };
  const one = (derive: Record<string, unknown>, objects: unknown[] = [sales]) =>
    script([...objects, { id: 'r', type: 'table', derive }], [{ caption: 'a', show: ['r'], actions: [{ do: 'build', target: 'r', mode: 'stepwise' }] }, { caption: 'b', show: ['r'], actions: [] }]);
  const result = (derive: Record<string, unknown>, objects?: unknown[]) => table(compiled(one(derive, objects)), 'r').data;

  describe('pivot', () => {
    it('spreads one column into columns, aggregating each cell', () => {
      const data = result({ op: 'pivot', source: 's', rows: 'month', columns: 'region', value: 'revenue', fn: 'sum' });
      expect(data.columns.map((c) => c.name)).toEqual(['s.month', 'north', 'south', 'east']);
      // East sold nothing in March: an empty cell is NULL.
      expect(data.rows.map((r) => r.cells)).toEqual([
        ['2024-01', 12400, 9800, 7300],
        ['2024-02', 13100, 9100, 7900],
        ['2024-03', 14800, 10400, null],
        ['2024-04', 15200, 11900, 8600],
      ]);
      expect(data.rows[0].from).toEqual(['s:0', 's:1', 's:2']);
    });

    it('counts empty cells as 0, and count_distinct ignores NULLs', () => {
      const counts = result({ op: 'pivot', source: 's', rows: 'month', columns: 'region', value: 'revenue', fn: 'count' });
      expect(counts.rows[2].cells).toEqual(['2024-03', 1, 1, 0]);
      const web = { id: 'w', type: 'table', dataset: 'web_events', alias: 'w' };
      const distinct = result({ op: 'group', source: 'w', by: ['event'], aggs: [{ fn: 'count_distinct', col: 'channel', as: 'channels' }, { fn: 'count', as: 'n' }] }, [web]);
      // One visit has no channel: 3 channels, not 4.
      expect(distinct.rows[0].cells).toEqual(['visit', 3, 7]);
    });

    it('rejects a pivot wider than 6 columns, and two values that name the same column', () => {
      const wide = { id: 'w', type: 'table', alias: 'w', columns: ['k:text', 'c:text', 'v:int'], rows: ['a', 'b', 'c', 'd', 'e', 'f'].map((c) => ['x', c, 1]) };
      expect(errors(one({ op: 'pivot', source: 'w', rows: 'k', columns: 'c', value: 'v', fn: 'sum' }, [wide]))[0]).toMatch(/the pivot makes 7 columns \(1 \+ 6 values of c\); at most 6\. Filter first/);
      const clash = { id: 'w', type: 'table', alias: 'w', columns: ['k:text', 'c:text', 'v:int'], rows: [['x', 'Q 1', 1], ['x', 'q-1', 2]] };
      expect(errors(one({ op: 'pivot', source: 'w', rows: 'k', columns: 'c', value: 'v', fn: 'sum' }, [clash]))[0]).toMatch(/two pivot columns would both be named "q_1"/);
    });
  });

  describe('window', () => {
    const scores = { id: 't', type: 'table', alias: 't', columns: ['day:int', 'team:text', 'pts:int'], rows: [[1, 'A', 5], [2, 'A', 3], [2, 'A', 4], [3, 'A', null], [1, 'B', 7]] };
    it('runs a total over SQL\'s default frame: tied rows share it', () => {
      const data = result({ op: 'window', source: 't', fn: 'sum', col: 'pts', partitionBy: ['team'], orderBy: [{ col: 'day', dir: 'asc' }], as: 'running' }, [scores]);
      expect(data.rows.map((r) => r.cells.at(-1))).toEqual([5, 12, 12, 12, 7]);
    });

    it('gives each row its partition\'s total without orderBy, and counts rows', () => {
      const data = result({ op: 'window', source: 't', fn: 'count', partitionBy: ['team'], as: 'n' }, [scores]);
      expect(data.rows.map((r) => r.cells.at(-1))).toEqual([4, 4, 4, 4, 1]);
    });

    it('reads earlier and later rows with lag and lead, NULL past the edge', () => {
      const lag = result({ op: 'window', source: 't', fn: 'lag', col: 'pts', partitionBy: ['team'], orderBy: [{ col: 'day', dir: 'asc' }], as: 'prev' }, [scores]);
      expect(lag.rows.map((r) => r.cells.at(-1))).toEqual([null, 5, 3, 4, null]);
      const lead = result({ op: 'window', source: 't', fn: 'lead', col: 'pts', orderBy: [{ col: 'day', dir: 'asc' }], offset: 2, as: 'later' }, [scores]);
      expect(lead.rows.map((r) => [...r.cells.slice(0, 2), r.cells.at(-1)])).toEqual([
        [1, 'A', 3],
        [1, 'B', 4],
        [2, 'A', null],
        [2, 'A', null],
        [3, 'A', null],
      ]);
    });

    it('needs orderBy for lag and lead, and a column for sums', () => {
      expect(errors(one({ op: 'window', source: 't', fn: 'lag', col: 'pts', as: 'p' }, [scores]))[0]).toMatch(/lag needs orderBy/);
      expect(errors(one({ op: 'window', source: 't', fn: 'sum', as: 'p' }, [scores]))[0]).toMatch(/sum needs a column/);
      expect(errors(one({ op: 'window', source: 't', fn: 'sum', col: 'pts', as: 'pts' }, [scores]))[0]).toMatch(/a column named "pts" already exists/);
    });

    it('budgets the stepwise running sweep', () => {
      const c = compiled(one({ op: 'window', source: 't', fn: 'sum', col: 'pts', orderBy: [{ col: 'day', dir: 'asc' }], as: 'running' }, [scores]));
      expect(c.scenes[0].actions[0].ms).toBeGreaterThan(MOTION.runningTail + 5 * 200);
    });
  });

  describe('union and distinct', () => {
    const a = { id: 'a', type: 'table', alias: 'a', columns: ['name:text', 'n:int'], rows: [['x', 1], ['y', null], ['x', 1]] };
    const b = { id: 'b', type: 'table', alias: 'b', columns: ['label:text', 'v:number'], rows: [['y', null], ['z', 2.5]] };
    it('UNION ALL keeps every row; UNION drops duplicates, NULLs counting as equal', () => {
      const all = result({ op: 'union_all', left: 'a', right: 'b' }, [a, b]);
      expect(all.rows.map((r) => r.cells)).toEqual([['x', 1], ['y', null], ['x', 1], ['y', null], ['z', 2.5]]);
      expect(all.columns).toEqual([{ name: 'a.name', type: 'text' }, { name: 'a.n', type: 'number' }]);
      const once = result({ op: 'union', left: 'a', right: 'b' }, [a, b]);
      expect(once.rows.map((r) => r.cells)).toEqual([['x', 1], ['y', null], ['z', 2.5]]);
    });

    it('keeps distinct keys when a table is unioned with itself', () => {
      const self = result({ op: 'union_all', left: 'a', right: 'a' }, [a]);
      expect(new Set(self.rows.map((r) => r.key)).size).toBe(6);
      expect(self.rows.map((r) => r.from[0])).toEqual(['a:0', 'a:1', 'a:2', 'a:0', 'a:1', 'a:2']);
    });

    it('needs the same column count and compatible types', () => {
      const c = { id: 'c', type: 'table', alias: 'c', columns: ['name:text'], rows: [['x']] };
      const d = { id: 'd', type: 'table', alias: 'd', columns: ['flag:bool', 'n:int'], rows: [[true, 1]] };
      expect(errors(one({ op: 'union', left: 'a', right: 'c' }, [a, c]))[0]).toMatch(/the inputs have 2 and 1 columns; UNION needs the same number/);
      expect(errors(one({ op: 'union', left: 'a', right: 'd' }, [a, d]))[0]).toMatch(/column 1 is text on the left and bool on the right/);
    });

    it('DISTINCT keeps the first of equal rows, by key', () => {
      const data = result({ op: 'distinct', source: 'a' }, [a]);
      expect(data.rows.map((r) => r.key)).toEqual(['a:0', 'a:1']);
    });

    it('works on empty input', () => {
      const empty = { id: 'e', type: 'table', alias: 'e', columns: ['name:text', 'n:int'], rows: [] };
      expect(result({ op: 'union', left: 'e', right: 'e' }, [empty]).rows).toEqual([]);
      expect(result({ op: 'distinct', source: 'e' }, [empty]).rows).toEqual([]);
      expect(result({ op: 'window', source: 'e', fn: 'sum', col: 'n', as: 't' }, [empty]).rows).toEqual([]);
    });
  });

  it('titles the new steps by what they do', () => {
    expect(table(compiled(one({ op: 'window', source: 's', fn: 'sum', col: 'revenue', orderBy: [{ col: 'month', dir: 'asc' }], as: 'running' })), 'r').title).toBe('Running sum');
    expect(table(compiled(one({ op: 'pivot', source: 's', rows: 'month', columns: 'region', value: 'revenue', fn: 'sum' })), 'r').title).toBe('revenue by month and region');
  });
});

describe('code languages', () => {
  it.each(['excel', 'dax', 'r'])('accepts %s', (language) => {
    const c = compiled(script([{ id: 'q', type: 'code', language, code: 'x' }], [{ caption: 'a', show: ['q'], actions: [] }, { caption: 'b', show: ['q'], actions: [] }]));
    expect((c.objects.get('q') as { language: string }).language).toBe(language);
  });

  it('defaults a compute formula to Excel beside Excel code', () => {
    const excel = { id: 'f', type: 'code', language: 'excel', code: '=B2*2' };
    expect(table(compiled(computeScript({ fn: '*', args: [{ col: 'salary' }, 2] }, {}, [people, excel])), 'c').formula).toBe('=B2*2');
  });
});

// Codex review (20 Nov): formulas must mean what the evaluator computed, in
// every dialect. Each case compiles a real script and reads back both.
describe('formulas agree with the computed results', () => {
  const values = { id: 'v', type: 'table', alias: 'v', columns: ['value:number', 'n:int', 'label:text'], rows: [[2.5, 1, 'x'], [3.5, null, ''], [-2.5, 4, 'z'], [2.675, 2, 'w']] };
  const run = (expr: unknown, formula: 'sql' | 'excel' | 'pandas', rows = values.rows) => {
    const c = compiled(script([{ ...values, rows }, { id: 'c', type: 'table', derive: { op: 'compute', source: 'v', as: 'result', expr, formula } }], [{ caption: 'a', show: ['c'], actions: [{ do: 'build', target: 'c' }] }, { caption: 'b', show: ['c'], actions: [] }]));
    return { formula: table(c, 'c').formula, results: cells(c, 'c').map((r) => r.at(-1)) };
  };
  const rejected = (expr: unknown, formula: 'sql' | 'excel' | 'pandas') =>
    errors(script([values, { id: 'c', type: 'table', derive: { op: 'compute', source: 'v', as: 'result', expr, formula } }], [{ caption: 'a', show: ['c'], actions: [{ do: 'build', target: 'c' }] }, { caption: 'b', show: ['c'], actions: [] }]));
  const f = (fn: string, ...args: unknown[]) => ({ fn, args });

  it('keeps grouping that changes integer division', () => {
    expect(run(f('*', 3, f('/', 5, 2)), 'sql')).toMatchObject({ formula: '3 * (5 / 2) AS result', results: [6, 6, 6, 6] });
    // Left-to-right needs none: (5 / 2) * 3 is 5 / 2 * 3.
    expect(run(f('*', f('/', 5, 2), 3), 'sql').formula).toBe('5 / 2 * 3 AS result');
    expect(run(f('-', { col: 'value' }, f('-', { col: 'n' }, 1)), 'pandas').formula).toBe('df["result"] = df["value"] - (df["n"] - 1)');
  });

  it('groups safe_divide as the division it is', () => {
    expect(run(f('/', 8, f('safe_divide', 4, 2)), 'sql')).toMatchObject({ formula: '8 / (4 / NULLIF(2, 0)) AS result', results: [4, 4, 4, 4] });
    expect(run(f('*', f('safe_divide', { col: 'value' }, { col: 'n' }), 2), 'pandas').formula).toBe('df["result"] = df["value"] / df["n"].replace(0, pd.NA) * 2');
    expect(run(f('/', 1, f('safe_divide', { col: 'value' }, { col: 'n' })), 'pandas').formula).toBe('df["result"] = 1 / (df["value"] / df["n"].replace(0, pd.NA))');
  });

  it('writes valid pandas for single values and casts columns to text the way it computes', () => {
    expect(run(f('concat', 'A', 5), 'pandas')).toMatchObject({ formula: 'df["result"] = "A5"', results: ['A5', 'A5', 'A5', 'A5'] });
    // A single value is shown as what it computes (NumPy rounds 2.5 to the float 2.0).
    expect(run({ fn: 'round', args: [2.5], digits: 0 }, 'pandas')).toMatchObject({ formula: 'df["result"] = 2.0', results: [2, 2, 2, 2] });
    // A nullable int column prints 1, not 1.0; a float column prints 3.0 for a whole value.
    expect(run(f('concat', { col: 'n' }, '-', { col: 'label' }), 'pandas')).toMatchObject({
      formula: 'df["result"] = df["n"].astype("Int64").astype("string").fillna("") + "-" + df["label"].astype("string").fillna("")',
      results: ['1-x', '-', '4-z', '2-w'],
    });
    expect(run(f('concat', { fn: 'round', args: [{ col: 'value' }], digits: 0 }, '!'), 'pandas').results).toEqual(['2.0!', '4.0!', '-2.0!', '3.0!']);
    expect(run(f('safe_divide', { col: 'value' }, 0), 'pandas')).toMatchObject({ formula: 'df["result"] = pd.NA', results: [null, null, null, null] });
  });

  it('rounds half to even in pandas and half away from zero in SQL and Excel', () => {
    const half = { fn: 'round', args: [{ col: 'value' }], digits: 0 };
    expect(run(half, 'pandas')).toMatchObject({ formula: 'df["result"] = df["value"].round(0)', results: [2, 4, -2, 3] });
    expect(run(half, 'sql').results).toEqual([3, 4, -3, 3]);
    // NumPy scales first: 2.675 × 100 is exactly 267.5, a tie, rounded to even.
    expect(run({ fn: 'round', args: [{ col: 'value' }], digits: 2 }, 'pandas').results).toEqual([2.5, 3.5, -2.5, 2.68]);
  });

  it('tests for empty in Excel the way it computes coalesce', () => {
    expect(run(f('coalesce', null, 7), 'excel')).toMatchObject({ formula: '=7', results: [7, 7, 7, 7] });
    expect(run(f('coalesce', f('safe_divide', { col: 'value' }, 0), 7), 'excel')).toMatchObject({ formula: '=IF(IFERROR(A2/0, "")="", 7, IFERROR(A2/0, ""))', results: [7, 7, 7, 7] });
    expect(run(f('coalesce', { col: 'n' }, 0), 'excel')).toMatchObject({ formula: '=IF(B2="", 0, B2)', results: [1, 0, 4, 2] });
    // Real empty text looks like an empty cell to Excel: refused rather than shown wrong.
    expect(rejected(f('coalesce', { col: 'label' }, 'none'), 'excel')[0]).toMatch(/row 2: Excel treats empty text like an empty cell/);
    expect(run(f('coalesce', { col: 'label' }, 'none'), 'sql').results).toEqual(['x', '', 'z', 'w']);
  });

  // Codex re-review R1: parts that read no column are one value in pandas,
  // whether written as a literal or composed (1 + 2, round(2.5, 0), 1 - 1).
  it('writes composed single values in pandas as the value they compute', () => {
    expect(run(f('concat', f('+', 1, 2), 'x'), 'pandas')).toMatchObject({ formula: 'df["result"] = "3x"', results: ['3x', '3x', '3x', '3x'] });
    expect(run(f('concat', f('+', 1.5, 1.5), 'x'), 'pandas')).toMatchObject({ formula: 'df["result"] = "3.0x"', results: ['3.0x', '3.0x', '3.0x', '3.0x'] });
    expect(run(f('coalesce', { fn: 'round', args: [2.5], digits: 0 }, 7), 'pandas')).toMatchObject({ formula: 'df["result"] = 2.0', results: [2, 2, 2, 2] });
    expect(run(f('safe_divide', { col: 'value' }, f('-', 1, 1)), 'pandas')).toMatchObject({ formula: 'df["result"] = pd.NA', results: [null, null, null, null] });
    // Mixed with columns: the column part stays a Series, the rest is folded.
    expect(run(f('concat', { col: 'label' }, f('*', 2, 3)), 'pandas')).toMatchObject({ formula: 'df["result"] = df["label"].astype("string").fillna("") + "6"', results: ['x6', '6', 'z6', 'w6'] });
    expect(run(f('coalesce', { col: 'n' }, f('+', 1, 1)), 'pandas')).toMatchObject({ formula: 'df["result"] = df["n"].fillna(2)', results: [1, 2, 4, 2] });
    expect(run(f('*', { col: 'value' }, f('safe_divide', 4, 2)), 'pandas')).toMatchObject({ formula: 'df["result"] = df["value"] * 2.0', results: [5, 7, -5, 5.35] });
    expect(run(f('safe_divide', { col: 'value' }, f('+', 1, 1)), 'pandas').formula).toBe('df["result"] = df["value"] / 2');
    expect(run({ fn: 'round', args: [f('*', { col: 'value' }, f('-', 3, 1))], digits: 0 }, 'pandas').formula).toBe('df["result"] = (df["value"] * 2).round(0)');
  });

  // Codex re-review R2: a folded value keeps its type, so a whole float
  // (1.5 + 1.5 = 3.0) never turns the column it meets into ints.
  it('keeps the float type of folded values in pandas', () => {
    expect(run(f('concat', f('+', { col: 'n' }, f('+', 1.5, 1.5)), 'x'), 'pandas')).toMatchObject({
      formula: 'df["result"] = (df["n"] + 3.0).astype("Float64").astype("string").fillna("") + "x"',
      results: ['4.0x', 'x', '7.0x', '5.0x'],
    });
    expect(run(f('concat', f('+', { col: 'n' }, f('/', 3, 3)), 'x'), 'pandas')).toMatchObject({
      formula: 'df["result"] = (df["n"] + 1.0).astype("Float64").astype("string").fillna("") + "x"',
      results: ['2.0x', 'x', '5.0x', '3.0x'],
    });
    expect(run(f('concat', f('coalesce', { col: 'n' }, f('+', 1.5, 1.5)), 'x'), 'pandas')).toMatchObject({
      formula: 'df["result"] = (df["n"].astype("Float64").fillna(3.0)).astype("Float64").astype("string").fillna("") + "x"',
      results: ['1.0x', '3.0x', '4.0x', '2.0x'],
    });
    // Codex R3: with nothing to fill, fillna leaves an int column int, so the
    // float the kit computed must be cast explicitly, missing values or not.
    const noNulls = [[2.5, 1, 'x'], [3.5, 2, 'y']];
    expect(run(f('concat', f('coalesce', { col: 'n' }, f('+', 1.5, 1.5)), 'x'), 'pandas', noNulls)).toMatchObject({
      formula: 'df["result"] = (df["n"].astype("Float64").fillna(3.0)).astype("Float64").astype("string").fillna("") + "x"',
      results: ['1.0x', '2.0x'],
    });
    expect(run(f('concat', f('coalesce', { col: 'n' }, 0), 'x'), 'pandas', noNulls)).toMatchObject({
      formula: 'df["result"] = (df["n"].fillna(0)).astype("Int64").astype("string").fillna("") + "x"',
      results: ['1x', '2x'],
    });
    expect(run(f('concat', { col: 'value' }, '!'), 'pandas', noNulls).formula).toBe('df["result"] = df["value"].astype("Float64").astype("string").fillna("") + "!"');
    // CASE is a Series (np.select alone gives an array, with no .fillna or Int64).
    expect(run(f('concat', { case: [{ when: { col: 'n', op: '>', value: 1 }, then: { col: 'n' } }] }, 'x'), 'pandas', noNulls)).toMatchObject({
      formula: 'df["result"] = (pd.Series(np.select([(df["n"] > 1).fillna(False)], [df["n"]], default=pd.NA), index=df.index)).astype("Int64").astype("string").fillna("") + "x"',
      results: ['x', '2x'],
    });
    // Codex R5: a fractional fallback promotes an int Series before filling it.
    expect(run(f('coalesce', { col: 'n' }, 3.5), 'pandas')).toMatchObject({ formula: 'df["result"] = df["n"].astype("Float64").fillna(3.5)', results: [1, 3.5, 4, 2] });
    // Whole ints stay ints.
    expect(run(f('concat', f('+', { col: 'n' }, f('+', 1, 2)), 'x'), 'pandas')).toMatchObject({
      formula: 'df["result"] = (df["n"] + 3).astype("Int64").astype("string").fillna("") + "x"',
      results: ['4x', 'x', '7x', '5x'],
    });
  });

  // Codex R4: NaN != 1 and ~isin are True in pandas, but a NULL compares to
  // nothing in SQL, so the row takes no branch.
  it('keeps NULL out of != and NOT IN in pandas, and refuses blank comparisons in Excel', () => {
    const when = (w: unknown) => ({ case: [{ when: w, then: 100 }], else: 0 });
    expect(run(when({ col: 'n', op: '!=', value: 1 }), 'pandas')).toMatchObject({
      formula: 'df["result"] = pd.Series(np.select([((df["n"] != 1) & df["n"].notna()).fillna(False)], [100], default=0), index=df.index)',
      results: [0, 0, 100, 100],
    });
    expect(run(when({ col: 'n', op: 'not_in', value: [1, 2] }), 'pandas')).toMatchObject({
      formula: 'df["result"] = pd.Series(np.select([(~df["n"].isin([1, 2]) & df["n"].notna()).fillna(False)], [100], default=0), index=df.index)',
      results: [0, 0, 100, 0],
    });
    expect(run(when({ any: [{ col: 'n', op: '!=', value: 1 }, { col: 'value', op: '>', value: 3 }] }), 'pandas').results).toEqual([0, 100, 100, 100]);
    // Excel treats a blank as 0 in n<>1 (TRUE): refused rather than shown wrong, unless null is tested first.
    expect(rejected(when({ col: 'n', op: '!=', value: 1 }), 'excel')[0]).toMatch(/row 2: Excel compares an empty cell as 0/);
    const guarded = { case: [{ when: { col: 'n', op: 'is_null' }, then: 0 }, { when: { col: 'n', op: '!=', value: 1 }, then: 100 }], else: 0 };
    expect(run(guarded, 'excel')).toMatchObject({ formula: '=IF(ISBLANK(B2), 0, IF(B2<>1, 100, 0))', results: [0, 0, 100, 100] });
  });

  it('drops coalesce arguments that can never win', () => {
    expect(run(f('coalesce', null, { col: 'n' }, 9, { col: 'value' }), 'sql').formula).toBe('COALESCE(n, 9) AS result');
    expect(run(f('coalesce', { col: 'n' }, 0), 'pandas').formula).toBe('df["result"] = df["n"].fillna(0)');
  });
});

// Live QA (23 Nov): two generation attempts were rejected for building a
// table a second time and one for an 11th object.
describe('forgiving script rules', () => {
  const src = { id: 's', type: 'table', alias: 's', columns: ['n:int'], rows: [[1], [2], [3]] };
  const big = { id: 'b', type: 'table', derive: { op: 'filter', source: 's', where: { col: 'n', op: '>', value: 1 } } };
  it('treats building a built table again as focusing it', () => {
    const c = compiled(
      script(
        [src, big],
        [
          { caption: 'a', show: ['b'], actions: [{ do: 'build', target: 'b' }] },
          { caption: 'b', show: ['b'], actions: [{ do: 'build', target: 'b' }] },
        ],
      ),
    );
    expect(c.scenes[1].actions[0]).toMatchObject({ do: 'focus', target: 'b' });
  });

  it('treats building a source table as focusing it', () => {
    const c = compiled(script([src, big], [{ caption: 'a', show: ['s'], actions: [{ do: 'build', target: 's' }] }, { caption: 'b', show: ['b'], actions: [{ do: 'build', target: 'b' }] }]));
    expect(c.scenes[0].actions[0]).toMatchObject({ do: 'focus', target: 's' });
  });

  it('names a table without an alias by its id', () => {
    const { alias: _, ...noAlias } = src;
    const c = compiled(script([noAlias, big], [{ caption: 'a', show: ['s'], actions: [] }, { caption: 'b', show: ['b'], actions: [{ do: 'build', target: 'b' }] }]));
    expect(table(c, 'b').data.columns[0].name).toBe('s.n');
  });

  it('matches a column ignoring case when only one fits (pivot columns are lower case)', () => {
    const sales = { id: 'm', type: 'table', alias: 'm', columns: ['month:text', 'region:text', 'rev:int'], rows: [['2024-01', 'East', 5], ['2024-01', 'West', 3]] };
    const pivot = { id: 'p', type: 'table', derive: { op: 'pivot', source: 'm', rows: 'month', columns: 'region', value: 'rev', fn: 'sum' } };
    const c = compiled(
      script(
        [sales, pivot],
        [
          { caption: 'a', show: ['m'], actions: [] },
          { caption: 'b', show: ['p'], actions: [{ do: 'build', target: 'p' }, { do: 'highlight', target: 'p', columns: ['East'], tone: 'warn' }] },
        ],
      ),
    );
    expect(c.scenes[1].actions[1]).toMatchObject({ do: 'highlight', columns: ['east'] });
  });

  it(`allows up to ${LIMITS.objects} objects`, () => {
    expect(LIMITS.objects).toBe(12);
    const many = Array.from({ length: 11 }, (_, i) => ({ id: `f${i}`, type: 'table', derive: { op: 'filter', source: 's', where: { col: 'n', op: '>', value: i } } }));
    const scenes = [{ caption: 'a', show: ['s'], actions: [] }, { caption: 'b', show: ['f0'], actions: [{ do: 'build', target: 'f0' }] }];
    expect(errors(script([src, ...many], scenes))).toEqual([]);
    expect(errors(script([src, ...many, { ...big, id: 'f99' }], scenes))[0]).toMatch(/objects: expected 1 to 12 items/);
  });
});

// Codex QA of live sample 4: a pandas lesson showed a NULL group that its
// pandas code (groupby drops NaN keys by default) never produces.
describe('group follows the lesson language for NULL keys', () => {
  const rows = { id: 'r', type: 'table', alias: 'r', columns: ['category:text', 'revenue:int'], rows: [['A', 10], [null, 5], ['B', 3], ['A', 1]] };
  const g = (extra: Record<string, unknown> = {}) => ({ id: 'g', type: 'table', derive: { op: 'group', source: 'r', by: ['category'], aggs: [{ fn: 'sum', col: 'revenue', as: 'revenue' }], ...extra } });
  const run = (language: string, extra?: Record<string, unknown>) =>
    cells(
      compiled(
        script(
          [rows, g(extra), { id: 'c', type: 'code', language, code: 'x' }],
          [{ caption: 'a', show: ['r'], actions: [] }, { caption: 'b', show: ['g'], actions: [{ do: 'build', target: 'g' }] }],
        ),
      ),
      'g',
    );
  it('drops NULL keys beside pandas code, as groupby does by default', () => {
    expect(run('python')).toEqual([['A', 11], ['B', 3]]);
  });
  // Codex review: pandas' sum of only missing values is 0; SQL's SUM is NULL.
  const sparse = { id: 'r', type: 'table', alias: 'r', columns: ['category:text', 'revenue:int'], rows: [['A', null], ['B', 2], ['B', null], [null, null]] };
  const aggs = [
    { fn: 'sum', col: 'revenue', as: 'total' },
    { fn: 'avg', col: 'revenue', as: 'mean' },
    { fn: 'max', col: 'revenue', as: 'top' },
  ];
  const runSparse = (language: string, extra: Record<string, unknown> = {}) =>
    cells(
      compiled(
        script(
          [sparse, { id: 'g', type: 'table', derive: { op: 'group', source: 'r', by: ['category'], aggs, ...extra } }, { id: 'c', type: 'code', language, code: 'x' }],
          [{ caption: 'a', show: ['r'], actions: [] }, { caption: 'b', show: ['g'], actions: [{ do: 'build', target: 'g' }] }],
        ),
      ),
      'g',
    );
  it('sums a group of only missing values to 0 in pandas, NULL in SQL; mean and max stay missing', () => {
    expect(runSparse('python')).toEqual([['A', 0, null, null], ['B', 2, 2, 2]]);
    expect(runSparse('python', { dropna: false })).toEqual([['A', 0, null, null], ['B', 2, 2, 2], [null, 0, null, null]]);
    expect(runSparse('sql')).toEqual([['A', null, null, null], ['B', 2, 2, 2], [null, null, null, null]]);
  });

  it('keeps the NULL group for SQL, and for pandas with dropna: false', () => {
    expect(run('sql')).toEqual([['A', 11], [null, 5], ['B', 3]]);
    expect(run('python', { dropna: false })).toEqual([['A', 11], [null, 5], ['B', 3]]);
    expect(run('sql', { dropna: true })).toEqual([['A', 11], ['B', 3]]);
  });
});

// Live samples: captions typed numbers that disagreed with the table, a
// Power BI matrix showed NULL and lower-case headers.
describe('captions, pivot labels and blanks', () => {
  const sales = { id: 's', type: 'table', alias: 's', columns: ['month:text', 'region:text', 'revenue:int'], rows: [['Jan', 'East', 5], ['Jan', 'West', 3], ['Feb', 'West', 4]] };
  const matrix = { id: 'm', type: 'table', derive: { op: 'pivot', source: 's', rows: 'month', columns: 'region', value: 'revenue', fn: 'sum' } };
  const byMonth = { id: 'g', type: 'table', derive: { op: 'group', source: 's', by: ['month'], aggs: [{ fn: 'sum', col: 'revenue', as: 'total' }] } };
  const play = (caption: string, extra: unknown[] = []) =>
    compileScript(
      script(
        [sales, matrix, byMonth, ...extra],
        [
          { caption: 'Rows', show: ['s'], actions: [] },
          { caption, show: ['m', 'g'], actions: [{ do: 'build', target: 'm' }, { do: 'build', target: 'g' }] },
        ],
      ),
    );

  it('fills {value:table:column:row} from the computed table', () => {
    const result = play('Jan totals {value:g:total:jan}, Feb {value:g:total:Feb}; East in Jan is {value:m:east:Jan}, row 2 is {row:g:month:2}.');
    if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
    expect(result.compiled.scenes[1].caption).toBe('Jan totals 8, Feb 4; East in Jan is 5, row 2 is Feb.');
  });

  // Live sample: a snapshot's takeaway named the wrong best and worst month.
  it('computes which row is highest or lowest, in captions and the takeaway', () => {
    const result = play('{max:g:month:total} is highest at {max:g:total:total}; {min:g:month:total} lowest.');
    if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
    expect(result.compiled.scenes[1].caption).toBe('Jan is highest at 8; Feb lowest.');
    const top = compileScript({
      ...script([sales, byMonth], [{ caption: 'x', show: ['s'], actions: [] }, { caption: 'y', show: ['g'], actions: [{ do: 'build', target: 'g' }] }]),
      takeaway: '{max:g:month:total} sells most.',
    });
    if ('diagnostics' in top) throw new Error(top.diagnostics.join('\n'));
    expect(top.compiled.takeaway).toBe('Jan sells most.');
    // Ties name every tied row.
    const tied = { ...sales, rows: [['Jan', 'East', 4], ['Feb', 'West', 4]] };
    const both = compileScript(script([tied, byMonth], [{ caption: 'x', show: ['s'], actions: [] }, { caption: '{max:g:month:total}', show: ['g'], actions: [{ do: 'build', target: 'g' }] }]));
    if ('diagnostics' in both) throw new Error(both.diagnostics.join('\n'));
    expect(both.compiled.scenes[1].caption).toBe('Jan and Feb');
  });

  // Review: "#2" is a real label in some data; selectors have their own placeholders so labels keep their meaning.
  it('keeps labels literal: {value} matches the first cell only, {row} and {max}/{min} select by position or value', () => {
    const labelled = { id: 's', type: 'table', alias: 's', columns: ['code:text', 'amount:int'], rows: [['#1', 90], ['#2', 40], ['2', 7]] };
    const all = { id: 'g', type: 'table', derive: { op: 'select', source: 's', columns: ['code', 'amount'] } };
    const run = (caption: string) => compileScript(script([labelled, all], [{ caption: 'x', show: ['s'], actions: [] }, { caption, show: ['g'], actions: [{ do: 'build', target: 'g' }] }]));
    const ok = run('#2 is {value:g:amount:#2}; "2" is {value:g:amount:2}; row 2 is {row:g:amount:2}; most is {max:g:code:amount}.');
    if ('diagnostics' in ok) throw new Error(ok.diagnostics.join('\n'));
    expect(ok.compiled.scenes[1].caption).toBe('#2 is 40; "2" is 7; row 2 is 40; most is #1.');
    expect(errors(script([sales, matrix, byMonth], [{ caption: 'x', show: ['s'], actions: [] }, { caption: '{row:g:month:3}', show: ['g'], actions: [{ do: 'build', target: 'g' }] }]))[0]).toMatch(/there is no row 3; "g" has 2 rows \(counting from 1\)/);
    expect(errors(script([sales, matrix, byMonth], [{ caption: 'x', show: ['s'], actions: [] }, { caption: '{max:g:month:month}', show: ['g'], actions: [{ do: 'build', target: 'g' }] }]))[0]).toMatch(/"month" has no numbers to compare/);
    expect(errors(script([sales, matrix, byMonth], [{ caption: 'x', show: ['s'], actions: [] }, { caption: '{value:g:month:Mar}', show: ['g'], actions: [{ do: 'build', target: 'g' }] }]))[0]).toMatch(
      /use \{row:g:month:n\} for the nth row, \{max:g:month:column\} or \{min:\.\.\.\} for the highest or lowest/,
    );
  });

  // Review: a cell whose text looks like a placeholder is inserted as it reads, never expanded again.
  it('inserts cell text verbatim, even when it looks like a placeholder', () => {
    const tricky = {
      id: 's',
      type: 'table',
      alias: 's',
      columns: ['label:text', 'note:text', 'revenue:int'],
      rows: [['A', '{row:g:revenue:2}', 10], ['B', '{max:g:label:revenue}', 90], ['C', '{rows:g} and {row:g:revenue:9}', 5]],
    };
    const all = { id: 'g', type: 'table', derive: { op: 'select', source: 's', columns: ['label', 'note', 'revenue'] } };
    const run = (caption: string) => compileScript(script([tricky, all], [{ caption: 'x', show: ['s'], actions: [] }, { caption, show: ['g'], actions: [{ do: 'build', target: 'g' }] }]));
    const ok = run('A: {value:g:note:A}. Top: {max:g:note:revenue}. C: {value:g:note:C}. Rows: {rows:g}.');
    if ('diagnostics' in ok) throw new Error(ok.diagnostics.join('\n'));
    expect(ok.compiled.scenes[1].caption).toBe('A: {row:g:revenue:2}. Top: {max:g:label:revenue}. C: {rows:g} and {row:g:revenue:9}. Rows: 3.');
  });

  it('highlights and notes the computed highest or lowest row', () => {
    const result = compileScript(
      script(
        [sales, byMonth],
        [
          { caption: 'x', show: ['s'], actions: [] },
          { caption: 'y', show: ['g'], actions: [{ do: 'build', target: 'g' }, { do: 'highlight', target: 'g', max: 'total', tone: 'accent' }, { do: 'note', target: 'g', min: 'total', text: 'Lowest.' }] },
        ],
      ),
    );
    if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
    const g = table(result.compiled, 'g');
    const [, highlight, note] = result.compiled.scenes[1].actions as { keys?: string[]; key?: string }[];
    expect(highlight.keys).toEqual([g.data.rows.find((r) => r.cells[0] === 'Jan')!.key]);
    expect(note.key).toBe(g.data.rows.find((r) => r.cells[0] === 'Feb')!.key);
  });

  it('counts the rows of a source table too', () => {
    const result = compileScript(script([sales, byMonth], [{ caption: '{rows:s} sales rows', show: ['s'], actions: [] }, { caption: 'y', show: ['g'], actions: [{ do: 'build', target: 'g' }] }]));
    if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
    expect(result.compiled.scenes[0].caption).toBe('3 sales rows');
  });

  it('names the rows when a {value:...} row does not exist, and needs the table built', () => {
    expect(errors(script([sales, matrix, byMonth], [{ caption: 'x', show: ['s'], actions: [] }, { caption: 'Mar {value:g:total:Mar}', show: ['g'], actions: [{ do: 'build', target: 'g' }] }]))[0]).toMatch(/no row of "g" starts with "Mar"; rows start with Jan, Feb/);
    expect(errors(script([sales, matrix, byMonth], [{ caption: 'early {value:g:total:Jan}', show: ['s'], actions: [] }, { caption: 'y', show: ['g'], actions: [{ do: 'build', target: 'g' }] }]))[0]).toMatch(/is used before "g" is built/);
  });

  it('labels pivot columns with their values and shows blanks in a Power BI lesson', () => {
    const dax = { id: 'c', type: 'code', language: 'dax', code: 'Total = SUM(Sales[revenue])' };
    const result = play('East in Feb is {value:m:east:Feb}.', [dax]);
    if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
    const m = table(result.compiled, 'm');
    expect(m.data.columns.map((c) => c.label ?? c.name)).toEqual(['s.month', 'East', 'West']);
    expect(m.blanks).toBe(true);
    expect(result.compiled.scenes[1].caption).toBe('East in Feb is blank.');
    // A SQL lesson keeps NULL.
    const sql = play('East in Feb is {value:m:east:Feb}.');
    if ('diagnostics' in sql) throw new Error(sql.diagnostics.join('\n'));
    expect(table(sql.compiled, 'm').blanks).toBeUndefined();
    expect(sql.compiled.scenes[1].caption).toBe('East in Feb is NULL.');
  });
});
