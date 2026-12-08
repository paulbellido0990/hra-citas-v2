export interface ClockWatchBracket {
  monoBeforeMs: number;
  utcMs: number;
  monoAfterMs: number;
  boundary?: 'start' | 'end' | 'periodic';
  retriesExhausted?: boolean;
}

export interface ClockWatchOptions {
  maxReadWidthMs?: number;
  maxAllowedDriftMs?: number;
  maxPreemptedRetries?: number;
  minCleanSamples?: number;
  intervalMs?: number;
  maxAllowedGapMs?: number;
  observerFailed?: boolean;
  retryBudgetExhausted?: boolean;
}

export interface ClockWatchEvaluation {
  source: string;
  accredited: boolean;
  jumped: boolean;
  regressed: boolean;
  uncertain: boolean;
  configInvalid: boolean;
  sequenceInvalid: boolean;
  observerFailed: boolean;
  maxDriftMs: number;
  maxDriftLowerBoundMs: number;
  maxReadWidthMs: number;
  maxUncoveredGapMs: number;
  maxAllowedDriftMs: number;
  maxAllowedReadWidthMs: number;
  maxPreemptedRetries: number;
  maxAllowedGapMs: number;
  sampleCount: number;
  cleanSamples: number;
  preemptedSamples: number;
  maxConsecutivePreempted: number;
  startCovered: boolean;
  endCovered: boolean;
  retryBudgetExhausted: boolean;
  coverageGapExceeded: boolean;
  retrospectiveTimestampAdjustment: boolean;
  reason: string;
}

export const CLOCK_WATCH_DEFAULTS: Readonly<{
  maxReadWidthMs: number;
  maxAllowedDriftMs: number;
  maxPreemptedRetries: number;
  minCleanSamples: number;
  intervalMs: number;
  minIntervalMs: number;
  maxAbsoluteGapMs: number;
}>;

export function parseClockWatchIntervalMs(raw: string | undefined): number;

export function evaluateClockBrackets(
  brackets: readonly ClockWatchBracket[] | null | undefined,
  options?: ClockWatchOptions,
): ClockWatchEvaluation;
