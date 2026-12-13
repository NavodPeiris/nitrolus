import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { artifactRuntime, prepareArtifact } from '../runtime.js';
import { DATASETS } from './core/datasets.js';
import { DEFAULT_KIT_NAMES, type KitNames } from './core/names.js';
import { activeKit, ALL_PACKS, dataPack } from './core/packs.js';
import { compileScript as compileScriptWith, type TableObject } from './core/scene.js';
import { drawsCustom, isExplainer, kitDesignSkill, kitDrawingInstructions, kitExplorerInstructions, kitInstructions, needsDrawing, needsExplorer } from './prompt.js';

const compileScript = (input: unknown) => compileScriptWith(input, ALL_PACKS);
/** The names the text is written with (the defaults), so these tests read it as written. */
const NAMES: KitNames = DEFAULT_KIT_NAMES;
/** An app with its own names, to check the renaming. */
const APP: KitNames = { global: 'App', prefix: 'app', namespace: 'app-artifact', themeGlobal: 'AppTheme' };
const CORE = kitInstructions(NAMES);
const DATA = kitInstructions(NAMES, { packs: [dataPack()] });
const DRAWING = kitDrawingInstructions(NAMES);

const scene = readFileSync(new URL('./core/scene.ts', import.meta.url), 'utf8');
/** The string literals of one oneOf(...) list in the compiler, by a value it contains. */
const vocabulary = (member: string) => {
  const list = new RegExp(`\\[([^\\]]*'${member}'[^\\]]*)\\] as const`).exec(scene)?.[1];
  if (!list) throw new Error(`No list containing ${member}`);
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
};
const exampleOf = (text: string) => text.slice(text.indexOf('<!DOCTYPE html>'));
const prepareWith = (html: string, packs: ReturnType<typeof dataPack>[]) =>
  prepareArtifact(html, artifactRuntime({ kit: { packs } }));

describe('core instructions', () => {
  const core = activeKit({});
  it('document every object type, action, format, tone and code language the core compiles', () => {
    for (const type of core.objectTypes) expect(CORE + DRAWING).toContain(`"${type}"`);
    for (const action of core.actions) expect(CORE + DRAWING).toContain(`"${action}"`);
    for (const format of core.formats) expect(CORE).toContain(`"${format}"`);
    for (const tone of vocabulary('both')) expect(CORE).toContain(`"${tone}"`);
    for (const language of Object.keys(core.languages)) expect(CORE).toContain(`"${language}"`);
  });

  it('leave out what needs the data pack', () => {
    expect(CORE).not.toMatch(/"derive"|"dataset"|"compare"|"vary"|\{rows:|"sample"|"build"/);
    for (const name of Object.keys(DATASETS)) expect(CORE).not.toContain(`${name}(`);
  });

  it('carry a worked example on a topic without data tables that the real validator accepts with the core alone', () => {
    const prepared = prepareWith(exampleOf(CORE), []);
    expect(prepared.runtimeVersion).toMatch(/kit@1/);
    expect(exampleOf(CORE)).toContain('"type":"chart"');
    expect(exampleOf(CORE)).not.toContain('"type":"table"');
  });

  it('keep the general rules: one idea per scene, a title per step, the code shown, no unrequested quiz', () => {
    expect(CORE).toMatch(/one idea per scene, usually 4 to 8 scenes/);
    expect(CORE).toContain('"title": "a few words naming the step"');
    expect(CORE).toMatch(/include a code object/);
    expect(CORE).toMatch(/Add no quiz or practice question unless the user asked for one/);
    expect(CORE).toContain('Choose the format first, from the whole request (not its keywords)');
    expect(CORE).toContain('prefer the lightest format that answers');
  });

  it('give every scene of the worked example a title', () => {
    const script = JSON.parse(/<script type="application\/json" id="nl-scenes">([\s\S]*?)<\/script>/.exec(exampleOf(CORE))![1]) as { scenes: { title?: string }[] };
    expect(script.scenes.every((s) => typeof s.title === 'string' && s.title.length > 0)).toBe(true);
  });

  it('use the runtime’s names', () => {
    const text = kitInstructions(APP) + kitDrawingInstructions(APP) + kitDesignSkill(APP);
    expect(text).toContain('<script type="application/json" id="app-scenes">');
    expect(text).toContain("App.present(document.getElementById('stage'))");
    expect(text).toContain('--app-chart-1');
    expect(text).not.toMatch(/\bKit\.|nl-scenes|nl-kit|--nl-/);
  });

  it('say when 3D is off', () => {
    expect(kitInstructions(NAMES, { three: false })).toMatch(/3D is not available/);
  });
});

describe('data pack instructions', () => {
  it.each([
    ['object types', 'dist'],
    ['derive ops', 'cross'],
    ['actions', 'highlight'],
    ['join kinds', 'full'],
    ['aggregates', 'avg'],
    ['ranking functions', 'dense_rank'],
    ['tones', 'both'],
    ['populations', 'binomial'],
    ['window functions', 'lag'],
    ['pivot aggregates', 'count_distinct'],
    ['"try it" fields', 'where.value'],
  ])("document every one of the compiler's %s", (_, member) => {
    // Across the base reference and the drawing appendix, which together cover the compiler.
    for (const word of vocabulary(member)) expect(DATA + DRAWING).toContain(`"${word}"`);
  });

  it('document every code language, the data pack’s spreadsheet languages included', () => {
    for (const language of Object.keys(activeKit(ALL_PACKS).languages)) expect(DATA).toContain(`"${language}"`);
    expect(DATA).toContain('"excel"');
    expect(DATA).toContain('"dax"');
  });

  it('name every built-in dataset, with its columns and edge cases', () => {
    for (const [name, dataset] of Object.entries(DATASETS))
      expect(DATA).toContain(`${name}(${dataset.columns.map((c) => c.replace(':', ' ')).join(', ')}): ${dataset.note}`);
  });

  it("list the app's own datasets instead when it passes them", () => {
    const text = kitInstructions(NAMES, { packs: [dataPack({ datasets: { tickets: { columns: ['id:int', 'status:text'], rows: [[1, 'open']], note: 'one open ticket' } } })] });
    expect(text).toContain('tickets(id int, status text): one open ticket');
    expect(text).not.toContain('employees(');
  });

  it('carry a worked example that the real validator accepts', () => {
    expect(prepareWith(exampleOf(DATA), [dataPack()]).runtimeVersion).toMatch(/kit@1/);
  });

  it('use a topic the demo explainers do not cover, so the model learns the format rather than copying a page', () => {
    expect(DATA).not.toMatch(/INNER JOIN|LEFT JOIN|Central Limit|k-means|HAVING SUM/);
  });

  it('ask for step titles with explaining captions, enough scenes and the code', () => {
    expect(DATA).toContain('"title": "a few words naming the step"');
    expect(DATA).toMatch(/usually 4 to 8 scenes/);
    expect(DATA).toMatch(/one chart or one highlighted table can be a whole scene/);
    expect(DATA).toMatch(/include a code object/);
    expect(DATA).toMatch(/Add no quiz or practice\s+question unless the user asked for one/);
  });

  it('make the worked example a film, the default for explainers', () => {
    expect(DATA).toContain('Example film, cut to 3 scenes');
    expect(DATA).toContain('{"version":1,"format":"film"');
  });

  it('offer NOT IN alongside IN, and show a valid id, that a note never takes where, and that a ranking needs no partition', () => {
    expect(DATA).toContain('"op": "in" | "not_in"');
    expect(DATA).toContain('ids like "q_sales2": a lowercase letter, then a-z, 0-9 or _, at most 24');
    expect(DATA).toMatch(/\{ "do": "note"[^}]*\} \(where is highlight-only\)/);
    expect(DATA).toContain('"dense_rank", "partitionBy"?: ["col"]');
  });

  it('say what compute does not model, and ground explainers in sample rows, labelled as a sample', () => {
    expect(DATA).toMatch(/measures depend on filter\s+context, which isn't modelled/);
    expect(DATA).toMatch(/int \/ int truncates \(5 \/ 2 = 2\); use safe_divide when a divisor can be 0/);
    expect(DATA).toMatch(/datasetRows[\s\S]*computed on a sample of it, not the exercise's full answer/);
  });

  it('ask for placeholders for every number the data produces, and compute the highest or lowest row', () => {
    expect(DATA).toContain('{value:table_id:column:row}');
    expect(DATA).toMatch(/Use them for every number the data produces/);
    expect(DATA).toContain('{row:totals:month:2} reads the 2nd row, and {max:totals:month:revenue} /\n{min:totals:month:revenue}');
    expect(DATA).toContain('never write\nwhich row is highest, lowest, best or worst');
    expect(DATA).toContain('never say "every" or "all" rows unless none are dropped');
    expect(DATA).toContain('"max": "revenue" | "min": "revenue" (the highest or lowest row, computed)');
    expect(DATA).toMatch(/Use one when the request names it or gives no rows \(never invent rows then\)/);
  });

  it('offer film, walkthrough, compare and snapshot, chosen from the whole request', () => {
    expect(DATA).toContain('"format"?: "film" | "walkthrough" | "compare" | "snapshot"');
    const choose = DATA.indexOf('Choose the format first, from the whole request (not its keywords)');
    expect(choose).toBeGreaterThan(0);
    expect(choose).toBeLessThan(DATA.indexOf('Scene script (JSON)'));
    expect(DATA).toMatch(/compare: the request sets 2 or 3 approaches against each other \("X vs Y", "the difference between X and Y", "compare"\), joins and\n  window functions included/);
    expect(DATA).toContain('snapshot: the request asks to see data or a result, not how it is computed ("show me monthly sales"');
    expect(DATA).toContain('film (the default for explaining one idea or how something works: "explain aggregations", "how does GROUP BY work")');
    expect(DATA).toContain('walkthrough: the request asks to step through a query, or a step needs tables side by side');
    expect(DATA).toContain('"answer": { "text": "{row:totals:total:1}", "label"?: "in total" }');
    expect(DATA).toContain('prefer the lightest format that answers');
    expect(DATA).not.toMatch(/autoplaying slideshow/);
    expect(DATA).toContain('{diff:a:b}');
  });

  it('tell the model to order time by a date or number, never month names', () => {
    expect(DATA).toMatch(/never month names: text sorts "Feb" before "Jan"/);
    expect(DATA).toMatch(/give the source a month_no column/);
    expect(DATA).toMatch(/A caption that walks through values follows that same order/);
  });

  it('tell the model that pandas groupby drops NaN keys', () => {
    expect(DATA).toMatch(/beside python code it is dropped, as pandas groupby does; "dropna": false keeps it/);
  });

  it('also offer a chart of stated numbers', () => {
    expect(DATA).toMatch(/"columns" and "rows" instead of "source"/);
  });
});

describe('time order (compiled)', () => {
  const sales = [['Jan', 1, 'North', 100], ['Jan', 1, 'South', 80], ['Feb', 2, 'North', 120], ['Feb', 2, 'North', 30], ['Feb', 2, 'South', 90], ['Mar', 3, 'South', 0]];
  const running = (orderBy: string) => {
    const result = compileScript({
      version: 1,
      title: 'Running total',
      takeaway: 'A running total adds each month to the ones before it.',
      objects: [
        { id: 'sales', type: 'table', alias: 's', columns: ['month:text', 'month_no:int', 'region:text', 'sales:int'], rows: sales },
        { id: 'monthly', type: 'table', derive: { op: 'group', source: 'sales', by: ['month_no', 'month'], aggs: [{ fn: 'sum', col: 'sales', as: 'total' }] } },
        { id: 'running', type: 'table', derive: { op: 'window', source: 'monthly', fn: 'sum', col: 'total', orderBy: [{ col: orderBy, dir: 'asc' }], as: 'running' } },
      ],
      scenes: [
        { title: 'Monthly totals', caption: 'Sales summed per month.', show: ['monthly'], actions: [{ do: 'build', target: 'monthly' }] },
        { title: 'Add up', caption: 'Each month adds to the total so far.', show: ['running'], actions: [{ do: 'build', target: 'running' }] },
      ],
    });
    if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
    return (result.compiled.objects.get('running') as TableObject).data.rows.map((r) => [r.cells[1], r.cells[3]]);
  };

  it('a month number gives the calendar running total; month names sort as text', () => {
    expect(running('month_no')).toEqual([['Jan', 180], ['Feb', 420], ['Mar', 420]]);
    // The kit keeps SQL's text order on purpose; the prompt steers away from it.
    expect(running('month')).toEqual([['Feb', 240], ['Jan', 420], ['Mar', 420]]);
  });
});

describe('pandas grouping (compiled)', () => {
  const sample = (filter: boolean, python = false) => {
    const result = compileScript({
      version: 1,
      title: 'pandas groupby',
      takeaway: 'groupby sums revenue per category.',
      objects: [
        { id: 'orders', type: 'table', alias: 'o', columns: ['order_id:int', 'product_id:int', 'qty:int'], rows: [[101, 1, 2], [102, 2, 4], [103, 3, 1], [104, 4, 3], [105, 1, 1], [106, 9, 5]] },
        { id: 'products', type: 'table', alias: 'p', columns: ['product_id:int', 'product_name:text', 'category:text', 'price:int'], rows: [[1, 'Laptop', 'Electronics', 1000], [2, 'Mouse', 'Electronics', 25], [3, 'Desk', 'Furniture', 300], [4, 'Chair', 'Furniture', 150]] },
        { id: 'merged', type: 'table', derive: { op: 'join', left: 'orders', right: 'products', on: ['product_id', 'product_id'], kind: 'left' } },
        { id: 'withrev', type: 'table', derive: { op: 'compute', source: 'merged', as: 'revenue', expr: { fn: '*', args: [{ col: 'qty' }, { col: 'price' }] }, formula: 'pandas' } },
        ...(filter ? [{ id: 'known', type: 'table', derive: { op: 'filter', source: 'withrev', where: { col: 'category', op: 'not_null' } } }] : []),
        { id: 'grouped', type: 'table', derive: { op: 'group', source: filter ? 'known' : 'withrev', by: ['category'], aggs: [{ fn: 'sum', col: 'revenue', as: 'revenue' }] } },
        { id: 'sorted', type: 'table', derive: { op: 'sort', source: 'grouped', by: [{ col: 'revenue', dir: 'desc' }] } },
        ...(python ? [{ id: 'code', type: 'code', language: 'python', code: 'df = orders.merge(products, on="product_id", how="left")\ndf["revenue"] = df["qty"] * df["price"]\ndf.groupby("category")["revenue"].sum()' }] : []),
      ],
      scenes: [
        { title: 'Merge', caption: 'A left merge keeps every order.', show: ['merged'], actions: [{ do: 'build', target: 'merged' }] },
        { title: 'Group', caption: 'Revenue summed per category.', show: ['sorted'], actions: [{ do: 'build', target: 'sorted' }] },
      ],
    });
    if ('diagnostics' in result) throw new Error(result.diagnostics.join('\n'));
    return (result.compiled.objects.get('sorted') as TableObject).data.rows.map((r) => r.cells);
  };

  it('without python code the kit keeps SQL grouping; a not_null filter gives what pandas gives', () => {
    expect(sample(true)).toEqual([['Electronics', 3100], ['Furniture', 750]]);
    expect(sample(false)).toEqual([[null, null], ['Electronics', 3100], ['Furniture', 750]]);
  });

  it('the live sample, with its pandas code, shows only the groups pandas produces', () => {
    expect(sample(false, true)).toEqual([['Electronics', 3100], ['Furniture', 750]]);
  });
});

describe('explorer rules', () => {
  it.each([
    ['What if the commission threshold were higher?', true],
    ['Let me adjust the LIMIT and see the rows', true],
    ['Explore how the cut-off changes who qualifies', true],
    ['Build an Explorer for two join types.', true],
    ['Explain INNER JOIN vs LEFT JOIN', false],
    ['Show me monthly sales', false],
    ['How does GROUP BY work?', false],
  ])('"%s" → %s', (request, expected) => {
    expect(needsExplorer(request)).toBe(expected);
    expect(needsExplorer(request, undefined, { packs: [dataPack()] })).toBe(expected);
  });

  it('are sent for a revision of an explorer, and never without the data pack', () => {
    expect(needsExplorer('make it blue', '<script type="application/json" id="nl-scenes">{"format": "explorer"}</script>')).toBe(true);
    expect(needsExplorer('What if the threshold were higher?', undefined, { packs: [] })).toBe(false);
  });

  it('carry a demo explorer the compiler accepts', () => {
    expect(kitExplorerInstructions(NAMES)).toMatch(/"format": "explorer"/);
    const page = readFileSync(new URL('./fixtures/explorer-commission.html', import.meta.url), 'utf8');
    const result = compileScript(JSON.parse(/id="nl-scenes">([\s\S]*?)<\/script>/.exec(page)![1]));
    expect('compiled' in result && result.compiled.format).toBe('explorer');
  });
});

describe('drawing rules', () => {
  it.each([
    ['Show k-means clustering in 3D', true],
    ['Draw a diagram of a B-tree index', true],
    ['Explain recursion', true],
    ['Explain INNER JOIN vs LEFT JOIN', false],
    ['Visualize sales by month as a chart', false],
    ['How does an Excel IF formula work?', false],
    ['Explain the central limit theorem', false],
  ])('"%s" → %s (with the data pack)', (request, expected) => {
    expect(needsDrawing(request, undefined, NAMES, { packs: [dataPack()] })).toBe(expected);
    // Without a packs option, the routing is the data pack's.
    expect(needsDrawing(request)).toBe(expected);
  });

  it.each([
    ['Explain how a hash map works', true],
    ['Explain recursion', true],
    ['Show how 1000 grows at 5% a year as a chart', false],
    ['Walk through this JavaScript loop', false],
  ])('"%s" → %s (core only)', (request, expected) => {
    expect(needsDrawing(request, undefined, NAMES, { packs: [] })).toBe(expected);
  });

  it('are sent for a revision of a page that already draws, under any name', () => {
    expect(needsDrawing('make it slower', '<script>Kit.register("x", async function (ctx) {});</script>', NAMES)).toBe(true);
    expect(needsDrawing('make it slower', '<script type="application/json" id="nl-scenes">{"objects":[{"type":"three"}]}</script>', NAMES)).toBe(true);
    expect(drawsCustom('<script>Kit.register("x", f)</script>')).toBe(true);
    expect(drawsCustom('<script>MyKit.register("x", f)</script>')).toBe(false);
    expect(drawsCustom('<script>$k.register("x", f)</script>', { ...NAMES, global: '$k' })).toBe(true);
  });

  it('keep 3D for requests that need it and state the limits the validator and player enforce', () => {
    expect(DRAWING).toMatch(/"three" object only when the learner asks for 3D/);
    expect(DRAWING).toContain('A "three" object is drawn only with ctx.three');
    expect(DRAWING).toMatch(/finishes its motion within 4 s/);
    expect(DRAWING).toMatch(/Never use setTimeout, setInterval, requestAnimationFrame or element\.animate/);
  });
});

describe('design skill and page checks', () => {
  it('mention built-in datasets only with the data pack, and carry the theme rule', () => {
    expect(kitDesignSkill(NAMES, { packs: [dataPack()] })).toContain('(or a built-in dataset)');
    expect(kitDesignSkill(NAMES)).not.toContain('built-in dataset');
    expect(kitDesignSkill(NAMES)).toContain('never hard-code colors, define --nl-* variables');
  });

  it('tell an explainer by its scene script', () => {
    expect(isExplainer('<script type="application/json" id="nl-scenes">{}</script>')).toBe(true);
    expect(isExplainer('<script type="application/json" id="nl-scenes">{}</script>', APP)).toBe(false);
  });
});
