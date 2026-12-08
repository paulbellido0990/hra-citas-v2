import { availableParallelism } from 'node:os';
import { configDefaults, defineConfig } from 'vitest/config';

// F-006: finite-resource/fault campaigns run after compatible regression files,
// one at a time. Every test remains included; no acceptance threshold changes.
const isolated = [
  'tests/integration/cache-booking-integrity.test.ts',
  'tests/integration/cache-client-deadline.test.ts',
  'tests/integration/cache-pipeline-bounds.test.ts',
  'tests/integration/cache-resilience.test.ts',
  'tests/integration/cache-overload.test.ts',
  'tests/integration/resource-admission.test.ts',
  'tests/integration/report-admission-guard-lifecycle.test.ts',
  'tests/integration/report-global-admission.test.ts',
  'tests/integration/cache-two-api-workers.test.ts',
  'tests/integration/notification-contention.test.ts',
  'tests/integration/cache-sql-accounting.test.ts',
  'tests/integration/cache-pagination-scale.test.ts',
  'tests/integration/spec009-ledger.test.ts',
  'tests/integration/spec009-load-oracle.test.ts',
  'tests/integration/spec009-i4-closures.test.ts',
  'tests/integration/spec009-fixture-validity.test.ts',
  'tests/integration/spec009-runners-real.test.ts',
];

export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    clearMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          exclude: [...configDefaults.exclude],
          maxWorkers: Math.min(2, availableParallelism()),
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'api',
          include: ['tests/contract/**/*.test.ts', 'tests/integration/**/*.test.ts'],
          exclude: [...configDefaults.exclude, ...isolated],
          maxWorkers: Math.min(2, availableParallelism()),
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: 'spec009-isolated',
          include: isolated,
          fileParallelism: false,
          maxWorkers: 1,
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
