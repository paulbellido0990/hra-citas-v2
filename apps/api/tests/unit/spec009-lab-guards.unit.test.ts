import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

type GuardResult = { status: number; stdout: string; stderr: string };
let worker: ChildProcessWithoutNullStreams;
let reader: Interface;
let ordinal = 0;
const pending = new Map<
  number,
  {
    resolve: (value: GuardResult) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

beforeAll(async () => {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      worker?.kill();
      reject(new Error('PowerShell guard worker startup deadline'));
    }, 25_000);
    worker = spawn(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
      $ErrorActionPreference='Stop'
      . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-preflight.ps1')
      [Console]::Out.WriteLine('SPEC009_WORKER_READY'); [Console]::Out.Flush()
      while ($null -ne ($line=[Console]::In.ReadLine())) {
        $p=$line | ConvertFrom-Json
        try {
          Test-Spec009Basic -Manifest $p.manifest -Context $p.context -Facts $p.facts -ChildArguments $p.arguments | Out-Null
          $reply=@{id=$p.id;status=0;stdout='BASIC_OFFLINE_PASS';stderr=''}
        } catch { $reply=@{id=$p.id;status=1;stdout='';stderr='SPEC009_PREFLIGHT_REJECTED'} }
        [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress)); [Console]::Out.Flush()
      }
    `,
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          TEMP: os.tmpdir(),
          SPEC009_REPO: repo,
        },
      },
    );
    reader = createInterface({ input: worker.stdout });
    worker.stderr.on('data', () => {});
    reader.on('line', (line) => {
      if (line === 'SPEC009_WORKER_READY') {
        clearTimeout(timer);
        resolve();
        return;
      }
      try {
        const reply = JSON.parse(line) as GuardResult & { id: number };
        const request = pending.get(reply.id);
        if (request) {
          clearTimeout(request.timer);
          pending.delete(reply.id);
          request.resolve(reply);
        }
      } catch {
        reject(new Error('Invalid guard worker response'));
      }
    });
    worker.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    worker.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('Guard worker exited before readiness'));
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('Guard worker exited with a request pending'));
      }
      pending.clear();
    });
  });
}, 30_000);

// JSON is stdin, never PowerShell source or visible secret-bearing CLI arguments.
function check(
  manifest = structuredClone(baseline),
  measured = facts,
  args: string[] = [],
  expected = context,
): Promise<GuardResult> {
  return new Promise((resolve, reject) => {
    const id = ++ordinal;
    const timer = setTimeout(() => {
      pending.delete(id);
      worker.kill();
      reject(new Error('Offline guard evaluation deadline'));
    }, 15_000);
    pending.set(id, { resolve, reject, timer });
    worker.stdin.write(
      JSON.stringify({ id, manifest, context: expected, facts: measured, arguments: args }) + '\n',
    );
  });
}

afterAll(async () => {
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.kill();
        reject(new Error('Guard worker closure deadline'));
      }, 5000);
      worker.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      worker.stdin.end();
    });
  }
  reader?.close();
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
      databaseOid: '16384',
      databaseOwner: 'synthetic',
    };
    vi.stubEnv('NODE_ENV', 'test');
    for (const replacement of [
      undefined,
      { ...proof, owner: 'foreign' },
      { ...proof, runId: randomUUID() },
      { ...proof, port: '5433' },
      { ...proof, incarnation: '' },
      { ...proof, databaseOid: '' },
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
      databaseOid: '16384',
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
        rows: [{ name: baseline.resources.postgres.database, owns: true, oid: '16384' }],
      });
    await expect(verifyCreatedTestDatabase(expected, expected.href, proof)).resolves.toBe(
      baseline.resources.postgres.database,
    );
    pg.query.mockResolvedValueOnce({ rows: [{ system_id: 'wrong' }] });
    await expect(verifyCreatedTestDatabase(expected, expected.href, proof)).rejects.toThrow(
      /incarnation/,
    );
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
        rows: [{ name: baseline.resources.postgres.database, owns: true, oid: '16385' }],
      });
    await expect(verifyCreatedTestDatabase(expected, expected.href, proof)).rejects.toThrow(
      /identity/,
    );
    expect(pg.end).toHaveBeenCalledTimes(3);
    vi.unstubAllEnvs();
  });

  it('accepts a complete explicit TEST plan without opening any resource', async () => {
    const result = await check();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('BASIC_OFFLINE_PASS');
  });

  it.each([
    { instances: 1, count: 1, valid: true },
    { instances: 2, count: 2, valid: true },
    { instances: 1, count: 2, valid: false },
    { instances: 2, count: 1, valid: false },
    { instances: 0, count: 1, valid: false },
    { instances: 3, count: 3, valid: false },
  ])(
    'validates exact one/two API topology $instances/$count',
    async ({ instances, count, valid }) => {
      const manifest = {
        ...structuredClone(baseline),
        topology: { instances },
        resources: {
          ...structuredClone(baseline.resources),
          apis: Array.from({ length: count }, (_, i) => ({
            runId,
            owner,
            exclusive: true,
            incarnation: randomUUID(),
            host: '127.0.0.1',
            port: 59433 + i,
          })),
        },
      };
      const result = await check(manifest);
      expect(result.status, result.stderr).toBe(valid ? 0 : 1);
    },
  );

  it.each(['hra_citas_v2', 'hra_citas_v2_ci', 'hra_test_residual_0123456789abcdef'])(
    'rejects unowned database %s',
    async (database) => {
      const manifest = structuredClone(baseline);
      manifest.resources.postgres.database = database;
      expect((await check(manifest)).status).toBe(1);
    },
  );

  it.each(
    (['postgres', 'redis'] as const).flatMap((kind) =>
      [
        { owner: 'foreign' },
        { runId: randomUUID() },
        { incarnation: '' },
        { exclusive: false },
        { host: 'remote.invalid' },
        { port: 5433 },
        { container: 'retired-human-lab' },
      ].map((replacement) => ({ kind, replacement })),
    ),
  )(
    'rejects foreign ownership/incarnation/destination for $kind: $replacement',
    async ({ kind, replacement }) => {
      const manifest = structuredClone(baseline);
      Object.assign(manifest.resources[kind], replacement);
      expect((await check(manifest)).status, JSON.stringify(replacement)).toBe(1);
    },
  );

  it.each([{ runId: randomUUID() }, { owner: 'foreign' }])(
    'rejects a self-asserted identity %j',
    async (replacement) => {
      expect((await check(undefined, facts, [], { ...context, ...replacement })).status).toBe(1);
    },
  );

  it.each([{ NODE_ENV: 'development' }, { source: 'dotenv' }, { loadDotEnv: true }])(
    'rejects implicit/non-TEST environment %j',
    async (replacement) => {
      const manifest = structuredClone(baseline);
      Object.assign(manifest.environment, replacement);
      expect((await check(manifest)).status).toBe(1);
    },
  );

  it.each(['secretFile', 'runDirectory'] as const)('rejects repository-local %s', async (field) => {
    const manifest = structuredClone(baseline);
    manifest[field] = field === 'secretFile' ? path.join(repo, '.env') : repo;
    expect((await check(manifest)).status).toBe(1);
  });

  it.each([
    { password: 'never-log-me' },
    { extra: { url: 'redis://user:never-log-me@127.0.0.1' } },
  ])('rejects public secret sentinel %j', async (replacement) => {
    expect((await check({ ...baseline, ...replacement })).status).toBe(1);
  });

  it.each([
    ['--password=never-log-me'],
    ['postgresql://user:never-log-me@127.0.0.1/db'],
    ['--token', 'never-log-me'],
    ['--env-file', '.env'],
  ])('rejects credential/dotenv arguments without echoing values: %j', async (...args) => {
    const result = await check(undefined, facts, args);
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).not.toContain('never-log-me');
  });

  it.each([{ occupiedPorts: [59431] }, { freeDiskBytes: 1 }, { cpuCount: 0 }])(
    'rejects invalid offline facts %j',
    async (replacement) => {
      expect((await check(undefined, { ...facts, ...replacement })).status).toBe(1);
    },
  );

  it('rejects reused ports', async () => {
    const manifest = structuredClone(baseline);
    manifest.resources.redis.port = manifest.resources.postgres.port;
    expect((await check(manifest)).status).toBe(1);
  });

  it('rejects blocking finalization on ACCEPT', async () => {
    const manifest = structuredClone(baseline);
    manifest.closure.stopIndependentOfAccept = false;
    expect((await check(manifest)).status).toBe(1);
  });

  it.each([
    { node: '26.13.1' },
    { postgres: '17.0' },
    { redis: '8.11.0' },
    { redisClient: '6.3.0' },
    { k6: '2.3.0' },
  ])('rejects non-ratified pin %j', async (replacement) => {
    const manifest = structuredClone(baseline);
    Object.assign(manifest.versions, replacement);
    expect((await check(manifest)).status).toBe(1);
  });
});

describe('testMaintenanceUrl strict CI PostgreSQL port guard', () => {
  async function evalMaintenance(
    source: string,
    requiredPort: string | undefined,
    env: { CI?: string; NODE_ENV?: string },
  ) {
    const { testMaintenanceUrl } = await import('../support/test-database-target.js');
    const prevCi = process.env.CI;
    const prevNodeEnv = process.env.NODE_ENV;
    if (env.CI === undefined) delete process.env.CI;
    else process.env.CI = env.CI;
    if (env.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env.NODE_ENV;
    try {
      return testMaintenanceUrl(source, requiredPort);
    } finally {
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  }

  it.each(['5432', '15432'])(
    'accepts explicit CI synthetic PostgreSQL port %s under CI=true, NODE_ENV=test, loopback, hra_ci, and hra_citas_v2_ci',
    async (port) => {
      const url = await evalMaintenance(
        `postgresql://hra_ci:hra_ci_synthetic_password@127.0.0.1:${port}/hra_citas_v2_ci`,
        '5433',
        { CI: 'true', NODE_ENV: 'test' },
      );
      expect(url.port).toBe(port);
      expect(url.pathname).toBe('/postgres');
    },
  );

  it.each([
    {
      label: 'arbitrary port 15433',
      url: 'postgresql://hra_ci:pw@127.0.0.1:15433/hra_citas_v2_ci',
      env: { CI: 'true', NODE_ENV: 'test' },
    },
    {
      label: 'CI not true',
      url: 'postgresql://hra_ci:pw@127.0.0.1:15432/hra_citas_v2_ci',
      env: { CI: 'false', NODE_ENV: 'test' },
    },
    {
      label: 'NODE_ENV not test',
      url: 'postgresql://hra_ci:pw@127.0.0.1:15432/hra_citas_v2_ci',
      env: { CI: 'true', NODE_ENV: 'development' },
    },
    {
      label: 'personal database hra_citas_v2',
      url: 'postgresql://hra_ci:pw@127.0.0.1:15432/hra_citas_v2',
      env: { CI: 'true', NODE_ENV: 'test' },
    },
    {
      label: 'non-synthetic user postgres',
      url: 'postgresql://postgres:pw@127.0.0.1:15432/hra_citas_v2_ci',
      env: { CI: 'true', NODE_ENV: 'test' },
    },
    {
      label: 'non-loopback host',
      url: 'postgresql://hra_ci:pw@10.0.0.5:15432/hra_citas_v2_ci',
      env: { CI: 'true', NODE_ENV: 'test' },
    },
  ])('rejects disallowed CI target ($label)', async ({ url, env }) => {
    await expect(evalMaintenance(url, '5433', env)).rejects.toThrow(
      'Test fixtures require the loopback PostgreSQL service.',
    );
  });

  it('enforces the same strict CI port 5432/15432 rules on assertIsolatedTestDatabaseUrl', async () => {
    const { assertIsolatedTestDatabaseUrl } =
      await import('../../src/modules/notifications/notification-mechanism.service.js');
    const prevCi = process.env.CI;
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.CI = 'true';
    process.env.NODE_ENV = 'test';
    try {
      const db = '/hra_test_appointments_' + 'a'.repeat(32);
      expect(
        assertIsolatedTestDatabaseUrl(`postgresql://hra_ci:pw@127.0.0.1:15432${db}`).port,
      ).toBe('15432');
      expect(() =>
        assertIsolatedTestDatabaseUrl(`postgresql://hra_ci:pw@127.0.0.1:15433${db}`),
      ).toThrow();
      expect(() =>
        assertIsolatedTestDatabaseUrl(`postgresql://postgres:pw@127.0.0.1:15432${db}`),
      ).toThrow();
    } finally {
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
