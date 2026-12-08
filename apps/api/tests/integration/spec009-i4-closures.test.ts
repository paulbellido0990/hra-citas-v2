import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const harnessScript = resolve(repoRoot, 'scripts/performance/spec009.ps1');
const k6Bin = process.env.SPEC009_K6_BIN || '/home/usuario/.local/bin/k6';
const hasK6 = process.platform === 'linux' && existsSync(k6Bin);

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor<T>(fn: () => T | null | undefined, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('SPEC009_WAIT_TIMEOUT');
}

let nextBarrierPort = 56100 + Math.floor(Math.random() * 1000);

async function startBarrierServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ port: number; port2: number; close: () => Promise<void> }> {
  const listenExclusive = async () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = nextBarrierPort++;
      const srv = createServer(handler);
      try {
        await new Promise<void>((done, fail) => {
          srv.once('error', fail);
          srv.listen(candidate, '127.0.0.1', done);
        });
        return { srv, port: candidate };
      } catch {
        srv.close();
      }
    }
    throw new Error('SPEC009_BARRIER_PORT_UNAVAILABLE');
  };
  const s1 = await listenExclusive();
  const s2 = await listenExclusive();
  return {
    port: s1.port,
    port2: s2.port,
    close: async () => {
      await Promise.all([
        new Promise<void>((done) => {
          s1.srv.closeAllConnections?.();
          s1.srv.close(() => done());
        }),
        new Promise<void>((done) => {
          s2.srv.closeAllConnections?.();
          s2.srv.close(() => done());
        }),
      ]);
    },
  };
}

function createRunFixture(opts: {
  port: number;
  port2: number;
  windowStartUtc?: string;
  windowCutUtc?: string;
  iterations?: number;
}) {
  const runDir = mkdtempSync(join(tmpdir(), 'spec009-i4-k6-'));
  const runId = randomUUID();
  const owner = 'spec009-i4-closure-test';
  const sessionFile = join(runDir, 'sessions.json');
  const secretFile = join(runDir, 'credentials.json');
  const now = Date.now();
  const startUtc = opts.windowStartUtc ?? new Date(now - 5_000).toISOString();
  const cutUtc = opts.windowCutUtc ?? new Date(now + 120_000).toISOString();
  const configSha = sha256(`i4-config|${runId}`);

  writeFileSync(secretFile, '{}', 'utf8');
  writeFileSync(
    sessionFile,
    JSON.stringify({
      sessions: [
        { actorOpaque: 'actor-1', cookie: 'hra_session=test-session', csrfToken: 'csrf-1' },
      ],
      partitions: [{ actorOpaque: 'actor-1', slotIds: ['slot-1'] }],
      runnerData: { specialtyId: 'spec-1' },
    }),
    'utf8',
  );

  const manifestObj = {
    manifestVersion: 1,
    runId,
    owner,
    codeSha: 'a'.repeat(40),
    configurationSha: configSha,
    origin: `http://127.0.0.1:${opts.port}`,
    runDirectory: runDir,
    secretFile,
    sessionFile,
    environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
    topology: { instances: 2 },
    phases: { warmupSeconds: 0, effectiveSeconds: 60 },
    windows: { startUtc, cutUtc },
    clock: { accredited: true, maxDriftMs: 1.5, jumped: false, regressed: false },
    closure: {
      retentionDays: 7,
      stopIndependentOfAccept: true,
      preservePendingEvidence: true,
    },
    versions: {
      node: '24.23.0',
      postgres: '16.8',
      redis: '8.12.0',
      redisClient: '6.4.0',
      k6: '2.4.0',
    },
    basicFacts: {
      cpuCount: 8,
      memoryBytes: 8 * 1024 ** 3,
      requiredDiskBytes: 1024 ** 3,
      freeDiskBytes: 20 * 1024 ** 3,
      occupiedPorts: [],
    },
    readyFacts: {
      profile: 'B',
      activeSessionsCount: 1,
      expiredSessionsCount: 0,
      availableOfferSlots: 10,
      requiredOfferSlots: 1,
      bootstrapGenerations: 67,
      bootstrapGuardSlots: 4,
      guardsClean: true,
      clockAccredited: true,
      manifestImmutable: true,
      fictitiousHashesDetected: 0,
    },
    boundedOptions: {
      navigation: {
        vus: 1,
        duration: opts.iterations && opts.iterations > 1 ? '2s' : '1s',
      },
    },
    runnerData: { specialtyId: 'spec-1' },
    resources: {
      postgres: {
        runId,
        owner,
        exclusive: true,
        incarnation: randomUUID(),
        host: '127.0.0.1',
        port: 54711,
        database: `hra_test_spec009_${runId.replaceAll('-', '')}`,
        container: `spec009-${runId}-pg`,
      },
      redis: {
        runId,
        owner,
        exclusive: true,
        incarnation: randomUUID(),
        host: '127.0.0.1',
        port: 54712,
        database: 0,
        namespace: `hra:spec009:${runId}:v1`,
        container: `spec009-${runId}-redis`,
      },
      apis: [
        {
          runId,
          owner,
          exclusive: true,
          incarnation: randomUUID(),
          host: '127.0.0.1',
          port: opts.port,
        },
        {
          runId,
          owner,
          exclusive: true,
          incarnation: randomUUID(),
          host: '127.0.0.1',
          port: opts.port2,
        },
      ],
    },
  };
  const inputPath = join(runDir, 'input.json');
  const manifestPath = join(runDir, 'manifest.json');
  writeFileSync(inputPath, JSON.stringify(manifestObj), 'utf8');

  const env = {
    ...process.env,
    NODE_ENV: 'test',
    SPEC009_RUN_ID: runId,
    SPEC009_OWNER: owner,
    SPEC009_K6_BIN: k6Bin,
    SPEC009_CLOCK_WATCH_INTERVAL_MS: '50',
  };
  return { runDir, runId, owner, inputPath, manifestPath, env };
}

function readOps(runDir: string) {
  const opsPath = join(runDir, 'operations.ndjson');
  if (!existsSync(opsPath)) return [];
  return readFileSync(opsPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map(
      (l) => JSON.parse(JSON.parse(l).payload) as { type: string; data: Record<string, unknown> },
    );
}

describe.skipIf(!hasK6)(
  'SPEC-009 I4 real k6 process inventory, clock watch & collector closures',
  () => {
    it('I4 #3: real k6 SIGKILL after EMIT preserves EMIT without FIN (censored T) and Stop proves 0 orphan processes', async () => {
      let hitObserved = false;
      let releaseBarrier: () => void = () => {};
      const srv = await startBarrierServer((_req, res) => {
        hitObserved = true;
        releaseBarrier = () => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ data: [] }));
        };
      });
      const fx = createRunFixture({ port: srv.port, port2: srv.port2, iterations: 1 });
      try {
        await execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Provision', '-Manifest', fx.inputPath],
          { env: fx.env, timeout: 30_000 },
        );

        const runChild = spawn(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Run',
            '-Manifest',
            fx.manifestPath,
            '-Profile',
            'B',
            '-BoundedIterations',
            '1',
          ],
          { env: fx.env, stdio: ['ignore', 'pipe', 'pipe'] },
        );

        // Wait for k6 PROCESS_CREATED receipt AND real HTTP hit (guarantees EMIT was written before dispatch)
        const k6Created = await waitFor(() => {
          if (!hitObserved) return null;
          return readOps(fx.runDir).find(
            (e) => e.type === 'PROCESS_CREATED' && e.data.kind === 'k6',
          );
        });
        const k6Pid = Number(k6Created.data.pid);
        expect(k6Pid).toBeGreaterThan(0);
        expect(String(k6Created.data.started)).toMatch(/^linux:/);
        expect(String(k6Created.data.executableDigest)).toMatch(/^[a-f0-9]{64}$/);

        // Kill real k6 mid-flight after EMIT and before FIN
        process.kill(k6Pid, 'SIGKILL');
        const exitCode = await new Promise<number | null>((done) => runChild.on('close', done));
        expect(exitCode).not.toBe(0);
        expect(isPidAlive(k6Pid)).toBe(false);

        // EMIT must be preserved in ledger.ndjson even without FIN
        const ledgerEvents = readFileSync(join(fx.runDir, 'ledger.ndjson'), 'utf8')
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0)
          .map((l) => JSON.parse(l) as { type: string });
        expect(ledgerEvents.some((e) => e.type === 'EMIT')).toBe(true);
        expect(ledgerEvents.some((e) => e.type === 'FIN')).toBe(false);

        // Collect classifies missing FIN as censored T
        const { stdout: collectOut } = await execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Collect', '-Manifest', fx.manifestPath],
          { env: fx.env, timeout: 30_000 },
        );
        const collected = JSON.parse(collectOut.trim()) as {
          censoredCount: number;
          counts: { T: number };
        };
        expect(collected.censoredCount).toBeGreaterThanOrEqual(1);
        expect(collected.counts.T).toBeGreaterThanOrEqual(1);

        // Stop succeeds independently of ACCEPT and proves 0 orphans
        await execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Stop', '-Manifest', fx.manifestPath],
          { env: fx.env, timeout: 30_000 },
        );
        expect(readOps(fx.runDir).some((e) => e.type === 'STOPPED')).toBe(true);
        expect(isPidAlive(k6Pid)).toBe(false);
      } finally {
        releaseBarrier();
        await srv.close();
        rmSync(fx.runDir, { recursive: true, force: true });
      }
    }, 60_000);

    it('I4 #4: real HTTP barrier crossing windowCutUtc records late FIN inside cohort', async () => {
      const startMs = Date.now() - 2_000;
      const cutMs = Date.now() + 5_000;
      const srv = await startBarrierServer((_req, res) => {
        const waitMs = Math.max(0, cutMs - Date.now() + 300);
        setTimeout(() => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ data: [] }));
        }, waitMs);
      });
      const fx = createRunFixture({
        port: srv.port,
        port2: srv.port2,
        windowStartUtc: new Date(startMs).toISOString(),
        windowCutUtc: new Date(cutMs).toISOString(),
        iterations: 1,
      });
      try {
        await execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Provision', '-Manifest', fx.inputPath],
          { env: fx.env, timeout: 30_000 },
        );
        await execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Run',
            '-Manifest',
            fx.manifestPath,
            '-Profile',
            'B',
            '-BoundedIterations',
            '1',
          ],
          { env: fx.env, timeout: 30_000 },
        );
        const { stdout: collectOut } = await execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Collect', '-Manifest', fx.manifestPath],
          { env: fx.env, timeout: 30_000 },
        );
        const collected = JSON.parse(collectOut.trim()) as {
          cohortCount: number;
          lateFinCount: number;
          runtimeClockWatch?: { accredited: boolean; sampleCount: number };
        };
        expect(collected.cohortCount).toBeGreaterThanOrEqual(1);
        expect(collected.lateFinCount).toBeGreaterThanOrEqual(1);
        expect(collected.runtimeClockWatch?.accredited).toBe(true);
        expect(collected.runtimeClockWatch?.sampleCount).toBeGreaterThanOrEqual(2);
      } finally {
        await srv.close();
        rmSync(fx.runDir, { recursive: true, force: true });
      }
    }, 60_000);

    it('I4 #12 + Clock Watch: collector failure preserves raw evidence and invalidates Collect; runtime clock jump invalidates without altering ledger timestamps; controlled collector overhead comparison', async () => {
      const srv = await startBarrierServer((_req, res) => {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [] }));
      });
      const fxFail = createRunFixture({ port: srv.port, port2: srv.port2, iterations: 1 });
      const fxJump = createRunFixture({ port: srv.port, port2: srv.port2, iterations: 1 });
      const fxBase = createRunFixture({ port: srv.port, port2: srv.port2, iterations: 2 });
      const fxFull = createRunFixture({ port: srv.port, port2: srv.port2, iterations: 2 });
      try {
        // (A) Collector failure injection
        await execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Provision',
            '-Manifest',
            fxFail.inputPath,
          ],
          { env: fxFail.env, timeout: 30_000 },
        );
        let failedAsExpected = false;
        try {
          await execFileAsync(
            pwshBinary(),
            [
              '-NoProfile',
              '-File',
              harnessScript,
              '-Mode',
              'Run',
              '-Manifest',
              fxFail.manifestPath,
              '-Profile',
              'B',
              '-BoundedIterations',
              '1',
            ],
            { env: { ...fxFail.env, SPEC009_COLLECTOR_FAIL_AFTER: '1' }, timeout: 30_000 },
          );
        } catch {
          failedAsExpected = true;
        }
        expect(failedAsExpected).toBe(true);
        expect(existsSync(join(fxFail.runDir, 'runner-console.ndjson'))).toBe(true);
        const rawLines = readFileSync(join(fxFail.runDir, 'runner-console.ndjson'), 'utf8')
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0);
        expect(rawLines.length).toBeGreaterThanOrEqual(2);
        const failMetrics = JSON.parse(
          readFileSync(join(fxFail.runDir, 'collector-metrics.json'), 'utf8'),
        ) as { collectorFailed: boolean; collectorErrors: number; droppedCollectorEvents: number };
        expect(failMetrics.collectorFailed).toBe(true);
        expect(failMetrics.collectorErrors).toBeGreaterThanOrEqual(1);
        expect(failMetrics.droppedCollectorEvents).toBeGreaterThanOrEqual(1);

        const { stdout: failCollectOut } = await execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Collect',
            '-Manifest',
            fxFail.manifestPath,
          ],
          { env: fxFail.env, timeout: 30_000 },
        );
        const failCollect = JSON.parse(failCollectOut.trim()) as {
          executionOutcome: string;
          invalidationReasons: string[];
        };
        expect(failCollect.executionOutcome).toBe('INVALID');
        expect(failCollect.invalidationReasons).toContain('COLLECTOR_FAILURE_OR_LOSS');

        // (B) Runtime clock discontinuity (+300ms jump) during Run: invalidates Collect, never alters ledger timestamps
        await execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Provision',
            '-Manifest',
            fxJump.inputPath,
          ],
          { env: fxJump.env, timeout: 30_000 },
        );
        const injectedJump = JSON.stringify([
          { monoBeforeMs: 0, utcMs: 1_700_000_000_000, monoAfterMs: 1 },
          { monoBeforeMs: 100, utcMs: 1_700_000_000_420, monoAfterMs: 101 },
        ]);
        await execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Run',
            '-Manifest',
            fxJump.manifestPath,
            '-Profile',
            'B',
            '-BoundedIterations',
            '1',
          ],
          {
            env: { ...fxJump.env, SPEC009_CLOCK_WATCH_INJECT_BRACKETS_JSON: injectedJump },
            timeout: 30_000,
          },
        );
        const ledgerBeforeCollect = readFileSync(join(fxJump.runDir, 'ledger.ndjson'), 'utf8');
        const { stdout: jumpCollectOut } = await execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Collect',
            '-Manifest',
            fxJump.manifestPath,
          ],
          { env: fxJump.env, timeout: 30_000 },
        );
        const jumpCollect = JSON.parse(jumpCollectOut.trim()) as {
          executionOutcome: string;
          runtimeClockWatch: {
            accredited: boolean;
            jumped: boolean;
            retrospectiveTimestampAdjustment: boolean;
          };
        };
        expect(jumpCollect.executionOutcome).toBe('INVALID');
        expect(jumpCollect.runtimeClockWatch.accredited).toBe(false);
        expect(jumpCollect.runtimeClockWatch.jumped).toBe(true);
        expect(jumpCollect.runtimeClockWatch.retrospectiveTimestampAdjustment).toBe(false);
        expect(readFileSync(join(fxJump.runDir, 'ledger.ndjson'), 'utf8')).toBe(
          ledgerBeforeCollect,
        );

        // (C) Controlled collector overhead comparison (baseline raw-only vs full collector)
        for (const [fx, mode] of [
          [fxBase, 'baseline'],
          [fxFull, 'full'],
        ] as const) {
          await execFileAsync(
            pwshBinary(),
            ['-NoProfile', '-File', harnessScript, '-Mode', 'Provision', '-Manifest', fx.inputPath],
            { env: fx.env, timeout: 30_000 },
          );
          await execFileAsync(
            pwshBinary(),
            [
              '-NoProfile',
              '-File',
              harnessScript,
              '-Mode',
              'Run',
              '-Manifest',
              fx.manifestPath,
              '-Profile',
              'B',
              '-BoundedIterations',
              '2',
            ],
            { env: { ...fx.env, SPEC009_COLLECTOR_MODE: mode }, timeout: 30_000 },
          );
        }
        const baseMetrics = JSON.parse(
          readFileSync(join(fxBase.runDir, 'collector-metrics.json'), 'utf8'),
        ) as Record<string, unknown>;
        const fullMetrics = JSON.parse(
          readFileSync(join(fxFull.runDir, 'collector-metrics.json'), 'utf8'),
        ) as Record<string, unknown>;
        expect(fullMetrics.collectorErrors).toBe(0);
        expect(fullMetrics.droppedCollectorEvents).toBe(0);
        expect(Number(fullMetrics.eventsWritten)).toBeGreaterThan(0);
        expect(Number(fullMetrics.parseAndPersistMs)).toBeGreaterThanOrEqual(0);
        expect(Number(fullMetrics.effectiveDemandOpsPerSec)).toBeGreaterThan(0);
        console.log(
          'SPEC009_COLLECTOR_OVERHEAD_COMPARISON=' +
            JSON.stringify({ baseline: baseMetrics, full: fullMetrics }),
        );
      } finally {
        await srv.close();
        rmSync(fxFail.runDir, { recursive: true, force: true });
        rmSync(fxJump.runDir, { recursive: true, force: true });
        rmSync(fxBase.runDir, { recursive: true, force: true });
        rmSync(fxFull.runDir, { recursive: true, force: true });
      }
    }, 90_000);

    it('I4 #13: SIGKILL on supervisor while k6 is live leaves k6 tracked in operations.ndjson and fresh Mode Stop terminates k6 with 0 orphans', async () => {
      let releaseBarrier: () => void = () => {};
      const srv = await startBarrierServer((_req, res) => {
        releaseBarrier = () => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ data: [] }));
        };
      });
      const fx = createRunFixture({ port: srv.port, port2: srv.port2, iterations: 1 });
      try {
        await execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Provision', '-Manifest', fx.inputPath],
          { env: fx.env, timeout: 30_000 },
        );

        const supChild = spawn(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Run',
            '-Manifest',
            fx.manifestPath,
            '-Profile',
            'B',
            '-BoundedIterations',
            '1',
          ],
          { env: fx.env, stdio: ['ignore', 'pipe', 'pipe'] },
        );

        // Wait until BOTH runner-supervisor AND k6 are recorded in operations.ndjson
        const k6Created = await waitFor(() =>
          readOps(fx.runDir).find((e) => e.type === 'PROCESS_CREATED' && e.data.kind === 'k6'),
        );
        const k6Pid = Number(k6Created.data.pid);
        expect(isPidAlive(k6Pid)).toBe(true);

        // Abruptly kill the PowerShell supervisor with SIGKILL
        supChild.kill('SIGKILL');
        await new Promise<void>((done) => supChild.on('close', () => done()));

        // Fresh Mode Stop (independent of ACCEPT) must verify identity and kill live k6 + runner-supervisor
        await execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Stop', '-Manifest', fx.manifestPath],
          { env: fx.env, timeout: 30_000 },
        );
        expect(isPidAlive(k6Pid)).toBe(false);
        const opsAfterStop = readOps(fx.runDir);
        expect(opsAfterStop.some((e) => e.type === 'PROCESS_CLOSED_PROVEN')).toBe(true);
        expect(opsAfterStop.some((e) => e.type === 'STOPPED')).toBe(true);
      } finally {
        releaseBarrier();
        await srv.close();
        rmSync(fx.runDir, { recursive: true, force: true });
      }
    }, 60_000);
  },
);
