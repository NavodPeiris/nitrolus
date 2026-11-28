/**
 * Exact expected counts for a distribution histogram, shared by the browser
 * view and tests. DOM-free. Single draws use each population's exact
 * distribution (the binomial by its PMF, never a normal approximation);
 * means of n draws use the Central Limit Theorem's normal approximation,
 * which the view labels as such.
 */
import type { Population } from './scene.js';
import { moments } from './scene.js';

/** P(X = k) for k = 0..n, computed in log space so (1 - p)^n can't underflow. */
export function binomialPmf(n: number, p: number): number[] {
  if (p === 0) return Array.from({ length: n + 1 }, (_, k) => (k === 0 ? 1 : 0));
  if (p === 1) return Array.from({ length: n + 1 }, (_, k) => (k === n ? 1 : 0));
  const logFactorial = [0];
  for (let k = 1; k <= n; k++) logFactorial.push(logFactorial[k - 1] + Math.log(k));
  const logs = Array.from(
    { length: n + 1 },
    (_, k) => logFactorial[n] - logFactorial[k] - logFactorial[n - k] + k * Math.log(p) + (n - k) * Math.log(1 - p),
  );
  const top = Math.max(...logs);
  const weights = logs.map((value) => Math.exp(value - top));
  const total = weights.reduce((a, b) => a + b, 0);
  return weights.map((weight) => weight / total);
}

/** Normal CDF via the Abramowitz–Stegun erf approximation (|error| < 1.5e-7). */
export function normalCdf(x: number, mean: number, sd: number) {
  const z = (x - mean) / (sd * Math.SQRT2);
  const t = 1 / (1 + 0.3275911 * Math.abs(z));
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + (z >= 0 ? erf : -erf));
}

/**
 * Expected count per histogram bin (`edges` has one more entry than bins)
 * for `repeats` values: single draws (`value`) or means of `n` draws.
 */
export function expectedCounts(population: Population, stat: 'mean' | 'value', n: number, repeats: number, edges: number[]): number[] {
  const bins = edges.length - 1;
  const { mean, sd } = moments(population);
  if (stat === 'mean') {
    const se = sd / Math.sqrt(n);
    return Array.from({ length: bins }, (_, i) => repeats * (normalCdf(edges[i + 1], mean, se) - normalCdf(edges[i], mean, se)));
  }
  if (population.kind === 'binomial') {
    const pmf = binomialPmf(population.n, population.p);
    return Array.from({ length: bins }, (_, i) => {
      let probability = 0;
      for (let k = Math.max(0, Math.ceil(edges[i])); k < edges[i + 1] && k <= population.n; k++) probability += pmf[k];
      return repeats * probability;
    });
  }
  const cdf =
    population.kind === 'uniform'
      ? (x: number) => Math.min(1, Math.max(0, (x - population.min) / (population.max - population.min)))
      : population.kind === 'exponential'
        ? (x: number) => (x <= 0 ? 0 : 1 - Math.exp(-population.rate * x))
        : (x: number) => normalCdf(x, population.mean, population.sd);
  return Array.from({ length: bins }, (_, i) => repeats * (cdf(edges[i + 1]) - cdf(edges[i])));
}
