import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  verifyCreatedTestDatabase,
  type ExclusiveTestServer,
} from '../support/test-database-target.js';

const pg = vi.hoisted(() => ({
  connect: vi.fn(),
  end: vi.fn(),
  query: vi.fn(),
  constructed: vi.fn(),
}));
vi.mock('pg', () => ({
  Client: class {
    constructor() {
      pg.constructed();
    }
    connect = pg.connect;
    end = pg.end;
    query = pg.query;
  },
}));

const repo = path.resolve(import.meta.dirname, '../../../..');
const root = mkdtempSync(path.join(os.tmpdir(), 'spec009-guards-'));
const runId = randomUUID();
const owner = 'spec009-unit';
const secretFile = path.join(root, 'credentials.json');
writeFileSync(secretFile, '{}', { mode: 0o600 });
const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
const context = { runId, owner, repositoryRoot: repo };
const baseline = {
  manifestVersion: 1,
  runId,
  owner,
  codeSha: 'a'.repeat(40),
  configurationSha: 'b'.repeat(64),
  runDirectory: root,
  secretFile,
  environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
  resources: {
    postgres: {
      host: '127.0.0.1',
      port: 59431,
      database: `hra_test_spec009_${runId.replaceAll('-', '')}`,
      container: `spec009-${runId}-pg`,
      incarnation: randomUUID(),
      exclusive: true,
      owner,
      runId,
    },
    redis: {
      host: '127.0.0.1',
      port: 59432,
      database: 0,
      container: `spec009-${runId}-redis`,
      incarnation: randomUUID(),
      exclusive: true,
      owner,
      runId,
    },
  },
  versions: {
    node: '24.14.0',
    postgres: '16.12',
    redis: '8.12.0',
    redisClient: '6.4.0',
    k6: '2.4.0',
  },
  closure: { retentionDays: 7, stopIndependentOfAccept: true, preservePendingEvidence: true },
};
const facts = {
  freeDiskBytes: 1024 ** 3,
  requiredDiskBytes: 1024 ** 2,
  cpuCount: 2,
  memoryBytes: 1024 ** 3,
  occupiedPorts: [] as number[],
};

// JSON is stdin, never PowerShell source or visible secret-bearing CLI arguments.
function check(
  manifest = structuredClone(baseline),
  measured = facts,
  args: string[] = [],
  expected = context,
) {
  const result = spawnSync(
    shell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference = 'Stop'
    try {
      . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-preflight.ps1')
      $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
      Test-Spec009Basic -Manifest $p.manifest -Context $p.context -Facts $p.facts -ChildArguments $p.arguments
    } catch { [Console]::Error.Write('SPEC009_PREFLIGHT_REJECTED'); exit 1 }
  `,
    ],
    {
      encoding: 'utf8',
      timeout: 15_000,
      input: JSON.stringify({ manifest, context: expected, facts: measured, arguments: args }),
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: os.tmpdir(),
        SPEC009_REPO: repo,
      },
    },
  );
  if (result.error) throw result.error;
  return result;
}

afterAll(() => {
  if (
    path.dirname(root) !== path.resolve(os.tmpdir()) ||
    !path.basename(root).startsWith('spec009-guards-')
  ) {
    throw new Error('Refusing cleanup outside the exact temporary fixture directory.');
  }
  rmSync(root, { recursive: true });
});

describe('SPEC-009 offline isolation and Basic preflight (T003/T004)', () => {
  it('rejects every unproven SQL target before constructing a client (zero sockets)', async () => {
    const expected = new URL(
      `postgresql://synthetic:synthetic@127.0.0.1:59431/${baseline.resources.postgres.database}`,
    );
    const proof: ExclusiveTestServer = {
      runId,
      expectedRunId: runId,
      owner,
      expectedOwner: owner,
      incarnation: randomUUID(),
      host: '127.0.0.1',
      port: '59431',
      systemIdentifier: '1234567890',
      databaseOwner: 'synthetic',
    };
    vi.stubEnv('NODE_ENV', 'test');
    for (const replacement of [
      undefined,
      { ...proof, owner: 'foreign' },
      { ...proof, runId: randomUUID() },
      { ...proof, port: '5433' },
      { ...proof, incarnation: '' },
    ]) {
      await expect(
        verifyCreatedTestDatabase(expected, expected.href, replacement),
      ).rejects.toThrow();
    }
    await expect(
      verifyCreatedTestDatabase(
        expected,
        expected.href.replace(baseline.resources.postgres.database, 'hra_citas_v2'),
        proof,
      ),
    ).rejects.toThrow();
    expect(pg.constructed).not.toHaveBeenCalled();
    expect(pg.connect).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('verifies server incarnation and database ownership after a proven exact target', async () => {
    const expected = new URL(
      `postgresql://synthetic:synthetic@127.0.0.1:59431/${baseline.resources.postgres.database}`,
    );
    const proof: ExclusiveTestServer = {
      runId,
      expectedRunId: runId,
      owner,
      expectedOwner: owner,
      incarnation: randomUUID(),
      host: '127.0.0.1',
      port: '59431',
      systemIdentifier: '1234567890',
      databaseOwner: 'synthetic',
    };
    vi.stubEnv('NODE_ENV', 'test');
    pg.query
      .mockResolvedValueOnce({
        rows: [
          {
            system_id: proof.systemIdentifier,
            cluster: `spec009-${proof.incarnation}`,
            owner: 'synthetic',
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ name: baseline.resources.postgres.database, owns: true }],
      });
    await expect(verifyCreatedTestDatabase(expected, expected.href, proof)).resolves.toBe(
      baseline.resources.postgres.database,
    );
    pg.query.mockResolvedValueOnce({ rows: [{ system_id: 'wrong' }] });
    await expect(verifyCreatedTestDatabase(expected, expected.href, proof)).rejects.toThrow(
      /incarnation/,
    );
    expect(pg.end).toHaveBeenCalledTimes(2);
    vi.unstubAllEnvs();
  });

  it('accepts a complete explicit TEST plan without opening any resource', () => {
    const result = check();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('BASIC_OFFLINE_PASS');
  });

  it.each(['hra_citas_v2', 'hra_citas_v2_ci', 'hra_test_residual_0123456789abcdef'])(
    'rejects unowned database %s',
    (database) => {
      const manifest = structuredClone(baseline);
      manifest.resources.postgres.database = database;
      expect(check(manifest).status).toBe(1);
    },
  );

  it.each(['postgres', 'redis'] as const)(
    'rejects foreign ownership/incarnation/destination for %s',
    (kind) => {
      for (const replacement of [
        { owner: 'foreign' },
        { runId: randomUUID() },
        { incarnation: '' },
        { exclusive: false },
        { host: 'remote.invalid' },
        { port: 5433 },
        { container: 'retired-human-lab' },
      ]) {
        const manifest = structuredClone(baseline);
        Object.assign(manifest.resources[kind], replacement);
        expect(check(manifest).status, JSON.stringify(replacement)).toBe(1);
      }
    },
  );

  it('rejects a self-asserted manifest from a different run or owner', () => {
    expect(check(undefined, facts, [], { ...context, runId: randomUUID() }).status).toBe(1);
    expect(check(undefined, facts, [], { ...context, owner: 'foreign' }).status).toBe(1);
  });

  it('rejects non-test, implicit dotenv and secrets inside the repository', () => {
    for (const replacement of [
      { NODE_ENV: 'development' },
      { source: 'dotenv' },
      { loadDotEnv: true },
    ]) {
      const manifest = structuredClone(baseline);
      Object.assign(manifest.environment, replacement);
      expect(check(manifest).status).toBe(1);
    }
    const manifest = structuredClone(baseline);
    manifest.secretFile = path.join(repo, '.env');
    expect(check(manifest).status).toBe(1);
    expect(check({ ...baseline, runDirectory: repo }).status).toBe(1);
  });

  it('rejects plaintext secrets and credential URLs in public manifest fields', () => {
    expect(check({ ...baseline, password: 'never-log-me' } as typeof baseline).status).toBe(1);
    expect(
      check({
        ...baseline,
        extra: { url: 'redis://user:never-log-me@127.0.0.1' },
      } as typeof baseline).status,
    ).toBe(1);
  });

  it.each([
    ['--password=never-log-me'],
    ['postgresql://user:never-log-me@127.0.0.1/db'],
    ['--token', 'never-log-me'],
    ['--env-file', '.env'],
  ])('rejects credential/dotenv arguments without echoing values: %j', (...args) => {
    const result = check(undefined, facts, args);
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).not.toContain('never-log-me');
  });

  it('rejects occupied/reused ports, insufficient disk, unknown facts and invalid closure', () => {
    expect(check(undefined, { ...facts, occupiedPorts: [59431] }).status).toBe(1);
    expect(check(undefined, { ...facts, freeDiskBytes: 1 }).status).toBe(1);
    expect(check(undefined, { ...facts, cpuCount: 0 }).status).toBe(1);
    const manifest = structuredClone(baseline);
    manifest.resources.redis.port = manifest.resources.postgres.port;
    expect(check(manifest).status).toBe(1);
    manifest.resources.redis.port = 59432;
    manifest.closure.stopIndependentOfAccept = false;
    expect(check(manifest).status).toBe(1);
  });

  it('rejects Node26 and mismatched ratified service pins offline', () => {
    for (const replacement of [
      { node: '26.13.1' },
      { postgres: '17.0' },
      { redis: '8.11.0' },
      { redisClient: '6.3.0' },
      { k6: '2.3.0' },
    ]) {
      const manifest = structuredClone(baseline);
      Object.assign(manifest.versions, replacement);
      expect(check(manifest).status).toBe(1);
    }
  });
});
