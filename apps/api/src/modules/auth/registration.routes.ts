import { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import { z } from 'zod';
import { assertSyntheticRecipient } from '../../shared/delivery/contact-delivery.js';
import { validatePasswordPolicy } from '../../shared/security/password.js';
import { HttpError } from '../../shared/http/errors.js';
import type { RegistrationService } from './registration.service.js';

export function registrationSchemas(domain: string) {
  const email = z
    .email()
    .max(254)
    .transform((value, ctx) => {
      try {
        return assertSyntheticRecipient(value, domain);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Usa un correo sintético autorizado.' });
        return z.NEVER;
      }
    });
  return {
    register: z
      .strictObject({ email, password: z.string().min(12).max(128) })
      .superRefine(({ email, password }, ctx) => {
        for (const message of validatePasswordPolicy(password, { email }).violations) {
          ctx.addIssue({ code: 'custom', path: ['password'], message });
        }
      }),
    resend: z.strictObject({ email }),
    verify: z.strictObject({ token: z.string().min(32).max(128) }),
  };
}

const accepted = {
  message: 'Si el correo es elegible, recibirás un código en el canal sintético.',
};

export function auditMalformedRegistrationJson(service: RegistrationService): ErrorRequestHandler {
  return async (error: unknown, req, _res, next) => {
    const route = /^\/api\/v1\/auth\/(register|verify-contact(?:\/resend)?)\/?$/i.exec(req.path);
    if (
      req.method !== 'POST' ||
      !route ||
      !(error instanceof SyntaxError) ||
      !('type' in error) ||
      error.type !== 'entity.parse.failed'
    ) {
      next(error);
      return;
    }
    try {
      const scope = route[1]?.toLowerCase() === 'register' ? 'register' : 'verify_contact';
      await service.recordInvalidInput(scope, req.ip ?? 'unknown');
      next(error);
    } catch (cause) {
      next(
        cause instanceof HttpError
          ? cause
          : new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la solicitud.'),
      );
    }
  };
}

export function createRegistrationRouter(service: RegistrationService, domain: string) {
  const router = Router();
  const schemas = registrationSchemas(domain);
  async function parse<T>(
    schema: z.ZodType<T>,
    body: unknown,
    policy: 'register' | 'verify_contact',
    ip: string,
  ): Promise<T> {
    const result = schema.safeParse(body);
    if (!result.success) {
      await service.recordInvalidInput(policy, ip);
      throw result.error;
    }
    return result.data;
  }

  // Unexpected persistence failures must not send driver errors with private input to logs.
  function safeRoute(handler: RequestHandler): RequestHandler {
    return async (req, res, next) => {
      try {
        await handler(req, res, next);
      } catch (error) {
        throw error instanceof HttpError || error instanceof z.ZodError
          ? error
          : new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la solicitud.');
      }
    };
  }

  router.post(
    '/auth/register',
    safeRoute(async (req, res) => {
      const ip = req.ip ?? 'unknown';
      const input = await parse(schemas.register, req.body, 'register', ip);
      await service.request(input.email, ip, input.password);
      res.status(202).json(accepted);
    }),
  );
  router.post(
    '/auth/verify-contact/resend',
    safeRoute(async (req, res) => {
      const ip = req.ip ?? 'unknown';
      const { email } = await parse(schemas.resend, req.body, 'verify_contact', ip);
      await service.request(email, ip);
      res.status(202).json(accepted);
    }),
  );
  router.post(
    '/auth/verify-contact',
    safeRoute(async (req, res) => {
      const ip = req.ip ?? 'unknown';
      const { token } = await parse(schemas.verify, req.body, 'verify_contact', ip);
      await service.verify(token, ip);
      res.json({ message: 'Contacto verificado. Tu cuenta está activa.' });
    }),
  );
  return router;
}
