import { describe, expect, it } from 'vitest';
import { compileScript } from './scene.js';
import { dataPack, packConfig } from './packs.js';
import { tokenize } from '../runtime/tokens.js';

const chart = {
  id: 'growth',
  type: 'chart',
  kind: 'line',
  x: 'year',
  y: 'balance',
  columns: ['year:int', 'balance:number'],
  rows: [[0, 1000], [1, 1100], [2, 1210]],
};
const script = (objects: unknown[], scenes: unknown[], extra: Record<string, unknown> = {}) => ({ version: 1, title: 'T', takeaway: 'K', objects, scenes, ...extra });
const two = (scene: Record<string, unknown>) => [scene, { caption: 'End', show: [(scene.show as string[])[0]], actions: [] }];
const errors = (result: ReturnType<typeof compileScript>) => ('diagnostics' in result ? result.diagnostics : []);

describe('the core alone', () => {
  it('plays a chart of declared numbers with code, highlights and notes computed from its rows', () => {
    const result = compileScript(
      script(
        [chart, { id: 'loop', type: 'code', language: 'javascript', code: 'balance = balance * 1.1;' }],
        two({
          caption: 'Growth',
          show: ['growth', 'loop'],
          actions: [
            { do: 'lines', target: 'loop', lines: [1] },
            { do: 'highlight', target: 'growth', max: 'balance', tone: 'accent' },
            { do: 'note', target: 'growth', row: 1, text: 'Interest on interest' },
          ],
        }),
      ),
    );
    expect(errors(result)).toEqual([]);
    if (!('compiled' in result)) return;
    expect(result.compiled.scenes[0].actions[1]).toMatchObject({ do: 'highlight', target: 'growth', keys: ['growth.data:2'] });
    // The chart's own rows are an internal table no script can name.
    expect([...result.compiled.objects.keys()]).toEqual(['growth.data', 'growth', 'loop']);
  });

  it('checks a declared chart like any other: numeric y, unique x', () => {
    expect(errors(compileScript(script([{ ...chart, rows: [[0, 1], [0, 2]] }], two({ caption: 'x', show: ['growth'], actions: [] }))))[0]).toMatch(/x has the value 0 twice/);
    expect(errors(compileScript(script([{ ...chart, y: 'label', columns: ['year:int', 'label:text'], rows: [[0, 'a']] }], two({ caption: 'x', show: ['growth'], actions: [] }))))[0]).toMatch(/is text; a chart plots numbers/);
  });

  it.each([
    ['a table', script([{ id: 't', type: 'table', columns: ['a:int'], rows: [[1]] }], two({ caption: 'x', show: ['t'], actions: [] })), /objects\.0\.type: a "table" object needs the data pack \(tables, SQL and statistics\)/],
    ['a distribution', script([{ id: 'd', type: 'dist', title: 'D', population: { kind: 'normal', mean: 0, sd: 1 } }], two({ caption: 'x', show: ['d'], actions: [] })), /a "dist" object needs the data pack/],
    ['a computed placeholder', script([chart], two({ caption: 'Rows: {rows:growth}', show: ['growth'], actions: [] })), /\{rows:growth\} needs the data pack/],
    ['the compare format', { ...script([chart], []), format: 'compare', compare: { inputs: [], sides: [] } }, /the compare format needs the data pack/],
    ['the explorer format', { ...script([chart], two({ caption: 'x', show: ['growth'], actions: [] })), format: 'explorer' }, /the explorer format needs the data pack/],
    ['a build', script([chart], two({ caption: 'x', show: ['growth'], actions: [{ do: 'build', target: 'growth' }] })), /"build" needs the data pack/],
    ['a chart of a table', script([{ id: 'c', type: 'chart', source: 't', x: 'a', y: 'b' }], two({ caption: 'x', show: ['c'], actions: [] })), /a chart of a table needs the data pack/],
    ['a spreadsheet language', script([{ id: 'f', type: 'code', language: 'excel', code: '=A1' }], two({ caption: 'x', show: ['f'], actions: [] })), /language/],
  ])('names the data pack for %s', (_, input, message) => {
    expect(errors(compileScript(input))[0]).toMatch(message);
  });
});

describe('the data pack', () => {
  it('takes the app’s own datasets in place of the built-in ones', () => {
    const datasets = { tickets: { columns: ['id:int', 'status:text'], rows: [[1, 'open'], [2, 'closed']], note: 'two tickets' } };
    const input = script([{ id: 't', type: 'table', dataset: 'tickets' }], two({ caption: 'x', show: ['t'], actions: [] }));
    expect(errors(compileScript(input, packConfig([dataPack({ datasets })])))).toEqual([]);
    expect(errors(compileScript({ ...input, objects: [{ id: 't', type: 'table', dataset: 'employees' }] }, packConfig([dataPack({ datasets })])))[0]).toMatch(/dataset/);
    expect(() => dataPack({ datasets: { Bad: { columns: [], rows: [], note: '' } } })).toThrow(/lowercase/);
  });
});

describe('code colouring', () => {
  it('colours the core’s languages, the new ones included', () => {
    expect(tokenize('const x = 1; // one', 'javascript').map((t) => t.kind)).toEqual(['keyword', 'plain', 'number', 'plain', 'comment']);
    expect(tokenize('SELECT name FROM t -- all', 'sql').filter((t) => t.kind !== 'plain').map((t) => t.kind)).toEqual(['keyword', 'keyword', 'comment']);
    expect(tokenize('=SUM(A1:A3)', 'excel').find((t) => t.text === 'SUM')?.kind).toBe('function');
    expect(tokenize('anything', 'unknown')).toEqual([{ text: 'anything', kind: 'plain' }]);
  });
});
