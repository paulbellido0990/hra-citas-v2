import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';
import {
  activateNotificationFixture,
  installNotificationResourceClock,
  signal,
} from './notification-fixture.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { DemoMailCaptureRepository } from '../../src/modules/notifications/demo-mail-capture.repository.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { composeNotification } from '../../src/modules/notifications/notification-message.js';
import { scheduleReferral } from '../../src/modules/referrals/referral-scheduling.service.js';
import { runWithCorrelationId } from '../../src/shared/observability/correlation.js';
import { Prisma } from '../../src/generated/prisma/client.js';

async function setup() {
  const f = await createReferredBookingFixture();
  await activateNotificationFixture(f);
  await f.patient
    .send(
      'put',
      '/patient-portal/notification-consent',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      randomUUID(),
    )
    .expect(200);
  return f;
}

it('captures referred confirmation only with coherent association, original ticket and receipt; late evaluation never refreshes E (T026/T027)', async () => {
  const f = await setup();
  try {
    const booked = await f.book('SYN-NOTICE-REFERRED');
    const source = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow({
      where: { appointmentId: booked.appointmentId },
    });
    expect(source).toMatchObject({
      decision: 'ELIGIBLE',
      accountId: f.patient.account.id,
      referralId: booked.id,
    });
    expect(source.schedulingAttemptId).not.toBeNull();
    const event = await f.db.prisma.appointmentEvent.findUniqueOrThrow({
      where: { id: source.sourceEventId },
    });
    expect(source.eventAt).toEqual(event.recordedAt);
    const clock = await installNotificationResourceClock(f, f.clock.now());
    const n = (await new NotificationIntentService(f.db.prisma).materializeSource(source.id))!;
    const incoherent = Prisma.sql`SELECT ${f.app.services.notificationPertinence({ type: n.type, appointmentId: booked.appointmentId, assignmentId: source.assignmentId, referralId: booked.id, schedulingAttemptId: randomUUID(), at: Prisma.sql`${f.clock.now()}::timestamptz` })} AS allowed`;
    const probe = await f.connect();
    expect(
      (await probe.query<{ allowed: boolean }>(incoherent.text, incoherent.values)).rows[0]
        ?.allowed,
    ).toBe(false);
    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const repo = new DemoMailCaptureRepository(
      f.app.services.env.CSRF_SECRET,
      evidence,
      f.app.services.notificationPertinence,
      { url: f.url, useResourceClock: true },
    );
    const mail = await composeNotification(n.type, n.recipientEmail, 'http://127.0.0.1:5173');
    const text = mail.bytes.toString('utf8');
    for (const forbidden of [
      booked.id,
      booked.appointmentId,
      booked.ticketId,
      'SYN-NOTICE-REFERRED',
    ])
      expect(text).not.toContain(forbidden);
    await clock.set(n.expiresAt);
    const result = await new NotificationAttemptService(f.url, evidence).execute(n.id, (r) =>
      repo.materialize(n.id, r, mail),
    );
    expect(result.kind).toBe('EXPIRED');
    expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
    expect(
      (await f.db.prisma.notificationSourceSnapshot.findUniqueOrThrow({ where: { id: source.id } }))
        .eventAt,
    ).toEqual(source.eventAt);
    expect(await f.db.prisma.appointment.count()).toBe(1);
  } finally {
    await f.dispose();
  }
}, 30_000);

it('accepts a coherent referred artifact without exposing reference details or changing the booking', async () => {
  const f = await setup();
  try {
    const booked = await f.book('SYN-REFER-ACCEPTED');
    const source = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow({
      where: { appointmentId: booked.appointmentId },
    });
    await installNotificationResourceClock(f, f.clock.now());
    const n = (await new NotificationIntentService(f.db.prisma).materializeSource(source.id))!;
    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const repo = new DemoMailCaptureRepository(
      f.app.services.env.CSRF_SECRET,
      evidence,
      f.app.services.notificationPertinence,
      { url: f.url, useResourceClock: true },
    );
    expect(
      (
        await new NotificationAttemptService(f.url, evidence).execute(n.id, async (r) =>
          repo.materialize(
            n.id,
            r,
            await composeNotification(n.type, n.recipientEmail, 'http://127.0.0.1:5173'),
          ),
        )
      ).kind,
    ).toBe('MATERIALIZED');
    expect(await f.db.prisma.appointment.count()).toBe(1);
    expect(await f.db.prisma.demoMailCapture.count()).toBe(1);
  } finally {
    await f.dispose();
  }
}, 30_000);

it('never captures pending or negatively reconciled referred execution and does not replay the booking', async () => {
  const f = await setup();
  try {
    const ref = await f.accepted('SYN-REFER-PENDING');
    const options = await f.patient
      .get(ref.own + '/scheduling-options?expectedVersion=3')
      .expect(200);
    const grant = await f.patient
      .send(
        'post',
        ref.own + '/scheduling-grants',
        {
          expectedVersion: 3,
          recipientOption: options.body.items[0].recipientOption,
          targetSlotId: f.slot.id,
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(201);
    const saved = await f.db.prisma.assistanceGrant.findUniqueOrThrow({
      where: { id: grant.body.grantId },
    });
    const receiver = saved.employeeAccountId === f.admission.account.id ? f.admission : f.recipient;
    const other = receiver === f.admission ? f.recipient : f.admission;
    const actor = await f.app.services.sessionService.validateSession({
      rawToken: receiver.cookie.slice('hra_sid='.length),
    });
    if (!actor.valid) throw new Error('Expected owned synthetic session.');
    const arrived = signal(),
      resume = signal();
    let attemptId = '';
    const call = runWithCorrelationId(randomUUID(), () =>
      scheduleReferral({
        prisma: f.db.prisma,
        audit: new AuditRepository(f.db.prisma),
        actor: { session: actor.session },
        referralId: ref.id,
        input: { expectedVersion: 3, grantId: saved.id, confirmed: true },
        key: randomUUID(),
        clock: f.clock.now,
        sourceCapture: f.app.services.notificationSource,
        afterAdmission: async (id) => {
          attemptId = id;
          arrived.release();
          await resume.reached;
        },
      }),
    );
    const outcome = call.then(
      () => null,
      (error) => error as Error,
    );
    try {
      await arrived.reached;
      expect(await f.db.prisma.notificationSourceSnapshot.count()).toBe(0);
      const reconciled = await other
        .send(
          'post',
          ref.root + '/scheduling-attempts/' + attemptId + '/reconcile',
          {},
          randomUUID(),
        )
        .expect(200);
      expect(reconciled.body.status).toBe('NOT_COMMITTED');
    } finally {
      resume.release();
    }
    expect(await outcome).toBeInstanceOf(Error);
    expect(await f.db.prisma.appointment.count()).toBe(0);
    expect(await f.db.prisma.notificationSourceSnapshot.count()).toBe(0);
  } finally {
    await f.dispose();
  }
}, 30_000);
