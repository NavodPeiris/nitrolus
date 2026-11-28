import { describe, expect, it } from 'vitest';
import { binomialPmf, expectedCounts } from './dist.js';

describe('expectedCounts', () => {
  it('uses the exact binomial PMF for single draws, not a normal approximation', () => {
    // Binomial(2, 0.1): P(0) = 0.81, P(1) = 0.18, P(2) = 0.01. Bins centred on 0, 1, 2.
    const counts = expectedCounts({ kind: 'binomial', n: 2, p: 0.1 }, 'value', 1, 100, [-0.5, 0.5, 1.5, 2.5]);
    expect(counts.map((c) => Number(c.toFixed(6)))).toEqual([81, 18, 1]);
  });

  it('sums every integer inside a wider bin', () => {
    const counts = expectedCounts({ kind: 'binomial', n: 4, p: 0.5 }, 'value', 1, 16, [-0.5, 1.5, 4.5]);
    expect(counts.map((c) => Number(c.toFixed(6)))).toEqual([5, 11]);
  });

  it('uses the CLT normal for means, centred on the mean with spread σ/√n', () => {
    const counts = expectedCounts({ kind: 'exponential', rate: 0.25 }, 'mean', 30, 1000, [-100, 4, 100]);
    expect(counts[0]).toBeCloseTo(500, 3);
  });

  it('keeps large binomials finite (no underflow)', () => {
    const pmf = binomialPmf(1000, 0.9);
    expect(pmf.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(pmf.every(Number.isFinite)).toBe(true);
  });
});
