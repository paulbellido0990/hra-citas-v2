import { Router, type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import { HttpError } from '../../shared/http/errors.js';
import type { RecoveryService } from './recovery.service.js';

const requestSchema = z.strictObject({
  email: z
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
});
const confirmSchema = z.strictObject({
  token: z.string().min(32).max(128),
  newPassword: z.string().min(12).max(128),
});
const accepted = {
  message: 'Si el correo es elegible, recibirás un código en el canal sintético.',
};
const completed = {
  message: 'Contraseña actualizada. Puedes iniciar sesión con tu nueva contraseña.',
};

export function auditMalformedRecoveryJson(service: RecoveryService): ErrorRequestHandler {
  return async (error: unknown, req, _res, next) => {
    const match = /^\/api\/v1\/auth\/recovery\/(request|confirm)\/?$/i.exec(req.path);
    if (
      req.method === 'POST' &&
      match &&
      error instanceof SyntaxError &&
      'type' in error &&
      error.type === 'entity.parse.failed'
    ) {
      await service.recordInvalidInput(
        match[1]?.toLowerCase() === 'request' ? 'recovery_request' : 'recovery_confirm',
        req.ip ?? 'unknown',
      );
    }
    next(error);
  };
}

export function createRecoveryRouter(
  service: RecoveryService,
  options?: { allowRealEmails?: boolean },
) {
  const router = Router();
  const acceptedResponse =
    options?.allowRealEmails === true
      ? {
          message:
            'Si el correo es elegible, recibirás las instrucciones de recuperación en tu bandeja de entrada.',
        }
      : accepted;
  router.post('/auth/recovery/request', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = requestSchema.safeParse(req.body);
    const ip = req.ip ?? 'unknown';
    if (!body.success) {
      await service.recordInvalidInput('recovery_request', ip);
      throw new HttpError(400, 'VALIDATION_ERROR', 'Ingresa un correo válido para continuar.');
    }
    await service.request(body.data.email, ip);
    res.status(202).json(acceptedResponse);
  });
  router.post('/auth/recovery/confirm', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = confirmSchema.safeParse(req.body);
    const ip = req.ip ?? 'unknown';
    if (!body.success) {
      await service.recordInvalidInput('recovery_confirm', ip);
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        'El código o la nueva contraseña no son válidos.',
      );
    }
    await service.confirm(body.data.token, body.data.newPassword, ip);
    res.status(200).json(completed);
  });
  return router;
}
