declare module '*.k6.js' {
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
  export default function (data?: Record<string, unknown>): { emit: unknown; fin: unknown };
}
