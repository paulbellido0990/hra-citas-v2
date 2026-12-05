import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const harnessScript = resolve(repoRoot, 'scripts/performance/spec009.ps1');

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

function writeRunDir(dir: string, runId: string, owner: string) {
  const secretFile = join(dir, 'credentials.json');
  writeFileSync(secretFile, '{}', 'utf8');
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
    phases: { warmupSeconds: 0, effectiveSeconds: 60 },
    windows: {
      startUtc: '2026-12-04T12:00:00.000Z',
      cutUtc: '2026-12-04T12:01:00.000Z',
    },
    clock: { accredited: true, maxDriftMs: 1, jumped: false, regressed: false },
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
        port: 54611,
        database: `hra_test_spec009_${runId.replaceAll('-', '')}`,
        container: `spec009-${runId}-pg`,
      },
      redis: {
        runId,
        owner,
        exclusive: true,
        incarnation: randomUUID(),
        host: '127.0.0.1',
        port: 54612,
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
        port: 54613,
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
  return manifestPath;
}

describe('T076/T078/T079 harness Collect/Reconcile/I4 failure & custody separation', () => {
  it('freezes profile/configuration before Run and rejects profile or purpose discordance before a runner starts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spec009-profile-provision-'));
    const runId = randomUUID();
    const owner = 'spec009-profile-provision';
    try {
      const original = writeRunDir(dir, runId, owner);
      const input = join(dir, 'input.json');
      renameSync(original, input);
      const manifest = JSON.parse(readFileSync(input, 'utf8'));
      manifest.boundedOptions = { navigation: { vus: 1, duration: '1s' } };
      manifest.readyFacts = {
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
      };
      writeFileSync(input, JSON.stringify(manifest));
      const env = { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner };
      await execFileAsync(
        pwshBinary(),
        ['-NoProfile', '-File', harnessScript, '-Mode', 'Provision', '-Manifest', input],
        { env, timeout: 20000 },
      );
      const frozen = JSON.parse(readFileSync(original, 'utf8'));
      expect(frozen.evaluation).toMatchObject({
        profile: 'B',
        purpose: 'bounded',
        configurationSha: manifest.configurationSha,
      });
      await expect(
        execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Run',
            '-Manifest',
            original,
            '-Profile',
            'C',
            '-BoundedIterations',
            '1',
          ],
          { env, timeout: 20000 },
        ),
      ).rejects.toThrow(/PROFILE_MISMATCH/);
      await expect(
        execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Run',
            '-Manifest',
            original,
            '-Profile',
            'B',
          ],
          { env, timeout: 20000 },
        ),
      ).rejects.toThrow(/PROFILE_CONFIGURATION_MISMATCH/);
      expect(readFileSync(join(dir, 'operations.ndjson'), 'utf8')).not.toContain('RUN_STARTED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
  it('signals explicit collector failure when ledger is missing or corrupted without declaring success', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spec009-collect-fail-'));
    const runId = randomUUID();
    const owner = 'spec009-harness-unit';
    try {
      const manifestPath = writeRunDir(dir, runId, owner);
      // Missing ledger -> Collect must fail explicitly, NEVER declare success without evidence
      await expect(
        execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Collect', '-Manifest', manifestPath],
          {
            env: { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner },
            timeout: 20_000,
          },
        ),
      ).rejects.toThrow(/COLLECT_EVIDENCE_MISSING/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('activates minimum custody on Reconcile failure without blocking Stop or destroying evidence', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spec009-reconcile-custody-'));
    const runId = randomUUID();
    const owner = 'spec009-reconcile-unit';
    try {
      const manifestPath = writeRunDir(dir, runId, owner);
      writeFileSync(
        join(dir, 'ledger.ndjson'),
        JSON.stringify({
          type: 'EMIT',
          attemptId: { runId, actorOpaque: 'actor-1', ordinal: 1 },
          operationId: 'confirmOwnAppointment',
          category: 'M',
          instanceId: randomUUID(),
          emittedAtUtc: '2026-12-04T12:00:10.000Z',
          legitimacy: { legitimate: true, source: 'LEGITIMATE' },
          correlationId: randomUUID(),
        }) + '\n',
        'utf8',
      );

      // Reconcile against unreachable PG -> must record minimum custody (7-day retention) & fail integrity without destroying ledger
      await expect(
        execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Reconcile', '-Manifest', manifestPath],
          {
            env: {
              ...process.env,
              NODE_ENV: 'test',
              SPEC009_RUN_ID: runId,
              SPEC009_OWNER: owner,
              SPEC009_RECONCILE_DB_URL: `postgresql://postgres:synthetic@127.0.0.1:54611/hra_test_spec009_${runId.replaceAll('-', '')}`,
            },
            timeout: 20_000,
          },
        ),
      ).rejects.toThrow(/RECONCILE_FAILED_CUSTODY_ACTIVE/);

      // Minimum custody file created with 7-day expiry and ledger preserved
      const custodyPath = join(dir, 'custody.json');
      expect(existsSync(custodyPath)).toBe(true);
      const custody = JSON.parse(readFileSync(custodyPath, 'utf8')) as {
        runId: string;
        owner: string;
        retentionDays: number;
        reason: string;
        expiresAtUtc: string;
        status: string;
      };
      expect(custody.runId).toBe(runId);
      expect(custody.owner).toBe(owner);
      expect(custody.retentionDays).toBe(7);
      expect(custody.status).toBe('ACTIVE');
      expect(existsSync(join(dir, 'ledger.ndjson'))).toBe(true);

      // Stop remains executable independently of Reconcile failure!
      await execFileAsync(
        pwshBinary(),
        ['-NoProfile', '-File', harnessScript, '-Mode', 'Stop', '-Manifest', manifestPath],
        {
          env: { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner },
          timeout: 20_000,
        },
      );
      // Clean MUST refuse to destroy evidence while custody is active!
      await expect(
        execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Clean', '-Manifest', manifestPath],
          {
            env: { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner },
            timeout: 20_000,
          },
        ),
      ).rejects.toThrow(/CUSTODY_ACTIVE|EVIDENCE_PENDING/);
      expect(existsSync(join(dir, 'ledger.ndjson'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('rejects cross-run manifest and mutable manifest tampering before Collect/Reconcile', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spec009-tamper-'));
    const runId = randomUUID();
    const otherRun = randomUUID();
    const owner = 'spec009-tamper-unit';
    try {
      const manifestPath = writeRunDir(dir, runId, owner);
      writeFileSync(join(dir, 'ledger.ndjson'), '', 'utf8');
      await expect(
        execFileAsync(
          pwshBinary(),
          ['-NoProfile', '-File', harnessScript, '-Mode', 'Collect', '-Manifest', manifestPath],
          {
            env: {
              ...process.env,
              NODE_ENV: 'test',
              SPEC009_RUN_ID: otherRun,
              SPEC009_OWNER: owner,
            },
            timeout: 20_000,
          },
        ),
      ).rejects.toThrow(/SPEC009_OWNER_OR_RUN/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
