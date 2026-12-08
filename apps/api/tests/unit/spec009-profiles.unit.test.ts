import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';

const { mockGet, mockPost, mockPatch } = vi.hoisted(() => ({
  mockGet: vi.fn((url: string) => {
    if (url.includes('/health')) return { status: 200, body: '{"status":"ok"}' };
    if (url.includes('/ready')) return { status: 200, body: '{"status":"ready"}' };
    return { status: 200, body: '{"items":[]}' };
  }),
  mockPost: vi.fn((url: string) => {
    if (url.endsWith('/reschedule')) {
      return {
        status: 200,
        body: '{"appointmentId":"11111111-1111-4111-8111-111111111111","version":2}',
        headers: {},
      };
    }
    if (url.endsWith('/cancel')) {
      return {
        status: 200,
        body: '{"appointmentId":"11111111-1111-4111-8111-111111111111","version":3}',
        headers: {},
      };
    }
    return {
      status: 201,
      body: '{"appointmentId":"11111111-1111-4111-8111-111111111111","version":1}',
      headers: {},
    };
  }),
  mockPatch: vi.fn(() => ({
    status: 200,
    body: '{"id":"22222222-2222-4222-8222-222222222222","version":2}',
    headers: {},
  })),
}));

vi.mock('k6', () => ({ sleep: vi.fn() }));
vi.mock('k6/http', () => ({
  default: {
    get: mockGet,
    post: mockPost,
    patch: mockPatch,
  },
}));

import { PROFILE_A_CONTRACT, runBooking, runCatalogs } from '../load/spec009-baseline.k6.js';
import runNavigationB, { PROFILE_B_CONTRACT } from '../load/spec009-navigation.k6.js';
import runContentionD, {
  PROFILE_D_CONTRACT,
  runIdempotentReplay,
} from '../load/spec009-contention.k6.js';
import runIndependentE, { PROFILE_E_CONTRACT } from '../load/spec009-independent-slots.k6.js';
import runCacheG, {
  PROFILE_G_CONTRACT,
  runScheduledMutation,
} from '../load/spec009-cache-efficiency.k6.js';
import runFaultH, {
  PROFILE_H_CONTRACT,
  options as faultHOptions,
  runProbes,
} from '../load/spec009-cache-fault.k6.js';
import runCapacityC, {
  PROFILE_C_CONTRACT,
  deterministicPauseSeconds,
  resetCapacityActorState,
} from '../load/spec009-capacity.k6.js';
import { PROFILE_STRESS3000_CONTRACT } from '../load/spec009-stress.k6.js';
import { PROFILE_DEMAND800_CONTRACT } from '../load/spec009-demand.k6.js';
import { evaluateMixExact } from '../load/spec009-ledger.js';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const harnessScript = resolve(repoRoot, 'scripts/performance/spec009.ps1');
const compareScript = resolve(repoRoot, 'scripts/performance/spec009-compare.ps1');

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

function makeRunManifest(
  dir: string,
  runId: string,
  owner: string,
  readyOverride: Record<string, unknown> = {},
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
    phases: { warmupSeconds: 1, effectiveSeconds: 10, drainMs: 1000 },
    windows: {
      startUtc: '2026-12-04T12:00:00.000Z',
      cutUtc: '2026-12-04T12:05:00.000Z',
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
        port: 54721,
        database: `hra_test_spec009_${runId.replaceAll('-', '')}`,
        container: `spec009-${runId}-pg`,
      },
      redis: {
        runId,
        owner,
        exclusive: true,
        incarnation: randomUUID(),
        host: '127.0.0.1',
        port: 54722,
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
          port: 54723,
        },
        {
          runId,
          owner,
          exclusive: true,
          incarnation: randomUUID(),
          host: '127.0.0.1',
          port: 54724,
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
    readyFacts: {
      profile: 'C',
      activeSessionsCount: 4,
      expiredSessionsCount: 0,
      availableOfferSlots: 42,
      requiredOfferSlots: 20,
      bootstrapGenerations: 67,
      bootstrapGuardSlots: 4,
      guardsClean: true,
      clockAccredited: true,
      manifestImmutable: true,
      fictitiousHashesDetected: 0,
      ...readyOverride,
    },
  };
  const manifestPath = join(dir, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
  return manifestPath;
}

describe('T084/T095 contract validation of all 10 SPEC-009 runners (A-H, Stress3000, Demand800) & Mode Run', () => {
  it('verifies all 10 runner contracts and HTTP dispatch shapes with mocks, separately from T095 live evidence', () => {
    const scripts = [
      'apps/api/tests/load/spec009-baseline.k6.js',
      'apps/api/tests/load/spec009-navigation.k6.js',
      'apps/api/tests/load/spec009-contention.k6.js',
      'apps/api/tests/load/spec009-independent-slots.k6.js',
      'apps/api/tests/load/spec009-cache-efficiency.k6.js',
      'apps/api/tests/load/spec009-cache-fault.k6.js',
      'apps/api/tests/load/spec009-capacity.k6.js',
      'apps/api/tests/load/spec009-stress.k6.js',
      'apps/api/tests/load/spec009-demand.k6.js',
      'scripts/performance/spec009-compare.ps1',
      'scripts/performance/spec009-faults.ps1',
      'scripts/performance/spec009-fixtures.ps1',
    ];
    for (const rel of scripts) {
      expect(existsSync(resolve(repoRoot, rel)), rel).toBe(true);
    }

    expect(PROFILE_A_CONTRACT).toMatchObject({
      profile: 'A',
      requiresReadyPreflight: true,
      mutualExclusionRequired: true,
      bookingWarmupSeconds: 30,
      gapSeconds: 5,
      bookingSteadySeconds: 180,
      bookingPauseSeconds: 1.25,
      catalogsVus: 10,
      catalogsSeconds: 180,
    });
    expect(PROFILE_B_CONTRACT).toMatchObject({
      profile: 'B',
      requiresReadyPreflight: true,
      durationSeconds: 300,
      perOperationPercentiles: true,
      maxP95Ms: 500,
    });
    expect(PROFILE_D_CONTRACT).toMatchObject({
      profile: 'D',
      requiresReadyPreflight: true,
      minContenders: 100,
      initialRetries: 0,
      separateIdempotentReplay: true,
      observableBarrier: true,
    });
    expect(PROFILE_E_CONTRACT).toMatchObject({
      profile: 'E',
      requiresReadyPreflight: true,
      disjointSlotTargets: [100, 500],
      repetitions: 3,
    });
    expect(PROFILE_G_CONTRACT).toMatchObject({
      profile: 'G',
      requiresReadyPreflight: true,
      phases: ['off', 'cold', 'warm'],
      phaseDurationSeconds: 300,
      vus: 100,
      mixPct: { specialties: 50, rooms: 10, offer: 40 },
      fixedSet: { specialtyPages: 2, roomPages: 1, offerQueries: 5 },
      mutationIntervalSeconds: 60,
      keepExpirationsInDenominator: true,
    });
    expect(PROFILE_H_CONTRACT).toMatchObject({
      profile: 'H',
      requiresReadyPreflight: true,
      minFaultDurationSeconds: 300,
      continuityVus: 100,
      overloadVus: 2000,
      ownedRedisOnly: true,
    });
    expect(faultHOptions.scenarios).toHaveProperty('continuity_100vu');
    expect(faultHOptions.scenarios).toHaveProperty('overload_2000vu');
    expect(PROFILE_C_CONTRACT).toMatchObject({
      profile: 'C',
      requiresReadyPreflight: true,
      mutualExclusionRequired: true,
      macrocycle: { F: 21, P: 6, M: 3 },
      progressionVus: [100, 500, 1000, 1500, 2000],
      minEffectiveSeconds: 1800,
      pauseRangeSeconds: [1, 3],
      repetitions: 3,
      alternateApiByOrdinal: true,
      useHttpReqFailedForTS: false,
      mutableSharedArrayCounters: false,
    });
    expect(PROFILE_STRESS3000_CONTRACT).toMatchObject({
      profile: 'Stress3000',
      requiresReadyPreflight: true,
      rampUpSeconds: 30,
      peakVus: 3000,
      holdSeconds: 300,
      rampDownSeconds: 60,
      recoverySeconds: 30,
      exploratoryOnly: true,
      claimsCapacity3000: false,
    });
    expect(PROFILE_DEMAND800_CONTRACT).toMatchObject({
      profile: 'Demand800',
      requiresReadyPreflight: true,
      arrivalRatePerSecond: 800,
      durationSeconds: 300,
      diagnosticOnly: true,
      replacesProfileC: false,
    });

    // Deterministic pause stays strictly in [1, 3] seconds
    for (let vu = 1; vu <= 20; vu++) {
      for (let iter = 0; iter < 30; iter++) {
        const pause = deterministicPauseSeconds(2026009, vu, iter);
        expect(pause).toBeGreaterThanOrEqual(1);
        expect(pause).toBeLessThanOrEqual(3);
      }
    }

    const runId = '11111111-1111-4111-8111-111111111111';
    const baseData = {
      runId,
      apiBaseUrls: ['http://127.0.0.1:49152', 'http://127.0.0.1:49153'],
      instanceIds: ['inst-0', 'inst-1'],
      origin: 'http://127.0.0.1:49152',
      cookie: 'hra_sid=test',
      csrfToken: 'csrf-test',
      actors: [
        {
          actorOpaque: 'actor-1',
          cookie: 'hra_sid=test',
          csrfToken: 'csrf-test',
          idempotencyKey: 'idem-key-1',
          slotIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'],
        },
      ],
      targetSlotId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      disjointSlots: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'],
    };

    // Profile A: runBooking MUST send real POST /api/v1/appointments (not GET specialties!)
    mockGet.mockClear();
    mockPost.mockClear();
    (globalThis as Record<string, unknown>).__VU = 1;
    (globalThis as Record<string, unknown>).__ITER = 0;
    (globalThis as Record<string, unknown>).__ENV = {};
    const aBook = runBooking(baseData);
    expect(aBook.emit).toMatchObject({
      type: 'EMIT',
      operationId: 'confirmOwnAppointment',
      category: 'M',
    });
    expect(aBook.fin).toMatchObject({ type: 'FIN', acceptanceClass: 'SUCCESS' });
    expect(mockPost).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/appointments'),
      expect.stringContaining('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'),
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-csrf-token': 'csrf-test' }),
      }),
    );
    const aCat = runCatalogs(baseData);
    expect(aCat.emit.category).toBe('F');

    // Profile B: emits EMIT/FIN per operation
    const bStep = runNavigationB(baseData);
    expect(bStep.emit.type).toBe('EMIT');
    expect(bStep.fin.acceptanceClass).toBe('SUCCESS');

    // Profile D: contention + separate idempotent replay
    const dStep = runContentionD(baseData);
    expect(dStep.emit.operationId).toBe('confirmOwnAppointment');
    const dReplay = runIdempotentReplay({
      ...baseData,
      winningActor: baseData.actors[0],
      winningIdempotencyKey: 'idem-win-1',
    });
    expect(dReplay.emit.operationId).toBe('confirmOwnAppointment');

    // Profile E: disjoint slots + explicit fixture defect when slot missing
    const eOk = runIndependentE(baseData);
    expect(eOk.emit.legitimacy.source).toBe('LEGITIMATE');
    const eMissing = runIndependentE({ ...baseData, disjointSlots: [] });
    expect(eMissing.emit.legitimacy.source).toBe('FIXTURE_DEFECT');

    // Profile G: fixed set + scheduled mutation
    const gStep = runCacheG({
      ...baseData,
      specialtyPages: [
        '/api/v1/catalogs/specialties?limit=20',
        '/api/v1/catalogs/specialties?limit=10',
      ],
      roomPages: ['/api/v1/catalogs/consultation-rooms?limit=20'],
      offerPaths: [
        '/api/v1/scheduling/availability?limit=20',
        '/api/v1/scheduling/availability?limit=15',
        '/api/v1/scheduling/availability?limit=10',
        '/api/v1/scheduling/availability?limit=5',
        '/api/v1/scheduling/availability?limit=25',
      ],
    });
    expect(gStep.emit.category).toBe('F');
    const gMut = runScheduledMutation({
      ...baseData,
      mutationSpecialtyId: '22222222-2222-4222-8222-222222222222',
      mutationVersion: 1,
      adminCookie: 'hra_sid=admin',
      adminCsrfToken: 'csrf-admin',
    });
    expect(gMut.emit.category).toBe('M');
    expect(mockPatch).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/admin/specialties/22222222-2222-4222-8222-222222222222'),
      expect.any(String),
      expect.any(Object),
    );

    // Profile H: continuity/overload + independent /health & /ready probes
    const hStep = runFaultH(baseData);
    expect(hStep.emit.type).toBe('EMIT');
    const hProbes = runProbes(baseData);
    expect(hProbes.healthStatus).toBe(200);
    expect(hProbes.readyStatus).toBe(200);

    // Profile C full 30-step macrocycle: REAL POST confirm -> POST reschedule -> POST cancel + exact 21/6/3 mix!
    mockPost.mockClear();
    resetCapacityActorState();
    let fCount = 0;
    let pCount = 0;
    let mCount = 0;
    const seenInstances = new Set<string>();
    for (let iter = 0; iter < 30; iter++) {
      (globalThis as Record<string, unknown>).__ITER = iter;
      const step = runCapacityC(baseData);
      seenInstances.add(step.emit.instanceId);
      if (step.emit.category === 'F') fCount++;
      else if (step.emit.category === 'P') pCount++;
      else if (step.emit.category === 'M') mCount++;
      expect(step.fin.acceptanceClass).toBe('SUCCESS');
    }
    expect(evaluateMixExact(fCount, pCount, mCount).valid).toBe(true);
    expect({ fCount, pCount, mCount }).toEqual({ fCount: 21, pCount: 6, mCount: 3 });
    expect(seenInstances.size).toBe(2);
    const postUrls = mockPost.mock.calls.map((c) => String(c[0]));
    expect(postUrls.some((u) => u.endsWith('/api/v1/appointments'))).toBe(true);
    expect(postUrls.some((u) => u.endsWith('/reschedule'))).toBe(true);
    expect(postUrls.some((u) => u.endsWith('/cancel'))).toBe(true);
  });

  it('enforces Mode Run Preflight Ready, cross-process mutual exclusion lock, and Profile F comparison', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'spec009-mode-run-'));
    const runDir = join(rootDir, 'run-1');
    const lockDir = join(rootDir, 'locks');
    const runId = randomUUID();
    const owner = 'spec009-mode-run-test';
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(runDir, { recursive: true });
      mkdirSync(lockDir, { recursive: true });

      // 1. Mode Run MUST fail if Preflight -Stage Ready fails (e.g. expiredSessionsCount > 0)
      const badManifest = makeRunManifest(runDir, runId, owner, { expiredSessionsCount: 1 });
      await expect(
        execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Run',
            '-Profile',
            'C',
            '-Manifest',
            badManifest,
          ],
          {
            env: {
              ...process.env,
              NODE_ENV: 'test',
              SPEC009_RUN_ID: runId,
              SPEC009_OWNER: owner,
              SPEC009_LOCK_DIR: lockDir,
            },
            timeout: 20_000,
          },
        ),
      ).rejects.toThrow(/READY_EXPIRED_SESSIONS/);

      // 2. Mode Run MUST fail with SPEC009_LAB_MUTUAL_EXCLUSION_LOCKED when another live PID holds lock
      const okManifest = makeRunManifest(runDir, runId, owner);
      const lockFile = join(lockDir, 'spec009-lab.lock');
      writeFileSync(
        lockFile,
        JSON.stringify({
          pid: process.pid,
          runId: randomUUID(),
          profile: 'G',
          acquiredAtUtc: new Date().toISOString(),
        }),
        'utf8',
      );
      await expect(
        execFileAsync(
          pwshBinary(),
          [
            '-NoProfile',
            '-File',
            harnessScript,
            '-Mode',
            'Run',
            '-Profile',
            'C',
            '-Manifest',
            okManifest,
          ],
          {
            env: {
              ...process.env,
              NODE_ENV: 'test',
              SPEC009_RUN_ID: runId,
              SPEC009_OWNER: owner,
              SPEC009_LOCK_DIR: lockDir,
            },
            timeout: 20_000,
          },
        ),
      ).rejects.toThrow(/SPEC009_LAB_MUTUAL_EXCLUSION_LOCKED/);
      rmSync(lockFile, { force: true });

      // 3. Profile F compare script validates Ready + PG_MAX_CONNECTIONS=80 + NO_LOAD_BALANCER and compares 1 vs 2 summaries
      const run1SummaryDir = join(rootDir, 'cmp-1');
      const run2SummaryDir = join(rootDir, 'cmp-2');
      mkdirSync(run1SummaryDir, { recursive: true });
      mkdirSync(run2SummaryDir, { recursive: true });
      writeFileSync(
        join(run1SummaryDir, 'collect-summary.json'),
        JSON.stringify({
          executionOutcome: 'APPROVED',
          cohortCount: 30,
          counts: { SUCCESS: 30, T: 0, S: 0 },
        }),
        'utf8',
      );
      writeFileSync(
        join(run2SummaryDir, 'collect-summary.json'),
        JSON.stringify({
          executionOutcome: 'APPROVED',
          cohortCount: 30,
          counts: { SUCCESS: 30, T: 0, S: 0 },
        }),
        'utf8',
      );
      const { stdout: cmpOut } = await execFileAsync(
        pwshBinary(),
        [
          '-NoProfile',
          '-File',
          compareScript,
          '-Manifest',
          okManifest,
          '-CompareProfile',
          'C',
          '-RunDir1',
          run1SummaryDir,
          '-RunDir2',
          run2SummaryDir,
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
      );
      const cmp = JSON.parse(cmpOut.trim()) as {
        status: string;
        pgMaxConnections: number;
        topologyPolicy: string;
        linearScalingAssumed: boolean;
        comparison: { singleApiCohort: number; twoApiCohort: number };
      };
      expect(cmp.status).toBe('COMPARE_COMPLETED');
      expect(cmp.pgMaxConnections).toBe(80);
      expect(cmp.topologyPolicy).toBe('NO_LOAD_BALANCER');
      expect(cmp.linearScalingAssumed).toBe(false);
      expect(cmp.comparison).toMatchObject({ singleApiCohort: 30, twoApiCohort: 30 });
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  }, 45_000);
});
