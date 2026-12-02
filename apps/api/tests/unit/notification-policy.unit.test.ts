import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';

it('enforces half-open reminder/immediate windows and exactly 24 hour assignment lead time (T016/T017)', async () => {
  const { notificationWindow, isWithinNotificationWindow } =
    await import('../../src/modules/notifications/notification-policy.js');
  const t = new Date('2026-12-05T15:00:00Z'),
    e = new Date('2026-12-01T12:00:00Z'),
    day = 86400000;
  const reminder = notificationWindow('REMINDER', e, t, new Date(t.getTime() - day))!;
  expect(reminder.eligibleAt.toISOString()).toBe('2026-12-04T15:00:00.000Z');
  expect(reminder.expiresAt.toISOString()).toBe('2026-12-05T13:00:00.000Z');
  expect(isWithinNotificationWindow(new Date(reminder.eligibleAt.getTime() - 1), reminder)).toBe(
    false,
  );
  expect(isWithinNotificationWindow(reminder.eligibleAt, reminder)).toBe(true);
  expect(isWithinNotificationWindow(new Date(reminder.expiresAt.getTime() - 1), reminder)).toBe(
    true,
  );
  expect(isWithinNotificationWindow(reminder.expiresAt, reminder)).toBe(false);
  expect(notificationWindow('REMINDER', e, t, new Date(t.getTime() - day + 1))).toBeNull();
  for (const kind of ['CONFIRMATION', 'RESCHEDULED', 'IMPACT', 'CANCELLED'] as const) {
    const w = notificationWindow(kind, e, t, e)!;
    expect(w.expiresAt.getTime()).toBe(e.getTime() + day);
    expect(isWithinNotificationWindow(w.expiresAt, w)).toBe(false);
    const earlier = new Date(e.getTime() + 3600000);
    expect(notificationWindow(kind, e, earlier, e)!.expiresAt).toEqual(earlier);
  }
});

it('blocks retry without authoritative absence of acceptance and preserves spent-slot limits', async () => {
  const { nextNotificationRetry } =
    await import('../../src/modules/notifications/notification-policy.js');
  const failedAt = new Date('2026-12-01T12:00:00Z');
  expect(nextNotificationRetry(1, failedAt, 'UNKNOWN', true)).toBeNull();
  expect(nextNotificationRetry(1, failedAt, 'ACCEPTED', true)).toBeNull();
  expect(nextNotificationRetry(1, failedAt, 'NOT_COMMITTED', false)).toBeNull();
  expect(nextNotificationRetry(1, failedAt, 'NOT_COMMITTED', true)).toEqual(
    new Date('2026-12-01T12:01:00Z'),
  );
  expect(nextNotificationRetry(2, failedAt, 'NOT_COMMITTED', true)).toEqual(
    new Date('2026-12-01T12:05:00Z'),
  );
  expect(nextNotificationRetry(3, failedAt, 'NOT_COMMITTED', true)).toBeNull();
});

it('composes only five generic DEMO MIME notices, never clinical details, IDs, credentials or SMTP', async () => {
  const { composeNotification } =
    await import('../../src/modules/notifications/notification-message.js');
  for (const kind of ['CONFIRMATION', 'REMINDER', 'RESCHEDULED', 'IMPACT', 'CANCELLED'] as const) {
    const mail = await composeNotification(
      kind,
      'titular@synthetic.hra.local',
      'http://127.0.0.1:5173/ignored?appointment=private',
    );
    expect(mail.envelopeTo).toBe('titular@synthetic.hra.local');
    expect(mail.mimeSha256).toBe(createHash('sha256').update(mail.bytes).digest('hex'));
    expect(mail.bytes.length).toBeLessThanOrEqual(16384);
    const text = mail.bytes.toString('utf8');
    expect(text).toContain('http://127.0.0.1:5173/mi-portal');
    expect(text).not.toMatch(
      /ignored|appointment=|Bcc:|Cc:|password|token=|especialidad|diagn[oó]stico|hora de cita/i,
    );
    expect(mail.messageId).not.toContain('CONFIRMATION');
  }
  await expect(
    composeNotification('CONFIRMATION', 'patient@example.com', 'http://127.0.0.1:5173'),
  ).rejects.toThrow();
});
