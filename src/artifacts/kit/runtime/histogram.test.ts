import { describe, expect, it } from 'vitest';
import { histogramEdges } from './views.js';

const binomial = { kind: 'binomial' as const, n: 10, p: 0.5 };

// Greshan's review: a fractional binomial domain (narrowed for sample means) built a fractional
// number of bins, and Array() threw, so the page crashed.
describe('histogram bins', () => {
  it('gives binomial counts one bin per whole number, centred on it', () => {
    expect(histogramEdges({ population: binomial, domain: [0, 10] })).toEqual(Array.from({ length: 12 }, (_, i) => i - 0.5));
    expect(histogramEdges({ population: binomial, domain: [-2, -1] })).toEqual([-2.5, -1.5, -0.5]);
  });

  it('caps a wide whole-number domain at 60 bins', () => {
    const edges = histogramEdges({ population: { ...binomial, n: 200 }, domain: [0, 199] });
    expect(edges).toHaveLength(61);
    expect(edges[0]).toBe(-0.5);
    expect(edges[60]).toBeCloseTo(199.5);
  });

  it('bins a fractional domain continuously, binomial or not, without throwing', () => {
    for (const domain of [[4.5, 5.2], [4, 5.5], [0.25, 0.75]] as [number, number][]) {
      const edges = histogramEdges({ population: binomial, domain });
      expect(edges).toHaveLength(41);
      expect(edges[0]).toBe(domain[0]);
      expect(edges[40]).toBeCloseTo(domain[1]);
    }
    expect(histogramEdges({ population: { kind: 'normal', mean: 0, sd: 1 }, domain: [-3, 3] })).toHaveLength(41);
  });
});
