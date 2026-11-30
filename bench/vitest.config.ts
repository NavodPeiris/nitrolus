import { defineConfig } from 'vitest/config';

// The speed checks run alone, one file, no other tests in parallel.
export default defineConfig({
  test: {
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    include: ['bench/**/*.bench-test.ts'],
    fileParallelism: false,
    testTimeout: 600_000,
  },
});
