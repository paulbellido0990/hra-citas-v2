export interface PreauthActorInput {
  actorOpaque: string;
  email: string;
  password: string;
}

export interface PreauthenticatedSession {
  actorOpaque: string;
  cookie: string;
  csrfToken: string;
  authenticatedAtUtc: string;
  authenticatedVia: string;
}

export function preauthenticateSpec009Actors(params: {
  apiBaseUrls: string[];
  origin?: string;
  actors: PreauthActorInput[];
  outputPath: string;
  repoRoot: string;
  delayBetweenMs?: number;
}): Promise<{ outputPath: string; sessions: PreauthenticatedSession[] }>;
