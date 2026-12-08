import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  CLOCK_WATCH_DEFAULTS,
  evaluateClockBrackets,
  parseClockWatchIntervalMs,
  type ClockWatchBracket,
  type ClockWatchOptions,
} from '../load/spec009-clock-watch.js';
import { validateClockCalibration } from '../load/spec009-ledger.js';
import { evaluateProfileLedger } from '../load/spec009-evaluator.js';

const execFileAsync = promisify(execFile);
const runnerScript = resolve(
  import.meta.dirname,
  '../../../../scripts/performance/spec009-runner.mjs',
);

const BASE_UTC = 1_700_000_000_000;

function cleanBracket(
  monoMs: number,
  utcOffsetMs: number = monoMs,
  widthMs = 0.5,
  boundary?: 'start' | 'end' | 'periodic',
): ClockWatchBracket {
  return {
    monoBeforeMs: monoMs,
    utcMs: BASE_UTC + utcOffsetMs,
    monoAfterMs: monoMs + widthMs,
    ...(boundary ? { boundary } : {}),
  };
}

function preemptedBracket(
  monoMs: number,
  widthMs = 35,
  boundary?: 'start' | 'end' | 'periodic',
  retriesExhausted = false,
): ClockWatchBracket {
  return {
    monoBeforeMs: monoMs,
    utcMs: BASE_UTC + monoMs,
    monoAfterMs: monoMs + widthMs,
    ...(boundary ? { boundary } : {}),
    ...(retriesExhausted ? { retriesExhausted: true } : {}),
  };
}

describe('SPEC-009 runtime clock watch — 14 deterministic fail-closed cases', () => {
  it('1. completely clean sequence is accredited with zero discarded samples', () => {
    const seq = [
      cleanBracket(0, 0, 0.4, 'start'),
      cleanBracket(250, 250, 0.5, 'periodic'),
      cleanBracket(500, 501, 0.4, 'periodic'),
      cleanBracket(750, 750, 0.3, 'end'),
    ];
    const res = evaluateClockBrackets(seq, { intervalMs: 250 });
    expect(res.accredited).toBe(true);
    expect(res.uncertain).toBe(false);
    expect(res.jumped).toBe(false);
    expect(res.regressed).toBe(false);
    expect(res.cleanSamples).toBe(4);
    expect(res.preemptedSamples).toBe(0);
    expect(res.startCovered).toBe(true);
    expect(res.endCovered).toBe(true);
    expect(res.reason).toBe('ACCREDITED');
  });

  it('2. isolated recoverable preemption with sufficient coverage remains accredited and traced', () => {
    const seq = [
      cleanBracket(0, 0, 0.4, 'start'),
      preemptedBracket(250, 35, 'periodic'),
      cleanBracket(286, 286, 0.4, 'periodic'),
      cleanBracket(500, 500, 0.4, 'end'),
    ];
    const res = evaluateClockBrackets(seq, { intervalMs: 250 });
    expect(res.accredited).toBe(true);
    expect(res.uncertain).toBe(false);
    expect(res.preemptedSamples).toBe(1);
    expect(res.cleanSamples).toBe(3);
    expect(res.maxConsecutivePreempted).toBe(1);
    expect(res.maxReadWidthMs).toBe(35);
    expect(res.reason).toBe('ACCREDITED');
  });

  it('3. consecutive recoverable preemptions within budget (3) remain accredited when coverage holds', () => {
    const seq = [
      cleanBracket(0, 0, 0.4, 'start'),
      preemptedBracket(250, 25, 'periodic'),
      preemptedBracket(276, 25, 'periodic'),
      preemptedBracket(302, 25, 'periodic'),
      cleanBracket(328, 328, 0.4, 'periodic'),
      cleanBracket(550, 550, 0.4, 'end'),
    ];
    const res = evaluateClockBrackets(seq, { intervalMs: 250 });
    expect(res.maxPreemptedRetries).toBe(3);
    expect(res.maxConsecutivePreempted).toBe(3);
    expect(res.preemptedSamples).toBe(3);
    expect(res.retryBudgetExhausted).toBe(false);
    expect(res.accredited).toBe(true);
  });

  it('4. retry budget exhaustion (4 consecutive preemptions or retriesExhausted flag) marks uncertain and blocks accreditation', () => {
    const seqConsecutive = [
      cleanBracket(0, 0, 0.4, 'start'),
      preemptedBracket(250, 25, 'periodic'),
      preemptedBracket(276, 25, 'periodic'),
      preemptedBracket(302, 25, 'periodic'),
      preemptedBracket(328, 25, 'periodic'),
      cleanBracket(354, 354, 0.4, 'periodic'),
      cleanBracket(600, 600, 0.4, 'end'),
    ];
    const r1 = evaluateClockBrackets(seqConsecutive, { intervalMs: 250 });
    expect(r1.retryBudgetExhausted).toBe(true);
    expect(r1.uncertain).toBe(true);
    expect(r1.accredited).toBe(false);
    expect(r1.reason).toBe('PREEMPTED_RETRY_BUDGET_EXHAUSTED');

    const seqFlag = [
      cleanBracket(0, 0, 0.4, 'start'),
      preemptedBracket(250, 25, 'periodic', true),
      cleanBracket(500, 500, 0.4, 'end'),
    ];
    const r2 = evaluateClockBrackets(seqFlag, { intervalMs: 250 });
    expect(r2.retryBudgetExhausted).toBe(true);
    expect(r2.uncertain).toBe(true);
    expect(r2.accredited).toBe(false);
  });

  it('5. all samples preempted marks uncertain and blocks accreditation', () => {
    const seq = [
      preemptedBracket(0, 30, 'start'),
      preemptedBracket(250, 40, 'periodic'),
      preemptedBracket(500, 35, 'end'),
    ];
    const res = evaluateClockBrackets(seq, { intervalMs: 250 });
    expect(res.cleanSamples).toBe(0);
    expect(res.preemptedSamples).toBe(3);
    expect(res.uncertain).toBe(true);
    expect(res.accredited).toBe(false);
    expect(res.reason).toBe('CLOCK_WATCH_INSUFFICIENT_SAMPLES');
  });

  it('6. majority of clean samples with a critical uncovered gap (> (MaxPreemptedRetries+1)*intervalMs) rejects accreditation', () => {
    // 8 clean samples in first 700ms (88% clean), then a 1500ms uncovered gap (> 1000ms limit for intervalMs=250)
    const seq = [
      cleanBracket(0, 0, 0.4, 'start'),
      cleanBracket(100, 100, 0.4, 'periodic'),
      cleanBracket(200, 200, 0.4, 'periodic'),
      cleanBracket(300, 300, 0.4, 'periodic'),
      cleanBracket(400, 400, 0.4, 'periodic'),
      cleanBracket(500, 500, 0.4, 'periodic'),
      cleanBracket(600, 600, 0.4, 'periodic'),
      cleanBracket(700, 700, 0.4, 'periodic'),
      preemptedBracket(1200, 45, 'periodic'),
      cleanBracket(2201, 2201, 0.4, 'end'),
    ];
    const res = evaluateClockBrackets(seq, { intervalMs: 250 });
    expect(res.cleanSamples).toBe(9);
    expect(res.preemptedSamples).toBe(1);
    expect(res.coverageGapExceeded).toBe(true);
    expect(res.maxUncoveredGapMs).toBeGreaterThan(1000);
    expect(res.uncertain).toBe(true);
    expect(res.accredited).toBe(false);
    expect(res.reason).toBe('COVERAGE_GAP_EXCEEDED');
  });

  it('7. real +300 ms forward clock jump is detected and blocks accreditation', () => {
    const seq = [
      cleanBracket(0, 0, 0.4, 'start'),
      cleanBracket(250, 250, 0.4, 'periodic'),
      cleanBracket(500, 800, 0.4, 'end'),
    ];
    const res = evaluateClockBrackets(seq, { intervalMs: 250 });
    expect(res.jumped).toBe(true);
    expect(res.regressed).toBe(false);
    expect(res.maxDriftLowerBoundMs).toBeGreaterThan(250);
    expect(res.accredited).toBe(false);
    expect(res.reason).toBe('CLOCK_JUMP_PROVEN');
  });

  it('8. real -300 ms backward clock jump / regression is detected and blocks accreditation', () => {
    const seq = [
      cleanBracket(0, 0, 0.4, 'start'),
      cleanBracket(250, 250, 0.4, 'periodic'),
      cleanBracket(500, 200, 0.4, 'end'),
    ];
    const res = evaluateClockBrackets(seq, { intervalMs: 250 });
    expect(res.regressed).toBe(true);
    expect(res.jumped).toBe(true);
    expect(res.accredited).toBe(false);
    expect(res.reason).toBe('CLOCK_REGRESSED');
  });

  it('9. exact boundary behavior at 20 ms read width and 250 ms drift', () => {
    // Exactly 20ms width is clean; 20.001ms is preempted
    const at20 = evaluateClockBrackets(
      [cleanBracket(0, 0, 20, 'start'), cleanBracket(250, 250, 20, 'end')],
      { intervalMs: 250 },
    );
    expect(at20.preemptedSamples).toBe(0);
    expect(at20.accredited).toBe(true);

    const over20 = evaluateClockBrackets(
      [
        cleanBracket(0, 0, 0.4, 'start'),
        { monoBeforeMs: 250, utcMs: BASE_UTC + 250, monoAfterMs: 270.001, boundary: 'periodic' },
        cleanBracket(500, 500, 0.4, 'end'),
      ],
      { intervalMs: 250 },
    );
    expect(over20.preemptedSamples).toBe(1);

    // Exactly 250ms upper drift with zero width is accredited; 250.5ms drift is rejected
    const at250 = evaluateClockBrackets(
      [
        { monoBeforeMs: 0, utcMs: BASE_UTC, monoAfterMs: 0, boundary: 'start' },
        { monoBeforeMs: 250, utcMs: BASE_UTC + 500, monoAfterMs: 250, boundary: 'end' },
      ],
      { intervalMs: 250 },
    );
    expect(at250.maxDriftMs).toBe(250);
    expect(at250.jumped).toBe(false);
    expect(at250.accredited).toBe(true);

    const over250 = evaluateClockBrackets(
      [
        { monoBeforeMs: 0, utcMs: BASE_UTC, monoAfterMs: 0, boundary: 'start' },
        { monoBeforeMs: 250, utcMs: BASE_UTC + 500.5, monoAfterMs: 250, boundary: 'end' },
      ],
      { intervalMs: 250 },
    );
    expect(over250.jumped).toBe(true);
    expect(over250.accredited).toBe(false);
  });

  it('10. loss of start or end boundary coverage blocks accreditation', () => {
    const missingStart = evaluateClockBrackets(
      [
        preemptedBracket(0, 30, 'start'),
        cleanBracket(250, 250, 0.4, 'periodic'),
        cleanBracket(500, 500, 0.4, 'end'),
      ],
      { intervalMs: 250 },
    );
    expect(missingStart.startCovered).toBe(false);
    expect(missingStart.uncertain).toBe(true);
    expect(missingStart.accredited).toBe(false);
    expect(missingStart.reason).toBe('BOUNDARY_COVERAGE_LOST');

    const missingEnd = evaluateClockBrackets(
      [
        cleanBracket(0, 0, 0.4, 'start'),
        cleanBracket(250, 250, 0.4, 'periodic'),
        preemptedBracket(500, 30, 'end'),
      ],
      { intervalMs: 250 },
    );
    expect(missingEnd.endCovered).toBe(false);
    expect(missingEnd.uncertain).toBe(true);
    expect(missingEnd.accredited).toBe(false);
    expect(missingEnd.reason).toBe('BOUNDARY_COVERAGE_LOST');
  });

  it('11. observer failure or malformed bracket fails closed', () => {
    const failed = evaluateClockBrackets(
      [cleanBracket(0, 0, 0.4, 'start'), cleanBracket(250, 250, 0.4, 'end')],
      { observerFailed: true },
    );
    expect(failed.observerFailed).toBe(true);
    expect(failed.uncertain).toBe(true);
    expect(failed.accredited).toBe(false);
    expect(failed.reason).toBe('OBSERVER_FAILED');

    const malformed = evaluateClockBrackets([
      cleanBracket(0, 0, 0.4, 'start'),
      { monoBeforeMs: 300, utcMs: BASE_UTC + 300, monoAfterMs: 290, boundary: 'periodic' },
      cleanBracket(500, 500, 0.4, 'end'),
    ]);
    expect(malformed.observerFailed).toBe(true);
    expect(malformed.uncertain).toBe(true);
    expect(malformed.accredited).toBe(false);
  });

  it('12. clock discontinuity occurring during discarded preempted samples is still detected across surrounding clean brackets', () => {
    const seq = [
      cleanBracket(0, 0, 0.4, 'start'),
      preemptedBracket(250, 45, 'periodic'),
      preemptedBracket(300, 45, 'periodic'),
      // Clock jumped +320ms while the two preempted samples were discarded
      cleanBracket(350, 670, 0.4, 'end'),
    ];
    const res = evaluateClockBrackets(seq, { intervalMs: 250 });
    expect(res.preemptedSamples).toBe(2);
    expect(res.jumped).toBe(true);
    expect(res.accredited).toBe(false);
    expect(res.reason).toBe('CLOCK_JUMP_PROVEN');
  });

  it('13. zero retrospective timestamp adjustment: input brackets are never mutated and flag is false', () => {
    const seq = [cleanBracket(0, 0, 0.4, 'start'), cleanBracket(250, 600, 0.4, 'end')];
    const snapshot = JSON.stringify(seq);
    const res = evaluateClockBrackets(seq, { intervalMs: 250 });
    expect(JSON.stringify(seq)).toBe(snapshot);
    expect(res.retrospectiveTimestampAdjustment).toBe(false);
    expect(CLOCK_WATCH_DEFAULTS.maxReadWidthMs).toBe(20);
    expect(CLOCK_WATCH_DEFAULTS.maxAllowedDriftMs).toBe(250);
  });

  it('14. uncertainty propagates through validateClockCalibration and evaluateProfileLedger to INVALID', () => {
    const uncertainWatch = evaluateClockBrackets(
      [
        cleanBracket(0, 0, 0.4, 'start'),
        preemptedBracket(250, 35, 'periodic', true),
        cleanBracket(500, 500, 0.4, 'end'),
      ],
      { intervalMs: 250 },
    );
    expect(uncertainWatch.uncertain).toBe(true);
    expect(uncertainWatch.accredited).toBe(false);

    const validation = validateClockCalibration(uncertainWatch);
    expect(validation.valid).toBe(false);
    expect(validation.reasons).toContain('CLOCK_NOT_ACCREDITED');
    expect(validation.reasons).toContain('CLOCK_UNCERTAIN');

    const evaluated = evaluateProfileLedger(
      [
        {
          type: 'EMIT',
          attemptId: { runId: 'run-1', actorOpaque: 'a1', ordinal: 1 },
          operationId: 'listActiveSpecialties',
          category: 'F',
          instanceId: 'api-1',
          emittedAtUtc: '2026-12-07T12:00:05.000Z',
          legitimacy: { legitimate: true, source: 'LEGITIMATE' },
        },
        {
          type: 'FIN',
          attemptId: { runId: 'run-1', actorOpaque: 'a1', ordinal: 1 },
          finishedAtUtc: '2026-12-07T12:00:05.050Z',
          elapsedObservedMs: 50,
          operationalOutcome: 'SUCCESS',
          httpOutcome: { status: 200, complete: true },
          acceptanceClass: 'SUCCESS',
        },
      ],
      {
        profile: 'B',
        purpose: 'bounded',
        configurationProfile: 'B',
        recordedProfile: 'B',
        immutable: true,
        windowStartUtc: '2026-12-07T12:00:00.000Z',
        windowCutUtc: '2026-12-07T12:01:00.000Z',
        droppedIterations: 0,
        clock: uncertainWatch,
        expectedRunId: 'run-1',
      },
    );
    expect(evaluated.executionOutcome).toBe('INVALID');
    expect(evaluated.profileOutcome).toBe('INVALID');
    expect(evaluated.capacityAccredited).toBe(false);
  });
});

describe('SPEC-009 B1–B3 & DA-01 adversarial hardening (29 mandatory cases)', () => {
  const validSeq = [
    cleanBracket(0, 0, 0.4, 'start'),
    cleanBracket(250, 250, 0.4, 'periodic'),
    cleanBracket(500, 500, 0.4, 'end'),
  ];

  it.each([
    ['1. NaN intervalMs', { intervalMs: Number.NaN }],
    ['1b. NaN maxAllowedDriftMs', { maxAllowedDriftMs: Number.NaN }],
    ['2a. +Infinity maxAllowedDriftMs', { maxAllowedDriftMs: Number.POSITIVE_INFINITY }],
    ['2b. -Infinity maxReadWidthMs', { maxReadWidthMs: Number.NEGATIVE_INFINITY }],
    ['3a. negative intervalMs', { intervalMs: -50 }],
    ['3b. negative maxPreemptedRetries', { maxPreemptedRetries: -1 }],
    ['4a. zero intervalMs', { intervalMs: 0 }],
    ['4b. zero maxReadWidthMs', { maxReadWidthMs: 0 }],
    ['4c. zero maxAllowedDriftMs', { maxAllowedDriftMs: 0 }],
    ['4d. zero maxAllowedGapMs', { maxAllowedGapMs: 0 }],
    ['5. null intervalMs', { intervalMs: null as unknown as number }],
    ['5b. null options root', null as unknown as ClockWatchOptions],
    ['6. invalid string intervalMs', { intervalMs: '250' as unknown as number }],
    ['7a. boolean intervalMs', { intervalMs: true as unknown as number }],
    ['7b. object intervalMs', { intervalMs: {} as unknown as number }],
    ['7c. array options root', [] as unknown as ClockWatchOptions],
    ['8a. fractional maxPreemptedRetries', { maxPreemptedRetries: 1.5 }],
    ['8b. fractional minCleanSamples', { minCleanSamples: 2.5 }],
    [
      '9a. unsafe integer maxPreemptedRetries',
      { maxPreemptedRetries: Number.MAX_SAFE_INTEGER + 1 },
    ],
    ['9b. unsafe integer intervalMs', { intervalMs: Number.MAX_SAFE_INTEGER + 1 }],
    [
      '9c. incompatible maxReadWidthMs > maxAllowedDriftMs',
      { maxReadWidthMs: 300, maxAllowedDriftMs: 250 },
    ],
    ['9d. explicit maxAllowedGapMs > 1000', { maxAllowedGapMs: 1001 }],
  ])('B1 config rejection: %s fails closed with INVALID_CONFIG', (_label, badOpts) => {
    const res = evaluateClockBrackets(validSeq, badOpts);
    expect(res.configInvalid).toBe(true);
    expect(res.uncertain).toBe(true);
    expect(res.accredited).toBe(false);
    expect(res.reason).toBe('INVALID_CONFIG');
  });

  it('10. omitted options legitimately use valid defaults', () => {
    const res = evaluateClockBrackets(validSeq);
    expect(res.configInvalid).toBe(false);
    expect(res.accredited).toBe(true);
    expect(res.maxAllowedGapMs).toBe(1000);
  });

  it('11–12. B3 parseClockWatchIntervalMs rejects invalid env values and accepts valid/absent ones', () => {
    expect(parseClockWatchIntervalMs(undefined)).toBe(250);
    expect(parseClockWatchIntervalMs('25')).toBe(25);
    expect(parseClockWatchIntervalMs('250')).toBe(250);
    expect(parseClockWatchIntervalMs('1000')).toBe(1000);

    for (const invalid of [
      '',
      ' ',
      'abc',
      '250ms',
      '250.5',
      '-50',
      '0',
      '24',
      '1001',
      'NaN',
      'Infinity',
      ' 250',
    ]) {
      expect(() => parseClockWatchIntervalMs(invalid)).toThrow(
        'SPEC009_INVALID_CLOCK_WATCH_INTERVAL',
      );
    }
  });

  it('13. B2 duplicate brackets are rejected and never counted as independent evidence', () => {
    const dup = [cleanBracket(0, 0, 0.5, 'start'), cleanBracket(0, 0, 0.5, 'end')];
    const res = evaluateClockBrackets(dup, { intervalMs: 250 });
    expect(res.sequenceInvalid).toBe(true);
    expect(res.accredited).toBe(false);
    expect(res.reason).toBe('INVALID_SEQUENCE_DUPLICATE');
  });

  it('14. B2 overlapping brackets incompatible with sequential acquisition are rejected', () => {
    const overlap = [
      { monoBeforeMs: 0, utcMs: BASE_UTC, monoAfterMs: 10, boundary: 'start' as const },
      { monoBeforeMs: 5, utcMs: BASE_UTC + 5, monoAfterMs: 15, boundary: 'end' as const },
    ];
    const res = evaluateClockBrackets(overlap, { intervalMs: 250 });
    expect(res.sequenceInvalid).toBe(true);
    expect(res.accredited).toBe(false);
    expect(res.reason).toBe('INVALID_SEQUENCE_OVERLAP');
  });

  it('15–16. B2 out-of-order brackets and monotonic regression are rejected without confusing with UTC regression', () => {
    const reg = [cleanBracket(250, 250, 0.4, 'start'), cleanBracket(100, 300, 0.4, 'end')];
    const res = evaluateClockBrackets(reg, { intervalMs: 250 });
    expect(res.sequenceInvalid).toBe(true);
    expect(res.regressed).toBe(false);
    expect(res.accredited).toBe(false);
    expect(res.reason).toBe('INVALID_SEQUENCE_MONOTONIC_REGRESSION');
  });

  it('17. B2 legitimate adjacent brackets sharing an endpoint (non-duplicate) are accepted', () => {
    const adj = [
      { monoBeforeMs: 0, utcMs: BASE_UTC, monoAfterMs: 1, boundary: 'start' as const },
      { monoBeforeMs: 1, utcMs: BASE_UTC + 1, monoAfterMs: 2, boundary: 'end' as const },
    ];
    const res = evaluateClockBrackets(adj, { intervalMs: 250 });
    expect(res.sequenceInvalid).toBe(false);
    expect(res.accredited).toBe(true);
  });

  it('18–19. B2 invalid start/periodic/end ordering and post-end samples are rejected', () => {
    const badOrder = [
      cleanBracket(0, 0, 0.4, 'periodic'),
      cleanBracket(250, 250, 0.4, 'start'),
      cleanBracket(500, 500, 0.4, 'end'),
    ];
    const r1 = evaluateClockBrackets(badOrder, { intervalMs: 250 });
    expect(r1.sequenceInvalid).toBe(true);
    expect(r1.accredited).toBe(false);
    expect(r1.reason).toBe('INVALID_SEQUENCE_BOUNDARY_ORDER');

    const postEnd = [
      cleanBracket(0, 0, 0.4, 'start'),
      cleanBracket(250, 250, 0.4, 'end'),
      cleanBracket(500, 500, 0.4, 'periodic'),
    ];
    const r2 = evaluateClockBrackets(postEnd, { intervalMs: 250 });
    expect(r2.sequenceInvalid).toBe(true);
    expect(r2.accredited).toBe(false);
    expect(r2.reason).toBe('INVALID_SEQUENCE_POST_END');
  });

  it('20. B2 non-finite timestamps fail closed', () => {
    const nonFinite = [
      cleanBracket(0, 0, 0.4, 'start'),
      { monoBeforeMs: 250, utcMs: Number.NaN, monoAfterMs: 250.4, boundary: 'periodic' as const },
      cleanBracket(500, 500, 0.4, 'end'),
    ];
    const res = evaluateClockBrackets(nonFinite, { intervalMs: 250 });
    expect(res.observerFailed).toBe(true);
    expect(res.accredited).toBe(false);
  });

  it('21–23. DA-01 exact gap boundary, gap exceeded, and absolute 1000 ms cap', () => {
    // intervalMs = 100 -> derived (3+1)*100 = 400ms
    const atLimit = evaluateClockBrackets(
      [
        { monoBeforeMs: 0, utcMs: BASE_UTC, monoAfterMs: 0, boundary: 'start' },
        { monoBeforeMs: 400, utcMs: BASE_UTC + 400, monoAfterMs: 400, boundary: 'end' },
      ],
      { intervalMs: 100 },
    );
    expect(atLimit.maxAllowedGapMs).toBe(400);
    expect(atLimit.coverageGapExceeded).toBe(false);
    expect(atLimit.accredited).toBe(true);

    const overLimit = evaluateClockBrackets(
      [
        { monoBeforeMs: 0, utcMs: BASE_UTC, monoAfterMs: 0, boundary: 'start' },
        { monoBeforeMs: 400.1, utcMs: BASE_UTC + 400, monoAfterMs: 400.1, boundary: 'end' },
      ],
      { intervalMs: 100 },
    );
    expect(overLimit.coverageGapExceeded).toBe(true);
    expect(overLimit.accredited).toBe(false);

    // DA-01 absolute cap: intervalMs = 500, retries = 3 -> (3+1)*500 = 2000 -> capped at 1000ms
    const capped = evaluateClockBrackets(
      [
        { monoBeforeMs: 0, utcMs: BASE_UTC, monoAfterMs: 0, boundary: 'start' },
        { monoBeforeMs: 1001, utcMs: BASE_UTC + 1001, monoAfterMs: 1001, boundary: 'end' },
      ],
      { intervalMs: 500, maxPreemptedRetries: 3 },
    );
    expect(capped.maxAllowedGapMs).toBe(1000);
    expect(capped.coverageGapExceeded).toBe(true);
    expect(capped.accredited).toBe(false);
  });

  it('24–28. invalid config and invalid sequence propagate to validateClockCalibration & evaluateProfileLedger with capacityAccredited=false', () => {
    const badCfg = evaluateClockBrackets(validSeq, { intervalMs: Number.NaN });
    const badSeq = evaluateClockBrackets([
      cleanBracket(0, 0, 0.4, 'start'),
      cleanBracket(0, 0, 0.4, 'end'),
    ]);
    for (const clock of [badCfg, badSeq]) {
      expect(validateClockCalibration(clock).valid).toBe(false);
      const ev = evaluateProfileLedger(
        [
          {
            type: 'EMIT',
            attemptId: { runId: 'run-adv', actorOpaque: 'a1', ordinal: 1 },
            operationId: 'listActiveSpecialties',
            category: 'F',
            instanceId: 'api-1',
            emittedAtUtc: '2026-12-07T12:00:05.000Z',
            legitimacy: { legitimate: true, source: 'LEGITIMATE' },
          },
          {
            type: 'FIN',
            attemptId: { runId: 'run-adv', actorOpaque: 'a1', ordinal: 1 },
            finishedAtUtc: '2026-12-07T12:00:05.050Z',
            elapsedObservedMs: 50,
            operationalOutcome: 'SUCCESS',
            httpOutcome: { status: 200, complete: true },
            acceptanceClass: 'SUCCESS',
          },
        ],
        {
          profile: 'B',
          purpose: 'bounded',
          configurationProfile: 'B',
          recordedProfile: 'B',
          immutable: true,
          windowStartUtc: '2026-12-07T12:00:00.000Z',
          windowCutUtc: '2026-12-07T12:01:00.000Z',
          droppedIterations: 0,
          clock,
          expectedRunId: 'run-adv',
        },
      );
      expect(ev.executionOutcome).toBe('INVALID');
      expect(ev.profileOutcome).toBe('INVALID');
      expect(ev.capacityAccredited).toBe(false);
    }
  });

  it('29. B3 runner rejects invalid SPEC009_CLOCK_WATCH_INTERVAL_MS BEFORE creating any files or acquiring resources', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spec009-b3-early-reject-'));
    try {
      let errMsg = '';
      try {
        await execFileAsync(process.execPath, [runnerScript], {
          env: {
            ...process.env,
            SPEC009_CLOCK_WATCH_INTERVAL_MS: 'invalid-ms',
            SPEC009_MANIFEST_FILE: join(dir, 'nonexistent-manifest.json'),
          },
          timeout: 10_000,
        });
      } catch (err) {
        const e = err as { stderr?: string; stdout?: string; message?: string };
        errMsg = `${e.stderr ?? ''}${e.stdout ?? ''}${e.message ?? ''}`;
      }
      expect(errMsg).toContain('SPEC009_INVALID_CLOCK_WATCH_INTERVAL');
      expect(existsSync(join(dir, 'runner-data.private.json'))).toBe(false);
      expect(existsSync(join(dir, 'operations.ndjson'))).toBe(false);
      expect(existsSync(join(dir, 'clock-watch.json'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
