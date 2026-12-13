import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { compileScript as compileScriptWith, type CompiledScript, type TableObject } from './scene.js';
import { ALL_PACKS } from './packs.js';
/** Every pack on: these tests cover the whole compiler. */
const compileScript = (input: unknown) => compileScriptWith(input, ALL_PACKS);

const compiled = (s: unknown): CompiledScript => {
  const result = compileScript(s);
  if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
  return result.compiled;
};
const errors = (s: unknown) => {
  const result = compileScript(s);
  return 'diagnostics' in result ? result.diagnostics : [];
};

const employees = { id: 'e', type: 'table', dataset: 'employees', alias: 'e', columns: ['name', 'dept_id'] };
const departments = { id: 'd', type: 'table', dataset: 'departments', alias: 'd', columns: ['id', 'name'] };
const join = (id: string, kind: string) => ({ id, type: 'table', derive: { op: 'join', left: 'e', right: 'd', on: ['dept_id', 'id'], kind } });
const sql = { id: 'q', type: 'code', language: 'sql', code: 'SELECT e.name, d.name\nFROM employees e\nLEFT JOIN departments d\n  ON e.dept_id = d.id;' };

describe('formats', () => {
  it('defaults to the walkthrough, so stored scripts play as before', () => {
    const c = compiled({
      version: 1,
      title: 'T',
      takeaway: 'T',
      objects: [employees, departments, join('i', 'inner')],
      scenes: [
        { caption: 'a', show: ['e', 'd'], actions: [] },
        { caption: 'b', show: ['i'], actions: [{ do: 'build', target: 'i' }] },
      ],
    });
    expect(c.format).toBe('walkthrough');
    expect(c.compare).toBeUndefined();
  });

  describe('snapshot', () => {
    const sales = { id: 's', type: 'table', dataset: 'sales', alias: 's' };
    const monthly = { id: 'm', type: 'table', derive: { op: 'group', source: 's', by: ['month'], aggs: [{ fn: 'sum', col: 'revenue', as: 'revenue' }] } };
    const chart = { id: 'c', type: 'chart', source: 'm', x: 'month', y: 'revenue', kind: 'bar' };
    const snapshot = (scenes: unknown[], extra: Record<string, unknown> = {}) => ({
      version: 1,
      format: 'snapshot',
      title: 'Revenue by month',
      takeaway: 'Revenue grew each month.',
      objects: [sales, monthly, chart],
      scenes,
      ...extra,
    });

    it('shows one scene of final results: tables are computed without a build', () => {
      const c = compiled(snapshot([{ caption: 'April is highest at {value:m:revenue:2024-04}.', show: ['c', 'm'], actions: [{ do: 'highlight', target: 'c', rows: [3], tone: 'accent' }] }]));
      expect(c.format).toBe('snapshot');
      expect(c.scenes).toHaveLength(1);
      expect(c.scenes[0].caption).toBe('April is highest at 35700.');
    });

    it('has exactly one scene, no builds, no try-it and nothing that plays over time', () => {
      const scene = { caption: 'x', show: ['c'], actions: [] };
      expect(errors(snapshot([scene, scene]))[0]).toMatch(/scenes: expected exactly 1 items/);
      // Building a result already on screen changes nothing, so it is dropped rather than rejected.
      const harmless = compiled(snapshot([{ caption: 'x', show: ['m'], actions: [{ do: 'build', target: 'm' }, { do: 'highlight', target: 'm', max: 'revenue', tone: 'accent' }] }]));
      expect(harmless.scenes[0].actions.map((a) => a.do)).toEqual(['highlight']);
      expect(errors(snapshot([{ caption: 'x', show: ['c'], actions: [{ do: 'build', target: 'm' }] }]))[0]).toMatch(/a snapshot shows final results; its scenes only highlight, note, focus or clear \(not "build"\)/);
      expect(errors(snapshot([scene], { vary: { target: 'm', field: 'n', options: [1, 2] } }))[0]).toMatch(/vary: a snapshot has no "try it" control/);
      const withDist = { ...snapshot([scene]), objects: [sales, monthly, chart, { id: 'p', type: 'dist', title: 'Wait times', population: { kind: 'normal', mean: 0, sd: 1 } }] };
      expect(errors(withDist)[0]).toMatch(/"p" \(dist\) plays over time; use a walkthrough for it/);
    });
  });

  describe('film', () => {
    const orders = { id: 'o', type: 'table', alias: 'o', columns: ['region:text', 'amount:int'], rows: [['North', 120], ['North', 80], ['South', 150], ['South', 80], ['East', 40]] };
    const total = (id: string, fn: string) => ({ id, type: 'table', derive: { op: 'group', source: 'o', by: [], aggs: [{ fn, ...(fn !== 'count' && { col: 'amount' }), as: fn }] } });
    const code = (id: string, line: string) => ({ id, type: 'code', language: 'sql', code: line });
    const film = (scenes: unknown[], extra: Record<string, unknown> = {}) => ({
      version: 1,
      format: 'film',
      title: 'SQL aggregations',
      takeaway: 'Many rows in, one answer out.',
      objects: [orders, total('n', 'count'), total('s', 'sum'), code('qn', 'SELECT COUNT(*) FROM orders;'), code('qs', 'SELECT SUM(amount) FROM orders;')],
      scenes,
      ...extra,
    });
    const intro = { title: 'Many rows, one answer', caption: 'Five orders.', show: ['o'], actions: [] };
    const count = { title: 'COUNT: how many rows?', caption: 'One per row.', show: ['n', 'qn'], actions: [{ do: 'build', target: 'n' }], answer: { text: '{row:n:count:1}', label: 'rows' } };
    const sum = { title: 'SUM adds the values', caption: 'Every amount, added.', show: ['s', 'qs'], actions: [{ do: 'build', target: 's' }], answer: { text: '{row:s:sum:1}' } };

    it('plays one visual per scene, each with its computed answer', () => {
      const c = compiled(film([intro, count, sum]));
      expect(c.format).toBe('film');
      expect(c.scenes.map((scene) => scene.answer)).toEqual([undefined, { text: '5', label: 'rows' }, { text: '470' }]);
    });

    it('keeps each scene light: one visual, short code, small tables, a short headline and caption, few actions', () => {
      expect(errors(film([intro, count])))
        .toEqual(['scenes: expected 3 to 10 items']);
      // An input and its result may share a scene (real runs kept a lookup table beside its found row); a third may not.
      expect(compiled(film([intro, count, { ...sum, show: ['o', 's', 'qs'] }])).scenes[2].show).toEqual(['o', 's', 'qs']);
      // Re-review 4: a scene of code alone still needs its visual.
      expect(errors(film([{ ...intro, show: ['qs'] }, count, sum]))[0]).toMatch(/scenes\.0\.show: a film scene shows 1 or 2 visuals/);
      expect(errors(film([intro, count, { ...sum, show: ['o', 's', 'n'] }]))[0]).toMatch(/scenes\.2\.show: a film scene shows 1 or 2 visuals \(an input and its result\) and at most one code object/);
      expect(errors(film([intro, count, { ...sum, show: ['s', 'qs', 'qn'] }]))[0]).toMatch(/at most one code object/);
      const long = { ...film([intro, count, sum]) };
      (long.objects as unknown[])[4] = code('qs', 'SELECT\n  SUM(amount)\nFROM\n  orders;');
      expect(errors(long)[0]).toMatch(/"qs" has 4 lines; film code is at most 3 lines/);
      const wide = { id: 'w', type: 'table', alias: 'w', columns: ['a:int', 'b:int', 'c:int', 'd:int', 'e:int'], rows: [[1, 2, 3, 4, 5]] };
      expect(errors({ ...film([{ ...intro, show: ['w'] }, count, sum]), objects: [...film([]).objects, wide] })[0]).toMatch(/"w" has 1 rows and 5 columns; a film shows at most 10 rows and 4 columns, inputs included: trim (it|its source tables) with "columns" and "rows"/);
      expect(errors(film([{ ...intro, title: 'A headline that goes on and on far too long for a film' }, count, sum]))[0]).toMatch(/scenes\.0\.title: longer than 48 characters/);
      expect(compiled(film([{ ...intro, caption: 'x'.repeat(140) }, count, sum])).scenes[0].caption).toHaveLength(140);
      expect(errors(film([{ ...intro, caption: 'x'.repeat(141) }, count, sum]))[0]).toMatch(/scenes\.0\.caption: longer than 140 characters/);
      const busy = [{ do: 'highlight', target: 'o', rows: [0], tone: 'accent' }, { do: 'clear' }, { do: 'highlight', target: 'o', rows: [1], tone: 'accent' }, { do: 'clear' }, { do: 'highlight', target: 'o', rows: [0], tone: 'accent' }];
      expect(errors(film([{ ...intro, actions: busy }, count, sum]))[0]).toMatch(/scenes\.0\.actions: 5 actions; a film scene has at most 4/);
    });

    // Real runs: the model wrapped one condition in "all"; it means that condition.
    it('reads a group of one condition as that condition', () => {
      const big = { id: 'big', type: 'table', derive: { op: 'filter', source: 'o', where: { all: [{ col: 'amount', op: '>', value: 90 }] } } };
      const c = compiled({ ...film([intro, count, sum]), objects: [...film([]).objects, big] });
      expect((c.objects.get('big') as TableObject).data.rows.map((row) => row.cells[1])).toEqual([120, 150]);
      expect(errors({ ...film([intro, count, sum]), objects: [...film([]).objects, { ...big, derive: { ...big.derive, where: { any: [] } } }] })[0]).toMatch(/where\.any: expected 1 to 4 items/);
    });

    it('computes the answer: short, never typed, and shown only in a film', () => {
      // Re-review 3: a typed number passed; every number in an answer is computed.
      // Re-review 4: two placeholders side by side read 5 as 55, and a sign changed the number.
      for (const text of ['999', '{row:s:sum:1} 999', 'about {row:s:sum:1}', '{row:s:sum:1} dollars', '{row:n:count:1}{row:n:count:1}', '-{row:s:sum:1}', '{row:s:sum:1}%', '{row:n:count:1} to', 'to {row:n:count:1}', '{row:n:count:1}to{row:s:sum:1}', '\u0000', '{row:n:count:1}/\u0000'])
        expect(errors(film([intro, count, { ...sum, answer: { text } }]))[0]).toMatch(/scenes\.2\.answer\.text: ".*" is typed; compute it with placeholders/);
      // Real runs: {value:t:col:0} or :1 on a one-row total; that can only be its one row. A label still must match.
      for (const n of ['0', '1']) expect(compiled(film([intro, count, { ...sum, answer: { text: `{value:s:sum:${n}}` } }])).scenes[2].answer).toEqual({ text: '470' });
      expect(errors(film([intro, count, { ...sum, answer: { text: '{value:s:sum:East}' } }]))[0]).toMatch(/no row of "s" starts with "East"/);
      const range = compiled(film([intro, count, { ...sum, answer: { text: '{row:n:count:1} to {row:s:sum:1}' } }]));
      expect(range.scenes[2].answer).toEqual({ text: '5 to 470' });
      for (const [text, shown] of [['{row:n:count:1}/{row:s:sum:1}', '5/470'], ['{row:n:count:1} - {row:s:sum:1}', '5 - 470'], ['{row:n:count:1} of {row:s:sum:1}', '5 of 470']])
        expect(compiled(film([intro, count, { ...sum, answer: { text } }])).scenes[2].answer).toEqual({ text: shown });
      expect(errors(film([intro, count, { ...sum, answer: { text: '{row:s:sum:1} vs {row:n:count:1} of {row:s:sum:1}' } }]))[0]).toMatch(/"470 vs 5 of 470" is longer than 12 characters/);
      expect(errors(film([{ ...intro, answer: { text: '{row:n:count:1}' } }, count, sum]))[0]).toMatch(/is used before "n" is built/);
      const walk = { ...film([intro, count, sum]), format: 'walkthrough' };
      // Only a film shows an answer; a walkthrough's is left out instead of costing a repair.
      expect(compiled(walk).scenes.every((scene) => !('answer' in scene))).toBe(true);
    });

    // Re-review 3: a COUNT of a large table showed the whole input while it built.
    it('keeps the tables a build shows on the way small too', () => {
      const big = { id: 'o', type: 'table', alias: 'o', columns: ['region:text', 'amount:int', 'x:int', 'y:int', 'z:int'], rows: Array.from({ length: 12 }, (_, i) => ['North', i, 0, 0, 0]) };
      const script = { ...film([{ ...intro, show: ['n'], actions: [{ do: 'build', target: 'n' }] }, count, sum]), objects: [big, ...film([]).objects.slice(1)] };
      expect(errors(script)[0]).toMatch(/scenes\.0\.actions\.0\.target: while building "n", "o" has 12 rows and 5 columns; a film shows at most 10 rows and 4 columns, inputs included: trim (it|its source tables) with "columns" and "rows"/);
    });

    it('plays like a walkthrough: builds, "try it" and drawings are allowed', () => {
      const limit = { id: 'top', type: 'table', derive: { op: 'limit', source: 'o', n: 2 } };
      const c = compiled({ ...film([intro, count, { ...sum, show: ['top'], actions: [{ do: 'build', target: 'top' }], answer: undefined }]), objects: [...film([]).objects, limit], vary: { target: 'top', field: 'n', options: [2, 3] } });
      expect(c.vary?.options.map((option) => option.value)).toEqual([2, 3]);
    });
  });

  describe('compare', () => {
    const script = (compare: unknown, scenes?: unknown[]) => ({
      version: 1,
      format: 'compare',
      title: 'INNER vs LEFT JOIN',
      takeaway: 'LEFT JOIN keeps every employee.',
      objects: [employees, departments, join('inner', 'inner'), join('left', 'left'), join('full', 'full'), sql],
      compare,
      ...(scenes && { scenes }),
    });
    const sides = [
      { label: 'INNER JOIN', show: ['inner'] },
      { label: 'LEFT JOIN', show: ['left', 'q'] },
    ];

    it('finds the rows only one side has, from where the rows came from', () => {
      const c = compiled(script({ inputs: ['e', 'd'], sides }));
      const [inner, left] = c.compare!.sides;
      const leftTable = c.objects.get('left') as TableObject;
      const names = (keys: string[]) => keys.map((k) => leftTable.data.rows.find((r) => r.key === k)!.cells[0]);
      // Farid has no department; Hugo's department 40 does not exist.
      expect(names(Object.keys(left.missing)).sort()).toEqual(['Farid', 'Hugo']);
      expect(Object.values(left.missing)).toEqual([['INNER JOIN'], ['INNER JOIN']]);
      expect(inner.missing).toEqual({});
      // Matching rows are the same in both: no cell differs.
      expect(left.changed).toEqual({});
    });

    it('with three sides, says which sides lack a row', () => {
      const c = compiled(script({ inputs: ['e', 'd'], sides: [...sides, { label: 'FULL JOIN', show: ['full'] }] }));
      const full = c.compare!.sides[2];
      const fullTable = c.objects.get('full') as TableObject;
      const lacking = Object.entries(full.missing).map(([k, v]) => [fullTable.data.rows.find((r) => r.key === k)!.cells.join('|'), v]);
      // Farid and Hugo are missing only from INNER JOIN; Legal (50, no employees) only FULL JOIN has.
      expect(lacking).toEqual([
        ['Farid|||', ['INNER JOIN']],
        ['Hugo|40||', ['INNER JOIN']],
        ['||50|Legal', ['INNER JOIN', 'LEFT JOIN']],
      ]);
      expect(Object.keys(c.compare!.sides[1].missing)).toHaveLength(2);
      expect(Object.values(c.compare!.sides[1].missing)).toEqual([['INNER JOIN'], ['INNER JOIN']]);
    });

    it('counts the difference in a caption with {diff:a:b}', () => {
      const c = compiled(script({ inputs: ['e', 'd'], sides }, [{ caption: '{diff:left:inner} employees appear only in the LEFT JOIN.', show: ['left'], actions: [{ do: 'highlight', target: 'left', where: { col: 'd.id', op: 'is_null' }, tone: 'warn' }] }]));
      expect(c.scenes[0].caption).toBe('2 employees appear only in the LEFT JOIN.');
    });

    it('marks cells that differ for the same rows', () => {
      const totals = (id: string, fn: string) => ({ id, type: 'table', derive: { op: 'group', source: 'e', by: ['dept_id'], aggs: [{ fn, col: 'salary', as: 'pay' }] } });
      const c = compiled({
        version: 1,
        format: 'compare',
        title: 'SUM vs MAX',
        takeaway: 'Same groups, different numbers.',
        objects: [{ ...employees, columns: ['name', 'dept_id', 'salary'] }, totals('sum', 'sum'), totals('max', 'max')],
        compare: { inputs: ['e'], sides: [{ label: 'SUM', show: ['sum'] }, { label: 'MAX', show: ['max'] }] },
      });
      const side = c.compare!.sides[0];
      expect(side.missing).toEqual({});
      // Departments with one employee have the same SUM and MAX; the others differ.
      expect(Object.keys(side.changed).length).toBeGreaterThan(0);
      expect(new Set(Object.values(side.changed).flat())).toEqual(new Set(['pay']));
    });

    describe('the review cases', () => {
      const staff = { id: 's', type: 'table', alias: 's', columns: ['name:text', 'salary:int'], rows: [['A', 100], ['B', 100], ['C', 50]] };
      const rank = (id: string, fn: string, as: string) => ({ id, type: 'table', derive: { op: 'rank', source: 's', fn, partitionBy: [], orderBy: [{ col: 'salary', dir: 'desc' }], as } });
      const of = (objects: unknown[], sides: unknown[], scenes?: unknown[]) => ({ version: 1, format: 'compare', title: 'T', takeaway: 'T', objects, compare: { inputs: ['s'], sides }, ...(scenes && { scenes }) });

      it('counts a UNION ALL duplicate as a row the UNION does not have', () => {
        const one = { id: 's', type: 'table', alias: 's', columns: ['name:text'], rows: [['A']] };
        const c = compiled(
          of(
            [one, { id: 'u', type: 'table', derive: { op: 'union', left: 's', right: 's' } }, { id: 'a', type: 'table', derive: { op: 'union_all', left: 's', right: 's' } }],
            [{ label: 'UNION', show: ['u'] }, { label: 'UNION ALL', show: ['a'] }],
            [{ caption: 'Extra rows: {diff:a:u}; the other way: {diff:u:a}.', show: ['a'], actions: [] }],
          ),
        );
        const [union, all] = c.compare!.sides;
        expect(union.missing).toEqual({});
        expect(Object.values(all.missing)).toEqual([['UNION']]);
        expect(c.scenes[0].caption).toBe('Extra rows: 1; the other way: 0.');
      });

      it('pairs the one computed column each side adds, so RANK and DENSE_RANK differ for C', () => {
        const c = compiled(of([staff, rank('r', 'rank', 'rank'), rank('d', 'dense_rank', 'dense_rank')], [{ label: 'RANK', show: ['r'] }, { label: 'DENSE_RANK', show: ['d'] }]));
        const [r, d] = c.compare!.sides;
        const row = (id: string, key: string) => (c.objects.get(id) as TableObject).data.rows.find((x) => x.key === key)!.cells[0];
        expect(Object.keys(r.changed).map((k) => row('r', k))).toEqual(['C']);
        expect(Object.values(r.changed)).toEqual([['rank']]);
        expect(Object.values(d.changed)).toEqual([['dense_rank']]);
        expect(r.missing).toEqual({});
      });

      it('compares typed values, not their display: NULL is not "NULL", 0.001 is not 0.002', () => {
        const one = { id: 's', type: 'table', alias: 's', columns: ['id:int', 'label:text'], rows: [[1, null]] };
        const computed = (id: string, expr: unknown) => ({ id, type: 'table', derive: { op: 'compute', source: 's', as: 'result', expr } });
        for (const [a, b] of [
          [{ fn: 'coalesce', args: [{ col: 'label' }, 'NULL'] }, { col: 'label' }],
          [0.001, 0.002],
        ]) {
          const c = compiled(of([one, computed('a', a), computed('b', b)], [{ label: 'A', show: ['a'] }, { label: 'B', show: ['b'] }]));
          for (const side of c.compare!.sides) {
            expect(side.missing).toEqual({});
            expect(Object.values(side.changed)).toEqual([['result']]);
          }
        }
      });

      it('rejects sides whose columns cannot be paired, rather than ignoring a column', () => {
        const extra = { id: 'x', type: 'table', derive: { op: 'select', source: 's', columns: ['name'] } };
        expect(errors(of([staff, rank('r', 'rank', 'rank'), extra], [{ label: 'RANK', show: ['r'] }, { label: 'NAMES', show: ['x'] }]))[0]).toMatch(/the sides' columns differ \("r" has "salary", "rank"\)/);
      });

      it('rejects two sides showing the same result', () => {
        expect(errors(of([staff, rank('r', 'rank', 'rank')], [{ label: 'A', show: ['r'] }, { label: 'B', show: ['r'] }]))[0]).toMatch(/"r" is already the result of side 0/);
      });
    });

    // Stack review S7: UNION keeps the first of equal rows, so reversing the operands changes provenance, not the result.
    it('pairs equal rows across provenance: X UNION Y and Y UNION X hold the same rows', () => {
      const one = (id: string) => ({ id, type: 'table', alias: id, columns: ['name:text'], rows: [['A']] });
      const union = (id: string, left: string, right: string) => ({ id, type: 'table', derive: { op: 'union', left, right } });
      const c = compiled({
        version: 1,
        format: 'compare',
        title: 'Does UNION order matter?',
        takeaway: 'Only on the first side: {diff:xy:yx}.',
        objects: [one('x'), one('y'), union('xy', 'x', 'y'), union('yx', 'y', 'x')],
        compare: { inputs: ['x', 'y'], sides: [{ label: 'X UNION Y', show: ['xy'] }, { label: 'Y UNION X', show: ['yx'] }] },
      });
      for (const side of c.compare!.sides) {
        expect(side.missing).toEqual({});
        expect(side.changed).toEqual({});
      }
      expect(c.takeaway).toBe('Only on the first side: 0.');
    });

    // Re-review: the equal-value pass must not merge different source rows of a join, and columns pair one to one.
    describe('joins keep row identity; columns pair one to one', () => {
      const t = (id: string, columns: string[], rows: unknown[][]) => ({ id, alias: id, type: 'table', columns, rows });
      const derive = (id: string, d: Record<string, unknown>) => ({ id, type: 'table', derive: d });
      const objects = [
        t('e', ['name:text', 'primary_id:int', 'backup_id:int'], [['Alex', 1, null], ['Alex', null, 1]]),
        t('d', ['id:int', 'name:text'], [[1, 'Sales']]),
        derive('primary', { op: 'join', left: 'e', right: 'd', on: ['primary_id', 'd.id'], kind: 'inner' }),
        derive('backup', { op: 'join', left: 'e', right: 'd', on: ['backup_id', 'd.id'], kind: 'inner' }),
        derive('p', { op: 'select', source: 'primary', columns: ['e.name'] }),
        derive('b', { op: 'select', source: 'backup', columns: ['e.name'] }),
        derive('wide', { op: 'select', source: 'primary', columns: ['e.name', 'd.name'] }),
      ];
      const of = (a: string, b: string) => ({
        version: 1,
        format: 'compare',
        title: 'Who matches?',
        takeaway: 'Only on the first side: {diff:' + a + ':' + b + '}.',
        objects,
        compare: { inputs: ['e', 'd'], sides: [a, b].map((id) => ({ label: id, show: [id] })) },
      });

      it('two employees both called Alex are different matches', () => {
        for (const [a, b] of [['p', 'b'], ['b', 'p']]) {
          const c = compiled(of(a, b));
          for (const side of c.compare!.sides) expect(Object.values(side.missing)).toEqual([[side.label === a ? b : a]]);
          expect(c.takeaway).toBe('Only on the first side: 1.');
        }
      });

      it('rejects a wider side in either order, never reading one column twice', () => {
        expect(errors(of('wide', 'p'))[0]).toMatch(/the sides' columns differ \("wide" has "name"\)/);
        expect(errors(of('p', 'wide'))[0]).toMatch(/the sides' columns differ \("wide" has "name"\)/);
      });
    });

    // Re-review 2: a row keeps the identity it got where it was made (a join, a set operation, a group).
    describe('row identity comes from where the row was made', () => {
      const t = (id: string, columns: string[], rows: unknown[][]) => ({ id, alias: id, type: 'table', columns, rows });
      const derive = (id: string, d: Record<string, unknown>) => ({ id, type: 'table', derive: d });
      const of = (objects: unknown[], inputs: string[], a: string, b: string) => ({
        version: 1,
        format: 'compare',
        title: 'T',
        takeaway: 'Only on the first side: {diff:' + a + ':' + b + '}.',
        objects,
        compare: { inputs, sides: [a, b].map((id) => ({ label: id, show: [id] })) },
      });
      const missingCount = (c: CompiledScript) => c.compare!.sides.map((side) => Object.keys(side.missing).length);
      const cellsOf = (c: CompiledScript, side: number, record: Record<string, string[]>) => {
        const table = c.objects.get(c.compare!.sides[side].table) as TableObject;
        return Object.keys(record).map((key) => table.data.rows.find((row) => row.key === key)!.cells);
      };

      it('a DISTINCT upstream of a join does not merge two employees called Alex', () => {
        const objects = [
          t('e', ['name:text', 'primary_id:int', 'backup_id:int'], [['Alex', 1, null], ['Alex', null, 1]]),
          t('d', ['id:int', 'name:text'], [[1, 'Sales']]),
          derive('ud', { op: 'distinct', source: 'd' }),
          derive('primary', { op: 'join', left: 'e', right: 'ud', on: ['primary_id', 'd.id'], kind: 'inner' }),
          derive('backup', { op: 'join', left: 'e', right: 'ud', on: ['backup_id', 'd.id'], kind: 'inner' }),
          derive('p', { op: 'select', source: 'primary', columns: ['e.name'] }),
          derive('b', { op: 'select', source: 'backup', columns: ['e.name'] }),
        ];
        for (const [a, b] of [['p', 'b'], ['b', 'p']]) {
          const c = compiled(of(objects, ['e', 'd'], a, b));
          expect(missingCount(c)).toEqual([1, 1]);
          expect(c.takeaway).toBe('Only on the first side: 1.');
        }
      });

      it('a filter, sort or select of a set result still pairs equal rows', () => {
        const objects = [
          t('x', ['name:text'], [['A'], ['B']]),
          t('y', ['name:text'], [['A'], ['C']]),
          derive('xy', { op: 'union', left: 'x', right: 'y' }),
          derive('yx', { op: 'union', left: 'y', right: 'x' }),
          derive('kept', { op: 'filter', source: 'xy', where: { col: 'name', op: '!=', value: 'Z' } }),
          derive('sorted', { op: 'sort', source: 'yx', by: [{ col: 'name', dir: 'desc' }] }),
          derive('picked', { op: 'select', source: 'yx', columns: ['name'] }),
        ];
        for (const [a, b] of [['kept', 'sorted'], ['sorted', 'kept'], ['kept', 'picked']]) {
          const c = compiled(of(objects, ['x', 'y'], a, b));
          expect(missingCount(c)).toEqual([0, 0]);
          expect(c.takeaway).toBe('Only on the first side: 0.');
        }
      });

      it('DISTINCT against the plain rows: each extra copy is a row only the plain side has', () => {
        const objects = [t('s', ['name:text'], [['A'], ['A'], ['B']]), derive('dist', { op: 'distinct', source: 's' }), derive('plain', { op: 'select', source: 's', columns: ['name'] })];
        const c = compiled(of(objects, ['s'], 'plain', 'dist'));
        expect(cellsOf(c, 0, c.compare!.sides[0].missing)).toEqual([['A']]);
        expect(c.compare!.sides[1].missing).toEqual({});
        expect(c.takeaway).toBe('Only on the first side: 1.');
      });

      describe('grouped results pair by their group key', () => {
        // Team 1: 100 + 10; team 2: 50; team 3: 5; no team: 70 + 5.
        const pay = t('e', ['name:text', 'team:int', 'salary:int'], [['a', 1, 100], ['b', 1, 10], ['c', 2, 50], ['d', 3, 5], ['f', null, 70], ['g', null, 5]]);
        const total = (id: string, source: string, having?: unknown) => derive(id, { op: 'group', source, by: ['team'], aggs: [{ fn: 'sum', col: 'salary', as: 'total' }], ...(having !== undefined && { having }) });
        const where = [pay, derive('big', { op: 'filter', source: 'e', where: { col: 'salary', op: '>=', value: 50 } }), total('w', 'big')];

        it('WHERE vs HAVING: the same team on both sides, its total marked changed', () => {
          const c = compiled(of([...where, total('h', 'e', { col: 'total', op: '>=', value: 50 })], ['e'], 'w', 'h'));
          // WHERE: 1 → 100, 2 → 50, NULL → 70. HAVING: 1 → 110, 2 → 50, NULL → 75.
          expect(missingCount(c)).toEqual([0, 0]);
          expect(cellsOf(c, 0, c.compare!.sides[0].changed)).toEqual([[1, 100], [null, 70]]);
          expect(new Set(Object.values(c.compare!.sides[1].changed).flat())).toEqual(new Set(['total']));
          expect(c.takeaway).toBe('Only on the first side: 0.');
        });

        it('a team HAVING drops is only on the WHERE side', () => {
          const c = compiled(of([...where, total('h', 'e', { col: 'total', op: '>=', value: 75 })], ['e'], 'w', 'h'));
          // HAVING keeps 1 → 110 and NULL → 75; team 2 (50) is only in WHERE.
          expect(cellsOf(c, 0, c.compare!.sides[0].missing)).toEqual([[2, 50]]);
          expect(c.compare!.sides[1].missing).toEqual({});
        });

        it('GROUP BY over UNION vs over UNION ALL: same groups, different counts', () => {
          const objects = [
            t('x', ['name:text'], [['A']]),
            t('y', ['name:text'], [['A'], ['B']]),
            derive('u', { op: 'union', left: 'x', right: 'y' }),
            derive('ua', { op: 'union_all', left: 'x', right: 'y' }),
            derive('cu', { op: 'group', source: 'u', by: ['name'], aggs: [{ fn: 'count', as: 'n' }] }),
            derive('cua', { op: 'group', source: 'ua', by: ['name'], aggs: [{ fn: 'count', as: 'n' }] }),
          ];
          const c = compiled(of(objects, ['x', 'y'], 'cu', 'cua'));
          expect(missingCount(c)).toEqual([0, 0]);
          expect(cellsOf(c, 1, c.compare!.sides[1].changed)).toEqual([['A', 2]]);
        });

        it('a total against a total pairs; a pivot pairs by its row value', () => {
          const sum = (id: string, source: string) => derive(id, { op: 'group', source, by: [], aggs: [{ fn: 'sum', col: 'salary', as: 'total' }] });
          const totals = compiled(of([...where, sum('all', 'e'), sum('some', 'big')], ['e'], 'all', 'some'));
          expect(missingCount(totals)).toEqual([0, 0]);
          expect(cellsOf(totals, 0, totals.compare!.sides[0].changed)).toEqual([[240]]);

          const sales = t('s', ['region:text', 'month:text', 'revenue:int'], [['N', 'Jan', 10], ['N', 'Feb', 5], ['S', 'Jan', 7], ['S', 'Feb', 3]]);
          const grid = (id: string, source: string) => derive(id, { op: 'pivot', source, rows: 'region', columns: 'month', value: 'revenue', fn: 'sum' });
          const pivots = compiled(of([sales, derive('high', { op: 'filter', source: 's', where: { col: 'revenue', op: '>=', value: 4 } }), grid('all', 's'), grid('most', 'high')], ['s'], 'all', 'most'));
          expect(missingCount(pivots)).toEqual([0, 0]);
          expect(cellsOf(pivots, 0, pivots.compare!.sides[0].changed).map((row) => row[0])).toEqual(['S']);
        });

        it('without its key column a group row pairs by where it came from; different keys are rejected', () => {
          const objects = [...where, total('h', 'e'), derive('wt', { op: 'select', source: 'w', columns: ['total'] }), derive('ht', { op: 'select', source: 'h', columns: ['total'] })];
          // Team 2 has the same members on both sides; teams 1 and NULL do not, and nothing says they are the same team.
          expect(missingCount(compiled(of(objects, ['e'], 'wt', 'ht')))).toEqual([2, 3]);
          const byName = derive('n', { op: 'group', source: 'e', by: ['name'], aggs: [{ fn: 'sum', col: 'salary', as: 'total' }] });
          expect(errors(of([...where, byName], ['e'], 'w', 'n'))[0]).toMatch(/the sides' columns differ/);
        });

        // Re-review 3: grouping by home city and by work city both give a group "A"; they are different groups.
        it('groups by different columns of the same type never pair by their labels', () => {
          const people = t('e', ['home:text', 'work:text', 'amount:int'], [['A', 'X', 10], ['Y', 'A', 20]]);
          const by = (id: string, col: string) => derive(id, { op: 'group', source: 'e', by: [col], aggs: [{ fn: 'sum', col: 'amount', as: 'total' }] });
          for (const [a, b] of [['h', 'w'], ['w', 'h']]) {
            const c = compiled(of([people, by('h', 'home'), by('w', 'work')], ['e'], a, b));
            expect(missingCount(c)).toEqual([2, 2]);
            expect(c.takeaway).toBe('Only on the first side: 2.');
          }
        });

        // Re-review 4: "h.city" and "w.city" are both "city", but home and work are different groupings.
        it('tells qualified grouping columns apart by their source, and matches one column written two ways', () => {
          const objects = [
            t('h', ['id:int', 'city:text'], [[1, 'A'], [2, 'B']]),
            t('w', ['id:int', 'city:text'], [[1, 'B'], [2, 'A']]),
            derive('j', { op: 'join', left: 'h', right: 'w', on: ['h.id', 'w.id'], kind: 'inner' }),
          ];
          for (const id of ['h', 'w'])
            objects.push(derive(id + 'f', { op: 'filter', source: 'j', where: { col: id + '.city', op: '=', value: 'A' } }), derive(id + 'g', { op: 'group', source: id + 'f', by: [id + '.city'], aggs: [{ fn: 'count', as: 'n' }] }));
          for (const [a, b] of [['hg', 'wg'], ['wg', 'hg']]) expect(missingCount(compiled(of(objects, ['h', 'w'], a, b)))).toEqual([1, 1]);
          // team straight from e and e.team after a join are one column: the same teams pair, with their totals.
          const lookup = t('k', ['team:int', 'label:text'], [[1, 'one'], [2, 'two'], [3, 'three']]);
          const joined = derive('ej', { op: 'join', left: 'e', right: 'k', on: ['e.team', 'k.team'], kind: 'inner' });
          const viaJoin = derive('bj', { op: 'group', source: 'ej', by: ['e.team'], aggs: [{ fn: 'sum', col: 'salary', as: 'total' }] });
          const c = compiled(of([pay, lookup, joined, total('direct', 'e'), viaJoin], ['e'], 'direct', 'bj'));
          // Only the NULL team (no lookup row) is missing from the join side.
          expect(cellsOf(c, 0, c.compare!.sides[0].missing)).toEqual([[null, 75]]);
          expect(c.compare!.sides[1].missing).toEqual({});
        });

        // Re-review 5: a UNION's columns belong to both inputs, and a copied column is the column it copies.
        it('groups over X UNION Y and Y UNION X are the same groups', () => {
          const objects = [t('x', ['k:text'], [['A'], ['A']]), t('y', ['k:text'], [['A'], ['B']]), derive('xy', { op: 'union', left: 'x', right: 'y' }), derive('yx', { op: 'union', left: 'y', right: 'x' })];
          for (const id of ['xy', 'yx']) objects.push(derive('g' + id, { op: 'group', source: id, by: ['k'], aggs: [{ fn: 'count', as: 'n' }] }));
          const c = compiled(of(objects, ['x', 'y'], 'gxy', 'gyx'));
          expect(missingCount(c)).toEqual([0, 0]);
          expect(c.compare!.sides.map((side) => side.changed)).toEqual([{}, {}]);
          expect(c.takeaway).toBe('Only on the first side: 0.');
        });

        // Re-review 6: nested set operations, and the same computation done in two steps.
        it('groups over any nesting and order of UNIONs of the same tables are the same groups', () => {
          const objects: unknown[] = [t('x', ['k:int'], [[1]]), t('y', ['k:int'], [[2]]), t('z', ['k:int'], [[3]])];
          const union = (id: string, left: string, right: string) => derive(id, { op: 'union', left, right });
          objects.push(union('xz', 'x', 'z'), union('xzy', 'xz', 'y'), union('yz', 'y', 'z'), union('xyz', 'x', 'yz'));
          for (const id of ['xzy', 'xyz']) objects.push(derive('g' + id, { op: 'group', source: id, by: ['k'], aggs: [{ fn: 'count', as: 'n' }] }));
          const c = compiled(of(objects, ['x', 'y'], 'gxzy', 'gxyz'));
          expect(missingCount(c)).toEqual([0, 0]);
          expect(c.takeaway).toBe('Only on the first side: 0.');
        });

        it('the same rank or running total computed twice is one grouping; a different one is not', () => {
          const scores = t('s', ['name:text', 'score:int'], [['a', 10], ['b', 20]]);
          const rank = (id: string, dir: string) => derive(id, { op: 'rank', source: 's', fn: 'rank', partitionBy: [], orderBy: [{ col: 'score', dir }], as: 'r' });
          const running = (id: string) => derive(id, { op: 'window', source: 's', fn: 'sum', col: 'score', partitionBy: [], orderBy: [{ col: 'name', dir: 'asc' }], as: 'run' });
          const by = (id: string, source: string, key: string) => derive(id, { op: 'group', source, by: [key], aggs: [{ fn: 'count', as: 'n' }] });
          const twice = [scores, rank('r1', 'desc'), rank('r2', 'desc'), by('g1', 'r1', 'r'), by('g2', 'r2', 'r')];
          expect(missingCount(compiled(of(twice, ['s'], 'g1', 'g2')))).toEqual([0, 0]);
          const sums = [scores, running('w1'), running('w2'), by('g1', 'w1', 'run'), by('g2', 'w2', 'run')];
          expect(missingCount(compiled(of(sums, ['s'], 'g1', 'g2')))).toEqual([0, 0]);
          // Ranked the other way round, rank 1 is a different player: different groupings.
          const flipped = [scores, rank('r1', 'desc'), rank('r2', 'asc'), by('g1', 'r1', 'r'), by('g2', 'r2', 'r')];
          expect(missingCount(compiled(of(flipped, ['s'], 'g1', 'g2')))).toEqual([2, 2]);
        });

        // Re-review 7: identities by what is computed, never by names or by splitting text.
        it('names and spellings never split a grouping; literal text never merges two', () => {
          const s = t('s', ['p:text', 'v:int'], [['a', 10], ['a', 30], ['b', 40]]);
          const by = (id: string, source: string, key: string) => derive(id, { op: 'group', source, by: [key], aggs: [{ fn: 'count', as: 'n' }] });
          const sum = (id: string, as: string, having?: unknown) => derive(id, { op: 'group', source: 's', by: ['p'], aggs: [{ fn: 'sum', col: 'v', as }], ...(having !== undefined && { having }) });
          // A renamed SUM, also named in HAVING.
          const renamed = [s, sum('a1', 'sum_a', { col: 'sum_a', op: '>', value: 30 }), sum('b1', 'sum_b', { col: 'sum_b', op: '>', value: 30 }), by('ga', 'a1', 'sum_a'), by('gb', 'b1', 'sum_b')];
          expect(missingCount(compiled(of(renamed, ['s'], 'ga', 'gb')))).toEqual([0, 0]);
          // PARTITION BY p and PARTITION BY s.p, after two separately named but identical filters.
          const kept = (id: string) => derive(id, { op: 'filter', source: 's', where: { col: 'v', op: '>', value: 0 } });
          const rank = (id: string, source: string, part: string) => derive(id, { op: 'rank', source, fn: 'rank', partitionBy: [part], orderBy: [{ col: 'v', dir: 'desc' }], as: 'r' });
          const ranks = [s, kept('k1'), kept('k2'), rank('r1', 'k1', 'p'), rank('r2', 'k2', 's.p'), by('g1', 'r1', 'r'), by('g2', 'r2', 'r')];
          expect(missingCount(compiled(of(ranks, ['s'], 'g1', 'g2')))).toEqual([0, 0]);
          // Different conditions whose literal text looks like a list stay different, with or without a UNION.
          // oxlint-disable-next-line unicorn/no-thenable -- CASE branches are { "when", "then" } in scene scripts, as in SQL
          const flag = (id: string, text: string) => derive(id, { op: 'compute', source: 's', as: 'f', expr: { case: [{ when: { col: 'p', op: '=', value: text }, then: 'yes' }], else: 'no' } });
          const pipes = [s, flag('f1', 'a|b'), flag('f2', 'b|a'), derive('u1', { op: 'union', left: 'f1', right: 'f1' }), derive('u2', { op: 'union', left: 'f2', right: 'f2' }), by('g1', 'u1', 'f'), by('g2', 'u2', 'f')];
          expect(missingCount(compiled(of(pipes, ['s'], 'g1', 'g2')))).toEqual([1, 1]);
        });

        it('HAVING reads the grouped output, as the engine does', () => {
          const by = (id: string, source: string, key: string) => derive(id, { op: 'group', source, by: [key], aggs: [{ fn: 'count', as: 'n' }] });
          // SUM(v) named "v" or "total": HAVING v > 1 and HAVING total > 1 both test the sum, not the input v.
          const s = t('s', ['region:text', 'v:int'], [['A', 2], ['A', 3], ['B', 1]]);
          const sum = (id: string, as: string, ref: string) => derive(id, { op: 'group', source: 's', by: ['region'], aggs: [{ fn: 'sum', col: 'v', as }], having: { col: ref, op: '>', value: 1 } });
          expect(missingCount(compiled(of([s, sum('l', 'v', 'v'), sum('r', 'total', 'total'), by('a', 'l', 'v'), by('b', 'r', 'total')], ['s'], 'a', 'b')))).toEqual([0, 0]);
          expect(missingCount(compiled(of([s, sum('l', 'total', 'TOTAL'), sum('r', 'total', 'total'), by('a', 'l', 'total'), by('b', 'r', 'total')], ['s'], 'a', 'b')))).toEqual([0, 0]);
          // HAVING TOTAL > 1 keeps B and HAVING ITEMS > 1 keeps A: different groups.
          const d2 = t('s', ['region:text', 'v:int'], [['A', -1], ['A', -1], ['B', 4]]);
          const measures = (id: string, ref: string) => derive(id, { op: 'group', source: 's', by: ['region'], aggs: [{ fn: 'sum', col: 'v', as: 'total' }, { fn: 'count', as: 'items' }], having: { col: ref, op: '>', value: 1 } });
          const rank = (id: string, source: string) => derive(id, { op: 'rank', source, fn: 'rank', partitionBy: [], orderBy: [{ col: 'total', dir: 'asc' }], as: 'position' });
          const split = [d2, measures('l', 'TOTAL'), measures('r', 'ITEMS'), rank('rl', 'l'), rank('rr', 'r'), by('a', 'rl', 'position'), by('b', 'rr', 'position')];
          expect(missingCount(compiled(of(split, ['s'], 'a', 'b')))).toEqual([1, 1]);
        });

        it('a literal is never a column reference; a join key belongs to its side; a pivot column is its value', () => {
          const s = t('s', ['id:int', 'label:text'], [[1, 'id'], [2, 's.id'], [3, 's.s.id']]);
          const rank = (id: string, source: string, ref = 'id') => derive(id, { op: 'rank', source, fn: 'rank', partitionBy: [], orderBy: [{ col: ref, dir: 'asc' }], as: 'pos' });
          const by = (id: string, source: string, key: string) => derive(id, { op: 'group', source, by: [key], aggs: [{ fn: 'count', as: 'n' }] });
          const ranked = (sources: unknown[], l: unknown, r: unknown, ref = 'id') => [...sources, l, r, rank('rl', 'l', ref), rank('rr', 'r', ref), by('a', 'rl', 'pos'), by('b', 'rr', 'pos')];
          const label = (id: string, where: unknown) => derive(id, { op: 'filter', source: 's', where });
          // The text "id", "s.id" or a column's internal identity selects different records.
          for (const text of ['s.id', 's.s.id'])
            expect(missingCount(compiled(of(ranked([s], label('l', { col: 'label', op: '=', value: 'id' }), label('r', { col: 'label', op: '=', value: text })), ['s'], 'a', 'b')))).toEqual([1, 1]);
          // IN with one value is "=".
          expect(missingCount(compiled(of(ranked([s], label('l', { col: 'label', op: 'in', value: ['id'] }), label('r', { col: 'label', op: '=', value: 'id' })), ['s'], 'a', 'b')))).toEqual([0, 0]);
          // The same in a CASE.
          // oxlint-disable-next-line unicorn/no-thenable -- CASE branches are { "when", "then" } in scene scripts, as in SQL
          const flag = (id: string, text: string) => [derive(id, { op: 'compute', source: 's', as: 'f', expr: { case: [{ when: { col: 'label', op: '=', value: text }, then: 'yes' }], else: 'no' } }), derive(id + 'f', { op: 'filter', source: id, where: { col: 'f', op: '=', value: 'yes' } }), by(id + 'g', id + 'f', 'f')];
          expect(missingCount(compiled(of([s, ...flag('l', 'id'), ...flag('r', 's.id')], ['s'], 'lg', 'rg')))).toEqual([1, 1]);
          // on: ["id", "id"] and on: ["id", "w.id"] are the same join.
          const h = t('s', ['id:int', 'dept:int'], [[1, 1], [2, 2]]);
          const w = t('w', ['id:int', 'dept:int'], [[1, 2], [2, 1]]);
          const join = (id: string, right: string) => derive(id, { op: 'join', kind: 'inner', left: 's', right: 'w', on: ['id', right] });
          expect(missingCount(compiled(of(ranked([h, w], join('l', 'id'), join('r', 'w.id'), 's.id'), ['s', 'w'], 'a', 'b')))).toEqual([0, 0]);
          // January is January wherever a reversed UNION puts its pivot column.
          const month = (id: string, m: string) => t(id, ['region:text', 'month:text', 'v:int'], [['A', m, 10], ['B', m, 20]]);
          const spread = (id: string, source: string) => derive(id, { op: 'pivot', source, rows: 'region', columns: 'month', value: 'v', fn: 'sum' });
          const months = [month('x', 'Jan'), month('y', 'Feb'), derive('xy', { op: 'union', left: 'x', right: 'y' }), derive('yx', { op: 'union', left: 'y', right: 'x' }), spread('p', 'xy'), spread('q', 'yx')];
          expect(missingCount(compiled(of([...months, by('a', 'p', 'jan'), by('b', 'q', 'jan')], ['x', 'y'], 'a', 'b')))).toEqual([0, 0]);
          expect(missingCount(compiled(of([...months, by('a', 'p', 'jan'), by('b', 'q', 'feb')], ['x', 'y'], 'a', 'b')))).toEqual([2, 2]);
        });

        it('a computed key is the column or expression it computes, whatever it is called', () => {
          const base = [
            t('h', ['id:int', 'city:text'], [[1, 'A'], [2, 'B']]),
            t('w', ['id:int', 'city:text'], [[1, 'B'], [2, 'A']]),
            derive('j', { op: 'join', left: 'h', right: 'w', on: ['h.id', 'w.id'], kind: 'inner' }),
          ];
          const placed = (prefix: string, expr: unknown, value: unknown) => [
            derive(prefix + 'c', { op: 'compute', source: 'j', as: 'place', expr }),
            derive(prefix + 'f', { op: 'filter', source: prefix + 'c', where: { col: 'place', op: '=', value } }),
            derive(prefix + 'g', { op: 'group', source: prefix + 'f', by: ['place'], aggs: [{ fn: 'count', as: 'n' }] }),
          ];
          // Home city copied as "place" against work city copied as "place": different groupings.
          const homeWork = [...base, ...placed('h', { col: 'h.city' }, 'A'), ...placed('w', { col: 'w.city' }, 'A')];
          for (const [a, b] of [['hg', 'wg'], ['wg', 'hg']]) expect(missingCount(compiled(of(homeWork, ['h', 'w'], a, b)))).toEqual([1, 1]);
          // The same column copied twice, or the same expression computed twice, is one grouping.
          const twice = [...base, ...placed('a', { col: 'h.city' }, 'A'), ...placed('b', { col: 'h.city' }, 'A')];
          expect(missingCount(compiled(of(twice, ['h', 'w'], 'ag', 'bg')))).toEqual([0, 0]);
          const upper = { fn: 'concat', args: [{ col: 'h.city' }, '!'] };
          const same = [...base, ...placed('a', upper, 'A!'), ...placed('b', upper, 'A!')];
          expect(missingCount(compiled(of(same, ['h', 'w'], 'ag', 'bg')))).toEqual([0, 0]);
          const other = [...base, ...placed('a', upper, 'A!'), ...placed('b', { fn: 'concat', args: [{ col: 'w.city' }, '!'] }, 'A!')];
          expect(missingCount(compiled(of(other, ['h', 'w'], 'ag', 'bg')))).toEqual([1, 1]);
        });

        it('{diff} in a walkthrough caption pairs the same way', () => {
          const c = compiled({
            version: 1,
            title: 'T',
            takeaway: 'T',
            objects: [...where, total('h', 'e', { col: 'total', op: '>=', value: 75 })],
            scenes: [
              { caption: 'Only in WHERE: {diff:w:h}.', show: ['w', 'h'], actions: [{ do: 'build', target: 'w' }, { do: 'build', target: 'h' }] },
              { caption: 'Only in HAVING: {diff:h:w}.', show: ['w', 'h'], actions: [] },
            ],
          });
          expect(c.scenes.map((scene) => scene.caption)).toEqual(['Only in WHERE: 1.', 'Only in HAVING: 0.']);
        });
      });
    });

    // Stack review S5: every entry was rendered, but only the first result was checked.
    it('shows one result per side: a table, its chart, or both, plus optional code', () => {
      const chart = { id: 'lc', type: 'chart', source: 'left', x: 'e.name', y: 'dept_id', kind: 'bar' };
      const base = script({ inputs: ['e', 'd'], sides: [sides[0], { label: 'LEFT JOIN', show: ['lc', 'left'] }] });
      expect(compiled({ ...base, objects: [...base.objects, chart] }).compare!.sides[1].table).toBe('left');
      expect(errors(script({ inputs: ['e', 'd'], sides: [{ label: 'INNER JOIN', show: ['inner', 'left'] }, sides[1]] }))[0]).toMatch(
        /compare\.sides\.0\.show: "left" is a second result; a side shows one result \(a table, a chart of it, or both\) and optionally its code/,
      );
      expect(errors(script({ inputs: ['e', 'd'], sides: [{ label: 'INNER JOIN', show: ['inner', 'inner'] }, sides[1]] }))[0]).toMatch(/"inner" is listed twice/);
    });

    // Stack review S6: a point could show an object the page never draws.
    it('points only at objects placed on the page', () => {
      const orphan = { id: 'o', type: 'code', language: 'sql', code: 'SELECT 42;' };
      const s = script({ inputs: ['e', 'd'], sides }, [{ caption: 'Look here', show: ['o'], actions: [{ do: 'lines', target: 'o', lines: [1] }] }]);
      expect(errors({ ...s, objects: [...s.objects, orphan] })[0]).toMatch(/scenes\.0\.show\.0: "o" is not on the page; a compare point shows objects placed in compare\.inputs or a side's show/);
      expect(compiled(script({ inputs: ['e', 'd'], sides }, [{ caption: 'Look here', show: ['q'], actions: [{ do: 'lines', target: 'q', lines: [3] }] }])).scenes).toHaveLength(1);
    });

    it('checks its block: sides of the same inputs, distinct labels, results not sources', () => {
      expect(errors(script(undefined))[0]).toMatch(/a compare format needs a compare block/);
      expect(errors(script({ inputs: ['e', 'd'], sides: [sides[0]] }))[0]).toMatch(/compare.sides: expected 2 to 3 items/);
      expect(errors(script({ inputs: ['e', 'd'], sides: [sides[0], { ...sides[1], label: 'inner join' }] }))[0]).toMatch(/two sides are labelled "inner join"/);
      expect(errors(script({ inputs: ['e', 'd'], sides: [sides[0], { label: 'Raw', show: ['e'] }] }))[0]).toMatch(/"e" is a source table/);
      const other = { ...script({ inputs: ['e'], sides }) };
      expect(errors({ ...other, objects: [...other.objects, { id: 'x', type: 'table', alias: 'x', columns: ['n:int'], rows: [[1]] }], compare: { inputs: ['x'], sides } })[0]).toMatch(/"inner" is not computed from "x"/);
      expect(errors({ ...script({ inputs: ['e', 'd'], sides }), format: 'walkthrough', scenes: [{ caption: 'a', show: ['e'], actions: [] }, { caption: 'b', show: ['e'], actions: [] }] })[0]).toMatch(/only a compare format has a compare block/);
    });
  });
});

describe('narration and notes', () => {
  const walk = (scenes: unknown[], extra: Record<string, unknown> = {}) => ({ version: 1, title: 'T', takeaway: 'T', objects: [employees, departments, join('i', 'inner'), sql], scenes, ...extra });
  const opening = { caption: 'a', show: ['e', 'd'], actions: [] };

  it('a say is computed like a caption, shows once its action has run, and buys time to read it', () => {
    const plain = compiled(walk([opening, { caption: 'b', show: ['i', 'q'], actions: [{ do: 'build', target: 'i' }, { do: 'lines', target: 'q', lines: [3], say: 'x' }] }]));
    const said = compiled(walk([opening, { caption: 'b', show: ['i', 'q'], actions: [{ do: 'build', target: 'i', say: 'The join keeps {rows:i} rows.' }, { do: 'lines', target: 'q', lines: [3] }] }]));
    const build = said.scenes[1].actions[0];
    expect(build.say).toBe(`The join keeps ${(said.objects.get('i') as TableObject).data.rows.length} rows.`);
    // The say's reading time is added to its action, so the scene (and the progress bar) lasts long enough.
    expect(build.ms).toBeGreaterThan(plain.scenes[1].actions[0].ms);
    expect(errors(walk([opening, { caption: 'b', show: ['i'], actions: [{ do: 'build', target: 'i', say: 'x'.repeat(91) }] }]))[0]).toMatch(/say: longer than 90/);
    // A table not built yet can't be counted.
    expect(errors(walk([opening, { caption: 'b', show: ['i'], actions: [{ do: 'focus', target: 'i', say: '{rows:i}' }] }]))[0]).toMatch(/say/);
  });

  it('an unnarrated step still gets words: its last build states its computed result, at no extra time', () => {
    const c = compiled(walk([opening, { caption: 'b', show: ['i'], actions: [{ do: 'build', target: 'i' }] }]));
    const rows = (c.objects.get('i') as TableObject).data.rows.length;
    expect(c.scenes[1].actions[0].say).toBe(`The INNER JOIN on dept_id = id gives ${rows} rows.`);
    const timed = compiled(walk([opening, { caption: 'b', show: ['i'], actions: [{ do: 'build', target: 'i', say: 'Matched.' }] }]));
    expect(timed.scenes[1].ms).toBeGreaterThan(c.scenes[1].ms);
    // A step the script narrates itself keeps only its own words.
    const own = compiled(walk([opening, { caption: 'b', show: ['i', 'q'], actions: [{ do: 'build', target: 'i' }, { do: 'lines', target: 'q', lines: [3], say: 'The ON clause.' }] }]));
    expect(own.scenes[1].actions.map((action) => action.say)).toEqual([undefined, 'The ON clause.']);
  });

  it('a why, key ideas and a pitfall are bounded text with computed numbers', () => {
    const c = compiled(walk([opening, { caption: 'b', show: ['i'], actions: [{ do: 'build', target: 'i' }], why: '{rows:i} rows: no NULL key matches.' }], { ideas: ['A join pairs rows.', 'Unmatched rows drop: {rows:i} stay.'], pitfall: 'NULL never equals NULL.' }));
    const rows = (c.objects.get('i') as TableObject).data.rows.length;
    expect(c.scenes[1].why).toBe(`${rows} rows: no NULL key matches.`);
    expect(c.ideas).toEqual(['A join pairs rows.', `Unmatched rows drop: ${rows} stay.`]);
    expect(c.pitfall).toBe('NULL never equals NULL.');
    expect(errors(walk([opening, opening], { ideas: ['one'] }))[0]).toMatch(/ideas: expected 2 to 4/);
    expect(errors(walk([opening, opening], { pitfall: 'x'.repeat(141) }))[0]).toMatch(/pitfall: longer than 140/);
    expect(errors(walk([{ ...opening, why: 'x'.repeat(161) }, opening]))[0]).toMatch(/why: longer than 160/);
  });

  it('snapshot facts are computed values with a label, and only a snapshot or an explorer has them', () => {
    const sales = { id: 's', type: 'table', dataset: 'sales', alias: 's' };
    const monthly = { id: 'm', type: 'table', derive: { op: 'group', source: 's', by: ['month'], aggs: [{ fn: 'sum', col: 'revenue', as: 'revenue' }] } };
    const snap = (facts: unknown) => ({ version: 1, format: 'snapshot', title: 'T', takeaway: 'T', objects: [sales, monthly], scenes: [{ caption: 'x', show: ['m'], actions: [] }], facts });
    const c = compiled(snap([{ label: 'Best month', text: '{max:m:month:revenue}' }, { label: 'Months', text: '{rows:m}' }]));
    expect(c.facts).toEqual([{ label: 'Best month', text: '2024-04' }, { label: 'Months', text: String((c.objects.get('m') as TableObject).data.rows.length) }]);
    expect(errors(snap([{ label: 'Best', text: 'April' }]))[0]).toMatch(/facts.0.text: "April" is typed/);
    expect(errors(snap(Array.from({ length: 5 }, () => ({ label: 'n', text: '{rows:m}' }))))[0]).toMatch(/facts: expected 1 to 4/);
    expect(errors(walk([opening, opening], { facts: [] }))[0]).toMatch(/only a snapshot or an explorer has facts/);
  });

  it('a compare side may say why its rows differ', () => {
    const c = compiled({
      version: 1,
      format: 'compare',
      title: 'T',
      takeaway: 'T',
      objects: [employees, departments, join('i', 'inner'), join('l', 'left')],
      compare: { inputs: ['e', 'd'], sides: [{ label: 'INNER', show: ['i'] }, { label: 'LEFT', show: ['l'], why: 'Keeps every employee; no department means NULLs.' }] },
    });
    expect(c.compare!.sides.map((side) => side.why)).toEqual([undefined, 'Keeps every employee; no department means NULLs.']);
  });
});

describe('narration with a try-it control', () => {
  it('key ideas that count a computed table still compile with a vary', () => {
    const c = compiled({
      version: 1,
      title: 'T',
      takeaway: 'T',
      ideas: ['The join keeps {rows:i} rows.', 'Switch the kind to compare.'],
      pitfall: 'NULL keys never match: {rows:i} rows.',
      objects: [employees, departments, join('i', 'inner')],
      scenes: [
        { caption: 'a', show: ['e', 'd'], actions: [] },
        { caption: 'b', show: ['i'], actions: [{ do: 'build', target: 'i' }] },
      ],
      vary: { target: 'i', field: 'kind', options: ['inner', 'left'] },
    });
    expect(c.vary!.options).toHaveLength(2);
  });
});

describe('fallback narration wording', () => {
  it('a filter says how many rows pass and how many drop', () => {
    const c = compiled({
      version: 1,
      title: 'T',
      takeaway: 'T',
      objects: [employees, { id: 'f', type: 'table', derive: { op: 'filter', source: 'e', where: { col: 'dept_id', op: 'not_null' } } }],
      scenes: [
        { caption: 'a', show: ['e'], actions: [] },
        { caption: 'b', show: ['f'], actions: [{ do: 'build', target: 'f' }] },
      ],
    });
    const kept = (c.objects.get('f') as TableObject).data.rows.length;
    const all = (c.objects.get('e') as TableObject).data.rows.length;
    expect(c.scenes[1].actions[0].say).toBe(`${kept} of ${all} rows pass; ${all - kept} dropped.`);
  });
});

// Codex round 11 and Greshan's review of the stack.
describe('review round 11', () => {
  const nums = { id: 'v', type: 'table', alias: 'v', columns: ['g:text', 'x:int'], rows: [['a', 1], ['a', 2], ['b', 5]] };
  const play = (derive: unknown) =>
    compiled({ version: 1, title: 'T', takeaway: 'T', objects: [nums, { id: 'r', type: 'table', derive }], scenes: [{ caption: 'a', show: ['v'], actions: [] }, { caption: 'b', show: ['r'], actions: [{ do: 'build', target: 'r' }] }] });
  const said = (derive: unknown) => play(derive).scenes[1].actions[0].say;
  const sum = [{ fn: 'sum', col: 'x', as: 'total' }];

  it('C1: the fallback for a group tells the truth after HAVING, down to zero rows', () => {
    expect(said({ op: 'group', source: 'v', by: [], aggs: sum })).toBe('3 rows collapse into one row.');
    expect(said({ op: 'group', source: 'v', by: [], aggs: sum, having: { col: 'total', op: '>', value: 999 } })).toBe('HAVING removes the one total row: 0 rows.');
    expect(said({ op: 'group', source: 'v', by: [], aggs: sum, having: { col: 'total', op: '>', value: 1 } })).toBe('3 rows collapse into one row, which passes HAVING.');
    expect(said({ op: 'group', source: 'v', by: ['g'], aggs: sum })).toBe('3 rows become 2 groups, one row each.');
    expect(said({ op: 'group', source: 'v', by: ['g'], aggs: sum, having: { col: 'total', op: '>', value: 4 } })).toBe('3 rows are grouped; 1 group passes HAVING.');
    expect(said({ op: 'group', source: 'v', by: ['g'], aggs: sum, having: { col: 'total', op: '>', value: 0 } })).toBe('3 rows are grouped; 2 groups pass HAVING.');
    expect(said({ op: 'group', source: 'v', by: ['g'], aggs: sum, having: { col: 'total', op: '>', value: 99 } })).toBe('3 rows are grouped; 0 groups pass HAVING.');
  });

  it('C2: only authored narration buys reading time; the fallback reads during time already counted', () => {
    const fallback = play({ op: 'filter', source: 'v', where: { col: 'x', op: '>', value: 1 } }).scenes[1];
    expect(fallback.actions[0].say).toBe('2 of 3 rows pass; 1 dropped.');
    expect(fallback.actions[0].read ?? 0).toBe(0);
    const authored = compiled({ version: 1, title: 'T', takeaway: 'T', objects: [nums, { id: 'r', type: 'table', derive: { op: 'filter', source: 'v', where: { col: 'x', op: '>', value: 1 } } }], scenes: [{ caption: 'a', show: ['v'], actions: [] }, { caption: 'b', show: ['r'], actions: [{ do: 'build', target: 'r', say: 'Two rows pass.' }] }] }).scenes[1];
    expect(authored.actions[0].read).toBeGreaterThan(0);
    // The scene lasts exactly its actions (with their reading time) plus its hold.
    for (const scene of [fallback, authored]) expect(scene.ms).toBe(scene.actions.reduce((n, a) => n + a.ms, 0) + scene.hold);
    expect(authored.ms - fallback.ms).toBe(authored.actions[0].read);
  });

  it('C3: a snapshot keeps the narration on a build of a result already on screen', () => {
    const sales = { id: 's', type: 'table', dataset: 'sales', alias: 's' };
    const monthly = { id: 'm', type: 'table', derive: { op: 'group', source: 's', by: ['month'], aggs: [{ fn: 'sum', col: 'revenue', as: 'revenue' }] } };
    const chart = { id: 'c', type: 'chart', source: 'm', x: 'month', y: 'revenue', kind: 'bar' };
    const c = compiled({ version: 1, format: 'snapshot', title: 'T', takeaway: 'T', objects: [sales, monthly, chart], scenes: [{ caption: 'x', show: ['c'], actions: [{ do: 'build', target: 'c', say: 'Here is the result: {rows:m} months.' }] }] });
    expect(c.scenes[0].actions).toEqual([expect.objectContaining({ do: 'say', say: 'Here is the result: 4 months.' })]);
    // Without narration it is still dropped as harmless.
    expect(compiled({ version: 1, format: 'snapshot', title: 'T', takeaway: 'T', objects: [sales, monthly, chart], scenes: [{ caption: 'x', show: ['c'], actions: [{ do: 'build', target: 'c' }] }] }).scenes[0].actions).toEqual([]);
  });

  it('G2: a film over a built-in dataset passes once its source is trimmed, and says how to trim it', () => {
    const film = (source: Record<string, unknown>) => ({
      version: 1, format: 'film', title: 'T', takeaway: 'T',
      objects: [source, { id: 'f', type: 'table', derive: { op: 'filter', source: 'e', where: { col: 'salary', op: '>', value: 60000 } } }],
      scenes: [0, 1, 2].map(() => ({ caption: 'a', show: ['f'], actions: [{ do: 'build', target: 'f', say: 'Kept.' }] })),
    });
    const full = { id: 'e', type: 'table', dataset: 'employees', alias: 'e' };
    expect(errors(film(full))[0]).toMatch(/trim its source tables with "columns" and "rows"/);
    expect(errors(film(full))[0]).not.toMatch(/select or limit/);
    expect(errors(film({ ...full, columns: ['name', 'dept_id', 'salary'] }))).toEqual([]);
  });

  it('G6: a try-it control varies a filter written as a one-item all or any group', () => {
    const vary = (where: unknown) =>
      compiled({ version: 1, title: 'T', takeaway: 'T', objects: [nums, { id: 'f', type: 'table', derive: { op: 'filter', source: 'v', where } }], scenes: [{ caption: 'a', show: ['v'], actions: [] }, { caption: 'b', show: ['f'], actions: [{ do: 'build', target: 'f' }] }], vary: { target: 'f', field: 'where.value', options: [1, 2, 4] } });
    const plain = vary({ col: 'x', op: '>', value: 1 });
    for (const grouped of [{ all: [{ col: 'x', op: '>', value: 1 }] }, { any: [{ all: [{ col: 'x', op: '>', value: 1 }] }] }]) {
      const c = vary(grouped);
      expect(c.vary!.selected).toBe(0);
      expect(c.vary!.options.map((o) => o.tables.get('f')!.rows.length)).toEqual(plain.vary!.options.map((o) => o.tables.get('f')!.rows.length));
    }
    expect(plain.vary!.options.map((o) => o.tables.get('f')!.rows.length)).toEqual([2, 1, 1]);
  });
});

describe('explorer', () => {
  const page = readFileSync(new URL('../fixtures/explorer-commission.html', import.meta.url), 'utf8');
  const text = (s: unknown) => errors(s).join('\n');
  const script = () => JSON.parse(/id="nl-scenes">([\s\S]*?)<\/script>/.exec(page)![1]) as Record<string, any>;

  it('computes each option\'s facts, caption and the rows it adds or removes', () => {
    const vary = compiled(script()).vary!;
    expect(vary.selected).toBe(1);
    expect(vary.options.map((o) => o.tables.get('qualified')!.rows.length)).toEqual([7, 5, 2]);
    expect(vary.options.map((o) => o.facts!.map((f) => f.text))).toEqual([['7', 'Dee'], ['5', 'Dee'], ['2', 'Dee']]);
    expect(vary.options[2].caption).toBe('2 of 8 reps reach the threshold; Dee sold the most.');
    // 30,000 adds Ben and Gus; 50,000 drops Cai, Fay and Hal; the script's own option changes nothing.
    expect(vary.options.map((o) => [o.added!.length, o.removed])).toEqual([[2, 0], [0, 0], [0, 3]]);
  });

  it('recomputes the takeaway, why, key ideas and pitfall for each option, so no text keeps the script\'s own count', () => {
    const counted = script();
    counted.takeaway = '{rows:qualified} reps qualify.';
    counted.scenes[0].why = 'Only {rows:qualified} stay above it.';
    counted.ideas = ['{rows:qualified} reps clear the bar.', 'A threshold is a WHERE condition.'];
    counted.pitfall = 'Miscounting the {rows:qualified} reps.';
    const option = compiled(counted).vary!.options[2];
    expect([option.takeaway, option.why, option.ideas, option.pitfall]).toEqual([
      '2 reps qualify.',
      'Only 2 stay above it.',
      ['2 reps clear the bar.', 'A threshold is a WHERE condition.'],
      'Miscounting the 2 reps.',
    ]);
  });

  it('keeps a narration that is blank for one option, so the view can hide it', () => {
    const blank = script();
    blank.objects[0].rows.find((row: unknown[]) => row[0] === 'Dee')[1] = '';
    blank.scenes[0].why = '{row:qualified:region:2}';
    blank.pitfall = '{row:qualified:region:2}';
    const options = compiled(blank).vary!.options;
    expect(options.map((o) => [o.why, o.pitfall])).toEqual([['South', 'South'], ['East', 'East'], ['', '']]);
  });

  it('needs a vary control and one scene that shows the varied table or its chart', () => {
    const { vary: _, ...noVary } = script();
    expect(text(noVary)).toContain('an explorer needs a "vary" control');
    const two = script();
    two.scenes = [two.scenes[0], two.scenes[0]];
    expect(text(two)).toMatch(/scenes/);
    const elsewhere = script();
    elsewhere.scenes[0].show = ['reps'];
    elsewhere.scenes[0].actions = [];
    expect(text(elsewhere)).toContain('shows "qualified" (the vary target) or a chart of it');
  });

  it('rejects a caption an option can\'t compute, naming the option', () => {
    const fragile = script();
    fragile.scenes[0].caption = 'Cai sold {value:qualified:sales:Cai}.';
    expect(text(fragile)).toMatch(/vary\.options\.2: with 50000: .*no row of "qualified" starts with "Cai"/);
  });

  it('keeps snapshot and compare without a try-it control', () => {
    expect(text({ ...script(), format: 'snapshot' })).toContain('a snapshot has no "try it" control');
  });
});
