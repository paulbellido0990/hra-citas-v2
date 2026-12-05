export interface PreauthActorInput {
  actorOpaque: string;
  email: string;
  password: string;
  privileged?: boolean;
  totpSecret?: string;
}

export interface PreauthenticatedSession {
  actorOpaque: string;
  privileged?: boolean;
  mfaVerified?: boolean;
  totpSecret?: string;
  cookie: string;
  csrfToken: string;
  authenticatedAtUtc: string;
  idleExpiresAtUtc?: string;
  absoluteExpiresAtUtc?: string;
  authenticatedVia: string;
}

export function generateTotpCodeBase32(secretBase32: string, timestampMs?: number): string;

export function preauthenticateSpec009Actors(params: {
  apiBaseUrls: string[];
  origin?: string;
  actors: PreauthActorInput[];
  outputPath: string;
  repoRoot: string;
  delayBetweenMs?: number;
}): Promise<{ outputPath: string; sessions: PreauthenticatedSession[] }>;

export function renewSpec009Sessions(params: {
  apiBaseUrls: string[];
  origin?: string;
  actors: PreauthActorInput[];
  existingSessions: PreauthenticatedSession[];
  outputPath: string;
  repoRoot: string;
  renewBeforeExpiryMs?: number;
  forceRenew?: boolean;
  delayBetweenMs?: number;
}): Promise<{ outputPath: string; sessions: PreauthenticatedSession[]; renewedCount: number }>;
