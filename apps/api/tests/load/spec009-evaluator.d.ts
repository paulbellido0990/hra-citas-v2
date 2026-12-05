import type { ClockCalibration, LedgerEvaluation, LedgerEvent } from './spec009-ledger.js';
export const PROFILES: readonly string[];
export interface ProfileOptions {
  profile?: string;
  configurationProfile?: string;
  recordedProfile?: string;
  immutable?: boolean;
  purpose?: string;
  windowStartUtc: string;
  windowCutUtc: string;
  expectedRunId?: string;
  clock?: ClockCalibration;
  droppedIterations?: number;
  evidence?: Record<string, unknown>;
}
export function evaluateProfileLedger(
  events: readonly LedgerEvent[],
  options: ProfileOptions,
): LedgerEvaluation & {
  profile?: string;
  purpose?: string;
  profileOutcome: string;
  capacityAccredited: false;
  failureRateApplied: boolean;
  criteria: Record<string, { status: string; observed?: unknown; valid?: boolean }>;
  latencies: Record<string, number>;
};
