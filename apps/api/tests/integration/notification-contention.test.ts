import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../src/modules/appointments/appointment-eligibility.js';
import { sweepAppointmentImpacts } from '../../src/modules/appointments/appointment-impact-sweep.js';
import { DemoMailCaptureRepository } from '../../src/modules/notifications/demo-mail-capture.repository.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationDispatchService } from '../../src/modules/notifications/notification-dispatch.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { NotificationMechanismService } from '../../src/modules/notifications/notification-mechanism.service.js';
import { NotificationRecoveryService } from '../../src/modules/notifications/notification-recovery.service.js';
import { NotificationWorker } from '../../src/modules/notifications/notification-worker.js';
import {
  activateNotificationFixture,
  createNotificationFixture,
  installNotificationResourceClock,
  waitForBlockedTransactions,
} from './notification-fixture.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';

function ipc(child: ChildProcess, command: string): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const onMsg = (msg: { id?: string; rows?: Record<string, unknown>[]; error?: string }) => {
      if (msg.id !== id) return;
      child.off('message', onMsg);
      if (msg.error) reject(new Error(msg.error));
      else resolve(msg.rows ?? []);
    };
    child.on('message', onMsg);
    child.send({ id, command });
  });
}

function waitReady(child: ChildProcess): Promise<{ pid: number; database: string }> {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('message', (msg: { type?: string; pid?: number; database?: string }) => {
      if (msg.type === 'ready' && msg.pid && msg.database) {
        resolve({ pid: msg.pid, database: msg.database });
      } else {
        reject(new Error('Worker process did not emit ready handshake.'));
      }
    });
  });
}

it('handles two OS processes, queued EXCLUSIVE writer, and 100 equivalent evaluations with zero deadlocks and 1 durable capture (T061)', async () => {
  const f = await createNotificationFixture();
  const child = f.worker();
  try {
    const ready = await waitReady(child);
    await activateNotificationFixture(f);
    await f.db.prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
    });

    // Publish schedule and grant opt-in for pacienteA
    const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
      where: { code: 'CONS-101' },
    });
    const physician = (
      await f.admission
        .send('post', '/admin/scheduling/physicians', {
          code: 'MED-SYN-CONT',
          displayName: 'Medico contencion',
          specialtyIds: [room.specialtyId],
        })
        .expect(201)
    ).body;
    await f.admission
      .send('put', `/admin/scheduling/physicians/${physician.id}/availability`, {
        expectedVersion: physician.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [{ date: '2026-12-01', startLocal: '08:00', endLocal: '12:00' }],
      })
      .expect(200);
    const draft = (
      await f.admission
        .send('post', '/admin/scheduling/schedules', {
          date: '2026-12-01',
          shiftCode: 'AM',
          physicianId: physician.id,
          specialtyId: room.specialtyId,
          roomId: room.id,
          startLocal: '08:00',
          endLocal: '09:00',
          capacity: 2,
        })
        .expect(201)
    ).body;
    await f.admission
      .send('post', `/admin/scheduling/schedules/${draft.id}/publish`, {
        expectedVersion: draft.version,
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);

    await f.pacienteA
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);

    const offer = await f.pacienteA
      .get(`/scheduling/availability?date=2026-12-01&physicianId=${physician.id}`)
      .expect(200);
    const booked = await f.pacienteA
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);

    const source = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow({
      where: { appointmentId: booked.body.appointmentId, kind: 'CONFIRMATION' },
    });
    await installNotificationResourceClock(f, source.eventAt);

    // 1. 100 concurrent equivalent intent evaluations + 2 concurrent worker cycles -> 1 intent, 1 capture
    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const mechanism = new NotificationMechanismService(f.db.prisma);
    const intents = new NotificationIntentService(f.db.prisma, evidence);
    const makeWorker = () => {
      const attempts = new NotificationAttemptService(f.url, evidence);
      const captures = new DemoMailCaptureRepository(
        f.app.services.env.CSRF_SECRET,
        evidence,
        notificationPertinenceSql,
        { url: f.url, useResourceClock: true },
      );
      const recovery = new NotificationRecoveryService(f.url, evidence, {
        url: f.url,
        useResourceClock: true,
      });
      const dispatch = new NotificationDispatchService(
        f.db.prisma,
        attempts,
        captures,
        recovery,
        'http://127.0.0.1:5173',
        { url: f.url, useResourceClock: true },
        evidence,
      );
      return new NotificationWorker(f.db.prisma, mechanism, intents, dispatch, {
        url: f.url,
        useResourceClock: true,
      });
    };

    const worker1 = makeWorker();
    const worker2 = makeWorker();
    const started = performance.now();
    await Promise.all([
      ...Array.from({ length: 100 }, () => intents.materializeSource(source.id)),
      worker1.runCycle(),
      worker2.runCycle(),
    ]);
    const contentionMs = performance.now() - started;

    expect(
      await f.db.prisma.administrativeNotification.count({
        where: { sourceSnapshotId: source.id, type: 'CONFIRMATION' },
      }),
    ).toBe(1);
    expect(await f.db.prisma.demoMailCapture.count()).toBe(1);

    // 2. Independent OS child process holds SHARED on (17007, 0); HTTP EXCLUSIVE consent writer queues deterministically
    await ipc(child, 'begin');
    await ipc(child, 'shared');
    const monitor = await f.connect();

    const exclusivePromise = (async () =>
      f.pacienteA
        .send(
          'put',
          '/patient-portal/notification-consent',
          { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
          randomUUID(),
        )
        .expect(200))();

    // Observe EXCLUSIVE writer queued behind child OS process via pg_locks (zero sleeps)
    await waitForBlockedTransactions(monitor, ready.pid, 1);

    // Release child process SHARED lock -> queued EXCLUSIVE completes without deadlock
    await ipc(child, 'commit');
    const exclusiveRes = await exclusivePromise;
    expect(exclusiveRes.body.consent.granted).toBe(false);
    expect(exclusiveRes.body.consent.version).toBe(2);

    // Zero PostgreSQL deadlocks recorded on this database
    const deadlocks = await monitor.query<{ deadlocks: string }>(
      'SELECT deadlocks::text AS deadlocks FROM pg_stat_database WHERE datname=current_database()',
    );
    expect(Number(deadlocks.rows[0]?.deadlocks ?? 0)).toBe(0);
    expect(contentionMs).toBeGreaterThan(0);
  } finally {
    child.disconnect();
    await f.dispose();
  }
}, 45_000);

it('verifies zero late recipient FKs on outbox snapshots and deadlock-free concurrent impact withdrawal + sweep + worker (T061)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f, 2);
    await activateNotificationFixture(f);

    // Verify notification_source_snapshots has NO FK to digital_accounts / links / consents
    const forbiddenFks = await f.db.prisma.$queryRaw<{ conname: string; target: string }[]>`
      SELECT c.conname, r.relname AS target
      FROM pg_constraint c
      JOIN pg_class src ON src.oid = c.conrelid
      JOIN pg_class r ON r.oid = c.confrelid
      WHERE c.contype = 'f'
        AND src.relname = 'notification_source_snapshots'
        AND r.relname IN (
          'digital_accounts',
          'account_hospital_links',
          'patient_notification_consents',
          'patient_notification_consent_events'
        )`;
    expect(forbiddenFks).toHaveLength(0);

    await setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);
    const offer = await setup.patient.get(setup.path).expect(200);
    const booked = await setup.patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);

    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const mechanism = new NotificationMechanismService(f.db.prisma);
    const intents = new NotificationIntentService(f.db.prisma, evidence);
    const attempts = new NotificationAttemptService(f.url, evidence);
    const captures = new DemoMailCaptureRepository(
      setup.app.services.env.CSRF_SECRET,
      evidence,
      notificationPertinenceSql,
      { url: f.url, useResourceClock: true },
    );
    const recovery = new NotificationRecoveryService(f.url, evidence, {
      url: f.url,
      useResourceClock: true,
    });
    const dispatch = new NotificationDispatchService(
      f.db.prisma,
      attempts,
      captures,
      recovery,
      'http://127.0.0.1:5173',
      { url: f.url, useResourceClock: true },
      evidence,
    );
    const worker = new NotificationWorker(f.db.prisma, mechanism, intents, dispatch, {
      url: f.url,
      useResourceClock: true,
    });
    await installNotificationResourceClock(f, new Date('2026-12-01T12:05:00Z'));

    // Run direct withdrawal, sweep, and worker concurrently -> zero deadlocks, exact 1 IMPACT snapshot
    setup.clock.set('2026-12-01T12:05:00Z');
    await Promise.all([
      setup.admission
        .send(
          'post',
          `/admin/scheduling/schedules/${setup.draft.id}/withdraw`,
          { expectedVersion: 2, reasonCode: 'SCHEDULE_CORRECTION' },
          randomUUID(),
        )
        .expect(200),
      sweepAppointmentImpacts(
        f.db.prisma,
        setup.app.services.auditRepository,
        () => new Date('2026-12-01T12:05:00Z'),
        setup.app.services.notificationSource,
      ),
      worker.runCycle(),
    ]);
    await worker.runCycle();

    expect(
      await f.db.prisma.notificationSourceSnapshot.count({
        where: { appointmentId: booked.body.appointmentId, kind: 'IMPACT' },
      }),
    ).toBe(1);
    const deadlocks = await f.db.prisma.$queryRaw<{ deadlocks: bigint }[]>`
      SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()`;
    expect(Number(deadlocks[0]?.deadlocks ?? 0)).toBe(0);
  } finally {
    await f.dispose();
  }
}, 45_000);
