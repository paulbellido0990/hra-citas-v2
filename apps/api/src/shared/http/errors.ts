import { ResourceBusy, type ResourceAdmission } from '../db/resource-admission.js';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { resolveCorrelationId } from '../observability/correlation.js';
import { markHttpError } from '../observability/logger.js';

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

const responseErrorCodes = new WeakMap<Response, string>();

export function httpErrorCodeForResponse(res: Response): string | undefined {
  return responseErrorCodes.get(res);
}

export function sendApiError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  retryAfterSeconds?: number,
): void {
  responseErrorCodes.set(res, code);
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

export function isMalformedJsonError(err: unknown): boolean {
  if (!(err instanceof SyntaxError)) {
    return false;
  }
  const candidate = err as SyntaxError & { status?: number; type?: string };
  return candidate.status === 400 || candidate.type === 'entity.parse.failed';
}

export function jsonBodyTooLarge(error: unknown, message: string): HttpError | undefined {
  if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.too.large') {
    return new HttpError(413, 'PAYLOAD_TOO_LARGE', message);
  }
}

export function capacityUnavailable(req: Pick<Request, 'originalUrl'>) {
  const report =
    /^\/api\/v1\/admin\/(?:reports(?:\/|$)|observability(?:\/|$)|audit-logs\/actions(?:\/|$))/i.test(
      req.originalUrl.split('?')[0]!,
    );
  return new HttpError(
    503,
    report ? 'REPORT_UNAVAILABLE' : 'SERVICE_UNAVAILABLE',
    report ? 'No fue posible consultar el reporte.' : 'El servicio no esta disponible.',
    1,
  );
}

export function createErrorHandler(
  resources?: ResourceAdmission,
  markCapacity?: (req: Request, res: Response) => void,
) {
  return (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    // Express identifies error middleware by its four parameters.
    void _next;
    if (res.headersSent) {
      markHttpError(res, 'RESPONSE_INTERRUPTED');
      res.destroy();
      return;
    }

    if (
      !(err instanceof ZodError) &&
      !isMalformedJsonError(err) &&
      (err instanceof ResourceBusy ||
        (resources?.capacityFailed() && (!(err instanceof HttpError) || err.statusCode === 500)))
    ) {
      markCapacity?.(_req, res);
      const error = capacityUnavailable(_req);
      res.set('Cache-Control', 'no-store');
      sendApiError(res, error.statusCode, error.code, error.message, error.retryAfterSeconds);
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

    markHttpError(res, 'INTERNAL_SERVER_ERROR');
    sendApiError(
      res,
      500,
      'INTERNAL_SERVER_ERROR',
      'Ocurrió un error interno al procesar la solicitud.',
    );
  };
}
