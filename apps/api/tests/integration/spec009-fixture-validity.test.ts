import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  computeMinimumLegalOfferSlots,
  seedSpec009BoundedPerformanceFixture,
  validateLegalOfferMatrix,
} from '../../prisma/seeds/spec009-performance.seed.js';
import { preauthenticateSpec009Actors, renewSpec009Sessions } from '../load/spec009-auth.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import { seedSpec009Actors, startSpec009TwoApis } from '../support/spec009-two-api-fixture.js';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const harnessScript = resolve(repoRoot, 'scripts/performance/spec009.ps1');

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

function makeManifest(
  dir: string,
  runId: string,
  owner: string,
  extra: Record<string, unknown> = {},
) {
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
    topology: { instances: 2 },
    phases: { warmupSeconds: 120, effectiveSeconds: 1800, drainMs: 15000 },
    windows: {
      startUtc: '2026-12-04T12:00:00.000Z',
      cutUtc: '2026-12-04T12:30:00.000Z',
    },
    clock: { accredited: true, maxDriftMs: 2, jumped: false, regressed: false },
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
          port: 54713,
        },
        {
          runId,
          owner,
          exclusive: true,
          incarnation: randomUUID(),
          host: '127.0.0.1',
          port: 54714,
        },
      ],
    },
    basicFacts: {
      cpuCount: 16,
      memoryBytes: 32 * 1024 ** 3,
      requiredDiskBytes: 20 * 1024 ** 3,
      freeDiskBytes: 100 * 1024 ** 3,
      occupiedPorts: [],
    },
    intensiveFacts: {
      serviceHostId: 'svc-host-01',
      generatorHostId: 'gen-host-02',
      serviceCpuCount: 16,
      serviceMemoryBytes: 32 * 1024 ** 3,
      serviceFreeDiskBytes: 100 * 1024 ** 3,
      generatorCpuCount: 8,
      generatorMemoryBytes: 16 * 1024 ** 3,
      generatorFreeDiskBytes: 50 * 1024 ** 3,
      generatorCpuPct: 45,
      generatorRamPct: 50,
      generatorSwapBytes: 0,
      pgMaxConnections: 80,
      targetUsers: 3000,
      activeDurationSeconds: 3600,
      plannedOfferSlots: 1_000_000,
      slotMinutes: 20,
      amSlotsPerShift: 12,
      pmSlotsPerShift: 9,
      horizonDays: 30,
      mondayToSaturdayOnly: true,
      patientSpecialtyDayUnique: true,
      fictitiousHashesAllowed: false,
      capacityInflationAllowed: false,
    },
    readyFacts: {
      profile: 'C',
      activeSessionsCount: 3000,
      expiredSessionsCount: 0,
      availableOfferSlots: 1_000_000,
      requiredOfferSlots: 900_000,
      bootstrapGenerations: 67,
      bootstrapGuardSlots: 4,
      guardsClean: true,
      clockAccredited: true,
      manifestImmutable: true,
      fictitiousHashesDetected: 0,
    },
    ...extra,
  };
  const manifestPath = join(dir, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
  return manifestPath;
}

describe('T080/T081/T082/T083 Preflight Intensive/Ready, legal offer matrix, bounded seed & public auth', () => {
  it('enforces Preflight -Stage Intensive and -Stage Ready contracts and blocks safely on insufficient infrastructure or invalid fixtures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spec009-int-ok-'));
    const runId = randomUUID();
    const owner = 'spec009-intensive-test';
    try {
      const okManifest = makeManifest(dir, runId, owner);
      const { stdout: intOut } = await execFileAsync(
        pwshBinary(),
        [
          '-NoProfile',
          '-File',
          harnessScript,
          '-Mode',
          'Preflight',
          '-Stage',
          'Intensive',
          '-Manifest',
          okManifest,
        ],
        {
          env: { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner },
          timeout: 20_000,
        },
      );
      expect(JSON.parse(intOut.trim()).status).toBe('INTENSIVE_PREFLIGHT_PASS');

      const { stdout: readyOut } = await execFileAsync(
        pwshBinary(),
        [
          '-NoProfile',
          '-File',
          harnessScript,
          '-Mode',
          'Preflight',
          '-Stage',
          'Ready',
          '-Manifest',
          okManifest,
        ],
        {
          env: { ...process.env, NODE_ENV: 'test', SPEC009_RUN_ID: runId, SPEC009_OWNER: owner },
          timeout: 20_000,
        },
      );
      expect(JSON.parse(readyOut.trim()).status).toBe('READY_PREFLIGHT_PASS');

      // Same service & generator host -> blocked
      const sameHostDir = mkdtempSync(join(tmpdir(), 'spec009-int-same-'));
      try {
        const m = makeManifest(sameHostDir, runId, owner, {
          intensiveFacts: {
            serviceHostId: 'single-host',
            generatorHostId: 'single-host',
            serviceCpuCount: 16,
            serviceMemoryBytes: 32 * 1024 ** 3,
            serviceFreeDiskBytes: 100 * 1024 ** 3,
            generatorCpuCount: 8,
            generatorMemoryBytes: 16 * 1024 ** 3,
            generatorFreeDiskBytes: 50 * 1024 ** 3,
            generatorCpuPct: 45,
            generatorRamPct: 50,
            generatorSwapBytes: 0,
            pgMaxConnections: 80,
            targetUsers: 3000,
            activeDurationSeconds: 3600,
            plannedOfferSlots: 1_000_000,
            slotMinutes: 20,
            amSlotsPerShift: 12,
            pmSlotsPerShift: 9,
            horizonDays: 30,
            mondayToSaturdayOnly: true,
            patientSpecialtyDayUnique: true,
            fictitiousHashesAllowed: false,
            capacityInflationAllowed: false,
          },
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
              'Intensive',
              '-Manifest',
              m,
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
        ).rejects.toThrow(/INTENSIVE_SEPARATE_HOSTS_REQUIRED/);
        expect(readFileSync(join(sameHostDir, 'operations.ndjson'), 'utf8')).toContain(
          'PREFLIGHT_INTENSIVE_BLOCKED',
        );
      } finally {
        rmSync(sameHostDir, { recursive: true, force: true });
      }

      // Expired sessions or exhausted offer -> Ready blocked
      const badReadyDir = mkdtempSync(join(tmpdir(), 'spec009-ready-bad-'));
      try {
        const m = makeManifest(badReadyDir, runId, owner, {
          readyFacts: {
            profile: 'C',
            activeSessionsCount: 3000,
            expiredSessionsCount: 2,
            availableOfferSlots: 1_000_000,
            requiredOfferSlots: 900_000,
            bootstrapGenerations: 67,
            bootstrapGuardSlots: 4,
            guardsClean: true,
            clockAccredited: true,
            manifestImmutable: true,
            fictitiousHashesDetected: 0,
          },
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
              'Ready',
              '-Manifest',
              m,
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
        ).rejects.toThrow(/READY_EXPIRED_SESSIONS/);
      } finally {
        rmSync(badReadyDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 45_000);

  it('validates legal offer sizing formula (>=1000000 for V=3000, D=3600) and runs bounded seed + real public HTTP login/CSRF auth without fictitious hashes', async () => {
    // Formula check: ceil(3000 * 3600 * 2/30 * 1.25) = 900,000 -> floor 1,000,000 for V=3000
    expect(computeMinimumLegalOfferSlots(3000, 3600)).toBe(1_000_000);
    expect(computeMinimumLegalOfferSlots(100, 300)).toBe(2500);
    expect(
      validateLegalOfferMatrix({
        targetUsers: 3000,
        activeDurationSeconds: 3600,
        plannedOfferSlots: 1_000_000,
        slotMinutes: 20,
        amSlotsPerShift: 12,
        pmSlotsPerShift: 9,
        horizonDays: 30,
        mondayToSaturdayOnly: true,
        patientSpecialtyDayUnique: true,
      }).valid,
    ).toBe(true);
    expect(
      validateLegalOfferMatrix({
        targetUsers: 3000,
        activeDurationSeconds: 3600,
        plannedOfferSlots: 500_000, // insufficient!
        slotMinutes: 20,
        amSlotsPerShift: 12,
        pmSlotsPerShift: 9,
        horizonDays: 30,
        mondayToSaturdayOnly: true,
        patientSpecialtyDayUnique: true,
      }).valid,
    ).toBe(false);

    // Bounded TEST fixture seed (Argon2 real + triggers active + 67+4 bootstrap) + real public HTTP login/CSRF
    await withSpec009GenerationDatabase(
      async (f) => {
        const sessionDir = mkdtempSync(join(tmpdir(), 'spec009-auth-sessions-'));
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          prepare: async () => {
            await seedSpec009Actors(f, 2);
          },
        });
        try {
          const seeded = await seedSpec009BoundedPerformanceFixture(f.connection, f.runId, {
            patientCount: 3,
            chunkSize: 2,
            privilegedActors: true,
            legalOfferSlotsTarget: 42,
          });
          expect(seeded.patients).toHaveLength(3);
          expect(seeded.privileged).toHaveLength(2);
          expect(seeded.privileged.map((a) => a.role).sort()).toEqual([
            'ADMIN_SEGURIDAD',
            'ADMISION_HRA',
          ]);
          expect(seeded.legalOffer.totalSlots).toBeGreaterThanOrEqual(42);
          expect(seeded.legalOffer.amSlots).toBeGreaterThanOrEqual(12);
          expect(seeded.legalOffer.pmSlots).toBeGreaterThanOrEqual(9);
          expect(seeded.legalOffer.slotMinutes).toBe(20);
          expect(seeded.legalOffer.sundaySlots).toBe(0);
          expect(seeded.partitions).toHaveLength(3);
          expect(seeded.partitions.every((part) => part.slotIds.length >= 2)).toBe(true);
          expect(seeded.bootstrapGenerations).toBe(67);
          expect(seeded.bootstrapGuardSlots).toBe(4);
          // Every hash must be real Argon2id (never fictitious)
          for (const p of [...seeded.patients, ...seeded.privileged]) {
            expect(p.passwordHashPrefix).toBe('$argon2id$');
          }

          // Reject session file inside repository
          await expect(
            preauthenticateSpec009Actors({
              apiBaseUrls: apis.instances.map((i) => i.url),
              origin: apis.instances[0]!.origin ?? apis.instances[0]!.url,
              actors: seeded.patients.slice(0, 1),
              outputPath: join(repoRoot, 'illegal-sessions.json'),
              repoRoot,
            }),
          ).rejects.toThrow(/SPEC009_EXTERNAL_SESSION_FILE_REQUIRED/);

          // Real public HTTP pre-authentication via POST /api/v1/auth/login + CSRF + real TOTP MFA for privileged actors
          const sessionFile = join(sessionDir, 'sessions.json');
          const authed = await preauthenticateSpec009Actors({
            apiBaseUrls: apis.instances.map((i) => i.url),
            origin: apis.instances[0]!.origin ?? apis.instances[0]!.url,
            actors: [
              ...seeded.patients.map((p) => ({
                actorOpaque: p.actorOpaque,
                email: p.email,
                password: p.password,
                privileged: false,
              })),
              ...seeded.privileged.map((a) => ({
                actorOpaque: a.actorOpaque,
                email: a.email,
                password: a.password,
                privileged: true,
              })),
            ],
            outputPath: sessionFile,
            repoRoot,
          });
          expect(authed.sessions).toHaveLength(5);
          expect(existsSync(sessionFile)).toBe(true);
          for (const s of authed.sessions) {
            expect(s.cookie).toContain('hra_sid=');
            expect(s.csrfToken.length).toBeGreaterThan(10);
          }

          const admSession = authed.sessions.find((s) => s.actorOpaque.includes('admision'))!;
          expect(admSession.mfaVerified).toBe(true);
          expect(admSession.totpSecret?.length).toBeGreaterThanOrEqual(16);

          // Verify MFA-authenticated privileged actor can access MFA-protected diagnostics endpoint
          const diagRes = await fetch(
            `${apis.instances[0]!.url}/api/v1/admin/observability/metrics`,
            {
              headers: {
                cookie: admSession.cookie,
                accept: 'application/vnd.hra.performance.v1+json',
              },
              signal: AbortSignal.timeout(5000),
            },
          );
          expect(diagRes.status).toBe(200);

          // Verify seeded legal offer slots are genuinely bookable via public GET /api/v1/scheduling/availability
          const patientSession = authed.sessions[0]!;
          const availRes = await fetch(
            `${apis.instances[1]!.url}/api/v1/scheduling/availability?limit=100`,
            {
              headers: { cookie: patientSession.cookie },
              signal: AbortSignal.timeout(5000),
            },
          );
          expect(availRes.status).toBe(200);
          const availBody = (await availRes.json()) as { items: unknown[]; total: number };
          expect(availBody.total).toBeGreaterThanOrEqual(42);
          expect(availBody.items.length).toBeGreaterThanOrEqual(42);

          // Verify session renewal outside business mix (re-authenticating patient cleanly)
          const renewed = await renewSpec009Sessions({
            apiBaseUrls: apis.instances.map((i) => i.url),
            origin: apis.instances[0]!.origin ?? apis.instances[0]!.url,
            actors: seeded.patients.slice(0, 1).map((p) => ({
              actorOpaque: p.actorOpaque,
              email: p.email,
              password: p.password,
              privileged: false,
            })),
            existingSessions: [patientSession],
            outputPath: sessionFile,
            repoRoot,
            forceRenew: true,
          });
          expect(renewed.renewedCount).toBe(1);
          expect(renewed.sessions[0]!.cookie).not.toBe(patientSession.cookie);
        } finally {
          rmSync(sessionDir, { recursive: true, force: true });
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120_000);
});
