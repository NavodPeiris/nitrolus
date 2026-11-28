import { describe, expect, it } from 'vitest';
import { compileScript as compileScriptWith } from './scene.js';
import { ALL_PACKS } from './packs.js';
import { joinBeatMs, morphMs, MOTION, verdictMs, verdictPace } from './timing.js';
/** Every pack on: these tests cover the whole compiler. */
const compileScript = (input: unknown) => compileScriptWith(input, ALL_PACKS);

const rows = (n: number) => Array.from({ length: n }, (_, i) => [i + 1, i % 3 === 0 ? 'refunded' : 'paid', (i * 37) % 500]);
const script = (n: number) => ({
  version: 1,
  title: 'Filters',
  takeaway: 'WHERE then HAVING',
  objects: [
    { id: 'orders', type: 'table', title: 'orders', alias: 'o', columns: [{ name: 'id', type: 'int' }, { name: 'status', type: 'text' }, { name: 'amount', type: 'int' }], rows: rows(n) },
    { id: 'paid', type: 'table', title: 'paid', derive: { op: 'filter', source: 'orders', where: { col: 'status', op: '=', value: 'paid' } } },
    { id: 'big', type: 'table', title: 'big', derive: { op: 'filter', source: 'paid', where: { col: 'amount', op: '>', value: 100 } } },
  ],
  scenes: [
    { caption: 'Orders', show: ['orders'], actions: [] },
    { caption: 'Two filters', show: ['orders', 'big'], actions: [{ do: 'build', target: 'big' }] },
  ],
});

describe('motion budget', () => {
  it('bounds the verdict sweep however long the table is', () => {
    expect(verdictPace(5)).toBe(MOTION.verdictRow);
    expect(verdictPace(40) * 40).toBeLessThanOrEqual(MOTION.verdictSweep);
    expect(verdictMs(40)).toBeLessThanOrEqual(MOTION.verdictSweep + MOTION.verdictChip + MOTION.verdictTail);
  });

  it('budgets a chained filter for its input arrival, both verdict sweeps and both transformations', () => {
    const result = compileScript(script(12));
    if (!('compiled' in result)) throw new Error(result.diagnostics.join('\n'));
    const build = result.compiled.scenes[1].actions[0];
    const paid = 12 - Math.ceil(12 / 3);
    expect(build.ms).toBe(morphMs() + MOTION.inputPause + verdictMs(12) + morphMs() + verdictMs(paid) + morphMs());
  });

  it('budgets each stepwise join beat for its curves and its result rows', () => {
    expect(joinBeatMs(3) - joinBeatMs(1)).toBe(2 * MOTION.joinStagger);
    expect(joinBeatMs(0)).toBeGreaterThanOrEqual(MOTION.curve + MOTION.arrive);
  });
});
