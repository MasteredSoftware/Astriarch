import { defineConfig } from 'vitest/config';

// Balance reports (src/**/*.report.ts): they print tables and assert nothing, so `pnpm test` skips them.
export default defineConfig({
  test: {
    include: ['src/**/*.report.ts'],
    environment: 'node',
    testTimeout: 10 * 60 * 1000,
    disableConsoleIntercept: true,
  },
});
