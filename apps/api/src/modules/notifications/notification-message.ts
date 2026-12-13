import { createHash, randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import type { NotificationType } from '../../generated/prisma/client.js';

const descriptions: Record<NotificationType, string> = {
  CONFIRMATION: 'Confirmacion de reserva',
  REMINDER: 'Recordatorio administrativo',
  RESCHEDULED: 'Aviso de reprogramacion',
  IMPACT: 'Aviso de afectacion',
  CANCELLED: 'Aviso de cancelacion',
};

export async function composeNotification(
  kind: NotificationType,
  recipient: string,
  webBaseUrl: string,
  options?: { mailMode?: 'synthetic' | 'smtp'; fromAddress?: string },
) {
  const isSmtp = options?.mailMode === 'smtp';
  if (isSmtp) {
    if (!/^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(recipient) || recipient.length > 254)
      throw new Error('Only a valid verified recipient email is permitted.');
  } else if (!/^[^\s@<>\r\n]+@synthetic\.hra\.local$/.test(recipient)) {
    throw new Error('Only a verified synthetic recipient is permitted.');
  }
  if (!Object.hasOwn(descriptions, kind)) throw new Error('Unsupported notification type.');
  const base = new URL(webBaseUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password)
    throw new Error('Invalid portal origin.');
  const portal = new URL('/mi-portal', base.origin).href;
  const senderDomain = isSmtp
    ? (options?.fromAddress?.split('@')[1] ?? 'hracitas.app')
    : 'synthetic.hra.local';
  const messageId = randomBytes(24).toString('base64url') + '@' + senderDomain;
  const envelopeFrom = isSmtp
    ? (options?.fromAddress ?? 'no-reply@hracitas.app')
    : 'avisos@synthetic.hra.local';
  const subject = (isSmtp ? 'HRA Citas - ' : 'HRA DEMO - ') + descriptions[kind];
  const text = isSmtp
    ? `HRA Citas — ${descriptions[kind]}.\nConsulte los detalles en su portal autenticado:\n${portal}\nEste aviso es estrictamente administrativo y no contiene información clínica (Ley N.° 29733 — LPDP Perú).\nSoporte: soporte@hracitas.app\n`
    : `HRA DEMO: ${descriptions[kind]}.\nConsulte su portal autenticado:\n${portal}\nEste aviso no reserva ni garantiza cupo.\nCaptura DEMO administrativa; no entrega SMTP ni acredita recepcion o lectura.\n`;
  // streamTransport only composes bytes; it cannot connect to SMTP or provide acceptance.
  const composer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'windows',
  });
  const result = await composer.sendMail({
    from: envelopeFrom,
    to: recipient,
    envelope: { from: envelopeFrom, to: [recipient] },
    messageId,
    subject,
    text,
  });
  if (!Buffer.isBuffer(result.message)) throw new Error('Expected complete buffered MIME.');
  const bytes = result.message;
  if (bytes.length === 0 || bytes.length > 16384)
    throw new Error('Notification MIME size out of bounds.');
  return {
    bytes,
    envelopeFrom,
    envelopeTo: recipient,
    messageId,
    subject,
    text,
    mimeSha256: createHash('sha256').update(bytes).digest('hex'),
    templateVersion: isSmtp ? 'smtp-v1' : 'generic-v1',
  };
}
