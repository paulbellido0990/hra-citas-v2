import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Client } from 'pg';
import type { RedisRuntime } from '../../src/shared/cache/redis-runtime.js';

// Receipt of a successful Provision, held outside the measured manifest. Caller
// supplies the independently expected run/owner, not values inferred from a URL.
export interface ExclusiveTestServer {
  runId: string;
  owner: string;
  expectedRunId: string;
  expectedOwner: string;
  incarnation: string;
  host: string;
  port: string;
  systemIdentifier: string;
  databaseOid: string;
  databaseOwner: string;
}

const ALLOWED_CI_POSTGRES_PORTS = new Set(['5432', '15432']);

export function testMaintenanceUrl(source: string | undefined, requiredPort?: string) {
  const url = new URL(source ?? '');
  const allowedCiService =
    process.env.CI === 'true' &&
    process.env.NODE_ENV === 'test' &&
    url.username === 'hra_ci' &&
    url.pathname === '/hra_citas_v2_ci' &&
    ALLOWED_CI_POSTGRES_PORTS.has(url.port);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    (requiredPort !== undefined && url.port !== requiredPort && !allowedCiService) ||
    [...url.searchParams.keys()].some((key) => key !== 'schema')
  ) {
    throw new Error('Test fixtures require the loopback PostgreSQL service.');
  }
  url.search = '';
  url.pathname = '/postgres';
  return url;
}

// The expected URL must come from the successful CREATE DATABASE in this run.
export async function verifyCreatedTestDatabase(
  expected: URL,
  target: string | undefined,
  exclusive?: ExclusiveTestServer,
) {
  if (
    target !== expected.href ||
    !/^\/hra_test_[a-z0-9_]+_[a-f0-9]{16,32}$/.test(expected.pathname) ||
    expected.search !== ''
  ) {
    throw new Error('Expected the database created by this TEST fixture.');
  }
  testMaintenanceUrl(target);
  if (exclusive || expected.pathname.startsWith('/hra_test_spec009_')) {
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
    if (
      !exclusive ||
      process.env.NODE_ENV !== 'test' ||
      !uuid.test(exclusive.runId) ||
      !uuid.test(exclusive.incarnation) ||
      exclusive.runId !== exclusive.expectedRunId ||
      !exclusive.owner ||
      exclusive.owner !== exclusive.expectedOwner ||
      expected.pathname !== `/hra_test_spec009_${exclusive.runId.replaceAll('-', '')}` ||
      expected.hostname !== exclusive.host ||
      expected.port !== exclusive.port ||
      exclusive.host !== '127.0.0.1' ||
      !/^\d+$/.test(exclusive.port) ||
      Number(exclusive.port) < 49152 ||
      Number(exclusive.port) > 65535 ||
      !/^\d+$/.test(exclusive.systemIdentifier) ||
      !/^\d+$/.test(exclusive.databaseOid) ||
      !exclusive.databaseOwner
    )
      throw new Error('Expected the exclusive server provisioned by this SPEC-009 run.');
  }
  const client = new Client({ connectionString: target, connectionTimeoutMillis: 1_000 });
  try {
    await client.connect();
    if (exclusive) {
      const { rows } = await client.query<{ system_id: string; cluster: string; owner: string }>(
        `SELECT system_identifier::text AS system_id, current_setting('cluster_name') AS cluster,
                current_user AS owner FROM pg_control_system()`,
      );
      if (
        rows[0]?.system_id !== exclusive.systemIdentifier ||
        rows[0]?.cluster !== `spec009-${exclusive.incarnation}` ||
        rows[0]?.owner !== exclusive.databaseOwner
      ) {
        throw new Error('The PostgreSQL server incarnation or owner does not match Provision.');
      }
    }
    const { rows } = await client.query<{ name: string; owns: boolean; oid: string }>(
      `SELECT current_database() AS name, current_user = pg_get_userbyid(datdba) AS owns, oid::text AS oid
       FROM pg_database WHERE datname = current_database()`,
    );
    if (
      rows[0]?.name !== expected.pathname.slice(1) ||
      !rows[0].owns ||
      (exclusive && rows[0].oid !== exclusive.databaseOid)
    )
      throw new Error('The TEST database identity or owner does not match Provision.');
    return rows[0].name;
  } finally {
    await client.end();
  }
}

const execute = promisify(execFile);
let contentionCpuCount: Promise<number> | undefined;
async function availableContentionCpus() {
  return (contentionCpuCount ??= (async () => {
    const result = await execute('docker', ['info', '--format', '{{.NCPU}}'], { timeout: 10000 });
    const cpus = Number(result.stdout.trim());
    if (!Number.isInteger(cpus) || cpus < 1) throw new Error('Docker CPU count not verified');
    return Math.min(8, cpus);
  })());
}
const repo = path.resolve(import.meta.dirname, '../../../..');
const migrations = path.join(repo, 'apps/api/prisma/migrations');
const image =
  'postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d';
const redisImage =
  'redis:8.12.0@sha256:56a1737794e36c3ebe8a4544a8ab421af3ab1a6488fb2238aec228c404933fed';
const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
const historical = readdirSync(migrations).filter((name) => /^00(?:0[1-9]|1\d|2[01])_/.test(name));
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const checksums = Object.fromEntries(
  historical.map((name) => [
    name,
    digest(readFileSync(path.join(migrations, name, 'migration.sql'))),
  ]),
);

// Each instance is a separate server, volume and run. No inherited maintenance
// URL, personal env/Compose, or residual TEST database is consulted.
export async function withSpec009GenerationDatabase<T>(
  work: (fixture: {
    client: Client;
    hraId: string;
    migrate: (baseline: boolean | 21) => Promise<void>;
    connection: string;
    manifestPath: string;
    apiTargets?: {
      host: string;
      port: number;
      incarnation: string;
      runId: string;
      owner: string;
    }[];
    redisUrl: string;
    supervise: (script: string, extra?: Record<string, unknown>) => Promise<string>;
    httpTarget?: { host: string; port: number; incarnation: string; runId: string; owner: string };
    runId: string;
    bootstrap: (establishmentId: string) => Promise<string>;
    guardOwner: (
      action: 'start' | 'stop' | 'repair',
      instanceId?: string,
    ) => Promise<{ instanceId: string; pid: number; status: string; guardToken?: string }>;
    pausePostgres: (paused: boolean) => Promise<void>;
    redisControl: (action: 'pause' | 'unpause' | 'restart' | 'stop' | 'start') => Promise<void>;
    restartGuardSupervisor: () => Promise<void>;
    custodyAndResumeGuard: () => Promise<{
      status: string;
      originalExpiry: string;
      repeatedExpiry: string;
      remaining: number;
    }>;
    proveBackendClosed: (
      instanceId: string,
      identity: { pid: number; backendStart: string; applicationName: string },
    ) => Promise<boolean>;
    stopAndObserve: () => Promise<boolean>;
    redis?: RedisRuntime;
    provisionAttempt: number;
    retryFrom?: { attempt: number; runId: string; directory: string };
    connect: () => Promise<Client>;
    verifyTarget: (target: string | undefined) => Promise<string>;
    recreateForIsolationTest: () => Promise<void>;
  }) => Promise<T>,
  options: {
    omitCreationReceiptsForRecoveryTest?: boolean;
    redis?: boolean;
    http?: boolean;
    twoApis?: boolean;
    postgresCpus?: 1 | 8;
    injectPortConflictForRecoveryTest?: boolean;
    retryFrom?: { attempt: number; runId: string; directory: string };
  } = {},
): Promise<T> {
  if (process.env.NODE_ENV !== 'test' || !/^24\.\d+\.\d+$/.test(process.versions.node))
    throw new Error('Explicit TEST on Node24 required');
  const runId = randomUUID(),
    incarnation = randomUUID(),
    hraId = randomUUID();
  const postgresCpus = options.postgresCpus === 8 ? await availableContentionCpus() : 1;
  const owner = 'spec009-generation-tests';
  const root = path.join(os.tmpdir(), `spec009-${runId}`);
  const relativeRoot = path.relative(repo, root);
  if (
    !path.isAbsolute(root) ||
    relativeRoot === '' ||
    (!relativeRoot.startsWith('..' + path.sep) && !path.isAbsolute(relativeRoot))
  )
    throw new Error('External exclusive TEST root required before writes');
  const provisionAttempt = options.retryFrom?.attempt ?? 0;
  if (!Number.isInteger(provisionAttempt) || provisionAttempt < 0 || provisionAttempt > 2)
    throw new Error('Bounded TEST provision attempts required');
  mkdirSync(root, { mode: 0o700 });
  const database = `hra_test_spec009_${runId.replaceAll('-', '')}`;
  const reservedRanges: [number, number][] = [];
  if (process.platform === 'win32') {
    const output = (
      await execute('netsh.exe', ['interface', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'])
    ).stdout;
    for (const line of output.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(\d+)\s*\*?\s*$/.exec(line);
      if (match) reservedRanges.push([Number(match[1]), Number(match[2])]);
    }
  }
  let ephemeralRange: [number, number] | undefined;
  if (process.platform === 'linux') {
    const range = readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8')
      .trim()
      .split(/\s+/)
      .map(Number);
    if (range.length !== 2 || !range.every(Number.isInteger))
      throw new Error('Cannot verify host ephemeral port range');
    ephemeralRange = [range[0]!, range[1]!];
  }
  if (options.http && options.twoApis) throw new Error('Distinct fixture topology required');
  const lastOffset = options.twoApis ? 3 : options.http ? 2 : 1;
  const candidates = Array.from({ length: 65000 - 49152 }, (_, i) => 49152 + i).filter(
    (candidate) =>
      (!ephemeralRange ||
        candidate > ephemeralRange[1] ||
        candidate + lastOffset < ephemeralRange[0]) &&
      !reservedRanges.some(
        ([start, end]) =>
          (candidate >= start && candidate <= end) ||
          (candidate + 1 >= start && candidate + 1 <= end) ||
          (lastOffset >= 2 && candidate + 2 >= start && candidate + 2 <= end) ||
          (lastOffset >= 3 && candidate + 3 >= start && candidate + 3 <= end),
      ),
  );
  if (candidates.length === 0) throw new Error('No permitted TEST port outside host reservations');
  const port = candidates[randomInt(0, candidates.length)]!;
  const containerName = `spec009-${runId}-pg`,
    volumeName = `spec009-${runId}-pgdata`;
  const secretFile = path.join(root, 'credentials.json'),
    passwordFile = path.join(root, 'pg-password');
  const password = randomBytes(32).toString('base64url');
  const redisPassword = options.redis ? randomBytes(32).toString('base64url') : '';
  const redisUrl = options.redis ? `redis://default:${redisPassword}@127.0.0.1:${port + 1}/0` : '';
  const redisConfigFile = path.join(root, 'redis.conf');
  const connection = `postgresql://spec009_migrator:${password}@127.0.0.1:${port}/${database}`;
  writeFileSync(secretFile, JSON.stringify({ connection }), { mode: 0o600 });
  writeFileSync(passwordFile, password, { mode: 0o600 });
  if (options.redis)
    writeFileSync(
      redisConfigFile,
      `bind 0.0.0.0\nport 6379\nprotected-mode yes\nrequirepass ${redisPassword}\nmaxmemory 256mb\nmaxmemory-policy allkeys-lru\nmaxclients 32\ndatabases 1\nappendonly no\nsave ""\n`,
      { mode: 0o600 },
    );
  const context = { runId, owner, repositoryRoot: repo };
  const manifest = {
    manifestVersion: 1,
    runId,
    owner,
    codeSha: (await execute('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim(),
    configurationSha: digest(
      JSON.stringify({
        image,
        port,
        httpPort: options.http ? port + 2 : null,
        apiPorts: options.twoApis ? [port + 2, port + 3] : [],
        maxConnections: 80,
        postgresCpus: postgresCpus,
        memory: 512 * 1024 * 1024,
        redis: options.redis
          ? {
              image: redisImage,
              port: port + 1,
              maxmemory: 268435456,
              maxclients: 32,
              containerMemory: 536870912,
            }
          : null,
      }),
    ),
    runDirectory: root,
    secretFile,
    environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
    closure: { retentionDays: 7, stopIndependentOfAccept: true, preservePendingEvidence: true },
    resources: {
      ...(options.twoApis
        ? {
            apis: [2, 3].map((offset) => ({
              host: '127.0.0.1',
              port: port + offset,
              incarnation: randomUUID(),
              exclusive: true,
              owner,
              runId,
            })),
          }
        : {}),
      ...(options.http
        ? {
            http: {
              host: '127.0.0.1',
              port: port + 2,
              incarnation: randomUUID(),
              exclusive: true,
              owner,
              runId,
            },
          }
        : {}),
      postgres: {
        host: '127.0.0.1',
        port,
        cpus: postgresCpus,
        database,
        container: containerName,
        incarnation,
        exclusive: true,
        owner,
        runId,
      },
      redis: {
        host: '127.0.0.1',
        port: port + 1,
        database: 0,
        container: `spec009-${runId}-redis`,
        incarnation: randomUUID(),
        exclusive: true,
        owner,
        runId,
      },
    },
    versions: {
      node: process.versions.node,
      postgres: '16.16',
      redis: '8.12.0',
      redisClient: '6.4.0',
      k6: '2.4.0',
    },
    topology: {
      instances: options.twoApis ? 2 : 0,
      scope: options.twoApis
        ? 'Two real compiled APIs, cache off; not a capacity campaign'
        : options.http
          ? 'HTTP contract in current test process; not I1 or capacity'
          : 'Migration fixture; no API or capacity campaign',
    },
    phases: ['migration'],
    windows: { scope: 'not an ACCEPT' },
    clock: { source: 'Node monotonic readiness deadline' },
  };
  const childEnvironment = Object.fromEntries(
    ['PATH', 'SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOME', 'TEMP', 'TMP'].flatMap(
      (key) => (process.env[key] ? [[key, process.env[key]!]] : []),
    ),
  );
  let worker: ChildProcessWithoutNullStreams | undefined;
  let workerReady: Promise<void> | undefined;
  let ordinal = 0;
  const pending = new Map<
    number,
    {
      resolve: (value: string) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  function rejectPending(error: Error) {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
  }
  function readySupervisor() {
    if (workerReady) return workerReady;
    const child = spawn(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
      $ErrorActionPreference='Stop'
      . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-finalization.ps1')
      . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-preflight.ps1')
      [Console]::Out.WriteLine('SPEC009_SUPERVISOR_READY'); [Console]::Out.Flush()
      while ($null -ne ($line=[Console]::In.ReadLine())) {
        $p=$line | ConvertFrom-Json
        $m=$p.manifest; $c=$p.context
        try {
          $output=@(& ([scriptblock]::Create($p.script)))
          $reply=@{id=$p.id;ok=$true;text=($output | Out-String).Trim();error=''}
        } catch { $reply=@{id=$p.id;ok=$false;text='';error=$_.Exception.Message} }
        [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress)); [Console]::Out.Flush()
      }
    `,
      ],
      { env: { ...childEnvironment, SPEC009_REPO: repo }, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    worker = child;
    workerReady = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('Owned supervisor startup deadline exceeded'));
      }, 25000);
      const reader = createInterface({ input: child.stdout });
      reader.on('line', (line) => {
        if (line === 'SPEC009_SUPERVISOR_READY') {
          clearTimeout(timer);
          resolve();
          return;
        }
        try {
          const reply = JSON.parse(line) as {
            id: number;
            ok: boolean;
            text: string;
            error: string;
          };
          const request = pending.get(reply.id);
          if (!request) return;
          clearTimeout(request.timer);
          pending.delete(reply.id);
          if (reply.ok) request.resolve(reply.text);
          else
            request.reject(
              new Error(
                `Owned supervisor rejected operation: ${reply.error.replaceAll(password, '[REDACTED]').replaceAll(connection, '[TEST_URL]').slice(0, 2000)}`,
              ),
            );
        } catch {
          rejectPending(new Error('Invalid owned supervisor response'));
          child.kill();
        }
      });
      child.stderr.on('data', () => {});
      child.stdin.on('error', () => rejectPending(new Error('Owned supervisor input closed')));
      child.once('error', () => {
        clearTimeout(timer);
        reject(new Error('Owned supervisor failed to start'));
      });
      child.once('exit', () => {
        clearTimeout(timer);
        reader.close();
        if (worker === child) {
          worker = undefined;
          workerReady = undefined;
        }
        const error = new Error('Owned supervisor exited');
        reject(error);
        rejectPending(error);
      });
    });
    return workerReady;
  }
  const ps = async (script: string, extra: object = {}) => {
    // Keep the existing absolute 30s supervisor operation budget, including
    // initial startup. One private interpreter avoids repeated cold boots.
    const deadline = performance.now() + 30000;
    await readySupervisor();
    return new Promise<string>((resolve, reject) => {
      const id = ++ordinal;
      const child = worker!;
      const timer = setTimeout(
        () => {
          pending.delete(id);
          reject(new Error('Owned supervisor deadline exceeded'));
          child.kill();
        },
        Math.max(0, deadline - performance.now()),
      );
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ ...extra, manifest, context, script, id }) + '\n');
    });
  };
  const closeSupervisor = async () => {
    const child = worker;
    if (!child) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('Owned supervisor close deadline exceeded'));
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin.end();
    });
  };
  const guard = async () => {
    await ps('Assert-Spec009FrozenManifest -Manifest $m -Context $c');
  };
  const event = async (type: string, data: object) => {
    await ps('Write-Spec009Event -Manifest $m -Context $c -Type $p.type -Data $p.data', {
      type,
      data,
    });
  };
  const docker = async (args: string[]) => {
    await guard();
    try {
      return (
        await execute('docker', args, {
          env: childEnvironment,
          timeout: 25_000,
          maxBuffer: 1024 * 1024,
        })
      ).stdout.trim();
    } catch (error) {
      const detail = String((error as { stderr?: string }).stderr ?? '')
        .replaceAll(password, '[REDACTED]')
        .replaceAll(connection, '[TEST_URL]')
        .slice(0, 1000);
      await event('DOCKER_COMMAND_FAILED', { operation: args[0], detail });
      throw Object.assign(new Error(`Exclusive TEST Docker operation failed: ${detail}`), {
        code:
          args[0] === 'start' &&
          /failed to bind host port.+address already in use|ports are not available|port is already allocated/s.test(
            detail,
          )
            ? 'SPEC009_TEST_PORT_COLLISION'
            : undefined,
      });
    }
  };
  let containerId: string | undefined;
  let client: Client | undefined;
  let redisRuntime: RedisRuntime | undefined;
  const additionalClients = new Set<Client>();
  let initialized = false;
  let workStarted = false,
    retryProvision = false;
  let portBlockerContainerId: string | undefined;
  try {
    await ps(
      `
      if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
        $acl=Get-Acl -LiteralPath $m.runDirectory
        $acl.SetAccessRuleProtection($true,$false)
        $rule=New-Object Security.AccessControl.FileSystemAccessRule([Security.Principal.WindowsIdentity]::GetCurrent().User,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
        $acl.SetAccessRule($rule); Set-Acl -LiteralPath $m.runDirectory -AclObject $acl
      }
      $network=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
      $usedPorts=@($network.GetActiveTcpListeners()|ForEach-Object Port)+@($network.GetActiveTcpConnections()|ForEach-Object { $_.LocalEndPoint.Port })
      $facts=[pscustomobject]@{freeDiskBytes=([IO.DriveInfo]::new([IO.Path]::GetPathRoot($m.runDirectory))).AvailableFreeSpace;requiredDiskBytes=536870912;cpuCount=[Environment]::ProcessorCount;memoryBytes=$p.memoryBytes;occupiedPorts=(@($usedPorts)+@($p.reservedPorts))}
      Test-Spec009Basic -Manifest $m -Context $c -Facts $facts | Out-Null
      Initialize-Spec009Manifest -Manifest $m -Context $c
    `,
      {
        memoryBytes: os.totalmem(),
        reservedPorts: reservedRanges.flatMap(([start, end]) =>
          Array.from({ length: end - start + 1 }, (_, i) => start + i),
        ),
      },
    );
    initialized = true;
    if (options.retryFrom)
      await event('PROVISION_RETRY_FROM', {
        previousRunId: options.retryFrom.runId,
        previousDirectory: options.retryFrom.directory,
        attempt: provisionAttempt,
      });
    const labels = [
      '--label',
      `hra.spec009.run=${runId}`,
      '--label',
      `hra.spec009.owner=${owner}`,
      '--label',
      `hra.spec009.incarnation=${incarnation}`,
    ];
    await event('VOLUME_INTENT', { name: volumeName, incarnation });
    await docker(['volume', 'create', ...labels, volumeName]);
    if (!options.omitCreationReceiptsForRecoveryTest)
      await event('VOLUME_CREATED', { name: volumeName, incarnation });
    await event('CONTAINER_INTENT', { name: containerName, incarnation, kind: 'postgres' });
    containerId = await docker([
      'create',
      '--pull=missing',
      '--name',
      containerName,
      ...labels,
      '--memory',
      '512m',
      '--cpus',
      String(postgresCpus),
      '-p',
      `127.0.0.1:${port}:5432`,
      '--mount',
      `type=volume,source=${volumeName},target=/var/lib/postgresql/data`,
      '--mount',
      `type=bind,source=${passwordFile},target=/run/secrets/pg-password,readonly`,
      '-e',
      'POSTGRES_PASSWORD_FILE=/run/secrets/pg-password',
      '-e',
      'POSTGRES_USER=spec009_migrator',
      '-e',
      `POSTGRES_DB=${database}`,
      image,
      'postgres',
      '-c',
      'max_connections=80',
      '-c',
      `cluster_name=spec009-${incarnation}`,
    ]);
    if (!/^[a-f0-9]{64}$/.test(containerId)) throw new Error('No exact Docker container receipt');
    if (!options.omitCreationReceiptsForRecoveryTest)
      await event('CONTAINER_CREATED', { id: containerId, kind: 'postgres', incarnation });
    const verifyContainer = async () => {
      await ps('Get-Spec009Container -Manifest $m -Context $c -Identity $p.identity | Out-Null', {
        identity: { id: containerId, kind: 'postgres', incarnation },
      });
    };
    await verifyContainer();
    if (options.injectPortConflictForRecoveryTest) {
      portBlockerContainerId = await docker([
        'run',
        '-d',
        '--pull=missing',
        '--name',
        `spec009-${runId}-port-blocker`,
        ...labels,
        '-p',
        `127.0.0.1:${port}:5432`,
        image,
        'sh',
        '-c',
        'sleep 30',
      ]);
      await event('TEST_PORT_CONFLICT_INJECTED', {
        port,
        pid: process.pid,
        blockerContainerId: portBlockerContainerId,
      });
    }
    await docker(['start', containerId]);
    const deadline = performance.now() + 30_000;
    for (;;) {
      try {
        // initdb's temporary server accepts Unix sockets but disables TCP.
        // Only the final listener is a valid readiness barrier for this fixture.
        await docker([
          'exec',
          containerId,
          'pg_isready',
          '-h',
          '127.0.0.1',
          '-U',
          'spec009_migrator',
          '-d',
          database,
        ]);
        break;
      } catch {
        if (performance.now() >= deadline) throw new Error('Exclusive PostgreSQL readiness failed');
        await delay(100);
      }
    }
    await verifyContainer();
    const databaseIdentity = await docker([
      'exec',
      containerId,
      'psql',
      '-X',
      '-U',
      'spec009_migrator',
      '-d',
      database,
      '-Atc',
      "SELECT system_identifier::text || '|' || (SELECT oid::text FROM pg_database WHERE datname=current_database()) FROM pg_control_system()",
    ]);
    const systemIdentifier = databaseIdentity.split('|')[0] ?? '';
    const databaseOid = databaseIdentity.split('|')[1] ?? '';
    await event('DATABASE_CREATED', { database, systemIdentifier, databaseOid, incarnation });
    const proof: ExclusiveTestServer = {
      runId,
      owner,
      expectedRunId: runId,
      expectedOwner: owner,
      incarnation,
      host: '127.0.0.1',
      port: String(port),
      systemIdentifier,
      databaseOid,
      databaseOwner: 'spec009_migrator',
    };
    const url = new URL(connection);
    await verifyCreatedTestDatabase(url, connection, proof);
    let recreatedDatabaseOid: string | undefined;
    client = new Client({ connectionString: connection, connectionTimeoutMillis: 1000 });
    // Idle transport failures are observed by the fixture's subsequent queries
    // or explicit Stop proof, including intentional server shutdown in I4.
    client.on('error', () => {});
    await guard();
    await verifyContainer();
    await client.connect();
    await client.query('CREATE ROLE spec009_api NOLOGIN');
    if (options.redis) {
      const resource = manifest.resources.redis;
      await event('CONTAINER_INTENT', {
        name: resource.container,
        incarnation: resource.incarnation,
        kind: 'redis',
      });
      const redisId = await docker([
        'create',
        '--pull=missing',
        '--name',
        resource.container,
        '--label',
        `hra.spec009.run=${runId}`,
        '--label',
        `hra.spec009.owner=${owner}`,
        '--label',
        `hra.spec009.incarnation=${resource.incarnation}`,
        '--memory',
        '512m',
        '--cpus',
        '1',
        '-p',
        `127.0.0.1:${resource.port}:6379`,
        '--mount',
        `type=bind,source=${redisConfigFile},target=/run/secrets/redis.conf,readonly`,
        '--tmpfs',
        '/data:rw,noexec,nosuid,size=16m',
        '--entrypoint',
        '/bin/sh',
        redisImage,
        '-c',
        'cp /run/secrets/redis.conf /tmp/spec009-redis.conf && chown redis:redis /tmp/spec009-redis.conf && chmod 600 /tmp/spec009-redis.conf && exec /usr/local/bin/docker-entrypoint.sh redis-server /tmp/spec009-redis.conf',
      ]);
      if (!/^[a-f0-9]{64}$/.test(redisId)) throw new Error('No exact Redis container receipt');
      const identity = { id: redisId, kind: 'redis', incarnation: resource.incarnation };
      await event('CONTAINER_CREATED', identity);
      await ps(
        `
        $resource=Get-Spec009Container -Manifest $m -Context $c -Identity $p.identity
        Assert-Spec009Condition (@($resource.Mounts | Where-Object { $_.Type -eq 'volume' }).Count -eq 0) 'NO_ANONYMOUS_REDIS_VOLUME'
        Assert-Spec009Condition ($resource.HostConfig.Memory -eq 536870912) 'EXACT_REDIS_CONTAINER_MEMORY'
      `,
        {
          identity,
        },
      );
      await docker(['start', redisId]);
      const { RedisRuntime } = await import('../../src/shared/cache/redis-runtime.js');
      redisRuntime = new RedisRuntime({ url: redisUrl, runId, owner });
      await redisRuntime.start();
      const readyDeadline = performance.now() + 15000;
      while (redisRuntime.snapshot().ready !== 5) {
        if (performance.now() >= readyDeadline) throw new Error('Exclusive Redis readiness failed');
        await delay(10);
      }
      const info = String(await redisRuntime.command(['INFO', 'server']));
      const version = /^redis_version:([^\r\n]+)/m.exec(info)?.[1];
      const serverRunId = /^run_id:([a-f0-9]{40})/m.exec(info)?.[1];
      if (version !== '8.12.0' || !serverRunId)
        throw new Error('Unexpected exclusive Redis server identity');
      await event('REDIS_READY', {
        incarnation: resource.incarnation,
        serverRunId,
        version,
        clients: 5,
      });
    }
    const migrate = async (baseline: boolean | 21) => {
      await guard();
      await verifyContainer();
      await verifyCreatedTestDatabase(url, connection, proof);
      const cut = baseline === true ? 20 : baseline === 21 ? 21 : undefined;
      const configPath = path.join(root, cut ? `cut-${cut}.config.ts` : 'current.config.ts');
      const migrationPath = cut ? path.join(root, `cut-${cut}/migrations`) : migrations;
      const schemaPath = cut
        ? path.join(root, `cut-${cut}/schema.prisma`)
        : path.join(repo, 'apps/api/prisma/schema.prisma');
      if (cut) {
        mkdirSync(path.dirname(schemaPath), { recursive: true });
        writeFileSync(
          schemaPath,
          (
            await execute(
              'git',
              [
                'show',
                `${cut === 20 ? '67021c71087c928bdde98060acc15947a4ddfd34' : 'a12f21aeff9f82f09dc900c10b9c6ab8a6f37a08'}:apps/api/prisma/schema.prisma`,
              ],
              { cwd: repo },
            )
          ).stdout,
        );
        for (const name of historical.filter((name) => Number(name.slice(0, 4)) <= cut))
          cpSync(path.join(migrations, name), path.join(migrationPath, name), { recursive: true });
        cpSync(
          path.join(migrations, 'migration_lock.toml'),
          path.join(migrationPath, 'migration_lock.toml'),
        );
      }
      writeFileSync(
        configPath,
        `export default {schema:${JSON.stringify(schemaPath)},migrations:{path:${JSON.stringify(migrationPath)}},datasource:{url:process.env.DATABASE_URL}};`,
      );
      try {
        await execute(
          process.execPath,
          [
            path.join(repo, 'node_modules/prisma/build/index.js'),
            'migrate',
            'deploy',
            '--config',
            configPath,
          ],
          {
            cwd: repo,
            env: { ...childEnvironment, NODE_ENV: 'test', DATABASE_URL: connection },
            timeout: 45_000,
            maxBuffer: 1024 * 1024,
          },
        );
      } catch {
        throw new Error('Exclusive TEST migration command failed (credentials redacted)');
      }
    };
    workStarted = true;
    return await work({
      client,
      hraId,
      migrate,
      connection,
      manifestPath: path.join(root, 'manifest.json'),
      httpTarget: manifest.resources.http,
      apiTargets: manifest.resources.apis,
      redisUrl,
      supervise: ps,
      runId,
      redis: redisRuntime,
      provisionAttempt,
      retryFrom: options.retryFrom,
      stopAndObserve: async () => {
        const result = await ps(
          `
          Stop-Spec009Run -Manifest $m -Context $c
          $resource=Get-Spec009Container -Manifest $m -Context $c -Identity $p.identity
          if ($resource -and $resource.State.Running) { 'RUNNING' } else { 'STOPPED' }
        `,
          { identity: { id: containerId, kind: 'postgres', incarnation } },
        );
        return result === 'STOPPED';
      },
      custodyAndResumeGuard: async () => {
        await guard();
        await verifyContainer();
        return JSON.parse(
          await ps(`
          Stop-Spec009Run -Manifest $m -Context $c
          $first=Clear-Spec009Run -Manifest $m -Context $c
          Assert-Spec009Condition ($first.status -ceq 'CUSTODY') 'REAL_CUSTODY_REQUIRED'
          $again=Clear-Spec009Run -Manifest $m -Context $c
          Assert-Spec009Condition ($again.status -ceq 'CUSTODY' -and $again.expiresAt -ceq $first.expiresAt) 'ORIGINAL_CUSTODY_REQUIRED'
          $events=@(Get-Spec009Events -Manifest $m -Context $c)
          $identity=@($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.kind -eq 'postgres' })[0].data
          $container=Get-Spec009Container -Manifest $m -Context $c -Identity $identity
          Assert-Spec009Condition (-not $container.State.Running) 'OWNED_CONTAINER_NOT_STOPPED'
          $null=Invoke-Spec009Docker -DockerArguments @('start',$identity.id)
          Write-Spec009Event -Manifest $m -Context $c -Type 'CONTAINER_STARTED' -Data @{id=$identity.id;incarnation=$identity.incarnation;reason='Resume durable custody test'}
          $clock=[Diagnostics.Stopwatch]::StartNew();$ready=$false
          while (-not $ready -and $clock.ElapsedMilliseconds -lt 5000) {
            try { $null=Invoke-Spec009Docker -DockerArguments @('exec',$identity.id,'pg_isready','-h','127.0.0.1','-U','spec009_migrator','-d',$m.resources.postgres.database);$ready=$true }
            catch { [Threading.Thread]::Sleep(50) }
          }
          Assert-Spec009Condition $ready 'OWNED_POSTGRES_RESUME_FAILED'
          . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-guard-supervisor.ps1')
          Repair-Spec009RunGuards -Manifest $m -Context $c
          $sql="SELECT count(*) FROM report_admission_guard WHERE owner_run_id='$($c.runId)'::uuid"
          $remaining=Invoke-Spec009Docker -DockerArguments @('exec','-i',$identity.id,'psql','-X','-v','ON_ERROR_STOP=1','-U','spec009_migrator','-d',$m.resources.postgres.database,'-qAt','-f','-') -InputText $sql
          Assert-Spec009Condition ($remaining -ceq '0') 'GUARD_CUSTODY_NOT_RECONCILED'
          @{status='RECONCILED';originalExpiry=$first.expiresAt;repeatedExpiry=$again.expiresAt;remaining=0}|ConvertTo-Json -Compress
        `),
        );
      },
      proveBackendClosed: async (instanceId, identity) => {
        await guard();
        await verifyContainer();
        const output = await ps(
          `
          . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-guard-supervisor.ps1')
          if (Test-Spec009BackendClosed -Manifest $m -Context $c -InstanceId $p.instanceId -BackendPid $p.identity.pid -BackendStart $p.identity.backendStart -ApplicationName $p.identity.applicationName) { 'CLOSED' } else { 'PENDING' }
        `,
          { instanceId, identity },
        );
        return output === 'CLOSED';
      },
      restartGuardSupervisor: async () => {
        const crashed = worker;
        if (crashed)
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error('Owned supervisor crash exit deadline exceeded')),
              5000,
            );
            crashed.once('exit', () => {
              clearTimeout(timer);
              resolve();
            });
            crashed.kill();
          });
        await guard();
      },
      redisControl: async (action) => {
        if (!options.redis || !['pause', 'unpause', 'restart', 'stop', 'start'].includes(action))
          throw new Error('Owned Redis action required');
        await ps(
          `$receipts=@(Get-Spec009Events -Manifest $m -Context $c | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.kind -eq 'redis' })
          Assert-Spec009Condition ($receipts.Count -eq 1) 'EXACT_REDIS_RECEIPT'
          $null=Get-Spec009Container -Manifest $m -Context $c -Identity $receipts[0].data
          $null=Invoke-Spec009Docker -DockerArguments @($p.action,$receipts[0].data.id)
          Write-Spec009Event -Manifest $m -Context $c -Type 'REDIS_CONTROL' -Data @{action=$p.action;id=$receipts[0].data.id;incarnation=$receipts[0].data.incarnation}`,
          { action },
        );
      },
      pausePostgres: async (paused) => {
        await guard();
        await verifyContainer();
        await docker([paused ? 'pause' : 'unpause', containerId!]);
      },
      guardOwner: async (action, instanceId) => {
        await guard();
        await verifyContainer();
        const entryName = `guard-owner-${randomUUID()}.mjs`,
          readyName = `guard-ready-${randomUUID()}.json`,
          releaseName = `guard-registration-${randomUUID()}.json`;
        const ownerSource = `
          import {readFileSync,writeFileSync,existsSync} from 'node:fs';
          import {setTimeout as delay} from 'node:timers/promises';
          import {createDatabaseContext} from ${JSON.stringify(pathToFileURL(path.join(repo, 'apps/api/dist/shared/db/prisma.js')).href)};
          import {ReportAdmissionGuardService} from ${JSON.stringify(pathToFileURL(path.join(repo, 'apps/api/dist/modules/reports/report-admission-guard.service.js')).href)};
          const runId=process.env.SPEC009_RUN_ID,instanceId=process.env.SPEC009_INSTANCE_ID;
          const registration=${JSON.stringify(path.join(root, releaseName))};
          const started=performance.now();
          while(!existsSync(registration) && performance.now()-started<5000) await delay(10);
          if(readFileSync(registration,'utf8')!==instanceId) throw new Error('Guard owner registration absent');
          const {connection}=JSON.parse(readFileSync(${JSON.stringify(secretFile)},'utf8'));
          const db=createDatabaseContext(connection,{resources:{runId,instanceId}});
          const guard=new ReportAdmissionGuardService(db.pool,db.resources,db.independent);
          const held=await guard.acquire(${JSON.stringify(randomUUID())},performance.now()+8000,new AbortController().signal);
          writeFileSync(${JSON.stringify(path.join(root, readyName))},JSON.stringify({runId,instanceId,pid:process.pid,guardToken:held.token}),{mode:0o600});
          setInterval(()=>{},1000);
        `;
        const output = await ps(
          `
          if ($p.action -eq 'start') {
            $entry=Join-Path $m.runDirectory $p.entryName
            $ready=Join-Path $m.runDirectory $p.readyName
            $release=Join-Path $m.runDirectory $p.releaseName
            Assert-Spec009ExternalPath -Path $entry -RepositoryRoot $c.repositoryRoot -RunDirectory $m.runDirectory
            Assert-Spec009ExternalPath -Path $ready -RepositoryRoot $c.repositoryRoot -RunDirectory $m.runDirectory
            [IO.File]::WriteAllText($entry,$p.ownerSource)
            $child=Start-Spec009BaseProcess -Manifest $m -Context $c -Node $p.node -EntryFile $entry
            $receipt=@(Get-Spec009Events -Manifest $m -Context $c | Where-Object { $_.type -eq 'PROCESS_CREATED' -and $_.data.pid -eq $child.Id })[-1].data
            Assert-Spec009ExternalPath -Path $release -RepositoryRoot $c.repositoryRoot -RunDirectory $m.runDirectory
            [IO.File]::WriteAllText($release,$receipt.incarnation)
            $clock=[Diagnostics.Stopwatch]::StartNew()
            while (-not (Test-Path -LiteralPath $ready)) {
              Assert-Spec009Condition (-not $child.HasExited -and $clock.ElapsedMilliseconds -lt 5000) 'GUARD_RUNTIME_BOOT_FAILED'
              [Threading.Thread]::Sleep(10)
            }
            $ack=[IO.File]::ReadAllText($ready)|ConvertFrom-Json
            Assert-Spec009Condition ($ack.runId -ceq $c.runId -and $ack.instanceId -ceq $receipt.incarnation -and $ack.pid -eq $child.Id) 'GUARD_RUNTIME_INCARNATION'
            @{instanceId=$receipt.incarnation;pid=$child.Id;status='STARTED';guardToken=$ack.guardToken} | ConvertTo-Json -Compress
          } elseif ($p.action -eq 'stop') {
            $receipt=@(Get-Spec009Events -Manifest $m -Context $c | Where-Object { $_.type -eq 'PROCESS_CREATED' -and $_.data.incarnation -ceq $p.instanceId })
            Assert-Spec009Condition ($receipt.Count -eq 1) 'EXACT_PROCESS_RECEIPT_REQUIRED'
            $identity=$receipt[0].data
            $child=Get-Process -Id $identity.pid -ErrorAction SilentlyContinue
            if ($child -and -not $child.HasExited) {
              Assert-Spec009Condition ((Get-Spec009ProcessStamp $child) -ceq $identity.started -and [IO.Path]::GetFullPath($child.Path) -ieq $identity.executable) 'PROCESS_IDENTITY'
              $child.Kill(); Assert-Spec009Condition ($child.WaitForExit(5000)) 'PROCESS_CLOSE_UNPROVEN'
            }
            @{instanceId=$p.instanceId;pid=$identity.pid;status='STOPPED'} | ConvertTo-Json -Compress
          } else {
            . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-guard-supervisor.ps1')
            $result=Repair-Spec009GuardOwner -Manifest $m -Context $c -InstanceId $p.instanceId -MaintenanceRole 'spec009_migrator'
            @{instanceId=$p.instanceId;pid=0;status=$result.status} | ConvertTo-Json -Compress
          }
        `,
          {
            action,
            instanceId,
            node: process.execPath,
            entryName,
            readyName,
            releaseName,
            ownerSource,
          },
        );
        return JSON.parse(output);
      },
      bootstrap: async (establishmentId) => {
        await guard();
        await verifyContainer();
        return ps(
          `
          $env:SPEC009_RUN_ID=$c.runId; $env:SPEC009_OWNER=$c.owner
          & (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-bootstrap.ps1') -Manifest (Join-Path $m.runDirectory 'manifest.json') -EstablishmentId $p.establishmentId -MigratorRole 'spec009_migrator'
        `,
          { establishmentId },
        );
      },
      recreateForIsolationTest: async () => {
        // Destructive only to the exact database created on this exclusive
        // server, with all fixture clients closed and container ownership proved.
        await Promise.allSettled([...additionalClients].map((connection) => connection.end()));
        await client!.end();
        await guard();
        await verifyContainer();
        const control = [
          'exec',
          containerId!,
          'psql',
          '-X',
          '-U',
          'spec009_migrator',
          '-d',
          'postgres',
          '-Atc',
        ];
        await docker([...control, `DROP DATABASE "${database}"`]);
        await docker([
          ...control,
          `CREATE DATABASE "${database}" OWNER spec009_migrator TEMPLATE template0`,
        ]);
        recreatedDatabaseOid = await docker([
          ...control,
          `SELECT oid::text FROM pg_database WHERE datname='${database}'`,
        ]);
        if (!/^\d+$/.test(recreatedDatabaseOid) || recreatedDatabaseOid === proof.databaseOid)
          throw new Error('Negative recreation identity not established');
        await event('DATABASE_RECREATED_FOR_ISOLATION_NEGATIVE', {
          database,
          incarnation,
          oldDatabaseOid: proof.databaseOid,
          newDatabaseOid: recreatedDatabaseOid,
          emptyTemplate: 'template0',
        });
      },
      verifyTarget: async (target) => {
        if (additionalClients.size >= 2) throw new Error('Maintenance budget occupied');
        await guard();
        await verifyContainer();
        try {
          return await verifyCreatedTestDatabase(url, target, proof);
        } catch (error) {
          if (recreatedDatabaseOid)
            await event('DATABASE_REUSE_REJECTED', {
              database,
              incarnation,
              oldDatabaseOid: proof.databaseOid,
              newDatabaseOid: recreatedDatabaseOid,
            });
          throw error;
        }
      },
      connect: async () => {
        if (additionalClients.size >= 2) throw new Error('Maintenance budget occupied');
        await guard();
        await verifyContainer();
        await verifyCreatedTestDatabase(url, connection, proof);
        const next = new Client({
          connectionString: connection,
          connectionTimeoutMillis: 1000,
          application_name: 'spec009-maintenance-' + randomUUID(),
        });
        await next.connect();
        additionalClients.add(next);
        const identity = (
          await next.query<{ pid: number; started: string; name: string }>(
            'SELECT pid,backend_start::text AS started,application_name AS name FROM pg_stat_activity WHERE pid=pg_backend_pid()',
          )
        ).rows[0]!;
        const end = next.end.bind(next);
        let closing: Promise<void> | undefined;
        Object.defineProperty(next, 'end', {
          value: () => {
            closing ??= (async () => {
              await end();
              const control = client as unknown as {
                _ending: boolean;
                _ended: boolean;
                _queryable: boolean;
              };
              if (control._ending || control._ended || !control._queryable) return;
              const deadline = performance.now() + 1000;
              do {
                const remaining = await client!.query(
                  `SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND backend_start=$2::timestamptz AND application_name=$3`,
                  [identity.pid, identity.started, identity.name],
                );
                if (!remaining.rowCount) {
                  additionalClients.delete(next);
                  return;
                }
                await delay(10);
              } while (performance.now() < deadline);
              throw new Error('Maintenance backend closure not yet proved');
            })();
            return closing;
          },
        });
        return next;
      },
    });
  } catch (error) {
    const portConflict =
      (error as { code?: string })?.code === 'SPEC009_TEST_PORT_COLLISION' ||
      (error instanceof Error && error.message.includes('SPEC009_PORT_OCCUPIED'));
    if (!workStarted && portConflict && provisionAttempt < 2) {
      retryProvision = true;
      if (initialized) await event('PROVISION_RETRY_PORT_CONFLICT', { attempt: provisionAttempt });
    } else throw error;
  } finally {
    try {
      if (portBlockerContainerId) {
        await execute('docker', ['rm', '-f', portBlockerContainerId], {
          env: childEnvironment,
          timeout: 15_000,
        }).catch(() => {});
      }
      await redisRuntime?.close();
      await Promise.allSettled([...additionalClients].map((connection) => connection.end()));
      await client?.end().catch(() => {});
      if (initialized) {
        if (options.omitCreationReceiptsForRecoveryTest) {
          // Safety rollback independent of the assertion under test. Reconcile
          // only the concrete receipts still held by this live fixture if the
          // tested supervisor did not recover them itself. No evidence rewrite.
          await ps(
            `
          $events=@(Get-Spec009Events -Manifest $m -Context $c)
          if (-not @($events | Where-Object { $_.type -eq 'VOLUME_CREATED' }).Count) {
            Write-Spec009Event -Manifest $m -Context $c -Type 'VOLUME_CREATED' -Data $p.volume
          }
          if ($p.container.id -and -not @($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' }).Count) {
            $null=Get-Spec009Container -Manifest $m -Context $c -Identity $p.container
            Write-Spec009Event -Manifest $m -Context $c -Type 'CONTAINER_CREATED' -Data $p.container
          }
        `,
            {
              volume: { name: volumeName, incarnation },
              container: { id: containerId, kind: 'postgres', incarnation },
            },
          );
        }
        // Stop survives failed assertions/migrations; durable SQL reconciliation is
        // best effort and preserves custody if the owned server is unavailable. Clean is exact-ID/owner/incarnation and evidence aware.
        await ps('Stop-Spec009Run -Manifest $m -Context $c');
        additionalClients.clear(); // Container stop proves closure even if the control socket failed.
        await ps(
          "$clean=Clear-Spec009Run -Manifest $m -Context $c; Assert-Spec009Condition ($clean.status -ceq 'CLEAN') 'FIXTURE_CLEANUP_UNPROVEN'",
        );
        writeFileSync(passwordFile, '', { mode: 0o600 });
        if (options.twoApis)
          for (const index of [0, 1]) {
            const file = path.join(root, `api-${index}.private.json`);
            if (existsSync(file)) writeFileSync(file, '', { mode: 0o600 });
          }
        if (options.redis) writeFileSync(redisConfigFile, '', { mode: 0o600 });
      } else {
        // No Docker operation precedes initialized=true. A rejected offline
        // preflight therefore permits wiping only this attempt's raw secrets.
        writeFileSync(secretFile, '', { mode: 0o600 });
        writeFileSync(passwordFile, '', { mode: 0o600 });
        if (options.redis) writeFileSync(redisConfigFile, '', { mode: 0o600 });
      }
      for (const name of historical)
        assert.equal(
          digest(readFileSync(path.join(migrations, name, 'migration.sql'))),
          checksums[name],
        );
    } finally {
      await closeSupervisor();
    }
  }
  if (retryProvision)
    return withSpec009GenerationDatabase(work, {
      ...options,
      injectPortConflictForRecoveryTest: false,
      retryFrom: { attempt: provisionAttempt + 1, runId, directory: root },
    });
  throw new Error('Exclusive TEST provision did not produce a result');
}
