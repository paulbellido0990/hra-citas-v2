import { defineConfig } from 'vitest/config';

export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    include: ['tests/topology/**/*.test.ts'],
    fileParallelism: false,
    maxWorkers: 1,
  },
});
