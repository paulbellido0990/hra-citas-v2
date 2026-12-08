import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '../../../..');
const apiRoot = resolve(repoRoot, 'apps/api');
const ciPath = resolve(repoRoot, '.github/workflows/ci.yml');
const vitestConfigPath = resolve(apiRoot, 'vitest.config.ts');
const envDeployExamplePath = resolve(repoRoot, 'docker/.env.deploy.example');

const PINNED_REDIS_IMAGE =
  'redis:8.12.0@sha256:56a1737794e36c3ebe8a4544a8ab421af3ab1a6488fb2238aec228c404933fed';

const REQUIRED_ENV_DEPLOY_KEYS = [
  'DEPLOY_PROFILE',
  'NGINX_HTTP_PORT',
  'NGINX_HTTPS_PORT',
  'TLS_CERT_PATH',
  'TLS_KEY_PATH',
  'WEB_BASE_URL',
  'TRUST_PROXY',
  'COOKIE_SECURE',
  'POSTGRES_USER',
  'POSTGRES_PASSWORD',
  'POSTGRES_DB',
  'CSRF_SECRET',
  'MFA_ENCRYPTION_KEY',
  'REPORT_SEAL_KEY',
  'SYNTHETIC_DATA_ONLY',
] as const;

const EXPECTED_ISOLATED_FILES = [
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
] as const;

function collectTestFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTestFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
      results.push(relative(apiRoot, full).replace(/\\/g, '/'));
    }
  }
  return results.sort();
}

describe('T001–T006 SPEC-010 externalized env template, Vitest project split and CI/CD optimization', () => {
  it('defines all canonical EnvironmentConfigProfile keys in docker/.env.deploy.example without real secrets', () => {
    const raw = readFileSync(envDeployExamplePath, 'utf8');
    const keys = new Set(
      raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('#') && line.includes('='))
        .map((line) => line.slice(0, line.indexOf('='))),
    );

    for (const key of REQUIRED_ENV_DEPLOY_KEYS) {
      expect(keys.has(key), `Missing ${key} in docker/.env.deploy.example`).toBe(true);
    }

    expect(raw).toContain('TRUST_PROXY=172.28.10.10');
    expect(raw).toContain('SYNTHETIC_DATA_ONLY=true');
    expect(raw).not.toMatch(/^TRUST_PROXY\s*=\s*true$/m);
    expect(raw).toMatch(/POSTGRES_PASSWORD=replace_with_/);
    expect(raw).toMatch(/CSRF_SECRET=replace_with_/);
    expect(raw).toMatch(/MFA_ENCRYPTION_KEY=replace_with_/);
    expect(raw).toMatch(/REPORT_SEAL_KEY=replace_with_/);
  });

  it('splits apps/api/vitest.config.ts into non-overlapping unit, api, and spec009-isolated projects with exact file identity coverage', () => {
    const config = readFileSync(vitestConfigPath, 'utf8');

    expect(config).toContain("name: 'unit'");
    expect(config).toContain("include: ['tests/unit/**/*.test.ts']");
    expect(config).toContain("name: 'api'");
    expect(config).toContain(
      "include: ['tests/contract/**/*.test.ts', 'tests/integration/**/*.test.ts']",
    );
    expect(config).toContain("name: 'spec009-isolated'");
    expect(config).toContain('fileParallelism: false');
    expect(config).toContain('maxWorkers: 1');

    for (const isolatedFile of EXPECTED_ISOLATED_FILES) {
      expect(config).toContain(`'${isolatedFile}'`);
    }

    // Exact file-identity partition audit across apps/api/tests/**/*.test.ts (excluding tests/topology/**)
    const allFiles = collectTestFiles(resolve(apiRoot, 'tests')).filter(
      (file) => !file.startsWith('tests/topology/'),
    );
    const isolatedSet = new Set<string>(EXPECTED_ISOLATED_FILES);

    const unitFiles = allFiles.filter((file) => file.startsWith('tests/unit/'));
    const apiFiles = allFiles.filter(
      (file) =>
        (file.startsWith('tests/contract/') || file.startsWith('tests/integration/')) &&
        !isolatedSet.has(file),
    );
    const isolatedFiles = allFiles.filter((file) => isolatedSet.has(file));

    expect(isolatedFiles.length).toBe(EXPECTED_ISOLATED_FILES.length);

    // Zero duplicates across projects
    const combined = [...unitFiles, ...apiFiles, ...isolatedFiles];
    const uniqueCombined = new Set(combined);
    expect(uniqueCombined.size).toBe(combined.length);

    // Zero omissions compared to disk inventory
    expect([...uniqueCombined].sort()).toEqual(allFiles);
  });

  it('configures parallel CI/CD jobs, sharding, verified caches, concurrency cancellation, and fail-closed ci-summary without omitting coverage', () => {
    const ci = readFileSync(ciPath, 'utf8');

    // Safe concurrency cancellation: only on pull_request (cumulative diff vs main), never canceling code push runs
    expect(ci).toContain('concurrency:');
    expect(ci).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");

    // fast-checks provides explicit synthetic DATABASE_URL for prisma.config.ts under NODE_ENV=test
    expect(ci).toMatch(/fast-checks:[\s\S]*DATABASE_URL:\s*postgresql:\/\/hra_ci:/);
    // api-regression and spec009-isolated compile apps/api before running dist-dependent suites
    expect(ci).toMatch(/api-regression:[\s\S]*npm run build --workspace apps\/api/);
    expect(ci).toMatch(/spec009-isolated:[\s\S]*npm run build --workspace apps\/api/);

    // Parallel jobs & zero unit test duplication
    expect(ci).toContain('fast-checks:');
    expect(ci).toContain('api-regression:');
    expect(ci).toContain('spec009-isolated:');
    expect(ci).toContain('web-e2e-wcag:');
    expect(ci).toContain('ci-summary:');

    expect(ci).toContain('--project unit');
    expect(ci).toContain('--project api --shard=${{ matrix.shard }}/2');
    expect(ci).toContain('--project spec009-isolated');
    expect(ci).toContain('shard: [1, 2]');

    // Verified caches for k6 (with mandatory sha256sum) and Playwright Chromium
    expect(ci).toContain('actions/cache@v4');
    expect(ci).toContain('5a5ecf23529ccf93135bc7e5b0c1cd5126ecf5f2672e22eed1556a0ab74abb87');
    expect(ci).toContain('sha256sum -c');
    expect(ci).toContain('~/.cache/ms-playwright');

    // Preserved SPEC-009 invariants: pinned Redis digest, migrations, seed idempotency, DA-01, E2E
    expect(ci).toContain(`image: ${PINNED_REDIS_IMAGE}`);
    expect(ci).toContain('npm run db:migrate');
    expect(ci).toContain('npm run db:seed:synthetic');
    expect(ci).toContain('evaluateClockBrackets');
    expect(ci).toContain('npm run test:e2e');

    // Fail-closed ci-summary checking failure/cancelled/unexpected skipped states
    expect(ci).toMatch(/ci-summary:[\s\S]*if:\s*always\(\)/);
    expect(ci).toContain('needs.fast-checks.result');
    expect(ci).toContain('needs.api-regression.result');
    expect(ci).toContain('needs.spec009-isolated.result');
    expect(ci).toContain('needs.web-e2e-wcag.result');
    expect(ci).toContain('needs.docs-checks.result');
  });
});
