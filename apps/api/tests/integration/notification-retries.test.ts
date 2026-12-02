import { expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../src/modules/appointments/appointment-eligibility.js';
import { DemoMailCaptureRepository } from '../../src/modules/notifications/demo-mail-capture.repository.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { NotificationRecoveryService } from '../../src/modules/notifications/notification-recovery.service.js';
import {
  createNotificationSourceFixture,
  installNotificationResourceClock,
  queryOne,
} from './notification-fixture.js';

async function setup() {
  const f = await createNotificationSourceFixture();
  try {
    const clock = await installNotificationResourceClock(f, f.source.eventAt);
    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const intents = new NotificationIntentService(f.db.prisma, evidence);
    const n = (await intents.materializeSource(f.source.id))!;
    const attempts = new NotificationAttemptService(f.url, evidence);
    const captures = new DemoMailCaptureRepository(
      f.setup.app.services.env.CSRF_SECRET,
      evidence,
      notificationPertinenceSql,
      { url: f.url, useResourceClock: true },
    );
    const recovery = new NotificationRecoveryService(f.url, evidence, {
      url: f.url,
      useResourceClock: true,
    });
    return { ...f, n, clock, evidence, intents, attempts, captures, recovery };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}

it('enforces exact 1 min and 5 min waits, exhausts 3 aborted slots into FAILED_FINAL, and forbids a 4th slot (T036/T037)', async () => {
  const f = await setup();
  try {
    const { NotificationDispatchService } =
      await import('../../src/modules/notifications/notification-dispatch.service.js');
    const c = await f.connect();
    let failCount = 3;
    const dispatch = new NotificationDispatchService(
      f.db.prisma,
      f.attempts,
      f.captures,
      f.recovery,
      'http://127.0.0.1:5173',
      {
        url: f.url,
        useResourceClock: true,
        beforeMaterialize: async (r) => {
          if (failCount > 0) {
            failCount -= 1;
            await r.client.query('SELECT 1/0');
          }
        },
      },
    );

    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:00:00.123456Z'");
    const r1 = await dispatch.processNotification(f.n.id);
    expect(r1).toMatchObject({ status: 'RETRY_WAIT', reason: 'TRANSIENT_FAILURE' });

    // 1 microsecond before 1-minute mark: NOT due yet, still 1 slot spent
    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:01:00.123455Z'");
    const tooEarly1 = await dispatch.processNotification(f.n.id);
    expect(tooEarly1.status).toBe('NOT_DUE');
    expect(
      (await f.db.prisma.administrativeNotification.findUniqueOrThrow({ where: { id: f.n.id } }))
        .budgetUsed,
    ).toBe(1);

    // At exact 1-minute mark: slot 2 runs and aborts -> RETRY_WAIT +5 min
    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:01:00.123456Z'");
    const r2 = await dispatch.processNotification(f.n.id);
    expect(r2).toMatchObject({ status: 'RETRY_WAIT', reason: 'TRANSIENT_FAILURE' });
    const row2 = await queryOne<{ next: string }>(
      c,
      `SELECT to_char(next_attempt_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS next
       FROM administrative_notifications WHERE id=$1`,
      [f.n.id],
    );
    expect(row2.next).toBe('2026-12-01T12:06:00.123456Z');

    // 1 microsecond before 5-minute mark: NOT due
    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:06:00.123455Z'");
    expect((await dispatch.processNotification(f.n.id)).status).toBe('NOT_DUE');

    // At exact 5-minute mark: slot 3 runs and aborts -> FAILED_FINAL / BUDGET_EXHAUSTED
    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:06:00.123456Z'");
    const r3 = await dispatch.processNotification(f.n.id);
    expect(r3).toMatchObject({ status: 'FAILED_FINAL', reason: 'BUDGET_EXHAUSTED' });

    const finalNotice = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: f.n.id },
    });
    expect(finalNotice.budgetUsed).toBe(3);
    expect(finalNotice.state).toBe('FAILED_FINAL');
    expect(finalNotice.reasonCode).toBe('BUDGET_EXHAUSTED');
    expect(finalNotice.nextAttemptAt).toBeNull();
    expect(await f.db.prisma.notificationAttempt.count({ where: { notificationId: f.n.id } })).toBe(
      3,
    );

    // 4th attempt strictly forbidden
    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:30:00.000000Z'");
    const r4 = await dispatch.processNotification(f.n.id);
    expect(r4.status).toBe('TERMINAL');
    expect(await f.db.prisma.notificationAttempt.count({ where: { notificationId: f.n.id } })).toBe(
      3,
    );
  } finally {
    await f.dispose();
  }
}, 30_000);

it('succeeds on retry after a single transient abort and never retries UNCERTAIN or permanent failure', async () => {
  const f = await setup();
  try {
    const { NotificationDispatchService } =
      await import('../../src/modules/notifications/notification-dispatch.service.js');
    const c = await f.connect();
    let failOnce = true;
    const dispatch = new NotificationDispatchService(
      f.db.prisma,
      f.attempts,
      f.captures,
      f.recovery,
      'http://127.0.0.1:5173',
      {
        url: f.url,
        useResourceClock: true,
        beforeMaterialize: async (r) => {
          if (failOnce) {
            failOnce = false;
            await r.client.query('SELECT 1/0');
          }
        },
      },
    );

    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:00:00.000000Z'");
    expect((await dispatch.processNotification(f.n.id)).status).toBe('RETRY_WAIT');
    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:01:00.000000Z'");
    const ok = await dispatch.processNotification(f.n.id);
    expect(ok.status).toBe('ACCEPTED');

    const attempts = await f.db.prisma.notificationAttempt.findMany({
      where: { notificationId: f.n.id },
      orderBy: { ordinal: 'asc' },
    });
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.startCertainty).toBe('UNKNOWN');
    expect(attempts[0]?.acceptanceCertainty).toBe('NOT_COMMITTED');
    expect(attempts[1]?.startCertainty).toBe('CONFIRMED');
    expect(attempts[1]?.acceptanceCertainty).toBe('ACCEPTED');
  } finally {
    await f.dispose();
  }
}, 30_000);

it('refuses to spend a new slot when recovery cannot resolve an UNCERTAIN outcome', async () => {
  const f = await setup();
  try {
    const { NotificationDispatchService } =
      await import('../../src/modules/notifications/notification-dispatch.service.js');
    const unknownRecovery = new NotificationRecoveryService(f.url, f.evidence, {
      url: f.url,
      useResourceClock: true,
      xactStatusOverride: () => null,
    });
    const dispatch = new NotificationDispatchService(
      f.db.prisma,
      f.attempts,
      f.captures,
      unknownRecovery,
      'http://127.0.0.1:5173',
      {
        url: f.url,
        useResourceClock: true,
        beforeMaterialize: async (r) => {
          await r.client.query('SELECT 1/0');
        },
      },
    );

    const first = await dispatch.processNotification(f.n.id);
    expect(first.status).toBe('UNCERTAIN');
    const second = await dispatch.processNotification(f.n.id);
    expect(second.status).toBe('UNCERTAIN');
    expect(await f.db.prisma.notificationAttempt.count({ where: { notificationId: f.n.id } })).toBe(
      1,
    );
    expect(await f.db.prisma.demoMailCapture.count({ where: { notificationId: f.n.id } })).toBe(0);
  } finally {
    await f.dispose();
  }
}, 30_000);

it('marks permanent composition/domain rejection as FAILED_FINAL without retrying', async () => {
  const f = await setup();
  try {
    const { NotificationDispatchService } =
      await import('../../src/modules/notifications/notification-dispatch.service.js');
    const dispatch = new NotificationDispatchService(
      f.db.prisma,
      f.attempts,
      f.captures,
      f.recovery,
      'not-a-valid-url',
      { url: f.url, useResourceClock: true },
    );
    const res = await dispatch.processNotification(f.n.id);
    expect(res).toMatchObject({ status: 'FAILED_FINAL', reason: 'PERMANENT_FAILURE' });
    const notice = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: f.n.id },
    });
    expect(notice.state).toBe('FAILED_FINAL');
    expect(notice.reasonCode).toBe('PERMANENT_FAILURE');
    expect(notice.nextAttemptAt).toBeNull();
    expect(notice.budgetUsed).toBe(0);
  } finally {
    await f.dispose();
  }
}, 30_000);
