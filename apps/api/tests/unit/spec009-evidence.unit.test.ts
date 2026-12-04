import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  buildMacrocycle21_6_3,
  createLedgerCollector,
  evaluateFailureRateStrict,
  evaluateMixExact,
  evaluateRunLedger,
  validateClockCalibration,
} from '../load/spec009-ledger.js';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const clockScript = resolve(repoRoot, 'scripts/performance/spec009-clock.ps1');

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

describe('T075/T077/T079 A1/A2 exact integer evaluator and append-only EMIT/FIN/RECONCILE ledger', () => {
  it('enforces all quickstart §4 exact integer mix boundaries without floating-point rounding', () => {
    // Valid N=10000 boundary cases
    expect(evaluateMixExact(7000n, 2000n, 1000n).valid).toBe(true);
    expect(evaluateMixExact(6950n, 2000n, 1050n).valid).toBe(true);
    expect(evaluateMixExact(7050n, 2000n, 950n).valid).toBe(true);
    expect(evaluateMixExact(7000n, 1950n, 1050n).valid).toBe(true);
    expect(evaluateMixExact(7000n, 2050n, 950n).valid).toBe(true);

    // Invalid N=10000 boundary cases
    expect(evaluateMixExact(6949n, 2000n, 1051n).valid).toBe(false);
    expect(evaluateMixExact(7051n, 2000n, 949n).valid).toBe(false);
    expect(evaluateMixExact(7000n, 1949n, 1051n).valid).toBe(false);
    expect(evaluateMixExact(7000n, 2051n, 949n).valid).toBe(false);

    // N=0 invalid
    expect(evaluateMixExact(0n, 0n, 0n).valid).toBe(false);

    // Large BigInt & deceptive rounding (69.499% < 69.5% must be invalid)
    expect(evaluateMixExact(694_999n, 200_000n, 105_001n).valid).toBe(false);
    expect(evaluateMixExact(695_000n, 200_000n, 105_000n).valid).toBe(true);
    expect(evaluateMixExact(7_000_000_000_000n, 2_000_000_000_000n, 1_000_000_000_000n).valid).toBe(
      true,
    );

    // Compensation across two invalid runs is forbidden: each run evaluated individually
    const runA = evaluateMixExact(6900n, 2000n, 1100n);
    const runB = evaluateMixExact(7100n, 2000n, 900n);
    expect(runA.valid).toBe(false);
    expect(runB.valid).toBe(false);
    // Even though sum looks 70/20/10, individual runs remain invalid
    expect(runA.valid && runB.valid).toBe(false);
  });

  it('enforces exact 21/6/3 interleaved macrocycle and strict integer failure rate 100*(|T|+|S|) < L', () => {
    const plan = buildMacrocycle21_6_3();
    expect(plan).toHaveLength(30);
    expect(plan.filter((s) => s.category === 'F')).toHaveLength(21);
    expect(plan.filter((s) => s.category === 'P')).toHaveLength(6);
    expect(plan.filter((s) => s.category === 'M')).toHaveLength(3);
    expect(plan.filter((s) => s.operationId === 'listActiveSpecialties')).toHaveLength(15);
    expect(plan.filter((s) => s.operationId === 'listActiveConsultationRooms')).toHaveLength(3);
    expect(plan.filter((s) => s.operationId === 'listAvailability')).toHaveLength(3);
    expect(plan.filter((s) => s.operationId === 'getPatientPortalSummary')).toHaveLength(3);
    expect(plan.filter((s) => s.operationId === 'listOwnAppointments')).toHaveLength(3);
    const mutations = plan.filter((s) => s.category === 'M').map((s) => s.operationId);
    expect(mutations).toEqual([
      'confirmOwnAppointment',
      'rescheduleOwnAppointment',
      'cancelOwnAppointment',
    ]);

    // Strict inequality: 100 * (|T| + |S|) < L
    expect(evaluateFailureRateStrict(0n, 0n, 100n).valid).toBe(true);
    expect(evaluateFailureRateStrict(0n, 0n, 0n).valid).toBe(false);
    expect(evaluateFailureRateStrict(1n, 0n, 100n).valid).toBe(false); // 100 == 100 -> FAIL
    expect(evaluateFailureRateStrict(1n, 0n, 101n).valid).toBe(true); // 100 < 101 -> PASS
    expect(evaluateFailureRateStrict(5n, 5n, 1000n).valid).toBe(false); // 1000 == 1000 -> FAIL
    expect(evaluateFailureRateStrict(5n, 4n, 1000n).valid).toBe(true); // 900 < 1000 -> PASS
  });

  it('deduplicates identical EMIT/FIN/RECONCILE events, rejects discordant duplicates, handles missing/late FIN, and preserves T/S after favorable reconcile', () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const instA = '22222222-2222-4222-8222-222222222222';
    const windowStart = '2026-12-04T12:00:00.000Z';
    const windowCut = '2026-12-04T12:05:00.000Z';
    const collector = createLedgerCollector(runId);

    // 1. EMIT at inclusive start + duplicate identical EMIT -> deduplicated
    const emit1 = {
      type: 'EMIT' as const,
      attemptId: { runId, actorOpaque: 'actor-0001', ordinal: 1 },
      operationId: 'listActiveSpecialties',
      category: 'F' as const,
      instanceId: instA,
      emittedAtUtc: windowStart,
      legitimacy: { legitimate: true, source: 'LEGITIMATE' as const },
      correlationId: '33333333-3333-4333-8333-333333333331',
    };
    expect(collector.append(emit1)).toEqual({ accepted: true, duplicate: false });
    expect(collector.append({ ...emit1 })).toEqual({ accepted: true, duplicate: true });

    // Discordant duplicate for same attemptId -> rejected
    expect(() => collector.append({ ...emit1, operationId: 'listAvailability' })).toThrow(
      /LEDGER_DISCORDANT_DUPLICATE/,
    );

    // 2. FIN arriving AFTER cut for attempt emitted BEFORE cut -> stays IN cohort!
    collector.append({
      type: 'FIN',
      attemptId: emit1.attemptId,
      finishedAtUtc: '2026-12-04T12:05:01.250Z',
      elapsedObservedMs: 301_250,
      operationalOutcome: 'SUCCESS',
      httpOutcome: { status: 200, complete: true },
      acceptanceClass: 'SUCCESS',
    });

    // 3. EMIT at exact exclusive cut -> OUTSIDE cohort!
    collector.append({
      type: 'EMIT',
      attemptId: { runId, actorOpaque: 'actor-0001', ordinal: 2 },
      operationId: 'listActiveSpecialties',
      category: 'F',
      instanceId: instA,
      emittedAtUtc: windowCut,
      legitimacy: { legitimate: true, source: 'LEGITIMATE' },
      correlationId: '33333333-3333-4333-8333-333333333332',
    });

    // 4. Generator crash after EMIT (missing FIN) -> censored as INTERRUPTED / T
    collector.append({
      type: 'EMIT',
      attemptId: { runId, actorOpaque: 'actor-0002', ordinal: 1 },
      operationId: 'confirmOwnAppointment',
      category: 'M',
      instanceId: instA,
      emittedAtUtc: '2026-12-04T12:01:00.000Z',
      legitimacy: { legitimate: true, source: 'LEGITIMATE' },
      correlationId: '33333333-3333-4333-8333-333333333333',
    });

    // 5. Timeout + favorable RECONCILE (commit confirmed) MUST keep T observed!
    const timeoutAttempt = { runId, actorOpaque: 'actor-0003', ordinal: 1 };
    collector.append({
      type: 'EMIT',
      attemptId: timeoutAttempt,
      operationId: 'confirmOwnAppointment',
      category: 'M',
      instanceId: instA,
      emittedAtUtc: '2026-12-04T12:01:10.000Z',
      legitimacy: { legitimate: true, source: 'LEGITIMATE' },
      correlationId: '33333333-3333-4333-8333-333333333334',
      idempotencyDigest: 'c'.repeat(64),
    });
    collector.append({
      type: 'FIN',
      attemptId: timeoutAttempt,
      finishedAtUtc: '2026-12-04T12:01:15.000Z',
      elapsedObservedMs: 5000,
      operationalOutcome: 'TIMEOUT',
      httpOutcome: { status: null, complete: false },
      acceptanceClass: 'T',
    });
    collector.append({
      type: 'RECONCILE',
      attemptId: timeoutAttempt,
      reconciledAtUtc: '2026-12-04T12:06:00.000Z',
      durableOutcome: 'CONFIRMED',
      receiptRef: 'receipt-syn-001',
    });

    // 6. parcial200 (HTTP 200 incomplete body) -> T, never SUCCESS
    const partialAttempt = { runId, actorOpaque: 'actor-0004', ordinal: 1 };
    collector.append({
      type: 'EMIT',
      attemptId: partialAttempt,
      operationId: 'getPatientPortalSummary',
      category: 'P',
      instanceId: instA,
      emittedAtUtc: '2026-12-04T12:02:00.000Z',
      legitimacy: { legitimate: true, source: 'LEGITIMATE' },
      correlationId: '33333333-3333-4333-8333-333333333335',
    });
    collector.append({
      type: 'FIN',
      attemptId: partialAttempt,
      finishedAtUtc: '2026-12-04T12:02:00.120Z',
      elapsedObservedMs: 120,
      operationalOutcome: 'INCOMPLETE',
      httpOutcome: { status: 200, complete: false },
      acceptanceClass: 'T',
    });

    // 7. Saturation 503 -> S (strictly disjoint from T)
    const satAttempt = { runId, actorOpaque: 'actor-0005', ordinal: 1 };
    collector.append({
      type: 'EMIT',
      attemptId: satAttempt,
      operationId: 'listAvailability',
      category: 'F',
      instanceId: instA,
      emittedAtUtc: '2026-12-04T12:02:30.000Z',
      legitimacy: { legitimate: true, source: 'LEGITIMATE' },
      correlationId: '33333333-3333-4333-8333-333333333336',
    });
    collector.append({
      type: 'FIN',
      attemptId: satAttempt,
      finishedAtUtc: '2026-12-04T12:02:30.050Z',
      elapsedObservedMs: 50,
      operationalOutcome: 'SATURATION',
      httpOutcome: { status: 503, complete: true },
      acceptanceClass: 'S',
    });

    // 8. Incorrect 401/403 on legitimate attempt -> T
    const wrongDeny = { runId, actorOpaque: 'actor-0006', ordinal: 1 };
    collector.append({
      type: 'EMIT',
      attemptId: wrongDeny,
      operationId: 'listOwnAppointments',
      category: 'P',
      instanceId: instA,
      emittedAtUtc: '2026-12-04T12:03:00.000Z',
      legitimacy: { legitimate: true, source: 'LEGITIMATE' },
      correlationId: '33333333-3333-4333-8333-333333333337',
    });
    collector.append({
      type: 'FIN',
      attemptId: wrongDeny,
      finishedAtUtc: '2026-12-04T12:03:00.040Z',
      elapsedObservedMs: 40,
      operationalOutcome: 'SECURITY_DENIED',
      httpOutcome: { status: 403, complete: true },
      acceptanceClass: 'T',
    });

    const events = collector.events();
    const eval1 = evaluateRunLedger(events, {
      windowStartUtc: windowStart,
      windowCutUtc: windowCut,
      droppedIterations: 0,
      clock: { accredited: true, maxDriftMs: 2, jumped: false, regressed: false },
    });
    const eval2 = evaluateRunLedger(events, {
      windowStartUtc: windowStart,
      windowCutUtc: windowCut,
      droppedIterations: 0,
      clock: { accredited: true, maxDriftMs: 2, jumped: false, regressed: false },
    });

    // Reproducibility: re-evaluating same ledger yields bit-identical counts/rates
    expect(eval1).toEqual(eval2);
    // Cohort excludes the EMIT at exact cut (6 in cohort, 1 outside)
    expect(eval1.cohortCount).toBe(6);
    expect(eval1.outsideCutCount).toBe(1);
    expect(eval1.censoredCount).toBe(1);
    expect(eval1.lateFinCount).toBe(1);
    // T = missing FIN (1) + timeout/confirmed (1) + partial200 (1) + wrong403 (1) = 4; S = sat503 (1)
    expect(eval1.counts.T).toBe(4);
    expect(eval1.counts.S).toBe(1);
    expect(eval1.counts.SUCCESS).toBe(1);
    // Timeout attempt retains T even though durableOutcome is CONFIRMED
    const reconciledTimeout = eval1.attempts.find((a) => a.actorOpaque === 'actor-0003')!;
    expect(reconciledTimeout.durableOutcome).toBe('CONFIRMED');
    expect(reconciledTimeout.acceptanceClass).toBe('T');

    // Dropped iterations > 0 invalidates C; clock jump/regression invalidates temporal evidence
    expect(
      evaluateRunLedger(events, {
        windowStartUtc: windowStart,
        windowCutUtc: windowCut,
        droppedIterations: 1,
        clock: { accredited: true, maxDriftMs: 2, jumped: false, regressed: false },
      }).invalidationReasons,
    ).toContain('DROPPED_ITERATIONS');

    expect(
      validateClockCalibration({
        accredited: false,
        maxDriftMs: 0,
        jumped: false,
        regressed: false,
      }).valid,
    ).toBe(false);
    expect(
      validateClockCalibration({ accredited: true, maxDriftMs: 2, jumped: true, regressed: false })
        .valid,
    ).toBe(false);
    expect(
      validateClockCalibration({ accredited: true, maxDriftMs: 2, jumped: false, regressed: true })
        .valid,
    ).toBe(false);
  });

  it('bracketed clock calibration detects real jump/regression and marks preemption uncertain without accrediting it', async () => {
    const runClock = async (
      brackets: Array<{ monoBefore: number; utcMs: number; monoAfter: number }>,
    ) => {
      const b64 = Buffer.from(JSON.stringify(brackets), 'utf8').toString('base64');
      const { stdout } = await execFileAsync(
        pwshBinary(),
        [
          '-NoProfile',
          '-File',
          clockScript,
          '-Samples',
          '3',
          '-MaxAllowedDriftMs',
          '250',
          '-InputBracketsBase64',
          b64,
        ],
        { timeout: 15_000 },
      );
      return JSON.parse(stdout.trim()) as {
        accredited: boolean;
        jumped: boolean;
        regressed: boolean;
        uncertain: boolean;
        preemptedSamples: number;
        cleanSamples: number;
        maxDriftMs: number;
        maxDriftLowerBoundMs: number;
      };
    };

    // 1. Clean tight brackets -> accredited
    const ok = await runClock([
      { monoBefore: 0.0, utcMs: 1_700_000_000_000, monoAfter: 0.4 },
      { monoBefore: 25.0, utcMs: 1_700_000_000_025, monoAfter: 25.4 },
      { monoBefore: 50.0, utcMs: 1_700_000_000_050, monoAfter: 50.4 },
    ]);
    expect(ok).toMatchObject({
      accredited: true,
      jumped: false,
      regressed: false,
      uncertain: false,
      preemptedSamples: 0,
      cleanSamples: 3,
    });

    // 2. Real UTC jump (+300 ms > 250 ms threshold) on tight brackets -> jumped & not accredited
    const jumped = await runClock([
      { monoBefore: 0.0, utcMs: 1_700_000_000_000, monoAfter: 0.4 },
      { monoBefore: 25.0, utcMs: 1_700_000_000_325, monoAfter: 25.4 },
      { monoBefore: 50.0, utcMs: 1_700_000_000_350, monoAfter: 50.4 },
    ]);
    expect(jumped).toMatchObject({
      accredited: false,
      jumped: true,
      regressed: false,
    });
    expect(jumped.maxDriftLowerBoundMs).toBeGreaterThan(250);

    // 3. Real UTC regression (dUtc < 0) -> regressed & not accredited
    const regressed = await runClock([
      { monoBefore: 0.0, utcMs: 1_700_000_000_100, monoAfter: 0.4 },
      { monoBefore: 25.0, utcMs: 1_700_000_000_080, monoAfter: 25.4 },
      { monoBefore: 50.0, utcMs: 1_700_000_000_105, monoAfter: 50.4 },
    ]);
    expect(regressed).toMatchObject({
      accredited: false,
      regressed: true,
    });

    // 4. Thread preemption (>250 ms gap between monoBefore & monoAfter) -> uncertain, NOT accredited, NOT misclassified as proven jump
    const preempted = await runClock([
      { monoBefore: 0.0, utcMs: 1_700_000_000_000, monoAfter: 0.4 },
      { monoBefore: 25.0, utcMs: 1_700_000_000_335, monoAfter: 335.5 },
      { monoBefore: 360.0, utcMs: 1_700_000_000_360, monoAfter: 360.4 },
    ]);
    expect(preempted).toMatchObject({
      accredited: false,
      uncertain: true,
      jumped: false,
      regressed: false,
      preemptedSamples: 1,
    });
  }, 30_000);
});
