import { Router, type CookieOptions, type ErrorRequestHandler, type Response } from 'express';
import { z } from 'zod';
import type { AppEnv } from '../../config/env.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  requireSession,
  readCookieValue,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { invalidCredentials, type LoginService } from './login.service.js';
import type { CsrfCookieNames } from '../../shared/security/csrf.js';

const loginSchema = z.strictObject({
  email: z
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  password: z.string().min(1).max(128),
});
const dniOnlySchema = z.strictObject({ dni: z.string() });

export function sessionCookieOptions(secure: boolean): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/' };
}

export function auditMalformedLoginJson(login: LoginService): ErrorRequestHandler {
  return async (error: unknown, req, _res, next) => {
    if (
      req.method === 'POST' &&
      /^\/api\/v1\/auth\/login\/?$/i.test(req.path) &&
      error instanceof SyntaxError &&
      'type' in error &&
      error.type === 'entity.parse.failed'
    ) {
      await login.rejectInvalidInput(req.ip);
    }
    next(error);
  };
}

export function createSessionRouter(
  login: LoginService,
  deps: AuthzMiddlewareDependencies,
  names: CsrfCookieNames,
  env: AppEnv,
) {
  const router = Router();
  const options = sessionCookieOptions(env.COOKIE_SECURE);
  const clearCsrfContext = (res: Response) => {
    res.clearCookie(names.preAuthCookieName, options);
    res.clearCookie(names.csrfCookieName, options);
  };
  router.post('/auth/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      await login.rejectInvalidInput(req.ip);
      if (dniOnlySchema.safeParse(req.body).success) throw invalidCredentials();
      throw parsed.error;
    }
    const { email, password } = parsed.data;
    const result = await login.login(email, password, {
      ip: req.ip,
      userAgent: req.get('user-agent'),
      previousSessionToken: (req as AuthenticatedRequest).activeCsrfSessionId
        ? readCookieValue(req, names.sessionCookieName)
        : undefined,
    });
    clearCsrfContext(res);
    res.cookie(names.sessionCookieName, result.rawToken, {
      ...options,
      expires: result.session.absoluteExpiresAt,
    });
    res.set('Cache-Control', 'no-store').json(result.identity);
  });

  router.post(
    '/auth/logout',
    requireSession(deps, { allowMfaPending: true, touchActivity: false }),
    async (req, res) => {
      const context = (req as AuthenticatedRequest).authSession!;
      let result;
      try {
        result = await deps.sessionService.revokeSessionById({
          sessionId: context.sessionId,
          reason: 'USER_LOGOUT',
          actorAccountId: context.accountId,
          ipAddress: req.ip,
        });
      } catch {
        await deps.auditRepository.recordNonSuccessIndependent({
          action: 'SESSION_LOGGED_OUT',
          targetResource: 'session',
          targetId: context.sessionId,
          actorAccountId: context.accountId,
          ipAddress: req.ip,
          outcome: 'FAILED',
          reasonCode: 'LOGOUT_TRANSACTION_FAILED',
          metadata: { scope: 'session' },
        });
        throw new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible cerrar sesión.');
      }
      if (!result.revoked) {
        await deps.auditRepository.recordNonSuccessIndependent({
          action: 'AUTHORIZATION_DENIED',
          targetResource: 'session',
          targetId: context.sessionId,
          actorAccountId: context.accountId,
          ipAddress: req.ip,
          outcome: 'DENIED',
          reasonCode: 'SESSION_NOT_ACTIVE',
          metadata: { scope: 'session' },
        });
        throw new HttpError(401, 'UNAUTHENTICATED', 'Sesión ausente, expirada o revocada.');
      }
      res.clearCookie(names.sessionCookieName, options);
      clearCsrfContext(res);
      res.status(204).end();
    },
  );

  router.get('/auth/me', requireSession(deps), async (req, res) => {
    const session = (req as AuthenticatedRequest).authSession!;
    const linked = await deps.prisma.accountHospitalLink.findUnique({
      where: { accountId: session.accountId },
      select: { id: true },
    });
    res.set('Cache-Control', 'no-store').json({
      authLevel: session.authLevel,
      mfaStatus: session.mfaStatus,
      account: {
        id: session.accountId,
        email: session.email,
        roles: session.roles,
        hasLinkedHospitalRecord: linked !== null,
      },
    });
  });
  return router;
}
