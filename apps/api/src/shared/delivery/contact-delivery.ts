import nodemailer, { type Transporter } from 'nodemailer';
import type { Logger } from 'pino';
import type { AppEnv } from '../../config/env.js';
import type { PrismaClient, TokenPurpose } from '../../generated/prisma/client.js';
import { getCorrelationId, isValidUuidV4 } from '../observability/correlation.js';

const LOCAL_ONLY_SMTP_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', 'mailpit']);
const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ContactDeliveryMessage {
  recipientEmail: string;
  purpose: TokenPurpose;
  subject: string;
  verificationToken: string;
  expiresAt: Date;
  correlationId?: string;
}

export interface ContactDeliveryResult {
  channel: 'mailpit_smtp' | 'synthetic_outbox' | 'smtp_tls';
  correlationId: string;
  messageId: string;
}

export interface NotificationEmailMessage {
  recipientEmail: string;
  subject: string;
  text: string;
  correlationId: string;
}

export interface ContactDeliveryPort {
  send(message: ContactDeliveryMessage): Promise<ContactDeliveryResult>;
  sendNotification?(message: NotificationEmailMessage): Promise<{ messageId: string }>;
}

export function assertDeliveryRecipient(
  recipientEmail: string,
  allowedSyntheticDomain: string | null,
): string {
  const normalized = recipientEmail.trim().toLowerCase();
  if (
    !BASIC_EMAIL_PATTERN.test(normalized) ||
    normalized.length > 254 ||
    /[\r\n<>]/.test(normalized)
  ) {
    throw new Error('Correo electrónico destinatario inválido.');
  }
  if (allowedSyntheticDomain !== null) {
    return assertSyntheticRecipient(normalized, allowedSyntheticDomain);
  }
  return normalized;
}

export function assertSyntheticRecipient(recipientEmail: string, allowedDomain: string): string {
  const normalized = recipientEmail.trim().toLowerCase();
  const normalizedDomain = allowedDomain.trim().toLowerCase();

  if (!BASIC_EMAIL_PATTERN.test(normalized)) {
    throw new Error('Correo electrónico destinatario inválido.');
  }

  const domainPart = normalized.split('@')[1] ?? '';
  const isExactAllowed = domainPart === normalizedDomain;
  const isSubdomainAllowed = domainPart.endsWith(`.${normalizedDomain}`);

  if (!isExactAllowed && !isSubdomainAllowed) {
    throw new Error(
      `Destinatario rechazado por política de datos sintéticos (FR-016): solo se permite el dominio ${normalizedDomain}.`,
    );
  }

  return normalized;
}

export function assertLocalOnlySmtpHost(host: string): string {
  const normalized = host.trim().toLowerCase();
  if (!LOCAL_ONLY_SMTP_HOSTS.has(normalized)) {
    throw new Error(
      `Host SMTP rechazado (${normalized}): solo se permiten canales sintéticos locales (${[...LOCAL_ONLY_SMTP_HOSTS].join(', ')}).`,
    );
  }
  return normalized;
}

function assertSafeSubject(subject: string): string {
  const trimmed = subject.trim();
  if (trimmed.length === 0 || /[\r\n]/.test(trimmed)) {
    throw new Error('Asunto de correo sintético inválido.');
  }
  return trimmed.slice(0, 160);
}

function resolveRequiredDeliveryCorrelationId(explicit?: string): string {
  const candidate = explicit ?? getCorrelationId();
  if (!isValidUuidV4(candidate)) {
    throw new Error('ContactDeliveryPort requiere un correlationId UUIDv4 válido.');
  }
  return candidate.trim().toLowerCase();
}

export interface MailpitDeliveryOptions {
  smtpHost: string;
  smtpPort: number;
  allowedSyntheticDomain: string;
  fromAddress?: string;
  logger?: Logger;
}

export class MailpitContactDeliveryAdapter implements ContactDeliveryPort {
  private readonly transporter: Transporter;
  private readonly allowedSyntheticDomain: string;
  private readonly fromAddress: string;
  private readonly logger?: Logger;

  constructor(options: MailpitDeliveryOptions) {
    const safeHost = assertLocalOnlySmtpHost(options.smtpHost);
    this.allowedSyntheticDomain = options.allowedSyntheticDomain;
    this.fromAddress = assertSyntheticRecipient(
      options.fromAddress ?? `no-reply@${options.allowedSyntheticDomain}`,
      options.allowedSyntheticDomain,
    );
    this.logger = options.logger;

    this.transporter = nodemailer.createTransport({
      host: safeHost,
      port: options.smtpPort,
      secure: false,
      disableFileAccess: true,
      disableUrlAccess: true,
      tls: {
        rejectUnauthorized: false,
      },
    });
  }

  async send(message: ContactDeliveryMessage): Promise<ContactDeliveryResult> {
    const recipient = assertSyntheticRecipient(message.recipientEmail, this.allowedSyntheticDomain);
    const subject = assertSafeSubject(message.subject);
    const correlationId = resolveRequiredDeliveryCorrelationId(message.correlationId);

    const textBody = [
      'HRA Citas V2 — Canal sintético controlado',
      `Propósito: ${message.purpose}`,
      `Token de un solo uso: ${message.verificationToken}`,
      `Vigente hasta (UTC): ${message.expiresAt.toISOString()}`,
    ].join('\n');

    const info = await this.transporter.sendMail({
      from: this.fromAddress,
      to: recipient,
      subject,
      text: textBody,
      headers: {
        'X-Correlation-Id': correlationId,
        'X-HRA-Synthetic-Channel': 'mailpit',
      },
    });

    this.logger?.info(
      {
        channel: 'synthetic_email',
        adapter: 'mailpit_smtp',
        purpose: message.purpose,
        correlationId,
        messageId: info.messageId,
      },
      'Mensaje sintético entregado a Mailpit',
    );

    return {
      channel: 'mailpit_smtp',
      correlationId,
      messageId: info.messageId,
    };
  }

  close(): void {
    this.transporter.close();
  }
}

export interface SyntheticOutboxDeliveryOptions {
  prisma: PrismaClient;
  allowedSyntheticDomain: string;
  logger?: Logger;
}

export class SyntheticOutboxContactDeliveryAdapter implements ContactDeliveryPort {
  private readonly prisma: PrismaClient;
  private readonly allowedSyntheticDomain: string;
  private readonly logger?: Logger;

  constructor(options: SyntheticOutboxDeliveryOptions) {
    this.prisma = options.prisma;
    this.allowedSyntheticDomain = options.allowedSyntheticDomain;
    this.logger = options.logger;
  }

  async send(message: ContactDeliveryMessage): Promise<ContactDeliveryResult> {
    const recipient = assertSyntheticRecipient(message.recipientEmail, this.allowedSyntheticDomain);
    const subject = assertSafeSubject(message.subject);
    const correlationId = resolveRequiredDeliveryCorrelationId(message.correlationId);

    const record = await this.prisma.syntheticOutbox.create({
      data: {
        recipientEmail: recipient,
        purpose: message.purpose,
        subject,
        payload: {
          verificationToken: message.verificationToken,
          expiresAt: message.expiresAt.toISOString(),
        },
        correlationId,
      },
    });

    this.logger?.info(
      {
        channel: 'synthetic_email',
        adapter: 'synthetic_outbox',
        purpose: message.purpose,
        correlationId,
        outboxId: record.id,
      },
      'Mensaje sintético persistido en SyntheticOutbox',
    );

    return {
      channel: 'synthetic_outbox',
      correlationId,
      messageId: record.id,
    };
  }
}

export interface SmtpDeliveryOptions {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  fromAddress: string;
  webBaseUrl: string;
  logger?: Logger;
}

export class SmtpContactDeliveryAdapter implements ContactDeliveryPort {
  private readonly transporter: Transporter;
  private readonly fromAddress: string;
  private readonly webBaseUrl: string;
  private readonly logger?: Logger;

  constructor(options: SmtpDeliveryOptions) {
    this.fromAddress = assertDeliveryRecipient(options.fromAddress, null);
    this.webBaseUrl = options.webBaseUrl.replace(/\/+$/, '');
    this.logger = options.logger;

    this.transporter = nodemailer.createTransport({
      host: options.smtpHost.trim(),
      port: options.smtpPort,
      secure: options.smtpSecure,
      requireTLS: !options.smtpSecure,
      auth: {
        user: options.smtpUser,
        pass: options.smtpPass,
      },
      connectionTimeout: 8_000,
      greetingTimeout: 8_000,
      socketTimeout: 10_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  async send(message: ContactDeliveryMessage): Promise<ContactDeliveryResult> {
    const recipient = assertDeliveryRecipient(message.recipientEmail, null);
    const subject = assertSafeSubject(message.subject);
    const correlationId = resolveRequiredDeliveryCorrelationId(message.correlationId);
    const encodedToken = encodeURIComponent(message.verificationToken);
    const actionUrl =
      message.purpose === 'PASSWORD_RECOVERY'
        ? `${this.webBaseUrl}/recovery/confirm?token=${encodedToken}`
        : `${this.webBaseUrl}/verify-contact?token=${encodedToken}`;
    const actionLabel =
      message.purpose === 'PASSWORD_RECOVERY'
        ? 'Restablecer contraseña'
        : 'Verificar correo electrónico';

    const textBody = [
      'Hospital Regional de Ayacucho — HRA Citas V2',
      '',
      `${actionLabel}:`,
      actionUrl,
      '',
      `Código de un solo uso: ${message.verificationToken}`,
      `Vigente hasta (UTC): ${message.expiresAt.toISOString()}`,
      '',
      'Si no solicitaste esta operación, puedes ignorar este correo de forma segura.',
      'Aviso de privacidad (Ley N.° 29733 — LPDP Perú): este mensaje es estrictamente administrativo y no incluye información clínica.',
      'Soporte administrativo: soporte@hracitas.app',
    ].join('\n');

    const htmlBody = [
      '<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f8faf6;border:1px solid #dde4dc;border-radius:16px;color:#173c38;">',
      '<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.08em;color:#075b56;text-transform:uppercase;">Hospital Regional de Ayacucho · HRA Citas V2</p>',
      `<h1 style="margin:0 0 12px;font-size:20px;color:#173c38;">${actionLabel}</h1>`,
      '<p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#355249;">Usa el siguiente botón para completar tu solicitud de forma segura:</p>',
      `<p style="margin:0 0 20px;"><a href="${actionUrl}" style="display:inline-block;background:#075b56;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;">${actionLabel}</a></p>`,
      '<p style="margin:0 0 8px;font-size:13px;color:#52675e;">Si el botón no abre, copia y pega este enlace en tu navegador:</p>',
      `<p style="margin:0 0 16px;font-size:12px;word-break:break-all;color:#075b56;">${actionUrl}</p>`,
      `<p style="margin:0 0 6px;font-size:12px;color:#52675e;"><strong>Código de un solo uso:</strong> <code>${message.verificationToken}</code></p>`,
      `<p style="margin:0 0 16px;font-size:12px;color:#52675e;"><strong>Vigente hasta (UTC):</strong> ${message.expiresAt.toISOString()}</p>`,
      '<hr style="border:none;border-top:1px solid #dde4dc;margin:16px 0;" />',
      '<p style="margin:0 0 6px;font-size:11px;color:#52675e;">Si no solicitaste esta operación, puedes ignorar este correo de forma segura.</p>',
      '<p style="margin:0;font-size:11px;color:#52675e;">Aviso de privacidad (Ley N.° 29733 — LPDP Perú): este mensaje es estrictamente administrativo y no incluye información clínica. Soporte: soporte@hracitas.app</p>',
      '</div>',
    ].join('');

    const info = await this.transporter.sendMail({
      from: `HRA Citas <${this.fromAddress}>`,
      replyTo: 'soporte@hracitas.app',
      to: recipient,
      subject,
      text: textBody,
      html: htmlBody,
      headers: {
        'X-Correlation-Id': correlationId,
      },
    });

    this.logger?.info(
      {
        channel: 'smtp_email',
        adapter: 'smtp_tls',
        purpose: message.purpose,
        correlationId,
        messageId: info.messageId,
      },
      'Mensaje transaccional entregado vía SMTP TLS',
    );

    return {
      channel: 'smtp_tls',
      correlationId,
      messageId: info.messageId,
    };
  }

  async sendNotification(message: NotificationEmailMessage): Promise<{ messageId: string }> {
    const recipient = assertDeliveryRecipient(message.recipientEmail, null);
    const subject = assertSafeSubject(message.subject);
    const correlationId = resolveRequiredDeliveryCorrelationId(message.correlationId);
    const info = await this.transporter.sendMail({
      from: `HRA Citas <${this.fromAddress}>`,
      replyTo: 'soporte@hracitas.app',
      to: recipient,
      subject,
      text: message.text,
      headers: {
        'X-Correlation-Id': correlationId,
      },
    });

    this.logger?.info(
      {
        channel: 'smtp_notification',
        adapter: 'smtp_tls',
        correlationId,
        messageId: info.messageId,
      },
      'Notificación administrativa entregada vía SMTP TLS',
    );

    return { messageId: info.messageId };
  }

  close(): void {
    this.transporter.close();
  }
}

export function createContactDeliveryPort(
  env: AppEnv,
  prisma: PrismaClient,
  logger?: Logger,
): ContactDeliveryPort {
  if (env.NODE_ENV === 'test') {
    return new SyntheticOutboxContactDeliveryAdapter({
      prisma,
      allowedSyntheticDomain: env.SYNTHETIC_EMAIL_DOMAIN,
      logger,
    });
  }

  if (env.MAIL_DELIVERY_MODE === 'smtp' && env.SMTP_USER && env.SMTP_PASS) {
    return new SmtpContactDeliveryAdapter({
      smtpHost: env.SMTP_HOST,
      smtpPort: env.SMTP_PORT,
      smtpSecure: env.SMTP_SECURE,
      smtpUser: env.SMTP_USER,
      smtpPass: env.SMTP_PASS,
      fromAddress: env.MAIL_FROM,
      webBaseUrl: env.WEB_BASE_URL,
      logger,
    });
  }

  return new MailpitContactDeliveryAdapter({
    smtpHost: env.SMTP_HOST,
    smtpPort: env.SMTP_PORT,
    allowedSyntheticDomain: env.SYNTHETIC_EMAIL_DOMAIN,
    logger,
  });
}
