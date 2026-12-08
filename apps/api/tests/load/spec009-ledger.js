// SPEC-009 append-only EMIT/FIN/RECONCILE ledger and exact BigInt A1/A2 evaluator.
// Pure standard ESM: zero Node-only imports so k6 2.4.0, Node 24, and Vitest share
// the exact same canonical rules without floating-point rounding or SharedArray mutation.

export const MACROCYCLE_OPERATIONS = Object.freeze([
  // 21 F (15 specialties, 3 rooms, 3 availability) + 6 P (3 portal summary, 3 own appointments) + 3 M (confirm -> reschedule -> cancel)
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'getPatientPortalSummary', category: 'P' },
  { operationId: 'listActiveConsultationRooms', category: 'F' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'listAvailability', category: 'F' },
  { operationId: 'listOwnAppointments', category: 'P' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'confirmOwnAppointment', category: 'M' },

  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'getPatientPortalSummary', category: 'P' },
  { operationId: 'listActiveConsultationRooms', category: 'F' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'listAvailability', category: 'F' },
  { operationId: 'listOwnAppointments', category: 'P' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'rescheduleOwnAppointment', category: 'M' },

  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'getPatientPortalSummary', category: 'P' },
  { operationId: 'listActiveConsultationRooms', category: 'F' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'listAvailability', category: 'F' },
  { operationId: 'listOwnAppointments', category: 'P' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'listActiveSpecialties', category: 'F' },
  { operationId: 'cancelOwnAppointment', category: 'M' },
]);

export function buildMacrocycle21_6_3() {
  return MACROCYCLE_OPERATIONS.map((step, index) => ({ ...step, index }));
}

function absBigInt(value) {
  return value < 0n ? -value : value;
}

/** Exact integer A1 mix validation:
 * N = F + P + M > 0
 * abs(200F - 140N) <= N (69.5%..70.5% inclusive)
 * abs(200P - 40N)  <= N (19.5%..20.5% inclusive)
 * abs(200M - 20N)  <= N (9.5%..10.5% inclusive) */
export function evaluateMixExact(F, P, M) {
  const f = BigInt(F);
  const p = BigInt(P);
  const m = BigInt(M);
  const n = f + p + m;
  if (f < 0n || p < 0n || m < 0n || n <= 0n) {
    return { valid: false, F: f, P: p, M: m, N: n, fOk: false, pOk: false, mOk: false };
  }
  const fOk = absBigInt(200n * f - 140n * n) <= n;
  const pOk = absBigInt(200n * p - 40n * n) <= n;
  const mOk = absBigInt(200n * m - 20n * n) <= n;
  return { valid: fOk && pOk && mOk, F: f, P: p, M: m, N: n, fOk, pOk, mOk };
}

/** Exact integer failure rate inequality: 100 * (|T| + |S|) < L with L > 0. */
export function evaluateFailureRateStrict(T, S, L) {
  const t = BigInt(T);
  const s = BigInt(S);
  const l = BigInt(L);
  if (t < 0n || s < 0n || l <= 0n) {
    return { valid: false, T: t, S: s, L: l, lhs: (t + s) * 100n };
  }
  const lhs = 100n * (t + s);
  return { valid: lhs < l, T: t, S: s, L: l, lhs };
}

export function validateClockCalibration(clock) {
  const reasons = [];
  if (!clock || clock.accredited !== true) reasons.push('CLOCK_NOT_ACCREDITED');
  if (clock?.jumped === true) reasons.push('CLOCK_JUMP_DETECTED');
  if (clock?.regressed === true) reasons.push('CLOCK_REGRESSION_DETECTED');
  if (clock?.uncertain === true) reasons.push('CLOCK_UNCERTAIN');
  if (
    typeof clock?.maxDriftMs !== 'number' ||
    !Number.isFinite(clock.maxDriftMs) ||
    clock.maxDriftMs < 0
  ) {
    reasons.push('CLOCK_DRIFT_UNPROVEN');
  } else if (clock.maxDriftMs > 250) {
    reasons.push('CLOCK_DRIFT_EXCEEDED');
  }
  return { valid: reasons.length === 0, reasons };
}

function canonicalKey(attemptId) {
  if (
    !attemptId ||
    typeof attemptId.runId !== 'string' ||
    typeof attemptId.actorOpaque !== 'string' ||
    !Number.isInteger(attemptId.ordinal) ||
    attemptId.ordinal < 1
  ) {
    throw new Error('LEDGER_INVALID_ATTEMPT_ID');
  }
  return `${attemptId.runId}|${attemptId.actorOpaque}|${attemptId.ordinal}`;
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((v) => stableJson(v)).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
}

export function createLedgerCollector(expectedRunId) {
  const seen = new Map();
  const log = [];

  function append(event) {
    if (!event || !['EMIT', 'FIN', 'RECONCILE'].includes(event.type)) {
      throw new Error('LEDGER_INVALID_EVENT_TYPE');
    }
    const idKey = canonicalKey(event.attemptId);
    if (expectedRunId && event.attemptId.runId !== expectedRunId) {
      throw new Error('LEDGER_CROSS_RUN_EVENT');
    }
    const dedupeKey =
      event.type === 'RECONCILE'
        ? `${event.type}|${idKey}|${event.reconciledAtUtc ?? ''}|${event.durableOutcome ?? ''}`
        : `${event.type}|${idKey}`;
    const canonical = stableJson(event);
    const existing = seen.get(dedupeKey);
    if (existing !== undefined) {
      if (existing === canonical) return { accepted: true, duplicate: true };
      throw new Error(`LEDGER_DISCORDANT_DUPLICATE:${dedupeKey}`);
    }
    seen.set(dedupeKey, canonical);
    log.push(JSON.parse(JSON.stringify(event)));
    return { accepted: true, duplicate: false };
  }

  return {
    append,
    events: () => log.map((e) => JSON.parse(JSON.stringify(e))),
    size: () => log.length,
  };
}

/** Deterministic, reproducible evaluation over an append-only EMIT/FIN/RECONCILE ledger.
 * Cohort strictly by emittedAtUtc in [windowStartUtc, windowCutUtc); FIN after cut stays
 * in cohort; missing FIN becomes censored INTERRUPTED / T; favorable RECONCILE updates
 * durableOutcome without ever removing observed T/S. */
export function evaluateRunLedger(events, options) {
  const startMs = Date.parse(options.windowStartUtc);
  const cutMs = Date.parse(options.windowCutUtc);
  if (!Number.isFinite(startMs) || !Number.isFinite(cutMs) || cutMs <= startMs) {
    throw new Error('LEDGER_INVALID_WINDOW');
  }

  const collector = createLedgerCollector(options.expectedRunId);
  for (const event of events) collector.append(event);

  const byAttempt = new Map();
  for (const event of collector.events()) {
    const key = canonicalKey(event.attemptId);
    let rec = byAttempt.get(key);
    if (!rec) {
      rec = {
        attemptKey: key,
        runId: event.attemptId.runId,
        actorOpaque: event.attemptId.actorOpaque,
        ordinal: event.attemptId.ordinal,
        operationId: null,
        category: null,
        instanceId: null,
        emittedAtUtc: null,
        finishedAtUtc: null,
        elapsedObservedMs: null,
        operationalOutcome: null,
        httpOutcome: null,
        durableOutcome: 'NOT_APPLICABLE',
        acceptanceClass: null,
        legitimacy: null,
        correlationId: null,
        idempotencyDigest: null,
        receiptRef: null,
        censored: false,
        lateFin: false,
      };
      byAttempt.set(key, rec);
    }
    if (event.type === 'EMIT') {
      rec.operationId = event.operationId;
      rec.category = event.category;
      rec.instanceId = event.instanceId;
      rec.emittedAtUtc = event.emittedAtUtc;
      rec.legitimacy = event.legitimacy;
      rec.correlationId = event.correlationId ?? null;
      rec.idempotencyDigest = event.idempotencyDigest ?? null;
      if (event.category === 'M' && rec.durableOutcome === 'NOT_APPLICABLE') {
        rec.durableOutcome = 'UNRESOLVED';
      }
    } else if (event.type === 'FIN') {
      rec.finishedAtUtc = event.finishedAtUtc;
      rec.elapsedObservedMs = event.elapsedObservedMs;
      rec.operationalOutcome = event.operationalOutcome;
      rec.httpOutcome = event.httpOutcome;
      rec.acceptanceClass = event.acceptanceClass;
      if (event.receiptRef) rec.receiptRef = event.receiptRef;
      // parcial200 can NEVER be SUCCESS
      if (event.httpOutcome?.status === 200 && event.httpOutcome?.complete === false) {
        rec.operationalOutcome = 'INCOMPLETE';
        rec.acceptanceClass = 'T';
      }
    } else if (event.type === 'RECONCILE') {
      // Append-only durable outcome: NEVER erases observed T or S!
      rec.durableOutcome = event.durableOutcome;
      if (event.receiptRef) rec.receiptRef = event.receiptRef;
      if (event.durableOutcome === 'INTEGRITY_VIOLATION' && rec.acceptanceClass === 'SUCCESS') {
        rec.acceptanceClass = 'T';
      }
    }
  }

  let cohortCount = 0;
  let outsideCutCount = 0;
  let censoredCount = 0;
  let lateFinCount = 0;
  let F = 0n;
  let P = 0n;
  let M = 0n;
  let L = 0n;
  let T = 0n;
  let S = 0n;
  let integrityViolations = 0;
  let fixtureDefects = 0;
  const counts = { SUCCESS: 0, LEGITIMATE_CONFLICT: 0, T: 0, S: 0, OUTSIDE_C: 0 };
  const attempts = [];

  for (const rec of byAttempt.values()) {
    const emitMs = rec.emittedAtUtc ? Date.parse(rec.emittedAtUtc) : NaN;
    if (!Number.isFinite(emitMs) || emitMs < startMs || emitMs >= cutMs) {
      outsideCutCount++;
      rec.acceptanceClass = 'OUTSIDE_C';
      counts.OUTSIDE_C++;
      attempts.push(rec);
      continue;
    }

    cohortCount++;
    if (rec.category === 'F') F++;
    else if (rec.category === 'P') P++;
    else if (rec.category === 'M') M++;

    if (!rec.finishedAtUtc) {
      // Missing FIN (e.g., generator crash after EMIT or drain expiry) -> censored INTERRUPTED / T
      rec.censored = true;
      rec.operationalOutcome = 'INTERRUPTED';
      rec.acceptanceClass = 'T';
      censoredCount++;
    } else {
      const finMs = Date.parse(rec.finishedAtUtc);
      if (Number.isFinite(finMs) && finMs >= cutMs) {
        rec.lateFin = true;
        lateFinCount++;
      }
    }

    if (rec.durableOutcome === 'INTEGRITY_VIOLATION') {
      integrityViolations++;
    }
    if (rec.legitimacy?.source === 'FIXTURE_DEFECT') {
      fixtureDefects++;
    }

    const legitimate = rec.legitimacy?.legitimate !== false;
    if (legitimate) {
      L++;
      if (rec.acceptanceClass === 'T') {
        T++;
        counts.T++;
      } else if (rec.acceptanceClass === 'S') {
        S++;
        counts.S++;
      } else if (rec.acceptanceClass === 'LEGITIMATE_CONFLICT') {
        counts.LEGITIMATE_CONFLICT++;
      } else if (rec.acceptanceClass === 'SUCCESS') {
        counts.SUCCESS++;
      } else {
        // Any unclassified attempt in cohort defaults conservatively to T
        rec.acceptanceClass = 'T';
        T++;
        counts.T++;
      }
    } else {
      counts.OUTSIDE_C++;
    }
    attempts.push(rec);
  }

  const mix = evaluateMixExact(F, P, M);
  const failureRate = evaluateFailureRateStrict(T, S, L);
  const clockCheck = validateClockCalibration(options.clock);
  const dropped = Number(options.droppedIterations ?? 0);

  const invalidationReasons = [];
  if (options.enforceA1 !== false && !mix.valid) invalidationReasons.push('MIX_OUT_OF_TOLERANCE');
  if (!clockCheck.valid) invalidationReasons.push(...clockCheck.reasons);
  if (dropped > 0) invalidationReasons.push('DROPPED_ITERATIONS');
  if (fixtureDefects > 0) invalidationReasons.push('FIXTURE_DEFECT');

  let executionOutcome = 'APPROVED';
  if (invalidationReasons.length > 0) executionOutcome = 'INVALID';
  else if ((options.enforceFailureRate !== false && !failureRate.valid) || integrityViolations > 0)
    executionOutcome = 'FAILED';

  return {
    executionOutcome,
    invalidationReasons,
    cohortCount,
    outsideCutCount,
    censoredCount,
    lateFinCount,
    droppedIterations: dropped,
    integrityViolations,
    counts,
    mix: {
      valid: mix.valid,
      F: mix.F.toString(),
      P: mix.P.toString(),
      M: mix.M.toString(),
      N: mix.N.toString(),
    },
    failureRate: {
      valid: failureRate.valid,
      T: failureRate.T.toString(),
      S: failureRate.S.toString(),
      L: failureRate.L.toString(),
    },
    clock: clockCheck,
    attempts,
  };
}

/** Helper for k6 synchronous HTTP emission/completion capture using Date.now() immediately
 * before and after the synchronous HTTP call (never relying on http_req_failed for T/S). */
export function buildEmitEvent(params) {
  const event = {
    type: 'EMIT',
    attemptId: {
      runId: params.runId,
      actorOpaque: params.actorOpaque,
      ordinal: params.ordinal,
    },
    operationId: params.operationId,
    category: params.category,
    instanceId: params.instanceId,
    emittedAtUtc: new Date(params.emittedMs).toISOString(),
    legitimacy: params.legitimacy ?? { legitimate: true, source: 'LEGITIMATE' },
    correlationId: params.correlationId ?? null,
    idempotencyDigest: params.idempotencyDigest ?? null,
  };
  globalThis.spec009LedgerSink?.(event);
  return event;
}

export function buildFinEvent(params) {
  const event = {
    type: 'FIN',
    attemptId: {
      runId: params.runId,
      actorOpaque: params.actorOpaque,
      ordinal: params.ordinal,
    },
    finishedAtUtc: new Date(params.finishedMs).toISOString(),
    elapsedObservedMs: Math.max(0, params.finishedMs - params.emittedMs),
    operationalOutcome: params.operationalOutcome,
    httpOutcome: params.httpOutcome,
    acceptanceClass: params.acceptanceClass,
    receiptRef: params.receiptRef ?? null,
  };
  globalThis.spec009LedgerSink?.(event);
  return event;
}

/** Deterministic RFC-4122 UUIDv4-shaped correlation ID (pure ESM, zero Node imports). */
export function deterministicUuidV4(seed, vu, ordinal) {
  const h = (n) => {
    let x = (n >>> 0) ^ 0x9e3779b9;
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0).toString(16).padStart(8, '0');
  };
  const a = h(seed ^ (vu * 73856093) ^ (ordinal * 19349663));
  const b = h((seed + 1) ^ (vu * 83492791) ^ (ordinal * 2654435761));
  const c = h((seed + 2) ^ (vu * 2246822519) ^ (ordinal * 3266489917));
  const d = h((seed + 3) ^ (vu * 668265263) ^ (ordinal * 374761393));
  return `${a}-${b.slice(0, 4)}-4${b.slice(5, 8)}-8${c.slice(1, 4)}-${c.slice(4, 8)}${d}`;
}

/** Classifies a completed HTTP response into A2 operationalOutcome + acceptanceClass
 * without ever using k6 http_req_failed or counting parcial200 / 503 as SUCCESS. */
export function classifyHttpAttempt(res, expectedStatuses = [200]) {
  const status = res && typeof res.status === 'number' && res.status > 0 ? res.status : null;
  const body = res && typeof res.body === 'string' ? res.body : '';
  let complete = false;
  if (status === 204) {
    complete = true;
  } else if (status !== null && body.length > 0) {
    try {
      JSON.parse(body);
      complete = true;
    } catch {
      complete = false;
    }
  }
  if (status === null) {
    return {
      operationalOutcome: 'TIMEOUT',
      httpOutcome: { status: null, complete: false },
      acceptanceClass: 'T',
    };
  }
  if (expectedStatuses.includes(status)) {
    if (!complete) {
      return {
        operationalOutcome: 'INCOMPLETE',
        httpOutcome: { status, complete: false },
        acceptanceClass: 'T',
      };
    }
    return {
      operationalOutcome: 'SUCCESS',
      httpOutcome: { status, complete: true },
      acceptanceClass: 'SUCCESS',
    };
  }
  if (status === 409) {
    return {
      operationalOutcome: 'CONFLICT',
      httpOutcome: { status, complete },
      acceptanceClass: 'LEGITIMATE_CONFLICT',
    };
  }
  if (status === 429 || status === 503) {
    return {
      operationalOutcome: 'SATURATION',
      httpOutcome: { status, complete },
      acceptanceClass: 'S',
    };
  }
  if (status === 401 || status === 403) {
    return {
      operationalOutcome: 'SECURITY_DENIED',
      httpOutcome: { status, complete },
      acceptanceClass: 'T',
    };
  }
  return {
    operationalOutcome: 'TECHNICAL_FAILURE',
    httpOutcome: { status, complete },
    acceptanceClass: 'T',
  };
}
