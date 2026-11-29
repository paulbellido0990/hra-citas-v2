import { Router, type Request } from 'express';
import { z } from 'zod';
import { HttpError } from '../../shared/http/errors.js';
import type { CsrfCookieNames } from '../../shared/security/csrf.js';
import {
  requireSession,
  readCookieValue,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import type { MfaService, MfaSession } from './mfa.service.js';
import { sessionCookieOptions } from './session.routes.js';

const codeSchema = z.strictObject({ code: z.string().regex(/^[0-9]{6}$/) });

export function mfaSession(req: Request, deps: AuthzMiddlewareDependencies): MfaSession {
  const context = (req as AuthenticatedRequest).authSession!;
  const rawToken = readCookieValue(req, deps.sessionCookieName);
  if (!rawToken) throw new HttpError(401, 'UNAUTHENTICATED', 'La sesión MFA no está vigente.');
  return { accountId: context.accountId, sessionId: context.sessionId, rawToken, ip: req.ip };
}

export function createMfaRouter(
  mfa: MfaService,
  deps: AuthzMiddlewareDependencies,
  names: CsrfCookieNames,
  secure: boolean,
) {
  const router = Router();
  const pending = requireSession(deps, { allowMfaPending: true, touchActivity: false });
  const cookie = sessionCookieOptions(secure);

  router.post('/auth/mfa/enroll/start', pending, async (req, res) => {
    const response = await mfa.start(mfaSession(req, deps));
    res.set('Cache-Control', 'no-store').json(response);
  });
  for (const [path, enrolling] of [
    ['/auth/mfa/enroll/confirm', true],
    ['/auth/mfa/verify', false],
  ] as const) {
    router.post(path, pending, async (req, res) => {
      const actor = mfaSession(req, deps);
      const input = codeSchema.safeParse(req.body);
      if (!input.success) {
        await mfa.recordFailure(
          'MFA_VERIFICATION_FAILED',
          actor,
          new HttpError(400, 'INVALID_MFA_INPUT', 'Solicitud inválida.'),
        );
        throw input.error;
      }
      const { rotation, identity } = await mfa.verify(actor, input.data.code, enrolling);
      res.clearCookie(names.preAuthCookieName, cookie);
      res.clearCookie(names.csrfCookieName, cookie);
      res.cookie(names.sessionCookieName, rotation.rawToken, {
        ...cookie,
        expires: rotation.session.absoluteExpiresAt,
      });
      res.set('Cache-Control', 'no-store').json(identity);
    });
  }
  return router;
}
