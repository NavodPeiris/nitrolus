/** Seeded draws from the supported populations. The work is bounded by the compiler's draw budgets. */
import type { Population } from '../core/scene.js';
import { binomialPmf } from '../core/dist.js';

function drawer(p: Population, random: () => number): () => number {
  switch (p.kind) {
    case 'uniform':
      return () => p.min + (p.max - p.min) * random();
    case 'exponential':
      return () => -Math.log(1 - random()) / p.rate;
    case 'binomial': {
      if (p.p === 0) return () => 0;
      if (p.p === 1) return () => p.n;
      // Inversion against the cumulative PMF (shared with the expected
      // counts): log(n) per draw however large n is.
      const cdf: number[] = [];
      let total = 0;
      for (const probability of binomialPmf(p.n, p.p)) {
        total += probability;
        cdf.push(total);
      }
      return () => {
        const u = random() * total;
        let lo = 0;
        let hi = cdf.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (cdf[mid] < u) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
    }
    case 'normal': {
      let spare: number | undefined;
      return () => {
        if (spare !== undefined) {
          const value = spare;
          spare = undefined;
          return p.mean + p.sd * value;
        }
        // Box–Muller; 1 - random() avoids log(0).
        const r = Math.sqrt(-2 * Math.log(1 - random()));
        const theta = 2 * Math.PI * random();
        spare = r * Math.sin(theta);
        return p.mean + p.sd * r * Math.cos(theta);
      };
    }
  }
}

/** `repeats` values: single draws, or means of `n` draws each. */
export function sampleValues(p: Population, n: number, repeats: number, stat: 'mean' | 'value', random: () => number) {
  const draw = drawer(p, random);
  const values = Array.from<number>({ length: repeats });
  for (let i = 0; i < repeats; i++) {
    if (stat === 'value') {
      values[i] = draw();
      continue;
    }
    let total = 0;
    for (let j = 0; j < n; j++) total += draw();
    values[i] = total / n;
  }
  return values;
}
