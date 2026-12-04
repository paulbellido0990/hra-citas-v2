import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('k6', () => ({ sleep: vi.fn() }));
vi.mock('k6/http', () => ({
  default: {
    get: vi.fn(() => ({ status: 200, body: '{"items":[]}' })),
    post: vi.fn(() => ({ status: 201, body: '{"appointmentId":"a1"}' })),
  },
}));

import { PROFILE_A_CONTRACT } from '../load/spec009-baseline.k6.js';
import { PROFILE_B_CONTRACT } from '../load/spec009-navigation.k6.js';
import { PROFILE_D_CONTRACT } from '../load/spec009-contention.k6.js';
import { PROFILE_E_CONTRACT } from '../load/spec009-independent-slots.k6.js';
import { PROFILE_G_CONTRACT } from '../load/spec009-cache-efficiency.k6.js';
import { PROFILE_H_CONTRACT } from '../load/spec009-cache-fault.k6.js';
import runCapacityC, {
  PROFILE_C_CONTRACT,
  deterministicPauseSeconds,
} from '../load/spec009-capacity.k6.js';
import { PROFILE_STRESS3000_CONTRACT } from '../load/spec009-stress.k6.js';
import { PROFILE_DEMAND800_CONTRACT } from '../load/spec009-demand.k6.js';

const repoRoot = resolve(import.meta.dirname, '../../../..');

describe('T084/T095 contract validation of all 10 SPEC-009 runners (A-H, Stress3000, Demand800)', () => {
  it('verifies all 10 runner artifacts exist and declare required phases, bounds, Ready gate, and isolation locks', () => {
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

    // Bounded runner C execution emits EMIT & FIN with ordinal alternation across 2 APIs
    (globalThis as Record<string, unknown>).__VU = 1;
    (globalThis as Record<string, unknown>).__ITER = 0;
    (globalThis as Record<string, unknown>).__ENV = {};
    const step0 = runCapacityC({
      runId: '11111111-1111-4111-8111-111111111111',
      apiBaseUrls: ['http://127.0.0.1:49152', 'http://127.0.0.1:49153'],
      instanceIds: ['inst-0', 'inst-1'],
      cookie: 'hra_sid=test',
    });
    expect(step0.emit).toMatchObject({ type: 'EMIT', instanceId: 'inst-1' });
    expect(step0.fin).toMatchObject({ type: 'FIN', acceptanceClass: 'SUCCESS' });

    const compareSrc = readFileSync(
      resolve(repoRoot, 'scripts/performance/spec009-compare.ps1'),
      'utf8',
    );
    expect(compareSrc).toContain('PG_MAX_CONNECTIONS');
    expect(compareSrc).toContain('NO_LOAD_BALANCER');
  });
});
