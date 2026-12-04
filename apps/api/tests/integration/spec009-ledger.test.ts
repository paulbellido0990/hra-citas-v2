import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { evaluateRunLedger } from '../load/spec009-ledger.js';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const harnessScript = resolve(repoRoot, 'scripts/performance/spec009.ps1');
const clockScript = resolve(repoRoot, 'scripts/performance/spec009-clock.ps1');

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

describe('T075/T077/T079 ledger integration, clock calibration and Collect on failed/aborted runs', () => {
  it('calibrates UTC clock against monotonic stopwatch and collects append-only EMIT/FIN/RECONCILE reproducibly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spec009-ledger-int-'));
    const runId = randomUUID();
    const owner = 'spec009-ledger-integration';
    const inst = randomUUID();
    try {
      // 1. Calibrate clock via spec009-clock.ps1
      const { stdout: clockOut } = await execFileAsync(
        pwshBinary(),
        ['-NoProfile', '-File', clockScript, '-Samples', '3', '-IntervalMs', '20'],
        { timeout: 15_000 },
      );
      const clockData = JSON.parse(clockOut.trim()) as {
        accredited: boolean;
        jumped: boolean;
        regressed: boolean;
        uncertain?: boolean;
        preemptedSamples?: number;
        cleanSamples?: number;
        maxReadWidthMs?: number;
        maxDriftMs: number;
        reason?: string;
      };
      const clockDiag = JSON.stringify(clockData);
      expect(clockData.accredited, clockDiag).toBe(true);
      expect(clockData.jumped, clockDiag).toBe(false);
      expect(clockData.regressed, clockDiag).toBe(false);
      expect(clockData.uncertain, clockDiag).toBe(false);

      // 2. Write valid manifest + ledger.ndjson (including generator crash after EMIT + late FIN)
      const secretFile = join(dir, 'credentials.json');
      writeFileSync(secretFile, '{}', 'utf8');
      const startUtc = '2026-12-04T12:00:00.000Z';
      const cutUtc = '2026-12-04T12:05:00.000Z';
      const manifest = {
        manifestVersion: 1,
        runId,
        owner,
        codeSha: 'a'.repeat(40),
        configurationSha: 'b'.repeat(64),
        runDirectory: dir,
        secretFile,
        environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
        topology: { instances: 1 },
        phases: { warmupSeconds: 0, effectiveSeconds: 300 },
        windows: { startUtc, cutUtc },
        clock: clockData,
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
        resources: {
          postgres: {
            runId,
            owner,
            exclusive: true,
            incarnation: randomUUID(),
            host: '127.0.0.1',
            port: 54511,
            database: `hra_test_spec009_${runId.replaceAll('-', '')}`,
            container: `spec009-${runId}-pg`,
          },
          redis: {
            runId,
            owner,
            exclusive: true,
            incarnation: randomUUID(),
            host: '127.0.0.1',
            port: 54512,
            database: 0,
            namespace: `hra:spec009:${runId}:v1`,
            container: `spec009-${runId}-redis`,
          },
          http: {
            runId,
            owner,
            exclusive: true,
            incarnation: randomUUID(),
            host: '127.0.0.1',
            port: 54513,
          },
        },
        basicFacts: {
          cpuCount: 8,
          memoryBytes: 8 * 1024 ** 3,
          requiredDiskBytes: 1024 ** 3,
          freeDiskBytes: 20 * 1024 ** 3,
          occupiedPorts: [],
        },
      };
      const manifestPath = join(dir, 'manifest.json');
      writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

      const ledgerLines = [
        JSON.stringify({
          type: 'EMIT',
          attemptId: { runId, actorOpaque: 'actor-1', ordinal: 1 },
          operationId: 'listActiveSpecialties',
          category: 'F',
          instanceId: inst,
          emittedAtUtc: '2026-12-04T12:00:10.000Z',
          legitimacy: { legitimate: true, source: 'LEGITIMATE' },
          correlationId: randomUUID(),
        }),
        JSON.stringify({
          type: 'FIN',
          attemptId: { runId, actorOpaque: 'actor-1', ordinal: 1 },
          finishedAtUtc: '2026-12-04T12:05:02.000Z',
          elapsedObservedMs: 292000,
          operationalOutcome: 'SUCCESS',
          httpOutcome: { status: 200, complete: true },
          acceptanceClass: 'SUCCESS',
        }),
        JSON.stringify({
          type: 'EMIT',
          attemptId: { runId, actorOpaque: 'actor-2', ordinal: 1 },
          operationId: 'confirmOwnAppointment',
          category: 'M',
          instanceId: inst,
          emittedAtUtc: '2026-12-04T12:01:00.000Z',
          legitimacy: { legitimate: true, source: 'LEGITIMATE' },
          correlationId: randomUUID(),
        }),
      ];
      writeFileSync(join(dir, 'ledger.ndjson'), ledgerLines.join('\n') + '\n', 'utf8');

      // 3. Collect succeeds independently of ACCEPT failure and writes deterministic summary
      const { stdout: collect1 } = await execFileAsync(
        pwshBinary(),
        ['-NoProfile', '-File', harnessScript, '-Mode', 'Collect', '-Manifest', manifestPath],
        {
          env: { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner },
          timeout: 20_000,
        },
      );
      const { stdout: collect2 } = await execFileAsync(
        pwshBinary(),
        ['-NoProfile', '-File', harnessScript, '-Mode', 'Collect', '-Manifest', manifestPath],
        {
          env: { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner },
          timeout: 20_000,
        },
      );
      const summary1 = JSON.parse(collect1.trim()) as {
        executionOutcome: string;
        cohortCount: number;
        censoredCount: number;
        lateFinCount: number;
      };
      const summary2 = JSON.parse(collect2.trim()) as typeof summary1;
      expect(summary1).toEqual(summary2);
      expect(summary1.cohortCount).toBe(2);
      expect(summary1.censoredCount).toBe(1);
      expect(summary1.lateFinCount).toBe(1);
      // Mix is 1F/0P/1M and 1 censored T -> executionOutcome is INVALID/FAILED, yet Collect succeeded!
      expect(['FAILED', 'INVALID']).toContain(summary1.executionOutcome);

      // Re-evaluating directly matches Collect output
      const direct = evaluateRunLedger(
        readFileSync(join(dir, 'ledger.ndjson'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l)),
        { windowStartUtc: startUtc, windowCutUtc: cutUtc, droppedIterations: 0, clock: clockData },
      );
      expect(direct.cohortCount).toBe(summary1.cohortCount);
      expect(direct.censoredCount).toBe(summary1.censoredCount);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
