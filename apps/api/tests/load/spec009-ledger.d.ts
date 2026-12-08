export type OperationCategory = 'F' | 'P' | 'M';

export interface AttemptId {
  runId: string;
  actorOpaque: string;
  ordinal: number;
}

export interface AttemptLegitimacy {
  legitimate: boolean;
  source: 'LEGITIMATE' | 'DELIBERATE_SECURITY' | 'FIXTURE_DEFECT' | 'SERVICE_DEFECT';
}

export type OperationalOutcome =
  | 'SUCCESS'
  | 'CONFLICT'
  | 'SECURITY_DENIED'
  | 'ABUSE'
  | 'SATURATION'
  | 'TECHNICAL_FAILURE'
  | 'TIMEOUT'
  | 'INTERRUPTED'
  | 'INCOMPLETE'
  | 'UNCERTAIN';

export type DurableOutcome =
  'NOT_APPLICABLE' | 'UNRESOLVED' | 'CONFIRMED' | 'NOT_CONFIRMED' | 'INTEGRITY_VIOLATION';

export type AcceptanceClass = 'SUCCESS' | 'LEGITIMATE_CONFLICT' | 'T' | 'S' | 'OUTSIDE_C';

export interface EmitEvent {
  type: 'EMIT';
  attemptId: AttemptId;
  operationId: string;
  category: OperationCategory;
  instanceId: string;
  emittedAtUtc: string;
  legitimacy: AttemptLegitimacy;
  correlationId?: string | null;
  idempotencyDigest?: string | null;
}

export interface FinEvent {
  type: 'FIN';
  attemptId: AttemptId;
  finishedAtUtc: string;
  elapsedObservedMs: number;
  operationalOutcome: OperationalOutcome;
  httpOutcome: { status: number | null; complete: boolean };
  acceptanceClass: AcceptanceClass;
  receiptRef?: string | null;
}

export interface ReconcileEvent {
  type: 'RECONCILE';
  attemptId: AttemptId;
  reconciledAtUtc: string;
  durableOutcome: DurableOutcome;
  receiptRef?: string | null;
  note?: string;
}

export type LedgerEvent = EmitEvent | FinEvent | ReconcileEvent;

export interface ClockCalibration {
  accredited: boolean;
  maxDriftMs: number;
  jumped: boolean;
  regressed: boolean;
  uncertain?: boolean;
}

export interface EvaluatedAttempt {
  attemptKey: string;
  runId: string;
  actorOpaque: string;
  ordinal: number;
  operationId: string | null;
  category: OperationCategory | null;
  instanceId: string | null;
  emittedAtUtc: string | null;
  finishedAtUtc: string | null;
  elapsedObservedMs: number | null;
  operationalOutcome: OperationalOutcome | null;
  httpOutcome: { status: number | null; complete: boolean } | null;
  durableOutcome: DurableOutcome;
  acceptanceClass: AcceptanceClass | null;
  legitimacy: AttemptLegitimacy | null;
  correlationId: string | null;
  idempotencyDigest: string | null;
  receiptRef: string | null;
  censored: boolean;
  lateFin: boolean;
}

export interface LedgerEvaluation {
  executionOutcome: 'APPROVED' | 'FAILED' | 'INVALID';
  invalidationReasons: string[];
  cohortCount: number;
  outsideCutCount: number;
  censoredCount: number;
  lateFinCount: number;
  droppedIterations: number;
  integrityViolations: number;
  counts: {
    SUCCESS: number;
    LEGITIMATE_CONFLICT: number;
    T: number;
    S: number;
    OUTSIDE_C: number;
  };
  mix: { valid: boolean; F: string; P: string; M: string; N: string };
  failureRate: { valid: boolean; T: string; S: string; L: string };
  clock: { valid: boolean; reasons: string[] };
  attempts: EvaluatedAttempt[];
}

export const MACROCYCLE_OPERATIONS: ReadonlyArray<{
  operationId: string;
  category: OperationCategory;
}>;
export function buildMacrocycle21_6_3(): Array<{
  operationId: string;
  category: OperationCategory;
  index: number;
}>;
export function evaluateMixExact(
  F: bigint | number,
  P: bigint | number,
  M: bigint | number,
): {
  valid: boolean;
  F: bigint;
  P: bigint;
  M: bigint;
  N: bigint;
  fOk: boolean;
  pOk: boolean;
  mOk: boolean;
};
export function evaluateFailureRateStrict(
  T: bigint | number,
  S: bigint | number,
  L: bigint | number,
): {
  valid: boolean;
  T: bigint;
  S: bigint;
  L: bigint;
  lhs: bigint;
};
export function validateClockCalibration(clock?: ClockCalibration): {
  valid: boolean;
  reasons: string[];
};
export function createLedgerCollector(expectedRunId?: string): {
  append(event: LedgerEvent): { accepted: boolean; duplicate: boolean };
  events(): LedgerEvent[];
  size(): number;
};
export function evaluateRunLedger(
  events: readonly LedgerEvent[],
  options: {
    windowStartUtc: string;
    windowCutUtc: string;
    droppedIterations?: number;
    clock?: ClockCalibration;
    expectedRunId?: string;
    /** Internal common accounting switch; profile selection belongs to evaluateProfileLedger. */
    enforceA1?: boolean;
    enforceFailureRate?: boolean;
  },
): LedgerEvaluation;
export function buildEmitEvent(params: {
  runId: string;
  actorOpaque: string;
  ordinal: number;
  operationId: string;
  category: OperationCategory;
  instanceId: string;
  emittedMs: number;
  legitimacy?: AttemptLegitimacy;
  correlationId?: string | null;
  idempotencyDigest?: string | null;
}): EmitEvent;
export function buildFinEvent(params: {
  runId: string;
  actorOpaque: string;
  ordinal: number;
  emittedMs: number;
  finishedMs: number;
  operationalOutcome: OperationalOutcome;
  httpOutcome: { status: number | null; complete: boolean };
  acceptanceClass: AcceptanceClass;
  receiptRef?: string | null;
}): FinEvent;

export function deterministicUuidV4(seed: number, vu: number, ordinal: number): string;

export function classifyHttpAttempt(
  res: { status?: number | null; body?: string | null } | null | undefined,
  expectedStatuses?: readonly number[],
): {
  operationalOutcome: OperationalOutcome;
  httpOutcome: { status: number | null; complete: boolean };
  acceptanceClass: AcceptanceClass;
};
