import { evaluateRunLedger } from './spec009-ledger.js';

export const PROFILES = Object.freeze([
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'Stress3000',
  'Demand800',
]);
const reads = ['listActiveSpecialties', 'listActiveConsultationRooms', 'listAvailability'];
const mutations = ['confirmOwnAppointment', 'rescheduleOwnAppointment', 'cancelOwnAppointment'];
const finite = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const criterion = (passed, observed) => ({ status: passed ? 'PASSED' : 'FAILED', observed });
const missing = () => ({ status: 'INCOMPLETE' });

// Profile identity is verified against the frozen manifest/configuration and
// append-only RUN_STARTED record by Collect. Never infer a profile from traffic.
export function evaluateProfileLedger(events, options) {
  const { profile, purpose, evidence = {} } = options;
  const acceptance = purpose === 'acceptance';
  const diagnostic = profile === 'Stress3000' || profile === 'Demand800';
  const failureRateApplied = profile === 'A' || profile === 'C';
  const result = evaluateRunLedger(events, {
    ...options,
    enforceA1: profile === 'C' && acceptance,
    enforceFailureRate: failureRateApplied,
  });
  const reasons = [...result.invalidationReasons];
  if (!PROFILES.includes(profile)) reasons.push('PROFILE_UNKNOWN');
  if (profile !== options.configurationProfile || profile !== options.recordedProfile)
    reasons.push('PROFILE_MISMATCH');
  if (options.immutable !== true) reasons.push('PROFILE_NOT_IMMUTABLY_BOUND');
  if (!['bounded', 'acceptance'].includes(purpose)) reasons.push('PROFILE_PURPOSE_UNKNOWN');
  const attempts = result.attempts.filter((a) => a.acceptanceClass !== 'OUTSIDE_C');
  const criteria = {};
  if (!result.cohortCount) reasons.push('EMPTY_COHORT');
  const own = ['getPatientPortalSummary', 'listOwnAppointments'];
  const allowed =
    profile === 'A'
      ? [...reads.slice(0, 2), mutations[0]]
      : profile === 'B'
        ? reads
        : ['D', 'E'].includes(profile)
          ? [mutations[0]]
          : profile === 'G'
            ? [...reads, 'updateSpecialty']
            : [...reads, ...own, ...mutations];
  if (profile !== 'F' && attempts.some((a) => !allowed.includes(a.operationId)))
    reasons.push('PROFILE_OPERATION_MISMATCH');

  // All common dimensions, censoring, T/S, drops and durable violations above
  // remain intact. Specialized conflicts cannot become useful normal bookings.
  if (['A', 'E'].includes(profile)) {
    criteria.normalBookings = criterion(
      attempts.filter((a) => a.category === 'M').every((a) => a.acceptanceClass === 'SUCCESS'),
    );
  }
  if (profile === 'D') {
    const initial = attempts.filter(
      (a) => a.operationId === 'confirmOwnAppointment' && a.ordinal === 1,
    );
    criteria.contention = criterion(
      initial.length >= 2 &&
        initial.filter((a) => a.httpOutcome?.status === 201 && a.acceptanceClass === 'SUCCESS')
          .length === 1 &&
        initial.filter(
          (a) => a.httpOutcome?.status === 409 && a.acceptanceClass === 'LEGITIMATE_CONFLICT',
        ).length ===
          initial.length - 1,
      { initial: initial.length },
    );
  }

  // Full acceptance uses per-operation samples, never averaged percentiles.
  // Bounded runs retain these observations without claiming a full profile.
  const latencies = {};
  for (const operation of new Set(attempts.map((a) => a.operationId))) {
    const samples = attempts
      .filter(
        (a) =>
          a.operationId === operation &&
          a.httpOutcome?.complete &&
          finite(a.elapsedObservedMs) &&
          (!mutations.includes(operation) || a.acceptanceClass === 'SUCCESS'),
      )
      .map((a) => a.elapsedObservedMs)
      .sort((a, b) => a - b);
    if (samples.length) latencies[operation] = samples[Math.ceil(samples.length * 0.95) - 1];
  }
  if (acceptance && ['A', 'B', 'C'].includes(profile)) {
    const expected =
      profile === 'A'
        ? [...reads.slice(0, 2), 'confirmOwnAppointment']
        : profile === 'B'
          ? reads
          : [...reads, 'getPatientPortalSummary', 'listOwnAppointments', ...mutations];
    const observed = Object.fromEntries(expected.map((op) => [op, latencies[op] ?? null]));
    const failures = expected.filter(
      (op) =>
        finite(latencies[op]) &&
        (profile === 'A'
          ? latencies[op] >= (mutations.includes(op) ? 1500 : 800)
          : latencies[op] >
            (profile === 'B' || reads.includes(op) ? 500 : mutations.includes(op) ? 2000 : 800)),
    );
    criteria.latency = failures.length
      ? criterion(false, observed)
      : expected.some((op) => !finite(latencies[op]))
        ? missing()
        : criterion(true, observed);
  }
  if (acceptance && ['A', 'B', 'C', 'G', 'H'].includes(profile)) {
    const expected =
      profile === 'A'
        ? [...reads.slice(0, 2), mutations[0]]
        : profile === 'C'
          ? [...reads, ...own, ...mutations]
          : profile === 'H'
            ? [reads[0]]
            : reads;
    criteria.usefulOperations = expected.some((op) => !attempts.some((a) => a.operationId === op))
      ? missing()
      : criterion(
          expected.every((op) =>
            attempts.some((a) => a.operationId === op && a.acceptanceClass === 'SUCCESS'),
          ),
        );
  }
  if (acceptance && profile === 'C') {
    const c = evidence.c;
    criteria.capacityWindow = !c
      ? missing()
      : criterion(
          finite(c.effectiveSeconds) &&
            c.effectiveSeconds >= 1800 &&
            finite(c.minimumActiveSessions) &&
            c.minimumActiveSessions >= 2000 &&
            c.progression?.join('/') === '100/500/1000/1500/2000' &&
            c.sessionTimelineVerified === true &&
            c.pauseRangeSeconds?.[0] === 1 &&
            c.pauseRangeSeconds?.[1] === 3,
        );
  }
  if (acceptance && ['A', 'B'].includes(profile)) {
    const p = evidence[profile.toLowerCase()];
    criteria.protocol = !p
      ? missing()
      : criterion(
          profile === 'B'
            ? finite(p.effectiveSeconds) && p.effectiveSeconds >= 300 && p.semanticMismatches === 0
            : p.warmupSeconds === 30 &&
                p.warmupVus === 1 &&
                p.gapSeconds === 5 &&
                p.bookingSeconds === 180 &&
                p.bookingVus === 10 &&
                p.pauseSeconds === 1.25 &&
                p.catalogSeconds === 180 &&
                p.catalogVus === 10 &&
                p.offOnComparable === true,
        );
  }
  if (acceptance && profile === 'D') {
    const d = evidence.d;
    criteria.contentionProtocol = !d
      ? missing()
      : criterion(
          criteria.contention.observed.initial >= 100 &&
            d.observableBarrier === true &&
            d.initialRetries === 0 &&
            d.topologies?.includes(1) &&
            d.topologies?.includes(2) &&
            d.separateReplayVerified === true,
        );
  }
  if (acceptance && profile === 'E') {
    const runs = evidence.e?.runs;
    criteria.disjointProtocol = !Array.isArray(runs)
      ? missing()
      : criterion(
          [100, 500].every((slots) =>
            [1, 2].every((instances) =>
              [1, 2, 3].every((repetition) =>
                runs.some(
                  (r) =>
                    r.slots === slots &&
                    r.instances === instances &&
                    r.repetition === repetition &&
                    r.confirmations === slots &&
                    r.conflicts === 0 &&
                    r.integrityViolations === 0 &&
                    r.disjoint === true,
                ),
              ),
            ),
          ),
        );
  }
  if (profile === 'F') {
    const f = evidence.f;
    criteria.comparison = !f
      ? missing()
      : criterion(
          f.realExecutions === true &&
            f.instances?.join('/') === '1/2' &&
            f.equalDemand === true &&
            f.pgMaxConnections === 80 &&
            f.childOutcomes?.every((s) => s === 'APPROVED') &&
            f.childOutcomes.length === 2,
        );
    if (acceptance)
      criteria.comparisonProtocol = !f
        ? missing()
        : criterion(
            ['A', 'C', 'E'].every((p) => f.baseProfiles?.includes(p)) &&
              f.equivalent === true &&
              f.sessionsRevocationWorkersVerified === true &&
              f.resourceMeasurementsVerified === true,
          );
  }
  if (profile === 'G') {
    const counts = reads.map((op) => BigInt(attempts.filter((a) => a.operationId === op).length));
    const n = counts.reduce((a, b) => a + b, 0n);
    const valid =
      n > 0n && 2n * counts[0] === n && 10n * counts[1] === n && 5n * counts[2] === 2n * n;
    criteria.gMix = acceptance
      ? criterion(valid, counts.map(String))
      : { status: 'OBSERVED', observed: counts.map(String), valid };
    if (acceptance) {
      const g = evidence.g;
      const fields = [
        'eligible',
        'hits',
        'sqlOff',
        'sqlWarm',
        'offEligible',
        'warmSeconds',
        'offSeconds',
        'stale',
        'expired',
        'republishedOld',
        'semanticMismatches',
      ];
      criteria.cache =
        !g ||
        !fields.every((k) => finite(g[k])) ||
        !Array.isArray(g.sqlByOperation) ||
        g.sqlByOperation.length !== 3 ||
        !Array.isArray(g.phases)
          ? missing()
          : criterion(
              g.eligible > 0 &&
                Number.isSafeInteger(g.eligible) &&
                Number.isSafeInteger(g.hits) &&
                g.hits <= g.eligible &&
                100n * BigInt(g.hits) >= 90n * BigInt(g.eligible) &&
                g.offEligible === g.eligible &&
                g.eligible === Number(n) &&
                g.sqlWarm < g.sqlOff &&
                g.warmSeconds >= 300 &&
                g.offSeconds === g.warmSeconds &&
                // Preserve the per-operation accounting, including families
                // whose gate overhead rises. No extra per-family savings SLO.
                g.sqlByOperation.every((r) => finite(r.off) && finite(r.warm)) &&
                ['off', 'cold', 'warm'].every((p) => g.phases.includes(p)) &&
                g.stale === 0 &&
                g.expired === 0 &&
                g.republishedOld === 0 &&
                g.semanticMismatches === 0,
            );
      criteria.cacheProtocol = !g
        ? missing()
        : criterion(
            g.fixedSet?.join('/') === '2/1/5' &&
              g.vus === 100 &&
              g.mutationIntervalSeconds === 60 &&
              g.coldSeconds === 300 &&
              g.invalidationsExpirationsIncluded === true &&
              g.sameDataDemand === true,
          );
    }
  }
  if (profile === 'H' && acceptance) {
    const h = evidence.h;
    criteria.recovery =
      !h ||
      ![
        'faultDurationMs',
        'tD',
        'tG',
        'tS',
        'tR',
        'continuityFailures',
        'continuitySaturation',
        'continuitySuccesses',
      ].every((k) => finite(h[k])) ||
      !Array.isArray(h.redisFailures) ||
      !h.redisFailures.length ||
      !Array.isArray(h.probes) ||
      !h.probes.length
        ? missing()
        : criterion(
            h.faultDurationMs >= 300_000 &&
              h.tG >= h.tD &&
              h.tG - h.tD <= 2000 &&
              h.tR >= h.tS &&
              h.tR - h.tS <= 30_000 &&
              h.redisFailures.every(
                (r) => finite(r.t0) && finite(r.t1) && r.t1 >= r.t0 && r.t1 - r.t0 <= 1000,
              ) &&
              h.probes.every(
                (p) =>
                  p.healthStatus === 200 &&
                  p.readyStatus === 200 &&
                  finite(p.readyMs) &&
                  p.readyMs <= 5000,
              ) &&
              h.bothInstancesRecovered === true &&
              h.continuityVus === 100 &&
              h.overloadVus === 2000 &&
              h.separateScenarios === true &&
              h.continuityFailures === 0 &&
              h.continuitySaturation === 0 &&
              Number.isSafeInteger(h.continuitySuccesses) &&
              h.continuitySuccesses > 0,
          );
  }
  if (acceptance && !diagnostic) {
    const r = evidence.reconciliation;
    criteria.reconciliation = !r
      ? missing()
      : criterion(r.integrityOutcome === 'RESOLVED' && r.violations === 0);
  }
  const failed = Object.values(criteria).some((c) => c.status === 'FAILED');
  const incomplete = Object.values(criteria).some((c) => c.status === 'INCOMPLETE');
  let executionOutcome = reasons.length ? 'INVALID' : result.executionOutcome;
  // All T/S observations remain visible. Only A/C have the ratified <1%
  // budget; saturation during stress is not a new capacity SLO.
  if (
    !failureRateApplied &&
    !diagnostic &&
    (result.counts.T > 0 || (['B', 'D', 'E'].includes(profile) && result.counts.S > 0)) &&
    executionOutcome !== 'INVALID'
  )
    executionOutcome = 'FAILED';
  if (failed && executionOutcome !== 'INVALID') executionOutcome = 'FAILED';
  const profileOutcome =
    executionOutcome === 'INVALID' || executionOutcome === 'FAILED'
      ? executionOutcome
      : diagnostic
        ? 'DIAGNOSTIC'
        : !acceptance
          ? 'NOT_EVALUATED'
          : incomplete
            ? 'INCOMPLETE'
            : 'APPROVED';
  return {
    ...result,
    executionOutcome,
    invalidationReasons: [...new Set(reasons)],
    profile,
    purpose,
    profileOutcome,
    capacityAccredited: false,
    failureRateApplied,
    criteria,
    latencies,
  };
}
