import { expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../src/modules/appointments/appointment-eligibility.js';
import { DemoMailCaptureRepository } from '../../src/modules/notifications/demo-mail-capture.repository.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { composeNotification } from '../../src/modules/notifications/notification-message.js';
import { NotificationResourceSession } from '../../src/modules/notifications/notification-resource-session.js';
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
    const repo = new DemoMailCaptureRepository(
      f.setup.app.services.env.CSRF_SECRET,
      evidence,
      notificationPertinenceSql,
      { url: f.url, useResourceClock: true },
    );
    const mail = await composeNotification(n.type, n.recipientEmail, 'http://127.0.0.1:5173');
    return { ...f, n, clock, evidence, intents, attempts, repo, mail };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}

it('recovers a committed capture after lost response without duplicating attempts or captures (T034/T035)', async () => {
  const f = await setup();
  try {
    const { NotificationRecoveryService } =
      await import('../../src/modules/notifications/notification-recovery.service.js');
    const recovery = new NotificationRecoveryService(f.url, f.evidence, {
      url: f.url,
      useResourceClock: true,
    });
    const r = await NotificationResourceSession.open(f.url);
    try {
      await f.attempts.prepare(f.n.id, r);
      await f.repo.materialize(f.n.id, r, f.mail);
      await r.commit();
    } finally {
      await r.close();
    }

    const res = await recovery.recover(f.n.id);
    expect(res.outcome).toBe('ACCEPTED_RECOVERED');
    expect(await f.db.prisma.demoMailCapture.count({ where: { notificationId: f.n.id } })).toBe(1);
    const attempt = await f.db.prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(attempt.ackObservedAt).not.toBeNull();
    expect(attempt.acceptanceCertainty).toBe('ACCEPTED');
    expect(attempt.startCertainty).toBe('CONFIRMED');
    const notice = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: f.n.id },
    });
    expect(notice.state).toBe('ACCEPTED');
    expect(notice.budgetUsed).toBe(1);
  } finally {
    await f.dispose();
  }
}, 30_000);

it('immediately releases without row locks when live R holds the resource fence and never treats absence as NOT_COMMITTED', async () => {
  const f = await setup();
  try {
    const { NotificationRecoveryService } =
      await import('../../src/modules/notifications/notification-recovery.service.js');
    const recovery = new NotificationRecoveryService(f.url, f.evidence, {
      url: f.url,
      useResourceClock: true,
    });
    const r = await NotificationResourceSession.open(f.url);
    try {
      await f.attempts.prepare(f.n.id, r);
      // R is alive and holds fence 17008; capture does not exist yet.
      const res = await recovery.recover(f.n.id);
      expect(res.outcome).toBe('LIVE_RESOURCE');
      const notice = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
        where: { id: f.n.id },
      });
      expect(notice.state).toBe('PROCESSING');
      expect(notice.budgetUsed).toBe(1);
      const attempt = await f.db.prisma.notificationAttempt.findUniqueOrThrow({
        where: { id: r.id },
      });
      expect(attempt.closedAt).toBeNull();
      expect(attempt.acceptanceCertainty).toBe('UNKNOWN');
    } finally {
      await r.close();
    }
  } finally {
    await f.dispose();
  }
}, 30_000);

it('keeps UNCERTAIN when pg_xact_status is unknown/in progress and never schedules a blind retry', async () => {
  const f = await setup();
  try {
    const { NotificationRecoveryService } =
      await import('../../src/modules/notifications/notification-recovery.service.js');
    const recovery = new NotificationRecoveryService(f.url, f.evidence, {
      url: f.url,
      useResourceClock: true,
      xactStatusOverride: () => null,
    });
    const r = await NotificationResourceSession.open(f.url);
    await f.attempts.prepare(f.n.id, r);
    await r.close(); // aborts R so fence is free, while xactStatusOverride simulates wrapped/unknown xact history

    const res = await recovery.recover(f.n.id);
    expect(res.outcome).toBe('UNCERTAIN');
    const notice = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: f.n.id },
    });
    expect(notice.state).toBe('UNCERTAIN');
    expect(notice.reasonCode).toBe('OUTCOME_UNKNOWN');
    expect(notice.nextAttemptAt).toBeNull();
    expect(notice.budgetUsed).toBe(1);
    const attempt = await f.db.prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(attempt.startCertainty).toBe('UNKNOWN');
    expect(attempt.acceptanceCertainty).toBe('UNKNOWN');
    expect(attempt.resourceStartedAt).toBeNull();
  } finally {
    await f.dispose();
  }
}, 30_000);

it('authoritatively closes an aborted R slot as NOT_COMMITTED with UNKNOWN start, schedules 1-minute retry, and rejects stale nonce', async () => {
  const f = await setup();
  try {
    const { NotificationRecoveryService } =
      await import('../../src/modules/notifications/notification-recovery.service.js');
    const recovery = new NotificationRecoveryService(f.url, f.evidence, {
      url: f.url,
      useResourceClock: true,
    });
    const r = await NotificationResourceSession.open(f.url);
    await f.attempts.prepare(f.n.id, r);
    await r.close(); // real PostgreSQL ROLLBACK -> pg_xact_status='aborted'

    const c = await f.connect();
    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:05:00.123456Z'");

    const res = await recovery.recover(f.n.id);
    expect(res).toMatchObject({
      outcome: 'RESOLVED',
      state: 'RETRY_WAIT',
      reason: 'TRANSIENT_FAILURE',
    });

    const attempt = await f.db.prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(attempt.closedAt).not.toBeNull();
    expect(attempt.acceptanceCertainty).toBe('NOT_COMMITTED');
    expect(attempt.startCertainty).toBe('UNKNOWN');
    expect(attempt.resourceStartedAt).toBeNull();

    const row = await queryOne<{ next: string; obs: string }>(
      c,
      `SELECT
        to_char(n.next_attempt_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS next,
        to_char(a.observed_failure_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS obs
       FROM administrative_notifications n JOIN notification_attempts a ON a.notification_id=n.id
       WHERE n.id=$1 AND a.id=$2`,
      [f.n.id, r.id],
    );
    expect(row.obs).toBe('2026-12-01T12:05:00.123456Z');
    expect(row.next).toBe('2026-12-01T12:06:00.123456Z');

    // A fresh session trying to reuse the closed slot/nonce is rejected
    const fresh = await NotificationResourceSession.open(f.url);
    try {
      Object.assign(fresh, { id: r.id, nonce: r.nonce });
      await expect(f.repo.materialize(f.n.id, fresh, f.mail)).rejects.toThrow(
        /closed|stale|identity/i,
      );
    } finally {
      await fresh.close();
    }
  } finally {
    await f.dispose();
  }
}, 30_000);

it('reconciles positive acceptance even if a prior projection marked the intent SUPPRESSED or EXPIRED', async () => {
  const f = await setup();
  try {
    const { NotificationRecoveryService } =
      await import('../../src/modules/notifications/notification-recovery.service.js');
    const recovery = new NotificationRecoveryService(f.url, f.evidence, {
      url: f.url,
      useResourceClock: true,
    });
    const r = await NotificationResourceSession.open(f.url);
    try {
      await f.attempts.prepare(f.n.id, r);
      await f.repo.materialize(f.n.id, r, f.mail);
      await r.commit();
    } finally {
      await r.close();
    }
    // Simulate a stale projection that marked SUPPRESSED after durable acceptance existed
    await f.db.prisma.$executeRaw`
      UPDATE administrative_notifications
      SET state='SUPPRESSED',reason_code='CONSENT_INELIGIBLE',version=version+1
      WHERE id=${f.n.id}::uuid`;

    const res = await recovery.recover(f.n.id);
    expect(res.outcome).toBe('ACCEPTED_RECOVERED');
    const notice = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: f.n.id },
    });
    expect(notice.state).toBe('ACCEPTED');
    expect(notice.reasonCode).toBe('CAPTURE_ACCEPTED');
    expect(await f.db.prisma.demoMailCapture.count({ where: { notificationId: f.n.id } })).toBe(1);
    const ev = await f.db.prisma.notificationEvidence.findFirst({
      where: { notificationId: f.n.id, action: 'NOTIFICATION_RECOVERY_RESOLVED' },
    });
    expect(ev?.certainty).toBe('ACCEPTED');
    expect(ev?.previousState).toBe('SUPPRESSED');
    expect(ev?.newState).toBe('ACCEPTED');
  } finally {
    await f.dispose();
  }
}, 30_000);
