declare module '*.k6.js' {
  import type { EmitEvent, FinEvent } from './spec009-ledger.js';

  export interface RunnerStepResult {
    emit: EmitEvent;
    fin: FinEvent;
    response?: unknown;
  }

  export const PROFILE_A_CONTRACT: Record<string, unknown>;
  export const PROFILE_B_CONTRACT: Record<string, unknown>;
  export const PROFILE_C_CONTRACT: Record<string, unknown>;
  export const PROFILE_D_CONTRACT: Record<string, unknown>;
  export const PROFILE_E_CONTRACT: Record<string, unknown>;
  export const PROFILE_G_CONTRACT: Record<string, unknown>;
  export const PROFILE_H_CONTRACT: Record<string, unknown>;
  export const PROFILE_STRESS3000_CONTRACT: Record<string, unknown>;
  export const PROFILE_DEMAND800_CONTRACT: Record<string, unknown>;
  export const options: Record<string, unknown>;
  export function deterministicPauseSeconds(seed: number, vu: number, iter: number): number;
  export function resetCapacityActorState(): void;
  export function runBooking(data?: Record<string, unknown>): RunnerStepResult;
  export function runCatalogs(data?: Record<string, unknown>): RunnerStepResult;
  export function runIdempotentReplay(data?: Record<string, unknown>): RunnerStepResult;
  export function runScheduledMutation(data?: Record<string, unknown>): RunnerStepResult;
  export function runProbes(data?: Record<string, unknown>): {
    observedAtUtc: string;
    targetUrl: string;
    healthStatus: number;
    healthMs: number;
    readyStatus: number;
    readyMs: number;
  };
  export default function (data?: Record<string, unknown>): RunnerStepResult;
}
