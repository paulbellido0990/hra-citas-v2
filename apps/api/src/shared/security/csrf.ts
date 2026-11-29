import { doubleCsrf } from 'csrf-csrf';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { resolveCorrelationId } from '../observability/correlation.js';
import { generateOpaqueToken, hashOpaqueToken } from './tokens.js';

export const CSRF_HEADER_NAME = 'x-csrf-token';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ALLOWED_FETCH_SITES = new Set(['same-origin', 'same-site', 'none']);

export interface CsrfCookieNames {
  sessionCookieName: string;
  preAuthCookieName: string;
  csrfCookieName: string;
}

export function getCsrfCookieNames(cookieSecure: boolean): CsrfCookieNames {
  return {
    sessionCookieName: cookieSecure ? '__Host-hra_sid' : 'hra_sid',
    preAuthCookieName: cookieSecure ? '__Host-hra_pre' : 'hra_pre',
    csrfCookieName: cookieSecure ? '__Host-hra_csrf' : 'hra_csrf',
  };
}

export interface CsrfProtectionConfig {
  csrfSecret: string;
  cookieSecure: boolean;
  allowedOrigins: string[];
  /**
   * Optional override for reading an active session context identifier.
   * Defaults to reading the HttpOnly session cookie (__Host-hra_sid / hra_sid).
   */
  resolveSessionCookie?: (req: Request) => string | undefined;
}

export interface CsrfProtectionBundle {
  cookieNames: CsrfCookieNames;
  issueCsrfToken: (req: Request, res: Response) => string;
  originAndFetchMetadataMiddleware: RequestHandler;
  csrfProtectionMiddleware: RequestHandler;
  csrfErrorHandler: (err: unknown, req: Request, res: Response, next: NextFunction) => void;
}

function readCookie(req: Request, name: string): string | undefined {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const value = cookies?.[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function normalizeOrigin(raw: string): string | null {
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

export function createCsrfProtection(config: CsrfProtectionConfig): CsrfProtectionBundle {
  const cookieNames = getCsrfCookieNames(config.cookieSecure);
  const allowedOriginSet = new Set(
    config.allowedOrigins
      .map((origin) => normalizeOrigin(origin))
      .filter((origin): origin is string => origin !== null),
  );

  const readActiveSessionToken = (req: Request): string | undefined => {
    if (config.resolveSessionCookie) {
      return config.resolveSessionCookie(req);
    }
    return readCookie(req, cookieNames.sessionCookieName);
  };

  const getSessionIdentifier = (req: Request): string => {
    const activeSessionToken = readActiveSessionToken(req);
    if (activeSessionToken) {
      return `sid:${hashOpaqueToken(activeSessionToken)}`;
    }

    const preAuthToken = readCookie(req, cookieNames.preAuthCookieName);
    if (preAuthToken) {
      return `pre:${hashOpaqueToken(preAuthToken)}`;
    }

    // Sin sesión ni contexto preautenticado: identificador único imposible de emparejar
    return `none:${generateOpaqueToken().tokenHash}`;
  };

  const { invalidCsrfTokenError, generateCsrfToken, doubleCsrfProtection } = doubleCsrf({
    getSecret: () => config.csrfSecret,
    getSessionIdentifier,
    cookieName: cookieNames.csrfCookieName,
    cookieOptions: {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      path: '/',
    },
    size: 64,
    ignoredMethods: ['GET', 'HEAD', 'OPTIONS'],
    getCsrfTokenFromRequest: (req: Request) => {
      const header = req.headers[CSRF_HEADER_NAME];
      return typeof header === 'string' ? header : undefined;
    },
  });

  const issueCsrfToken = (req: Request, res: Response): string => {
    const activeSessionToken = readActiveSessionToken(req);

    if (!activeSessionToken) {
      let preAuthToken = readCookie(req, cookieNames.preAuthCookieName);
      if (!preAuthToken) {
        preAuthToken = generateOpaqueToken().rawToken;
        res.cookie(cookieNames.preAuthCookieName, preAuthToken, {
          httpOnly: true,
          sameSite: 'lax',
          secure: config.cookieSecure,
          path: '/',
        });
        const mutableCookies = (req.cookies ?? {}) as Record<string, string>;
        mutableCookies[cookieNames.preAuthCookieName] = preAuthToken;
        req.cookies = mutableCookies;
      }
    } else if (readCookie(req, cookieNames.preAuthCookieName)) {
      res.clearCookie(cookieNames.preAuthCookieName, {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.cookieSecure,
        path: '/',
      });
    }

    return generateCsrfToken(req, res, { overwrite: true });
  };

  const originAndFetchMetadataMiddleware: RequestHandler = (req, res, next) => {
    if (SAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const secFetchSite = req.header('sec-fetch-site')?.trim().toLowerCase();
    if (secFetchSite && !ALLOWED_FETCH_SITES.has(secFetchSite)) {
      res.status(403).json({
        code: 'CSRF_FORBIDDEN',
        message: 'Solicitud bloqueada por política de origen (Sec-Fetch-Site).',
        correlationId: resolveCorrelationId(),
      });
      return;
    }

    const originHeader = req.header('origin')?.trim();
    if (originHeader) {
      const normalized = normalizeOrigin(originHeader);
      if (!normalized || !allowedOriginSet.has(normalized)) {
        res.status(403).json({
          code: 'CSRF_FORBIDDEN',
          message: 'Solicitud bloqueada por origen no autorizado.',
          correlationId: resolveCorrelationId(),
        });
        return;
      }
    } else {
      const refererHeader = req.header('referer')?.trim();
      if (refererHeader) {
        const normalizedReferer = normalizeOrigin(refererHeader);
        if (!normalizedReferer || !allowedOriginSet.has(normalizedReferer)) {
          res.status(403).json({
            code: 'CSRF_FORBIDDEN',
            message: 'Solicitud bloqueada por origen Referer no autorizado.',
            correlationId: resolveCorrelationId(),
          });
          return;
        }
      }
    }

    next();
  };

  const csrfProtectionMiddleware: RequestHandler = (req, res, next) => {
    if (SAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const activeSessionToken = readActiveSessionToken(req);
    const preAuthToken = readCookie(req, cookieNames.preAuthCookieName);
    if (!activeSessionToken && !preAuthToken) {
      res.status(403).json({
        code: 'CSRF_FORBIDDEN',
        message: 'Contexto CSRF ausente o inválido.',
        correlationId: resolveCorrelationId(),
      });
      return;
    }

    originAndFetchMetadataMiddleware(req, res, () => {
      doubleCsrfProtection(req, res, next);
    });
  };

  const csrfErrorHandler = (
    err: unknown,
    _req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    if (err === invalidCsrfTokenError) {
      res.status(403).json({
        code: 'CSRF_FORBIDDEN',
        message: 'Token CSRF ausente, inválido o perteneciente a otro contexto de sesión.',
        correlationId: resolveCorrelationId(),
      });
      return;
    }
    next(err);
  };

  return {
    cookieNames,
    issueCsrfToken,
    originAndFetchMetadataMiddleware,
    csrfProtectionMiddleware,
    csrfErrorHandler,
  };
}
