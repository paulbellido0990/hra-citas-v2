import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createNotificationSourceFixture } from './notification-fixture.js';

it('converges 100 equivalent evaluations and replay on one intent with original E/T and window (T020/T021)', async () => {
  const f = await createNotificationSourceFixture();
  try {
    const { NotificationIntentService } =
      await import('../../src/modules/notifications/notification-intent.service.js');
    const consumer = new NotificationIntentService(f.db.prisma);
    const results = await Promise.all(
      Array.from({ length: 100 }, () => consumer.materializeSource(f.source.id)),
    );
    expect(new Set(results.map((row) => row?.id)).size).toBe(1);
    expect(await f.db.prisma.administrativeNotification.count()).toBe(1);
    const row = results[0]!;
    expect(row).toMatchObject({
      sourceEventId: f.source.sourceEventId,
      accountId: f.source.accountId,
      assignmentId: f.source.assignmentId,
      type: 'CONFIRMATION',
      budgetUsed: 0,
      version: 1,
    });
    expect(row.eventAt).toEqual(f.source.eventAt);
    expect(row.startsAt).toEqual(f.source.startsAt);
    expect(row.eligibleAt).toEqual(f.source.eventAt);
    expect(row.expiresAt.getTime()).toBe(
      Math.min(f.source.eventAt.getTime() + 86400000, f.source.startsAt.getTime()),
    );
    expect(await consumer.materializeSource(f.source.id)).toEqual(row);
  } finally {
    await f.dispose();
  }
}, 30_000);

it('recovers only eligible source omissions and does not convert ineligible history', async () => {
  const f = await createNotificationSourceFixture();
  try {
    const { NotificationIntentService } =
      await import('../../src/modules/notifications/notification-intent.service.js');
    const consumer = new NotificationIntentService(f.db.prisma);
    const offer = await f.setup.other.get(f.setup.path).expect(200);
    await f.setup.other
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);
    const excluded = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow({
      where: { decision: 'INELIGIBLE' },
    });
    expect(await consumer.materializeSource(excluded.id)).toBeNull();
    expect(await consumer.consumeSources()).toBe(1);
    expect(await consumer.consumeSources()).toBe(0);
    expect(await f.db.prisma.administrativeNotification.count()).toBe(1);
    expect(await f.db.prisma.appointment.count()).toBe(2);
  } finally {
    await f.dispose();
  }
}, 30_000);

it('keeps a second legitimate eligible event distinct from replay', async () => {
  const f = await createNotificationSourceFixture();
  try {
    const { NotificationIntentService } =
      await import('../../src/modules/notifications/notification-intent.service.js');
    await f.setup.other
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);
    const offer = await f.setup.other.get(f.setup.path).expect(200);
    await f.setup.other
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);
    const consumer = new NotificationIntentService(f.db.prisma);
    expect(await consumer.consumeSources()).toBe(2);
    expect(await consumer.consumeSources()).toBe(0);
    const intents = await f.db.prisma.administrativeNotification.findMany();
    expect(new Set(intents.map((n) => n.id)).size).toBe(2);
    expect(new Set(intents.map((n) => n.sourceEventId)).size).toBe(2);
  } finally {
    await f.dispose();
  }
}, 30_000);
