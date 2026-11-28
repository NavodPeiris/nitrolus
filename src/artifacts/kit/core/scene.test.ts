import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { compileScript as compileScriptWith, compileStoredScript as compileStoredScriptWith, defaultHold } from './scene.js';
import { ALL_PACKS } from './packs.js';
import { escapedJson, LIMITS, utf8Length } from './limits.js';
import { MOTION, morphMs } from './timing.js';
/** Every pack on: these tests cover the whole compiler. */
const compileScript = (input: unknown) => compileScriptWith(input, ALL_PACKS);
/** Every pack on: these tests cover the whole compiler. */
const compileStoredScript = (input: string) => compileStoredScriptWith(input, ALL_PACKS);

const fixtures = new URL('../fixtures/', import.meta.url);
const sceneScript = (file: string) =>
  JSON.parse(/<script type="application\/json" id="ab-scenes">([\s\S]*?)<\/script>/.exec(readFileSync(new URL(file, fixtures), 'utf8'))![1]);
const demos = readdirSync(fixtures).filter((file) => file.endsWith('.html'));

const base = () => ({
  version: 1,
  title: 'Joins',
  takeaway: 'Takeaway',
  objects: [
    { id: 'a', type: 'table', title: 'a', alias: 'a', columns: [{ name: 'id', type: 'int' }, { name: 'v', type: 'text' }], rows: [[1, 'x'], [2, null]] },
    { id: 'b', type: 'table', title: 'b', alias: 'b', columns: [{ name: 'id', type: 'int' }], rows: [[1]] },
    { id: 'j', type: 'table', title: 'joined', derive: { op: 'join', left: 'a', right: 'b', on: ['id', 'id'], kind: 'left' } },
  ] as unknown[],
  scenes: [
    { caption: 'Start', show: ['a', 'b'], actions: [] },
    { caption: 'Joined {rows:j} rows', show: ['a', 'b', 'j'], actions: [{ do: 'build', target: 'j', mode: 'stepwise' }] },
  ] as Record<string, unknown>[],
});
const diagnostics = (script: unknown) => {
  const result = compileScript(script);
  return 'diagnostics' in result ? result.diagnostics : [];
};

describe('demo scripts', () => {
  it.each(demos)('%s compiles within every limit', (file) => {
    const script = sceneScript(file);
    const result = compileScript(script);
    expect('diagnostics' in result ? result.diagnostics : []).toEqual([]);
    if (!('compiled' in result)) return;
    const { compiled } = result;
    expect(compiled.objects.size).toBeLessThanOrEqual(LIMITS.objects);
    expect(compiled.totalMs).toBeLessThan(LIMITS.totalMs);
    for (const scene of compiled.scenes) {
      expect(scene.show.length).toBeLessThanOrEqual(LIMITS.sceneShow);
      expect(scene.actions.reduce((n, a) => n + a.beats, 0)).toBeLessThanOrEqual(LIMITS.sceneBeats);
    }
    expect(utf8Length(JSON.stringify(script))).toBeLessThan(LIMITS.scriptBytes / 2);
  });

  it('computes the JOIN demo results instead of trusting the model', () => {
    const result = compileScript(sceneScript('sql-joins.html'));
    if (!('compiled' in result)) throw new Error('did not compile');
    const rows = (id: string) => (result.compiled.objects.get(id) as { data: { rows: unknown[] } }).data.rows.length;
    expect([rows('inner_joined'), rows('left_joined')]).toEqual([3, 5]);
    expect(result.compiled.scenes[5].caption).toContain('INNER JOIN returned 3 rows; LEFT JOIN returns 5');
    // Scene 2 builds a select over an unbuilt join: 5 stepwise join beats plus the projection, plus clear.
    expect(result.compiled.scenes[1].actions.reduce((n, a) => n + a.beats, 0)).toBe(7);
  });

  it('computes the query-order pipeline: WHERE, GROUP BY, HAVING, ORDER BY, LIMIT', () => {
    const result = compileScript(sceneScript('query-order.html'));
    if (!('compiled' in result)) throw new Error('did not compile');
    const data = (id: string) => (result.compiled.objects.get(id) as { data: { rows: { cells: unknown[] }[] } }).data.rows.map((r) => r.cells);
    expect(data('grouped')).toEqual([['North', 2, 210], ['South', 3, 450], ['East', 1, 310], ['West', 2, 135]]);
    expect(data('top')).toEqual([['South', 3, 450], ['East', 1, 310]]);
  });
});

describe('compileScript rejects, with a path and a fix', () => {
  it('unknown references, listing what exists', () => {
    const script = base();
    script.scenes[0].show = ['a', 'dept'];
    expect(diagnostics(script)).toEqual([expect.stringMatching(/^scenes\.0\.show\.1: "dept" is not an object; objects are a, b, j/)]);
  });

  it('cycles and chains deeper than six steps', () => {
    const cyclic = base();
    cyclic.objects.push({ id: 'x', type: 'table', title: 'x', derive: { op: 'limit', source: 'y', n: 1 } }, { id: 'y', type: 'table', title: 'y', derive: { op: 'limit', source: 'x', n: 1 } });
    expect(diagnostics(cyclic)[0]).toMatch(/depends on itself/);
    const deep = base();
    let source = 'a';
    for (let i = 0; i < 7; i++) {
      deep.objects.push({ id: `d${i}`, type: 'table', title: 't', derive: { op: 'limit', source, n: 5 } });
      source = `d${i}`;
    }
    expect(diagnostics(deep)[0]).toMatch(/more than 6 steps/);
  });

  it('{rows:} before its table is built, and actions on objects not shown', () => {
    const early = base();
    early.scenes[0].caption = 'Rows: {rows:j}';
    expect(diagnostics(early)[0]).toMatch(/used before "j" is built/);
    const hidden = base();
    hidden.scenes[0].actions = [{ do: 'highlight', target: 'b', rows: [0], tone: 'left' }];
    hidden.scenes[0].show = ['a'];
    expect(diagnostics(hidden)[0]).toMatch(/not in this scene's show list/);
  });

  it('a build that would show more than four objects', () => {
    const script = base();
    script.objects.push({ id: 'c', type: 'code', language: 'sql', code: 'SELECT 1' }, { id: 'd', type: 'code', language: 'sql', code: 'SELECT 2' });
    script.scenes[1].show = ['a', 'b', 'c', 'd'];
    expect(diagnostics(script)[0]).toMatch(/more than 4 objects/);
  });

  it('two selectors at once, sum without a column, and cross with a key', () => {
    const both = base();
    both.scenes[0].actions = [{ do: 'highlight', target: 'a', rows: [0], where: { col: 'id', op: '=', value: 1 }, tone: 'left' }];
    expect(diagnostics(both)[0]).toMatch(/exactly one of rows, where, columns, max or min/);
    const sum = base();
    sum.objects.push({ id: 'g', type: 'table', title: 'g', derive: { op: 'group', source: 'a', by: [], aggs: [{ fn: 'sum', as: 's' }] } });
    expect(diagnostics(sum)[0]).toMatch(/aggs\.0\.col: missing required field/);
    const cross = base();
    cross.objects.push({ id: 'x', type: 'table', title: 'x', derive: { op: 'cross', left: 'a', right: 'b', on: ['id', 'id'] } });
    expect(diagnostics(cross)[0]).toMatch(/derive\.on: unknown field/);
  });

  it('cells that don\'t match their column type, and lone surrogates', () => {
    const wrong = base();
    (wrong.objects[0] as { rows: unknown[] }).rows = [[1.5, 'x']];
    expect(diagnostics(wrong)[0]).toMatch(/expected a int or null/);
    const surrogate = base();
    (surrogate.objects[0] as { rows: unknown[] }).rows = [[1, '\ud800']];
    expect(diagnostics(surrogate)[0]).toMatch(/invalid Unicode/);
  });

  it('treats __proto__ as an ordinary column name', () => {
    const script = base();
    (script.objects[0] as { columns: unknown[] }).columns = [{ name: 'id', type: 'int' }, { name: '__proto__', type: 'text' }];
    expect(diagnostics(script)).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects deep or huge JSON before anything recursive touches it', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i++) deep = [deep];
    expect(diagnostics(deep)[0]).toMatch(/nested more than 12/);
    expect(diagnostics(Array.from({ length: 4000 }, () => 0))[0]).toMatch(/more than 3000 JSON values/);
  });

  it('applies the escaped-size rule the stored page uses (13.8 KB that escapes to over 64 KiB)', () => {
    const script = base();
    const text = '<'.repeat(40);
    const columns = Array.from({ length: 6 }, (_, i) => ({ name: `c${i}`, type: 'text' }));
    script.objects = ['a', 'b', 'c', 'd'].map((id) => ({ id, type: 'table', title: id, alias: id, columns, rows: Array.from({ length: 12 }, () => Array(6).fill(text)) }));
    script.scenes = [{ caption: 'x', show: ['a', 'b'], actions: [] }, { caption: 'y', show: ['c', 'd'], actions: [] }];
    expect(utf8Length(JSON.stringify(script))).toBeLessThan(LIMITS.scriptBytes);
    expect(utf8Length(escapedJson(script))).toBeGreaterThan(LIMITS.escapedBytes);
    expect(diagnostics(script)[0]).toMatch(/escaped scene script exceeds 64 KiB/);
  });

  it('caps the whole timeline and sampling work', () => {
    const long = base();
    long.scenes = Array.from({ length: 14 }, (_, i) => ({ caption: `Scene ${i}`, show: ['a'], actions: [], hold: 12_000 }));
    expect(diagnostics(long)[0]).toMatch(/runs 168 s; at most 150 s/);
    const draws = base();
    draws.objects.push({ id: 'p', type: 'dist', title: 'p', population: { kind: 'normal', mean: 0, sd: 1 } });
    draws.scenes[0] = { caption: 'x', show: ['p'], actions: [{ do: 'sample', target: 'p', n: 1000, repeats: 201 }] };
    expect(diagnostics(draws)[0]).toMatch(/exceeds 200000 draws/);
  });
});

describe('compileStoredScript', () => {
  it('refuses invalid JSON and oversized stored text', () => {
    expect(compileStoredScript('{')).toEqual({ ok: false, diagnostics: ['the scene script is not valid JSON'] });
    expect(compileStoredScript(' '.repeat(LIMITS.escapedBytes + 1))).toMatchObject({ ok: false });
  });
});

describe('defaultHold', () => {
  it('stays inside its own range', () => {
    expect(defaultHold('')).toBe(LIMITS.hold.min);
    expect(defaultHold('x'.repeat(220))).toBe(10_600);
    expect(defaultHold('x'.repeat(1000))).toBe(LIMITS.hold.max);
  });
});

describe('step titles', () => {
  it('compiles a title per scene and falls back to "Step n"', () => {
    const script = base();
    script.scenes[0].title = 'Two tables';
    const result = compileScript(script);
    if (!('compiled' in result)) throw new Error('did not compile');
    expect(result.compiled.scenes.map((scene) => scene.title)).toEqual(['Two tables', 'Step 2']);
  });

  it('bounds the title length', () => {
    const script = base();
    script.scenes[0].title = 'x'.repeat(61);
    expect(diagnostics(script)[0]).toMatch(/scenes\.0\.title: longer than 60 characters/);
  });
});

describe('build budget', () => {
  // A filter and a group: built in one frame, or each in its own visible card,
  // where the player plays the input arriving into both frames.
  const chain = (showSteps: boolean) => {
    const script = base();
    script.objects = [
      { id: 'a', type: 'table', title: 'a', alias: 'a', columns: [{ name: 'k', type: 'text' }, { name: 'v', type: 'int' }], rows: [['x', 1], ['y', 2], ['x', 3]] },
      { id: 'f', type: 'table', title: 'f', derive: { op: 'filter', source: 'a', where: { col: 'v', op: '>', value: 1 } } },
      { id: 'g', type: 'table', title: 'g', derive: { op: 'group', source: 'f', by: ['k'], aggs: [{ fn: 'count', as: 'n' }] } },
    ];
    script.scenes = [
      { caption: 'Start', show: ['a'], actions: [] },
      { caption: 'Build', show: showSteps ? ['a', 'f', 'g'] : ['a', 'g'], actions: [{ do: 'build', target: 'g' }] },
    ];
    const result = compileScript(script);
    if (!('compiled' in result)) throw new Error(result.diagnostics.join('; '));
    return result.compiled.scenes[1].actions[0].ms;
  };

  it('counts an input arrival for every frame that is not already showing the input', () => {
    expect(chain(true) - chain(false)).toBe(morphMs() + MOTION.inputPause);
  });

  it('budgets custom functions at their enforced maximum', () => {
    const script = base();
    script.objects = [{ id: 'c', type: 'custom', title: 'c' }];
    script.scenes = Array.from({ length: 14 }, (_, i) => ({
      caption: `Scene ${i}`,
      show: ['c'],
      hold: 3_000,
      actions: Array.from({ length: 3 }, () => ({ do: 'call', target: 'c', fn: 'draw' })),
    }));
    expect(diagnostics(script)[0]).toMatch(/every call at its 5 s maximum the presentation could run 252 s/);
  });
});

// The narrated generation run (8-narrated): text a learner saw with raw
// placeholders, and scripts rejected for something SQL allows.
describe('narrated run findings', () => {
  const sales = () => ({
    id: 's', type: 'table', alias: 's',
    columns: [{ name: 'month', type: 'text' }, { name: 'region', type: 'text' }, { name: 'revenue', type: 'int' }],
    rows: [['2024-01', 'East', 10], ['2024-01', 'West', 20], ['2024-02', 'East', 40], ['2024-02', 'West', 15]],
  });
  const script = (objects: unknown[], scenes: unknown[], extra: Record<string, unknown> = {}) => ({ version: 1, title: 'Sales', takeaway: 'Takeaway', objects: [sales(), ...objects], scenes, ...extra });
  const compiled = (value: unknown) => {
    const result = compileScript(value);
    if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
    return result.compiled;
  };

  it('N3: names a pivot column by the header the learner sees', () => {
    const matrix = { id: 'm', type: 'table', derive: { op: 'pivot', source: 's', rows: 'region', columns: 'month', value: 'revenue', fn: 'sum' } };
    const at = (caption: string, actions: unknown[] = []) => script([matrix], [
      { caption: 'Sales', show: ['s'], actions: [] },
      { caption, show: ['m'], actions: [{ do: 'build', target: 'm' }, ...actions] },
    ]);
    const out = compiled(at('Built', [{ do: 'highlight', target: 'm', columns: ['2024-02'], tone: 'accent' }]));
    expect(out.scenes[1].actions[1]).toMatchObject({ columns: ['v2024_02'] });
    // The safe name still works, and an unknown column lists each pivot column with its header.
    expect(compiled(at('{value:m:v2024_02:West}')).scenes[1].caption).toBe('15');
    expect(diagnostics(at('Built', [{ do: 'highlight', target: 'm', columns: ['2024-03'], tone: 'accent' }]))[0]).toMatch(/unknown column "2024-03"; columns are s\.region, v2024_01 \(2024-01\), v2024_02 \(2024-02\)/);
  });

  it('N1: fills in the placeholders of a compare side\'s why, which a learner saw raw', () => {
    const script = sceneScript('compare-joins.html');
    script.compare.sides[0].why = 'Only matched rows survive: {rows:inner} rows.';
    const out = compiled(script);
    expect(out.compare!.sides[0].why).toBe(`Only matched rows survive: ${(out.objects.get('inner') as { data: { rows: unknown[] } }).data.rows.length} rows.`);
    script.compare.sides[0].why = 'Keeps {rows:nope} rows';
    expect(diagnostics(script)[0]).toMatch(/^compare\.sides\.0\.why: \{rows:nope\} needs a computed table/);
  });

  it('N2: fills in the placeholders of a note, which a learner saw raw', () => {
    const totals = { id: 't', type: 'table', derive: { op: 'group', source: 's', by: ['month'], aggs: [{ fn: 'sum', col: 'revenue', as: 'total' }] } };
    const out = compiled(script([totals], [
      { caption: 'Sales', show: ['s'], actions: [] },
      { caption: 'Totals', show: ['t'], actions: [{ do: 'build', target: 't' }, { do: 'note', target: 't', max: 'total', text: 'Highest month: {max:t:month:total}, of {rows:t}' }] },
    ]));
    expect((out.scenes[1].actions[1] as { text: string }).text).toBe('Highest month: 2024-02, of 2');
    // Before its table is built, a note's placeholder is an error, as in a caption.
    expect(diagnostics(script([totals], [
      { caption: 'Sales', show: ['s', 't'], actions: [{ do: 'note', target: 's', text: '{rows:t} months' }, { do: 'build', target: 't' }] },
      { caption: 'Totals', show: ['t'], actions: [] },
    ]))[0]).toMatch(/scenes\.0\.actions\.0\.text: \{rows:t\} is used before "t" is built/);
  });

  it('N3: a placeholder names a pivot column by its header, in a caption and a snapshot fact', () => {
    const matrix = { id: 'm', type: 'table', derive: { op: 'pivot', source: 's', rows: 'region', columns: 'month', value: 'revenue', fn: 'sum' } };
    const out = compiled(script([matrix], [
      { caption: 'Sales', show: ['s'], actions: [] },
      { caption: 'East in Feb: {value:m:2024-02:East}; best in Feb: {max:m:region:2024-02}', show: ['m'], actions: [{ do: 'build', target: 'm' }] },
    ]));
    expect(out.scenes[1].caption).toBe('East in Feb: 40; best in Feb: East');
    const snapshot = compiled(script([matrix], [{ caption: 'Revenue by region and month', show: ['m'], actions: [] }], { format: 'snapshot', facts: [{ label: 'Best in Feb', text: '{max:m:region:2024-02}' }] }));
    expect(snapshot.facts).toEqual([{ label: 'Best in Feb', text: 'East' }]);
  });

  // Repairs the run spent on rules the page didn't need.
  it('ignores an answer outside a film instead of sending the page back', () => {
    const totals = { id: 't', type: 'table', derive: { op: 'group', source: 's', by: [], aggs: [{ fn: 'sum', col: 'revenue', as: 'total' }] } };
    const out = compiled(script([totals], [
      { caption: 'Sales', show: ['s'], actions: [] },
      { caption: 'Total', show: ['t'], actions: [{ do: 'build', target: 't' }], answer: { text: '{row:t:total:1}' } },
    ]));
    expect(out.scenes[1]).not.toHaveProperty('answer');
  });

  it('lets a film scene highlight its code, build, and note the result: 4 actions', () => {
    const totals = { id: 't', type: 'table', derive: { op: 'group', source: 's', by: ['month'], aggs: [{ fn: 'sum', col: 'revenue', as: 'total' }] } };
    const sql = { id: 'q', type: 'code', language: 'sql', code: 'SELECT month, SUM(revenue)\nFROM s GROUP BY month' };
    const scene = (actions: unknown[]) => script([totals, sql], [
      { caption: 'Each row is one sale.', show: ['s'], actions: [] },
      { caption: 'One row per month.', show: ['t', 'q'], actions },
      { caption: 'Two months.', show: ['t'], actions: [] },
    ], { format: 'film' });
    const four = [{ do: 'lines', target: 'q', lines: [1] }, { do: 'lines', target: 'q', lines: [2] }, { do: 'build', target: 't', say: '{rows:t} months.' }, { do: 'note', target: 't', row: 0, text: 'First month' }];
    expect(diagnostics(scene(four))).toEqual([]);
    expect(diagnostics(scene([...four, { do: 'highlight', target: 't', rows: [0], tone: 'accent' }]))[0]).toMatch(/5 actions; a film scene has at most 4/);
  });

  // Codex round 14: a NULL key and the text "(blank)" share a header, so the header alone picked
  // whichever came first in the input.
  it('N3: rejects a pivot header two columns share, in either input order, naming both ids', () => {
    for (const rows of [[['all', null, 10], ['all', '(blank)', 90]], [['all', '(blank)', 90], ['all', null, 10]]]) {
      const cats = { id: 'c', type: 'table', alias: 'c', columns: [{ name: 'grp', type: 'text' }, { name: 'cat', type: 'text' }, { name: 'amount', type: 'int' }], rows };
      const matrix = { id: 'm', type: 'table', derive: { op: 'pivot', source: 'c', rows: 'grp', columns: 'cat', value: 'amount', fn: 'sum' } };
      const at = (column: string) => ({ version: 1, title: 'Blanks', takeaway: 'Takeaway', objects: [cats, matrix], scenes: [
        { caption: 'Input', show: ['c'], actions: [] },
        { caption: 'Pivot', show: ['m'], actions: [{ do: 'build', target: 'm' }, { do: 'highlight', target: 'm', columns: [column], tone: 'accent' }] },
      ] });
      expect(diagnostics(at('(blank)'))[0]).toMatch(/"\(blank\)" is ambiguous; use one of (null, blank|blank, null)/);
      expect(compiled(at('null')).scenes[1].actions[1]).toMatchObject({ columns: ['null'] });
      expect(compiled(at('blank')).scenes[1].actions[1]).toMatchObject({ columns: ['blank'] });
    }
  });

  it('N4: ranks the whole table when partitionBy is left out, like SQL', () => {
    const ranked = (derive: Record<string, unknown>) => compiled(script([{ id: 'r', type: 'table', derive: { op: 'rank', source: 's', fn: 'dense_rank', orderBy: [{ col: 'revenue', dir: 'desc' }], as: 'rnk', ...derive } }], [
      { caption: 'Sales', show: ['s'], actions: [] },
      { caption: 'Ranked', show: ['r'], actions: [{ do: 'build', target: 'r' }] },
    ])).objects.get('r');
    expect(ranked({})).toEqual(ranked({ partitionBy: [] }));
  });
});
