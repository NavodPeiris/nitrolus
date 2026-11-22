import { defineConfig } from 'vitest/config';

// React tests opt into jsdom with a `@vitest-environment jsdom` comment.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // PGlite (in-process Postgres) is slow to start when many files run at once.
    testTimeout: 30_000,
  },
});
