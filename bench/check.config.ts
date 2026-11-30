import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

// `pnpm bench:check`: fail when a metric is more than 5% slower than
// bench/baseline.json. Set NITROLUS_BENCH_MAX_REGRESSION to change it.
export default mergeConfig(
  base,
  defineConfig({
    test: { env: { NITROLUS_BENCH_MAX_REGRESSION: process.env.NITROLUS_BENCH_MAX_REGRESSION ?? '0.05' } },
  }),
);
