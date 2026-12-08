import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const harnessScript = resolve(repoRoot, 'scripts/performance/spec009.ps1');

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

function makeVolumeManifest(
  runDirectory: string,
  runId: string,
  owner: string,
  volumeFactsOverride: Record<string, unknown> = {},
) {
  const secretFile = join(runDirectory, 'credentials.json');
  const manifest = {
    manifestVersion: 1,
    runId,
    owner,
    codeSha: 'a'.repeat(40),
    configurationSha: 'b'.repeat(64),
    runDirectory,
    secretFile,
    environment: {
      NODE_ENV: 'test',
      source: 'explicit',
      loadDotEnv: false,
    },
    topology: {
      instances: 1,
    },
    phases: {
      warmupSeconds: 0,
    },
    windows: {
      startUtc: '2026-12-04T00:00:00Z',
      cutUtc: '2026-12-04T00:10:00Z',
    },
    clock: {
      source: 'system-monotonic-utc',
      resolutionMs: 1,
    },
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
        port: 54321,
        database: `hra_test_spec009_${runId.replaceAll('-', '')}`,
        container: `spec009-${runId}-pg`,
      },
      redis: {
        runId,
        owner,
        exclusive: true,
        incarnation: randomUUID(),
        host: '127.0.0.1',
        port: 54322,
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
        port: 54323,
      },
    },
    basicFacts: {
      cpuCount: 8,
      memoryBytes: 8 * 1024 ** 3,
      requiredDiskBytes: 2 * 1024 ** 3,
      freeDiskBytes: 50 * 1024 ** 3,
      occupiedPorts: [],
    },
    volumeFacts: {
      targetRows: 100_000,
      sampleFixtureRows: 100,
      bytesPerRowTable: 640,
      bytesPerRowIndex: 384,
      walMultiplier: 3,
      retainedEvidenceBytes: 64 * 1024 ** 2,
      safetyFactor: 2,
      chunkSize: 5_000,
      estimatedSecondsPerChunk: 2,
      maxPrepSeconds: 180,
      freeDiskBytes: 50 * 1024 ** 3,
      availableMemoryBytes: 4 * 1024 ** 3,
      domainRulesVerified: true,
      ...volumeFactsOverride,
    },
  };
  writeFileSync(secretFile, '{}', 'utf8');
  const manifestPath = join(runDirectory, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return manifestPath;
}

describe('T067/T068 Preflight -Stage Volume (I5 stage 2)', () => {
  it('estimates tables, indexes, WAL, chunks and domain rules from bounded small-fixture facts without seeding 100000 rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spec009-vol-ok-'));
    const runId = randomUUID();
    const owner = 'spec009-volume-preflight-test';
    try {
      const manifestPath = makeVolumeManifest(dir, runId, owner);
      const { stdout } = await execFileAsync(
        pwshBinary(),
        [
          '-NoProfile',
          '-File',
          harnessScript,
          '-Mode',
          'Preflight',
          '-Stage',
          'Volume',
          '-Manifest',
          manifestPath,
        ],
        {
          env: { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner },
          timeout: 20_000,
        },
      );
      const parsed = JSON.parse(stdout.trim()) as {
        status: string;
        targetRows: number;
        chunks: number;
        estimatedTableBytes: number;
        estimatedIndexBytes: number;
        estimatedWalBytes: number;
        estimatedTotalBytes: number;
        estimatedPrepSeconds: number;
      };
      expect(parsed.status).toBe('VOLUME_PREFLIGHT_PASS');
      expect(parsed.targetRows).toBe(100_000);
      expect(parsed.chunks).toBe(20);
      expect(parsed.estimatedTableBytes).toBe(100_000 * 640);
      expect(parsed.estimatedIndexBytes).toBe(100_000 * 384);
      expect(parsed.estimatedWalBytes).toBe(100_000 * (640 + 384) * 3);
      expect(parsed.estimatedTotalBytes).toBeGreaterThan(parsed.estimatedWalBytes);
      expect(parsed.estimatedPrepSeconds).toBe(40);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('blocks safely with I4 finalization event when free disk, chunking, or domain rules are insufficient', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spec009-vol-block-'));
    const runId = randomUUID();
    const owner = 'spec009-volume-preflight-block';
    try {
      const manifestPath = makeVolumeManifest(dir, runId, owner, {
        freeDiskBytes: 100 * 1024 ** 2, // 100 MiB — far below required table+index+WAL+evidence
      });
      await expect(
        execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Preflight',
            '-Stage',
            'Volume',
            '-Manifest',
            manifestPath,
          ],
          {
            env: { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner },
            timeout: 20_000,
          },
        ),
      ).rejects.toThrow(/VOLUME_DISK_INSUFFICIENT/);

      const opsPath = join(dir, 'operations.ndjson');
      expect(existsSync(opsPath)).toBe(true);
      const ops = readFileSync(opsPath, 'utf8');
      expect(ops).toContain('PREFLIGHT_VOLUME_BLOCKED');

      // Domain rules failure also blocks without lowering the 100000 row target
      const badRulesDir = mkdtempSync(join(tmpdir(), 'spec009-vol-rules-'));
      try {
        const badRulesManifest = makeVolumeManifest(badRulesDir, runId, owner, {
          domainRulesVerified: false,
        });
        await expect(
          execFileAsync(
            pwshBinary(),
            [
              '-NoProfile',
              '-File',
              harnessScript,
              '-Mode',
              'Preflight',
              '-Stage',
              'Volume',
              '-Manifest',
              badRulesManifest,
            ],
            {
              env: {
                ...process.env,
                NODE_ENV: 'test',
                SPEC009_RUN_ID: runId,
                SPEC009_OWNER: owner,
              },
              timeout: 20_000,
            },
          ),
        ).rejects.toThrow(/VOLUME_DOMAIN_RULES_REQUIRED/);
      } finally {
        rmSync(badRulesDir, { recursive: true, force: true });
      }

      // Reject reducing target below 100000
      const reducedDir = mkdtempSync(join(tmpdir(), 'spec009-vol-min-'));
      try {
        const reducedTargetManifest = makeVolumeManifest(reducedDir, runId, owner, {
          targetRows: 10_000,
        });
        await expect(
          execFileAsync(
            pwshBinary(),
            [
              '-NoProfile',
              '-File',
              harnessScript,
              '-Mode',
              'Preflight',
              '-Stage',
              'Volume',
              '-Manifest',
              reducedTargetManifest,
            ],
            {
              env: {
                ...process.env,
                NODE_ENV: 'test',
                SPEC009_RUN_ID: runId,
                SPEC009_OWNER: owner,
              },
              timeout: 20_000,
            },
          ),
        ).rejects.toThrow(/VOLUME_TARGET_ROWS_MINIMUM/);
      } finally {
        rmSync(reducedDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
