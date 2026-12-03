import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const dotenv = vi.hoisted(() => ({ config: vi.fn() }));
vi.mock('dotenv', () => ({ default: dotenv }));
const configuration = await import('../../src/config/env.js');
const dotenvCallsAtImport = dotenv.config.mock.calls.length;
const runId = randomUUID();
const source = {
  NODE_ENV: 'test',
  SPEC009_RUN_ID: runId,
  CACHE_MODE: 'shared',
  CACHE_NAMESPACE: `hra:spec009:${runId}:v1`,
  DATABASE_URL: `postgresql://synthetic:synthetic@127.0.0.1:59431/hra_test_spec009_${runId.replaceAll('-', '')}`,
  REDIS_URL: 'redis://127.0.0.1:59432/0',
  CSRF_SECRET: 's'.repeat(48),
  MFA_ENCRYPTION_KEY: 'a'.repeat(64),
  REPORT_SEAL_KEY: 'b'.repeat(64),
};

describe('SPEC-009 reproducible configuration and budgets (T005/T006)', () => {
  it('never loads personal dotenv in TEST', () => {
    expect(dotenvCallsAtImport).toBe(0);
  });

  it('keeps the exact ratified dependency and independently pinned Compose images', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(pkg.dependencies['@redis/client']).toBe('6.4.0');
    const compose = readFileSync(
      new URL('../../../../docker/docker-compose.spec009-test.yml', import.meta.url),
      'utf8',
    );
    for (const image of ['redis:8.12.0', 'grafana/k6:2.4.0', 'postgres:16-alpine']) {
      expect(compose).toMatch(new RegExp(`${image}@sha256:[a-f0-9]{64}`));
    }
    expect(compose).not.toContain('env_file:');
    expect(compose).not.toContain('hra_citas_v2');
  });

  it('exports strict configuration with the ratified global/pool partition', () => {
    expect(configuration).toHaveProperty('parseSpec009Configuration');
    const value = configuration.parseSpec009Configuration(source, '24.23.0');
    expect(2 * (value.PG_POOL_MAX + value.PG_DEDICATED_MAX) + 4 + 2 + 20).toBe(80);
    expect(17 + 1 + 4 + 1 + 1).toBe(value.PG_POOL_MAX);
    expect(value.REDIS_COMMAND_DEADLINE_MS).toBe(750);
    expect(value.REDIS_REQUEST_BUDGET_MS).toBe(850);
    expect(value.REDIS_PUBLICATION_BUDGET_MS).toBe(1250);
    expect(value.REDIS_REFILL_LOCK_MS).toBe(1500);
    expect(value.REDIS_OFFLINE_QUEUE).toBe(false);
  });

  it.each(['26.13.1', '22.0.0', '24.23.0-rc.1'])('rejects non-comparable runtime %s', (version) => {
    expect(() => configuration.parseSpec009Configuration(source, version)).toThrow(/Node 24/);
  });

  it.each([
    ['PG_POOL_MAX', '25'],
    ['PG_DEDICATED_MAX', '4'],
    ['PG_MAX_CONNECTIONS', '81'],
    ['HTTP_ACTIVE_MAX', '257'],
    ['HTTP_WAIT_MAX', '129'],
    ['HTTP_WAIT_MS', '101'],
    ['REDIS_COMMAND_DEADLINE_MS', '751'],
    ['REDIS_REQUEST_BUDGET_MS', '851'],
    ['REDIS_PUBLICATION_BUDGET_MS', '1251'],
    ['REDIS_REFILL_LOCK_MS', '1501'],
    ['CACHE_KEY_MAX', '4097'],
    ['CACHE_ENTRY_BYTES', '65537'],
    ['REDIS_MAXMEMORY', '268435457'],
    ['REDIS_CONTAINER_MEMORY', '536870913'],
    ['REDIS_OFFLINE_QUEUE', 'true'],
    ['REDIS_IN_REQUEST_RETRY', '1'],
    ['REDIS_DATA_CLIENTS', '5'],
    ['REDIS_PROBE_CLIENTS', '2'],
    ['REFRESH_ACTIVE', '9'],
    ['REFRESH_QUEUE', '17'],
    ['COALESCE_KEYS', '129'],
    ['COALESCE_WAITERS_PER_KEY', '33'],
    ['COALESCE_WAIT_MS', '101'],
    ['CACHE_MODE', 'local'],
    ['CACHE_NAMESPACE', `hra:spec009:${randomUUID()}:v1`],
    ['NODE_ENV', 'production'],
    ['REDIS_URL', 'redis://127.0.0.1:6379/0'],
    ['DATABASE_URL', 'postgresql://127.0.0.1:5433/hra_citas_v2'],
  ])('rejects invalid %s without weakening the ratified budget', (field, value) => {
    expect(() =>
      configuration.parseSpec009Configuration({ ...source, [field]: value }, '24.23.0'),
    ).toThrow();
  });

  it.each(['DATABASE_URL', 'REDIS_URL', 'CSRF_SECRET', 'MFA_ENCRYPTION_KEY', 'REPORT_SEAL_KEY'])(
    'requires explicit %s',
    (field) => {
      expect(() =>
        configuration.parseSpec009Configuration({ ...source, [field]: undefined }, '24.23.0'),
      ).toThrow();
    },
  );
});
