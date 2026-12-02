import { createHash } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { AuthenticatedRequest } from '../../modules/access-control/authz.middleware.js';
import { secureCompareHexHashes } from '../security/tokens.js';
import { HttpError, sendApiError } from './errors.js';

export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{16,128}$/;

const FORBIDDEN_SECRET_KEY_PATTERN =
  /(password|passwd|secret|token|cookie|authorization|otpauth|manual_?key|ciphertext|auth_?tag|private_?key|totp_?code|recovery_?code)/i;

const FORBIDDEN_SECRET_VALUE_PATTERNS: ReadonlyArray<RegExp> = [
  /\$argon2(?:id|i|d)\$/i,
  /otpauth:\/\//i,
  /^Bearer\s+/i,
];

export interface IdempotentHandlerResult<T extends Prisma.InputJsonValue = Prisma.InputJsonValue> {
  status: number;
  body: T;
}

export interface IdempotentExecutionResult<T = unknown> {
  replayed: boolean;
  status: number;
  body: T;
}

export interface IdempotencyRequestContext {
  key: string | null;
  operation: string;
  actorAccountId: string;
  requestHash: string;
  executeAtomic: <T extends Prisma.InputJsonValue>(
    handler: (tx: Prisma.TransactionClient) => Promise<IdempotentHandlerResult<T>>,
    authorize?: (tx: Prisma.TransactionClient) => Promise<void>,
    beforeTransactionLocks?: (tx: Prisma.TransactionClient) => Promise<void>,
  ) => Promise<IdempotentExecutionResult<T>>;
}

export type IdempotentRequest = AuthenticatedRequest & {
  idempotency?: IdempotencyRequestContext;
};

export interface IdempotencyMiddlewareOptions {
  prisma: PrismaClient;
  operation: string;
  ttlMs?: number;
  required?: boolean;
  clock?: () => Date;
}

class NonSuccessTransactionAbort<T extends Prisma.InputJsonValue> extends Error {
  constructor(public readonly result: IdempotentHandlerResult<T>) {
    super('NON_SUCCESS_TRANSACTION_ROLLBACK');
    this.name = 'NonSuccessTransactionAbort';
  }
}

function serializeCanonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (typeof value === 'bigint') {
    return JSON.stringify(value.toString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeCanonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const ownKeys = Object.keys(obj).sort();
    const entries: string[] = [];
    for (const key of ownKeys) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) {
        continue;
      }
      const entry = obj[key];
      if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${serializeCanonicalJson(entry)}`);
    }
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(String(value));
}

export function computeIdempotencyRequestHash(input: {
  operation: string;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
}): string {
  const canonicalJson = serializeCanonicalJson({
    operation: input.operation,
    params: input.params ?? {},
    query: input.query ?? {},
    body: input.body ?? null,
  });
  return createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

export function parseRequiredIdempotencyKey(value: string | undefined): string {
  if (!value || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new HttpError(
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'Se requiere una clave de idempotencia válida.',
    );
  }
  return value;
}

export function deriveAdvisoryLockKey(
  actorAccountId: string,
  operation: string,
  idempotencyKey: string,
): bigint {
  const digest = createHash('sha256')
    .update(`idempotency:${actorAccountId}:${operation}:${idempotencyKey}`, 'utf8')
    .digest();
  return digest.readBigInt64BE(0);
}

export function assertNoSecretsInIdempotentResponse(value: unknown, path = '$'): void {
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value === 'string') {
    for (const pattern of FORBIDDEN_SECRET_VALUE_PATTERNS) {
      if (pattern.test(value)) {
        throw new HttpError(
          500,
          'IDEMPOTENCY_SECRET_GUARD',
          `Respuesta rechazada para almacenamiento idempotente por contener secreto en ${path}.`,
        );
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      assertNoSecretsInIdempotentResponse(value[index], `${path}[${index}]`);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_SECRET_KEY_PATTERN.test(key)) {
        throw new HttpError(
          500,
          'IDEMPOTENCY_SECRET_GUARD',
          `Respuesta rechazada para almacenamiento idempotente por contener clave confidencial (${key}).`,
        );
      }
      assertNoSecretsInIdempotentResponse(entry, `${path}.${key}`);
    }
  }
}

export async function runIdempotentTransaction<T extends Prisma.InputJsonValue>(options: {
  prisma: PrismaClient;
  actorAccountId: string;
  operation: string;
  idempotencyKey: string | null;
  requestHash: string;
  ttlMs?: number;
  clock?: () => Date;
  handler: (tx: Prisma.TransactionClient) => Promise<IdempotentHandlerResult<T>>;
  onReplay?: (tx: Prisma.TransactionClient) => Promise<void>;
  authorize?: (tx: Prisma.TransactionClient) => Promise<void>;
  beforeTransactionLocks?: (tx: Prisma.TransactionClient) => Promise<void>;
}): Promise<IdempotentExecutionResult<T>> {
  const { prisma, actorAccountId, operation, idempotencyKey, requestHash, handler, authorize } =
    options;
  const ttlMs = options.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
  const clock = options.clock ?? (() => new Date());

  if (!idempotencyKey) {
    try {
      const result = await prisma.$transaction(async (tx) => {
        await options.beforeTransactionLocks?.(tx);
        await authorize?.(tx);
        const outcome = await handler(tx);
        if (outcome.status < 200 || outcome.status >= 300) {
          throw new NonSuccessTransactionAbort(outcome);
        }
        return outcome;
      });
      return {
        replayed: false,
        status: result.status,
        body: result.body,
      };
    } catch (error) {
      if (error instanceof NonSuccessTransactionAbort) {
        const aborted = error.result as IdempotentHandlerResult<T>;
        return {
          replayed: false,
          status: aborted.status,
          body: aborted.body,
        };
      }
      throw error;
    }
  }

  const lockKey = deriveAdvisoryLockKey(actorAccountId, operation, idempotencyKey);

  try {
    return await prisma.$transaction(async (tx) => {
      await options.beforeTransactionLocks?.(tx);
      // Bloqueo consultivo transaccional en PostgreSQL: serializa reintentos concurrentes
      // por (actorAccountId, operation, idempotencyKey) entre múltiples réplicas sin memoria local.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey.toString()}::bigint)`;

      await authorize?.(tx);
      const now = clock();
      const existing = await tx.idempotencyRecord.findUnique({
        where: {
          actorAccountId_operation_idempotencyKey: {
            actorAccountId,
            operation,
            idempotencyKey,
          },
        },
      });

      if (existing) {
        if (existing.expiresAt.getTime() > now.getTime()) {
          if (!secureCompareHexHashes(existing.requestHash, requestHash)) {
            throw new HttpError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'La clave Idempotency-Key ya fue utilizada con una solicitud diferente.',
            );
          }

          await options.onReplay?.(tx);
          return {
            replayed: true,
            status: existing.responseStatus,
            body: existing.responseBody as T,
          };
        }

        // Registro expirado: se elimina dentro de la misma transacción antes de re-ejecutar.
        await tx.idempotencyRecord.delete({
          where: {
            actorAccountId_operation_idempotencyKey: {
              actorAccountId,
              operation,
              idempotencyKey,
            },
          },
        });
      }

      const result = await handler(tx);

      // Si el handler devuelve un estado no exitoso sin lanzar excepción, revierte toda la transacción
      // (mutaciones de negocio y auditoría SUCCESS) y conserva la respuesta HTTP para el cliente.
      if (result.status < 200 || result.status >= 300) {
        throw new NonSuccessTransactionAbort(result);
      }

      // Persiste únicamente respuestas 2xx deterministas y estrictamente libres de secretos.
      assertNoSecretsInIdempotentResponse(result.body);
      const expiresAt = new Date(now.getTime() + ttlMs);

      await tx.idempotencyRecord.create({
        data: {
          idempotencyKey,
          actorAccountId,
          operation,
          requestHash,
          responseStatus: result.status,
          responseBody: result.body,
          expiresAt,
        },
      });

      return {
        replayed: false,
        status: result.status,
        body: result.body,
      };
    });
  } catch (error) {
    if (error instanceof NonSuccessTransactionAbort) {
      const aborted = error.result as IdempotentHandlerResult<T>;
      return {
        replayed: false,
        status: aborted.status,
        body: aborted.body,
      };
    }
    throw error;
  }
}

export function idempotencyMiddleware(options: IdempotencyMiddlewareOptions): RequestHandler {
  const { prisma, operation, ttlMs, required = false, clock } = options;

  return (req: Request, res: Response, next: NextFunction): void => {
    const authReq = req as IdempotentRequest;
    const rawHeader = req.header(IDEMPOTENCY_KEY_HEADER);
    const trimmedKey = rawHeader?.trim();

    if (!trimmedKey) {
      if (required) {
        sendApiError(
          res,
          400,
          'MISSING_IDEMPOTENCY_KEY',
          'La cabecera Idempotency-Key es obligatoria para esta operación.',
        );
        return;
      }
    } else if (!IDEMPOTENCY_KEY_PATTERN.test(trimmedKey)) {
      sendApiError(
        res,
        400,
        'INVALID_IDEMPOTENCY_KEY',
        'La cabecera Idempotency-Key debe tener entre 16 y 128 caracteres ASCII imprimibles sin espacios.',
      );
      return;
    }

    const actorAccountId = authReq.authSession?.accountId;
    if (!actorAccountId) {
      sendApiError(
        res,
        401,
        'UNAUTHENTICATED',
        'Autenticación requerida para operaciones idempotentes.',
      );
      return;
    }

    const requestHash = computeIdempotencyRequestHash({
      operation,
      params: req.params as Record<string, unknown>,
      query: req.query as Record<string, unknown>,
      body: req.body,
    });

    authReq.idempotency = {
      key: trimmedKey ?? null,
      operation,
      actorAccountId,
      requestHash,
      executeAtomic: async (handler, authorize, beforeTransactionLocks) => {
        const result = await runIdempotentTransaction({
          prisma,
          actorAccountId,
          operation,
          idempotencyKey: trimmedKey ?? null,
          requestHash,
          ttlMs,
          clock,
          handler,
          authorize,
          beforeTransactionLocks,
        });

        if (result.replayed) {
          res.setHeader('Idempotency-Replayed', 'true');
        }
        return result;
      },
    };

    next();
  };
}
