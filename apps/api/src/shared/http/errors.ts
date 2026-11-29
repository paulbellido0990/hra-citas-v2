import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { ZodError } from 'zod';
import { resolveCorrelationId } from '../observability/correlation.js';

export interface ApiErrorBody {
  code: string;
  message: string;
  correlationId: string;
}

export class HttpError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly retryAfterSeconds?: number;

  constructor(statusCode: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function sendApiError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  retryAfterSeconds?: number,
): void {
  if (typeof retryAfterSeconds === 'number' && retryAfterSeconds > 0) {
    res.setHeader('Retry-After', String(Math.ceil(retryAfterSeconds)));
  }

  const body: ApiErrorBody = {
    code,
    message,
    correlationId: resolveCorrelationId(),
  };

  res.status(statusCode).json(body);
}

export function createNotFoundHandler() {
  return (_req: Request, res: Response): void => {
    sendApiError(res, 404, 'NOT_FOUND', 'Recurso no encontrado.');
  };
}

function isMalformedJsonError(err: unknown): boolean {
  if (!(err instanceof SyntaxError)) {
    return false;
  }
  const candidate = err as SyntaxError & { status?: number; type?: string };
  return candidate.status === 400 || candidate.type === 'entity.parse.failed';
}

export function createErrorHandler(logger: Logger) {
  return (err: unknown, _req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) {
      next(err);
      return;
    }

    if (err instanceof HttpError) {
      sendApiError(res, err.statusCode, err.code, err.message, err.retryAfterSeconds);
      return;
    }

    if (err instanceof ZodError) {
      sendApiError(res, 400, 'VALIDATION_ERROR', 'La solicitud contiene datos inválidos.');
      return;
    }

    if (isMalformedJsonError(err)) {
      sendApiError(res, 400, 'INVALID_JSON', 'El cuerpo JSON de la solicitud es inválido.');
      return;
    }

    logger.error({ err }, 'Error no controlado en la solicitud HTTP');
    sendApiError(
      res,
      500,
      'INTERNAL_SERVER_ERROR',
      'Ocurrió un error interno al procesar la solicitud.',
    );
  };
}
