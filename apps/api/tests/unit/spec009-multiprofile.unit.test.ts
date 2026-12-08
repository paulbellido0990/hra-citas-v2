import { describe, expect, it } from 'vitest';
import { buildEmitEvent, buildFinEvent } from '../load/spec009-ledger.js';
import type { LedgerEvent } from '../load/spec009-ledger.js';
import { evaluateProfileLedger } from '../load/spec009-evaluator.js';

const start = Date.parse('2026-12-04T12:00:00Z');
const end = '2026-12-04T12:30:00Z';
function ledger(operations: string[], statuses?: number[]): LedgerEvent[] {
  return operations.flatMap((operationId, i) => {
    const status = statuses?.[i] ?? (operationId === 'confirmOwnAppointment' ? 201 : 200);
    const mutation = [
      'confirmOwnAppointment',
      'rescheduleOwnAppointment',
      'cancelOwnAppointment',
      'updateSpecialty',
    ].includes(operationId);
    const emit = buildEmitEvent({
      runId: 'run',
      actorOpaque: 'actor-' + i,
      ordinal: 1,
      operationId,
      category: mutation
        ? 'M'
        : operationId.includes('Own') || operationId === 'getPatientPortalSummary'
          ? 'P'
          : 'F',
      instanceId: 'api',
      emittedMs: start + i,
    });
    const fin = buildFinEvent({
      runId: 'run',
      actorOpaque: 'actor-' + i,
      ordinal: 1,
      emittedMs: start + i,
      finishedMs: start + i + 10,
      operationalOutcome:
        status === 409 ? 'CONFLICT' : status === 200 || status === 201 ? 'SUCCESS' : 'SATURATION',
      acceptanceClass:
        status === 409 ? 'LEGITIMATE_CONFLICT' : status === 200 || status === 201 ? 'SUCCESS' : 'S',
      httpOutcome: { status, complete: true },
    });
    return [emit, fin];
  });
}
function options(profile = 'B', purpose = 'bounded') {
  return {
    profile,
    purpose,
    configurationProfile: profile,
    recordedProfile: profile,
    immutable: true,
    windowStartUtc: new Date(start).toISOString(),
    windowCutUtc: end,
    clock: { accredited: true, maxDriftMs: 0, jumped: false, regressed: false },
  };
}
describe('T077/T095 profile-aware evaluation; bounded evidence never accredits capacity', () => {
  it.each(['A', 'B', 'D', 'E', 'F', 'G', 'H', 'Stress3000', 'Demand800'])(
    'does not apply C A1 to %s',
    (profile) => {
      const result = evaluateProfileLedger(ledger(['listActiveSpecialties']), options(profile));
      expect(result.invalidationReasons).not.toContain('MIX_OUT_OF_TOLERANCE');
      expect(result.capacityAccredited).toBe(false);
      expect(result.profileOutcome).not.toBe('APPROVED');
    },
  );
  it('applies the unchanged integer A1 only to C acceptance, retaining bounded mix observations', () => {
    const events = ledger(['listActiveSpecialties']);
    expect(evaluateProfileLedger(events, options('C', 'acceptance')).invalidationReasons).toContain(
      'MIX_OUT_OF_TOLERANCE',
    );
    const bounded = evaluateProfileLedger(events, options('C'));
    expect(bounded.mix.valid).toBe(false);
    expect(bounded.invalidationReasons).not.toContain('MIX_OUT_OF_TOLERANCE');
    expect(bounded.profileOutcome).toBe('NOT_EVALUATED');
  });
  it.each([
    { profile: 'unknown' },
    { profile: undefined },
    { configurationProfile: 'A' },
    { recordedProfile: 'A' },
    { immutable: false },
    { purpose: 'anything' },
  ])('invalidates unknown, unbound or discordant identity %j', (change) => {
    expect(
      evaluateProfileLedger(ledger(['listActiveSpecialties']), { ...options(), ...change })
        .executionOutcome,
    ).toBe('INVALID');
  });
  it('preserves missing FIN, dropped iterations, clock and durable violations across profiles', () => {
    for (const profile of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'Stress3000', 'Demand800']) {
      const op = ['D', 'E'].includes(profile) ? 'confirmOwnAppointment' : 'listActiveSpecialties';
      const events = ledger([op]);
      events.pop();
      const result = evaluateProfileLedger(events, { ...options(profile), droppedIterations: 1 });
      expect(result.censoredCount).toBe(1);
      expect(result.counts.T).toBe(1);
      expect(result.invalidationReasons).toContain('DROPPED_ITERATIONS');
      expect(result.executionOutcome).not.toBe('APPROVED');
      const bad = ledger([op]);
      bad.push({
        type: 'RECONCILE',
        attemptId: bad[0]!.attemptId,
        reconciledAtUtc: end,
        durableOutcome: 'INTEGRITY_VIOLATION',
      });
      expect(evaluateProfileLedger(bad, options(profile)).executionOutcome).toBe('FAILED');
    }
  });
  it('checks D one winner/rest conflicts and E no artificial conflicts', () => {
    const events = ledger(['confirmOwnAppointment', 'confirmOwnAppointment'], [201, 409]);
    expect(evaluateProfileLedger(events, options('D')).executionOutcome).toBe('APPROVED');
    expect(evaluateProfileLedger(events, options('E')).executionOutcome).toBe('FAILED');
    expect(
      evaluateProfileLedger(
        ledger(['confirmOwnAppointment', 'confirmOwnAppointment']),
        options('D'),
      ).executionOutcome,
    ).toBe('FAILED');
  });
  it('preserves B p95 <=500ms and A strict catalog <800ms', () => {
    const events = ledger(['listActiveSpecialties']);
    if (events[1]?.type === 'FIN') events[1].elapsedObservedMs = 800;
    expect(evaluateProfileLedger(events, options('B', 'acceptance')).criteria.latency!.status).toBe(
      'FAILED',
    );
    expect(evaluateProfileLedger(events, options('A', 'acceptance')).criteria.latency!.status).toBe(
      'FAILED',
    );
  });
  it('G retains exact 50/10/40 and 90% hits, net SQL, freshness and expiration requirements', () => {
    const events = ledger([
      ...Array(5).fill('listActiveSpecialties'),
      'listActiveConsultationRooms',
      ...Array(4).fill('listAvailability'),
    ]);
    const good = {
      ...options('G', 'acceptance'),
      evidence: {
        g: {
          eligible: 10,
          hits: 9,
          sqlOff: 20,
          sqlWarm: 10,
          offEligible: 10,
          warmSeconds: 300,
          offSeconds: 300,
          sqlByOperation: [1, 2, 3].map(() => ({ off: 5, warm: 3 })),
          stale: 0,
          expired: 0,
          republishedOld: 0,
          semanticMismatches: 0,
          phases: ['off', 'cold', 'warm'],
        },
      },
    };
    const result = evaluateProfileLedger(events, good);
    expect(result.criteria.gMix!.status).toBe('PASSED');
    expect(result.criteria.cache!.status).toBe('PASSED');
    expect(
      evaluateProfileLedger(events, { ...good, evidence: { g: { ...good.evidence.g, hits: 8 } } })
        .criteria.cache!.status,
    ).toBe('FAILED');
    expect(evaluateProfileLedger(events.slice(0, -2), good).criteria.gMix!.status).toBe('FAILED');
    const nonComparable = {
      ...good.evidence.g,
      fixedSet: [2, 1, 5],
      vus: 100,
      mutationIntervalSeconds: 60,
      coldSeconds: 300,
      invalidationsExpirationsIncluded: true,
      sameDataDemand: false,
    };
    expect(
      evaluateProfileLedger(events, { ...good, evidence: { g: nonComparable } }).criteria
        .cacheProtocol!.status,
    ).toBe('FAILED');
    for (const change of [
      { sqlWarm: 20 },
      { stale: 1 },
      { expired: 1 },
      { republishedOld: 1 },
      { semanticMismatches: 1 },
    ]) {
      expect(
        evaluateProfileLedger(events, {
          ...good,
          evidence: { g: { ...good.evidence.g, ...change } },
        }).criteria.cache!.status,
      ).toBe('FAILED');
    }
    expect(evaluateProfileLedger(events, options('G', 'acceptance')).profileOutcome).toBe(
      'INCOMPLETE',
    );
  });
  it.each([
    { change: {}, valid: true },
    { change: { tG: 2002 }, valid: false },
    { change: { tR: 330002 }, valid: false },
    { change: { faultDurationMs: 299999 }, valid: false },
    { change: { continuitySaturation: 1 }, valid: false },
    { change: { redisFailures: [{ t0: 0, t1: 1001 }] }, valid: false },
    { change: { probes: [{ healthStatus: 200, readyStatus: 200, readyMs: 5001 }] }, valid: false },
  ])(
    'H preserves 1s/2s/30s, five-minute fault and readiness 5s bounds: %j',
    ({ change, valid }) => {
      const h = {
        faultDurationMs: 300000,
        tD: 1,
        tG: 2001,
        tS: 300001,
        tR: 330001,
        redisFailures: [{ t0: 0, t1: 1000 }],
        probes: [{ healthStatus: 200, readyStatus: 200, readyMs: 5000 }],
        bothInstancesRecovered: true,
        continuityVus: 100,
        overloadVus: 2000,
        separateScenarios: true,
        continuityFailures: 0,
        continuitySaturation: 0,
        continuitySuccesses: 1,
        ...change,
      };
      expect(
        evaluateProfileLedger(ledger(['listActiveSpecialties']), {
          ...options('H', 'acceptance'),
          evidence: { h },
        }).criteria.recovery!.status,
      ).toBe(valid ? 'PASSED' : 'FAILED');
    },
  );
  it('reports diagnostic saturation without a C error-budget SLO, preserving S', () => {
    const result = evaluateProfileLedger(
      ledger(['listActiveSpecialties'], [503]),
      options('Stress3000', 'acceptance'),
    );
    expect(result.profileOutcome).toBe('DIAGNOSTIC');
    expect(result.counts.S).toBe(1);
    expect(result.failureRate.valid).toBe(false);
    expect(result.failureRateApplied).toBe(false);
    expect(result.capacityAccredited).toBe(false);
  });
  it.each(['Stress3000', 'Demand800'])(
    'never accredits capacity from %s diagnostics',
    (profile) => {
      const result = evaluateProfileLedger(
        ledger(['listActiveSpecialties']),
        options(profile, 'acceptance'),
      );
      expect(result.profileOutcome).toBe('DIAGNOSTIC');
      expect(result.capacityAccredited).toBe(false);
    },
  );
});
