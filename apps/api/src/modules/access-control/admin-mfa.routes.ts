import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../../shared/http/errors.js';
import {
  idempotencyMiddleware,
  type IdempotentRequest,
} from '../../shared/http/idempotency.middleware.js';
import { mfaSession } from '../auth/mfa.routes.js';
import { resetReasonSchema, type MfaService } from '../auth/mfa.service.js';
import {
  requireMfa,
  requirePermission,
  requireSession,
  type AuthzMiddlewareDependencies,
} from './authz.middleware.js';

const accountId = z.uuid().transform((id) => id.toLowerCase());
const resetSchema = z.strictObject({ reason: resetReasonSchema });

export function createAdminMfaRouter(mfa: MfaService, deps: AuthzMiddlewareDependencies) {
  const router = Router();
  router.post(
    '/admin/accounts/:accountId/mfa-reset',
    requireSession(deps, { touchActivity: false }),
    requireMfa(deps),
    requirePermission(deps, 'mfa', 'reset_other'),
    idempotencyMiddleware({ prisma: deps.prisma, operation: 'resetAccountMfa' }),
    async (req, res) => {
      const actor = mfaSession(req, deps);
      const target = accountId.safeParse(req.params.accountId);
      const input = resetSchema.safeParse(req.body);
      try {
        if (!target.success || !input.success)
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            'Verifica la cuenta y el motivo del restablecimiento.',
          );
        const result = await (req as IdempotentRequest).idempotency!.executeAtomic(
          async (tx) => {
            await mfa.resetLocked(tx, target.data, input.data.reason, actor);
            return {
              status: 200,
              body: {
                message: 'MFA restablecido. La cuenta debe volver a configurar su autenticador.',
              },
            };
          },
          (tx) => mfa.authorizeReset(tx, actor, target.data),
        );
        res.set('Cache-Control', 'no-store').status(result.status).json(result.body);
      } catch (error) {
        await mfa.recordFailure(
          'MFA_RESET_BY_ADMIN',
          actor,
          error,
          target.success ? target.data : undefined,
        );
        throw error instanceof HttpError
          ? error
          : new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible restablecer MFA.');
      }
    },
  );
  return router;
}
