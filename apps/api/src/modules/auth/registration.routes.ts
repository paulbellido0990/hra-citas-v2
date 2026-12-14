import { isIP } from 'node:net';
import { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  assertDeliveryRecipient,
  assertSyntheticRecipient,
} from '../../shared/delivery/contact-delivery.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import { validatePasswordPolicy } from '../../shared/security/password.js';
import { verifyTurnstileToken } from '../../shared/security/turnstile.js';
import { HttpError } from '../../shared/http/errors.js';
import type { DniAdapterClient } from '../hospital-records/dni-adapter.client.js';
import type { DniQuotaRepository } from '../hospital-records/dni-quota.repository.js';
import type { RegistrationService } from './registration.service.js';

export function registrationSchemas(domain: string, options?: { allowRealEmails?: boolean }) {
  const allowRealEmails = options?.allowRealEmails === true;
  const email = z
    .email()
    .max(254)
    .transform((value, ctx) => {
      try {
        return allowRealEmails
          ? assertDeliveryRecipient(value, null)
          : assertSyntheticRecipient(value, domain);
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: allowRealEmails
            ? 'Ingresa un correo electrónico válido.'
            : 'Usa un correo sintético autorizado.',
        });
        return z.NEVER;
      }
    });
  return {
    register: z
      .strictObject({
        email,
        password: z
          .string()
          .min(12, 'La contraseña debe tener al menos 12 caracteres.')
          .max(128, 'La contraseña no puede superar 128 caracteres.'),
        turnstileToken: z.string().min(1).max(4096).optional(),
      })
      .superRefine(({ email, password }, ctx) => {
        for (const message of validatePasswordPolicy(password, { email }).violations) {
          ctx.addIssue({ code: 'custom', path: ['password'], message });
        }
      }),
    dniAutofill: z.strictObject({
      dni: z.string().regex(/^[0-9]{8}$/, 'Ingresa un DNI válido de 8 dígitos numéricos.'),
      lpdpConsent: z.literal(true, {
        message:
          'Debes autorizar expresamente la consulta informativa de tu DNI conforme a la Ley N.° 29733.',
      }),
      turnstileToken: z
        .string()
        .min(1, 'Completa la verificación anti-bot de Cloudflare Turnstile.')
        .max(4096),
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

export interface RegistrationRouterOptions {
  allowRealEmails?: boolean;
  turnstileSiteKey?: string;
  turnstileSecretKey?: string;
  dniAutofill?: {
    enabled: boolean;
    adapterClient: DniAdapterClient;
    quotaRepository: DniQuotaRepository;
    dailyQuota: number;
    abuseProtection: AbuseProtectionStore;
  };
}

export function createRegistrationRouter(
  service: RegistrationService,
  domain: string,
  options?: RegistrationRouterOptions,
) {
  const router = Router();
  const allowRealEmails = options?.allowRealEmails === true;
  const turnstileSecretKey = options?.turnstileSecretKey;
  const turnstileSiteKey = options?.turnstileSiteKey ?? null;
  const dniAutofill =
    options?.dniAutofill?.enabled && turnstileSecretKey && turnstileSiteKey
      ? options.dniAutofill
      : null;
  const schemas = registrationSchemas(domain, { allowRealEmails });
  const acceptedResponse = allowRealEmails
    ? {
        message:
          'Si el correo es elegible, recibirás un enlace y código de verificación en tu bandeja de entrada.',
      }
    : accepted;
  async function parse<T>(
    schema: z.ZodType<T>,
    body: unknown,
    policy: 'register' | 'verify_contact',
    ip: string,
  ): Promise<T> {
    const result = schema.safeParse(body);
    if (!result.success) {
      await service.recordInvalidInput(policy, ip);
      const firstIssue = result.error.issues[0]?.message;
      if (firstIssue) {
        throw new HttpError(400, 'VALIDATION_ERROR', firstIssue);
      }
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

  router.get('/auth/registration-config', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      allowRealEmails,
      dniAutofillEnabled: Boolean(dniAutofill),
      turnstileSiteKey: turnstileSecretKey ? turnstileSiteKey : null,
    });
  });

  router.post(
    '/auth/register/dni-lookup',
    safeRoute(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!dniAutofill || !turnstileSecretKey) {
        throw new HttpError(
          404,
          'FEATURE_DISABLED',
          'El autocompletado por DNI no está habilitado; continúa con el registro manual.',
        );
      }
      const ip = req.ip ?? 'unknown';
      const input = await parse(schemas.dniAutofill, req.body, 'register', ip);
      const abuse = await dniAutofill.abuseProtection.consumeAttempt({
        policy: 'register',
        subjectKey: `reg-dni:${ip}`,
        ipAddress: isIP(ip) ? ip : null,
      });
      if (!abuse.allowed) {
        throw new HttpError(
          429,
          'ABUSE_LIMIT_TRIGGERED',
          'Demasiadas consultas de DNI desde esta conexión. Intenta nuevamente más tarde.',
          abuse.retryAfterSeconds,
        );
      }

      const challenge = await verifyTurnstileToken({
        secretKey: turnstileSecretKey,
        token: input.turnstileToken,
        remoteIp: ip,
      });
      if (!challenge.ok) {
        throw new HttpError(
          403,
          'TURNSTILE_VERIFICATION_FAILED',
          'No se pudo validar la verificación anti-bot. Recarga el desafío e intenta nuevamente.',
        );
      }

      await dniAutofill.quotaRepository.reserveInvocation(dniAutofill.dailyQuota);
      const result = await dniAutofill.adapterClient.lookup(input.dni, resolveCorrelationId());

      if (result.status === 'NOT_FOUND') {
        res.status(200).json({
          status: 'NOT_FOUND',
          manualFallbackAllowed: true,
          lpdpNotice:
            'No se hallaron datos para el DNI ingresado. Puedes continuar tu registro manualmente (Ley N.° 29733).',
        });
        return;
      }

      res.status(200).json({
        status: 'MATCHED',
        manualFallbackAllowed: true,
        normalizedIdentity: result.normalizedIdentity,
        lpdpNotice:
          'Datos consultados únicamente para facilitar el llenado de tu registro con tu consentimiento expreso (Ley N.° 29733 — LPDP Perú). El registro digital no vincula historias clínicas.',
      });
    }),
  );

  router.post(
    '/auth/register',
    safeRoute(async (req, res) => {
      const ip = req.ip ?? 'unknown';
      const input = await parse(schemas.register, req.body, 'register', ip);
      if (turnstileSecretKey) {
        const challenge = await verifyTurnstileToken({
          secretKey: turnstileSecretKey,
          token: input.turnstileToken ?? '',
          remoteIp: ip,
        });
        if (!challenge.ok) {
          throw new HttpError(
            403,
            'TURNSTILE_VERIFICATION_FAILED',
            'Completa la verificación anti-bot de Cloudflare Turnstile antes de registrarte.',
          );
        }
      }
      await service.request(input.email, ip, input.password);
      res.status(202).json(acceptedResponse);
    }),
  );
  router.post(
    '/auth/verify-contact/resend',
    safeRoute(async (req, res) => {
      const ip = req.ip ?? 'unknown';
      const { email } = await parse(schemas.resend, req.body, 'verify_contact', ip);
      await service.request(email, ip);
      res.status(202).json(acceptedResponse);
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
