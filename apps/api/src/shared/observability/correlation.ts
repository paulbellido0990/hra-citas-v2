import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const CORRELATION_ID_HEADER = 'X-Correlation-Id';

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CorrelationContext {
  correlationId: string;
}

const correlationStorage = new AsyncLocalStorage<CorrelationContext>();

export function isValidUuidV4(value: string | undefined): value is string {
  return typeof value === 'string' && UUID_V4_PATTERN.test(value.trim());
}

export function getCorrelationId(): string | undefined {
  return correlationStorage.getStore()?.correlationId;
}

export function resolveCorrelationId(candidate?: string): string {
  if (isValidUuidV4(candidate)) {
    return candidate.trim().toLowerCase();
  }
  const active = getCorrelationId();
  if (active) {
    return active;
  }
  return randomUUID();
}

export function runWithCorrelationId<T>(correlationId: string | undefined, fn: () => T): T {
  const resolved = isValidUuidV4(correlationId) ? correlationId.trim().toLowerCase() : randomUUID();
  return correlationStorage.run({ correlationId: resolved }, fn);
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header(CORRELATION_ID_HEADER);
  const correlationId = isValidUuidV4(incoming) ? incoming.trim().toLowerCase() : randomUUID();

  res.setHeader(CORRELATION_ID_HEADER, correlationId);
  correlationStorage.run({ correlationId }, () => {
    next();
  });
}
