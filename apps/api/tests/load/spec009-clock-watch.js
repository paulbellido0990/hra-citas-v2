// SPEC-009 strict fail-closed runtime UTC-vs-monotonic bracketed clock evaluator.
// Aligned with scripts/performance/spec009-clock.ps1 + Architectural Decision DA-01:
// - MaxReadWidthMs = 20 ms (inherited from spec009-clock.ps1)
// - MaxAllowedDriftMs = 250 ms (SPEC-009 & spec009-clock.ps1)
// - MaxPreemptedRetries = 3 (inherited from spec009-clock.ps1)
// - MinCleanSamples = 2 structural minimum (start + end boundaries required)
// - DA-01: maxAllowedGapMs = Math.min((maxPreemptedRetries + 1) * intervalMs, 1000)
// - Zero retrospective timestamp adjustment; fail-closed on any invalid config (B1),
//   sequence corruption (B2), discontinuity, boundary loss, coverage gap,
//   retry exhaustion, or observer failure.

export const CLOCK_WATCH_DEFAULTS = Object.freeze({
  maxReadWidthMs: 20,
  maxAllowedDriftMs: 250,
  maxPreemptedRetries: 3,
  minCleanSamples: 2,
  intervalMs: 250,
  minIntervalMs: 25,
  maxAbsoluteGapMs: 1000,
});

const VALID_BOUNDARIES = new Set(['start', 'periodic', 'end']);

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPositiveFiniteSafe(v) {
  return isFiniteNumber(v) && v > 0 && v <= Number.MAX_SAFE_INTEGER;
}

/**
 * B3 strict parser for SPEC009_CLOCK_WATCH_INTERVAL_MS.
 * Legitimately absent (undefined) -> default 250 ms.
 * Any explicitly provided invalid value (empty, whitespace, non-integer,
 * trailing characters, negative, zero, > 1000, NaN, Infinity) throws synchronously.
 */
export function parseClockWatchIntervalMs(raw) {
  if (raw === undefined) return CLOCK_WATCH_DEFAULTS.intervalMs;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new Error('SPEC009_INVALID_CLOCK_WATCH_INTERVAL');
  }
  const value = Number(raw);
  if (
    !Number.isSafeInteger(value) ||
    value < CLOCK_WATCH_DEFAULTS.minIntervalMs ||
    value > CLOCK_WATCH_DEFAULTS.maxAbsoluteGapMs
  ) {
    throw new Error('SPEC009_INVALID_CLOCK_WATCH_INTERVAL');
  }
  return value;
}

function validateOptions(options) {
  if (options === undefined) {
    return {
      valid: true,
      maxReadWidthMs: CLOCK_WATCH_DEFAULTS.maxReadWidthMs,
      maxAllowedDriftMs: CLOCK_WATCH_DEFAULTS.maxAllowedDriftMs,
      maxPreemptedRetries: CLOCK_WATCH_DEFAULTS.maxPreemptedRetries,
      minCleanSamples: CLOCK_WATCH_DEFAULTS.minCleanSamples,
      intervalMs: CLOCK_WATCH_DEFAULTS.intervalMs,
      maxAllowedGapMs: Math.min(
        (CLOCK_WATCH_DEFAULTS.maxPreemptedRetries + 1) * CLOCK_WATCH_DEFAULTS.intervalMs,
        CLOCK_WATCH_DEFAULTS.maxAbsoluteGapMs,
      ),
      observerFailed: false,
      retryBudgetExhausted: false,
    };
  }
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    return { valid: false, reason: 'INVALID_CONFIG' };
  }

  const readOpt = (key, fallback, predicate) => {
    if (!Object.prototype.hasOwnProperty.call(options, key) || options[key] === undefined) {
      return { ok: true, value: fallback };
    }
    const v = options[key];
    return predicate(v) ? { ok: true, value: v } : { ok: false, value: fallback };
  };

  const maxReadWidth = readOpt(
    'maxReadWidthMs',
    CLOCK_WATCH_DEFAULTS.maxReadWidthMs,
    isPositiveFiniteSafe,
  );
  const maxAllowedDrift = readOpt(
    'maxAllowedDriftMs',
    CLOCK_WATCH_DEFAULTS.maxAllowedDriftMs,
    isPositiveFiniteSafe,
  );
  const maxPreemptedRetries = readOpt(
    'maxPreemptedRetries',
    CLOCK_WATCH_DEFAULTS.maxPreemptedRetries,
    (v) => Number.isSafeInteger(v) && v >= 0,
  );
  const minCleanSamples = readOpt(
    'minCleanSamples',
    CLOCK_WATCH_DEFAULTS.minCleanSamples,
    (v) => Number.isSafeInteger(v) && v >= 2,
  );
  const interval = readOpt('intervalMs', CLOCK_WATCH_DEFAULTS.intervalMs, isPositiveFiniteSafe);
  const observerFailed = readOpt('observerFailed', false, (v) => typeof v === 'boolean');
  const retryBudgetExhausted = readOpt(
    'retryBudgetExhausted',
    false,
    (v) => typeof v === 'boolean',
  );

  if (
    !maxReadWidth.ok ||
    !maxAllowedDrift.ok ||
    !maxPreemptedRetries.ok ||
    !minCleanSamples.ok ||
    !interval.ok ||
    !observerFailed.ok ||
    !retryBudgetExhausted.ok
  ) {
    return { valid: false, reason: 'INVALID_CONFIG' };
  }

  if (maxReadWidth.value > maxAllowedDrift.value) {
    return { valid: false, reason: 'INVALID_CONFIG' };
  }

  const derivedGap = (maxPreemptedRetries.value + 1) * interval.value;
  if (!Number.isFinite(derivedGap) || derivedGap <= 0) {
    return { valid: false, reason: 'INVALID_CONFIG' };
  }
  const defaultGap = Math.min(derivedGap, CLOCK_WATCH_DEFAULTS.maxAbsoluteGapMs);
  const maxAllowedGap = readOpt(
    'maxAllowedGapMs',
    defaultGap,
    (v) => isPositiveFiniteSafe(v) && v <= CLOCK_WATCH_DEFAULTS.maxAbsoluteGapMs,
  );
  if (!maxAllowedGap.ok) {
    return { valid: false, reason: 'INVALID_CONFIG' };
  }

  return {
    valid: true,
    maxReadWidthMs: maxReadWidth.value,
    maxAllowedDriftMs: maxAllowedDrift.value,
    maxPreemptedRetries: maxPreemptedRetries.value,
    minCleanSamples: minCleanSamples.value,
    intervalMs: interval.value,
    maxAllowedGapMs: maxAllowedGap.value,
    observerFailed: observerFailed.value,
    retryBudgetExhausted: retryBudgetExhausted.value,
  };
}

function buildFailClosedResult(params) {
  return {
    source: 'utc-vs-monotonic-bracketed-run',
    accredited: false,
    jumped: false,
    regressed: false,
    uncertain: true,
    configInvalid: Boolean(params.configInvalid),
    sequenceInvalid: Boolean(params.sequenceInvalid),
    observerFailed: Boolean(params.observerFailed),
    maxDriftMs: 0,
    maxDriftLowerBoundMs: 0,
    maxReadWidthMs: 0,
    maxUncoveredGapMs: 0,
    maxAllowedDriftMs: params.maxAllowedDriftMs ?? CLOCK_WATCH_DEFAULTS.maxAllowedDriftMs,
    maxAllowedReadWidthMs: params.maxReadWidthMs ?? CLOCK_WATCH_DEFAULTS.maxReadWidthMs,
    maxPreemptedRetries: params.maxPreemptedRetries ?? CLOCK_WATCH_DEFAULTS.maxPreemptedRetries,
    maxAllowedGapMs: params.maxAllowedGapMs ?? CLOCK_WATCH_DEFAULTS.maxAbsoluteGapMs,
    sampleCount: params.sampleCount ?? 0,
    cleanSamples: 0,
    preemptedSamples: 0,
    maxConsecutivePreempted: 0,
    startCovered: false,
    endCovered: false,
    retryBudgetExhausted: false,
    coverageGapExceeded: false,
    retrospectiveTimestampAdjustment: false,
    reason: params.reason,
  };
}

/**
 * Evaluates a chronological sequence of bracketed UTC-vs-monotonic samples
 * captured during Run. Never sorts, deduplicates, or alters timestamps.
 */
export function evaluateClockBrackets(brackets, options = undefined) {
  const cfg = validateOptions(options);
  if (!cfg.valid) {
    return buildFailClosedResult({
      configInvalid: true,
      sampleCount: Array.isArray(brackets) ? brackets.length : 0,
      reason: cfg.reason,
    });
  }

  const {
    maxReadWidthMs,
    maxAllowedDriftMs,
    maxPreemptedRetries,
    minCleanSamples,
    maxAllowedGapMs,
    observerFailed,
  } = cfg;

  if (observerFailed || !Array.isArray(brackets) || brackets.length === 0) {
    return buildFailClosedResult({
      observerFailed: observerFailed || !Array.isArray(brackets),
      maxAllowedDriftMs,
      maxReadWidthMs,
      maxPreemptedRetries,
      maxAllowedGapMs,
      sampleCount: Array.isArray(brackets) ? brackets.length : 0,
      reason: observerFailed ? 'OBSERVER_FAILED' : 'CLOCK_WATCH_INSUFFICIENT_SAMPLES',
    });
  }

  const clean = [];
  let preemptedSamples = 0;
  let consecutivePreempted = 0;
  let maxConsecutivePreempted = 0;
  let observedMaxReadWidthMs = 0;
  let retryBudgetExhausted = cfg.retryBudgetExhausted;
  let malformedSample = false;
  let sequenceInvalid = false;
  let sequenceReason = null;
  let prevValid = null;
  let seenPeriodic = false;
  let seenEnd = false;

  for (let i = 0; i < brackets.length; i++) {
    const b = brackets[i];
    if (
      !b ||
      typeof b !== 'object' ||
      Array.isArray(b) ||
      !isFiniteNumber(b.monoBeforeMs) ||
      !isFiniteNumber(b.utcMs) ||
      !isFiniteNumber(b.monoAfterMs) ||
      b.monoBeforeMs < 0 ||
      b.monoAfterMs < b.monoBeforeMs
    ) {
      malformedSample = true;
      continue;
    }

    // B2 boundary order validation
    if (b.boundary !== undefined && b.boundary !== null) {
      if (typeof b.boundary !== 'string' || !VALID_BOUNDARIES.has(b.boundary)) {
        sequenceInvalid = true;
        sequenceReason = sequenceReason ?? 'INVALID_SEQUENCE_BOUNDARY_ORDER';
      } else if (seenEnd && b.boundary !== 'end') {
        sequenceInvalid = true;
        sequenceReason = sequenceReason ?? 'INVALID_SEQUENCE_POST_END';
      } else if (b.boundary === 'start' && (seenPeriodic || seenEnd)) {
        sequenceInvalid = true;
        sequenceReason = sequenceReason ?? 'INVALID_SEQUENCE_BOUNDARY_ORDER';
      } else if (b.boundary === 'periodic') {
        seenPeriodic = true;
      } else if (b.boundary === 'end') {
        seenEnd = true;
      }
    } else if (seenEnd) {
      sequenceInvalid = true;
      sequenceReason = sequenceReason ?? 'INVALID_SEQUENCE_POST_END';
    }

    // B2 monotonic ordering, duplicate, overlap, and legitimate adjacent-endpoint rules:
    // Adjacent brackets sharing an endpoint (cur.monoBeforeMs === prev.monoAfterMs) are
    // permitted only when they are not identical duplicates (i.e., at least one has width > 0).
    if (prevValid !== null) {
      if (b.monoBeforeMs < prevValid.monoBeforeMs) {
        sequenceInvalid = true;
        sequenceReason = sequenceReason ?? 'INVALID_SEQUENCE_MONOTONIC_REGRESSION';
      } else if (
        b.monoBeforeMs === prevValid.monoBeforeMs &&
        b.monoAfterMs === prevValid.monoAfterMs
      ) {
        sequenceInvalid = true;
        sequenceReason = sequenceReason ?? 'INVALID_SEQUENCE_DUPLICATE';
      } else if (b.monoBeforeMs < prevValid.monoAfterMs) {
        sequenceInvalid = true;
        sequenceReason = sequenceReason ?? 'INVALID_SEQUENCE_OVERLAP';
      }
    }
    prevValid = b;

    if (b.retriesExhausted === true) retryBudgetExhausted = true;
    const widthMs = b.monoAfterMs - b.monoBeforeMs;
    if (widthMs > observedMaxReadWidthMs) observedMaxReadWidthMs = widthMs;
    if (widthMs > maxReadWidthMs) {
      preemptedSamples++;
      consecutivePreempted++;
      if (consecutivePreempted > maxConsecutivePreempted) {
        maxConsecutivePreempted = consecutivePreempted;
      }
      if (consecutivePreempted > maxPreemptedRetries) {
        retryBudgetExhausted = true;
      }
    } else {
      consecutivePreempted = 0;
      clean.push({
        index: i,
        monoBeforeMs: b.monoBeforeMs,
        utcMs: b.utcMs,
        monoAfterMs: b.monoAfterMs,
        widthMs,
        boundary: b.boundary ?? null,
      });
    }
  }

  const hasExplicitBoundaries = brackets.some(
    (b) => b && (b.boundary === 'start' || b.boundary === 'end'),
  );
  let startCovered = false;
  let endCovered = false;
  if (clean.length > 0) {
    if (hasExplicitBoundaries) {
      startCovered = clean.some((c) => c.boundary === 'start');
      endCovered = clean.some((c) => c.boundary === 'end');
    } else {
      const firstValid = brackets.find(
        (b) => b && isFiniteNumber(b.monoBeforeMs) && isFiniteNumber(b.monoAfterMs),
      );
      const lastValid = [...brackets]
        .reverse()
        .find((b) => b && isFiniteNumber(b.monoBeforeMs) && isFiniteNumber(b.monoAfterMs));
      const firstClean = clean[0];
      const lastClean = clean[clean.length - 1];
      startCovered =
        firstClean.index === 0 ||
        (firstValid !== undefined &&
          firstClean.monoBeforeMs - firstValid.monoBeforeMs <= maxAllowedGapMs &&
          firstClean.index <= maxPreemptedRetries);
      endCovered =
        lastClean.index === brackets.length - 1 ||
        (lastValid !== undefined &&
          lastValid.monoAfterMs - lastClean.monoAfterMs <= maxAllowedGapMs &&
          brackets.length - 1 - lastClean.index <= maxPreemptedRetries);
    }
  }

  let maxDriftMs = 0;
  let maxDriftLowerBoundMs = 0;
  let maxUncoveredGapMs = 0;
  let jumped = false;
  let regressed = false;
  let driftUncertain = false;

  for (let i = 1; i < clean.length; i++) {
    const prev = clean[i - 1];
    const cur = clean[i];
    const gapMs = Math.max(0, cur.monoBeforeMs - prev.monoAfterMs);
    if (gapMs > maxUncoveredGapMs) maxUncoveredGapMs = gapMs;

    for (const ref of [prev, clean[0]]) {
      const dUtc = cur.utcMs - ref.utcMs;
      if (ref === prev && dUtc < 0) regressed = true;
      const dMonoMin = cur.monoBeforeMs - ref.monoAfterMs;
      const dMonoMax = cur.monoAfterMs - ref.monoBeforeMs;
      let driftLower = 0;
      if (dUtc < dMonoMin) driftLower = dMonoMin - dUtc;
      else if (dUtc > dMonoMax) driftLower = dUtc - dMonoMax;
      const driftUpper = Math.max(Math.abs(dUtc - dMonoMin), Math.abs(dUtc - dMonoMax));
      if (driftLower > maxDriftLowerBoundMs) maxDriftLowerBoundMs = driftLower;
      if (driftUpper > maxDriftMs) maxDriftMs = driftUpper;
      if (driftLower > maxAllowedDriftMs) {
        jumped = true;
      } else if (driftUpper > maxAllowedDriftMs) {
        driftUncertain = true;
      }
    }
  }

  const coverageGapExceeded = maxUncoveredGapMs > maxAllowedGapMs;
  const insufficientClean = clean.length < minCleanSamples;
  const uncertain =
    malformedSample ||
    sequenceInvalid ||
    insufficientClean ||
    !startCovered ||
    !endCovered ||
    retryBudgetExhausted ||
    coverageGapExceeded ||
    driftUncertain;

  const accredited =
    !jumped &&
    !regressed &&
    !uncertain &&
    !malformedSample &&
    !sequenceInvalid &&
    clean.length >= minCleanSamples &&
    startCovered &&
    endCovered &&
    maxDriftMs <= maxAllowedDriftMs;

  let reason = 'ACCREDITED';
  if (malformedSample) reason = 'OBSERVER_FAILED';
  else if (sequenceInvalid) reason = sequenceReason ?? 'INVALID_SEQUENCE';
  else if (regressed) reason = 'CLOCK_REGRESSED';
  else if (jumped) reason = 'CLOCK_JUMP_PROVEN';
  else if (insufficientClean) reason = 'CLOCK_WATCH_INSUFFICIENT_SAMPLES';
  else if (!startCovered || !endCovered) reason = 'BOUNDARY_COVERAGE_LOST';
  else if (retryBudgetExhausted) reason = 'PREEMPTED_RETRY_BUDGET_EXHAUSTED';
  else if (coverageGapExceeded) reason = 'COVERAGE_GAP_EXCEEDED';
  else if (driftUncertain) reason = 'DRIFT_UNCERTAIN';

  return {
    source: 'utc-vs-monotonic-bracketed-run',
    accredited,
    jumped,
    regressed,
    uncertain,
    configInvalid: false,
    sequenceInvalid,
    observerFailed: malformedSample,
    maxDriftMs: Number(maxDriftMs.toFixed(3)),
    maxDriftLowerBoundMs: Number(maxDriftLowerBoundMs.toFixed(3)),
    maxReadWidthMs: Number(observedMaxReadWidthMs.toFixed(3)),
    maxUncoveredGapMs: Number(maxUncoveredGapMs.toFixed(3)),
    maxAllowedDriftMs,
    maxAllowedReadWidthMs: maxReadWidthMs,
    maxPreemptedRetries,
    maxAllowedGapMs,
    sampleCount: brackets.length,
    cleanSamples: clean.length,
    preemptedSamples,
    maxConsecutivePreempted,
    startCovered,
    endCovered,
    retryBudgetExhausted,
    coverageGapExceeded,
    retrospectiveTimestampAdjustment: false,
    reason,
  };
}
