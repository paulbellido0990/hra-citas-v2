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

it('selects and expires UNCERTAIN automatically at expires_at preserving UNKNOWN certainties, zero new slots/captures, and allows positive reconciliation (OBS-007-09)', async () => {
  const f = await setup();
  try {
    const { NotificationRecoveryService } =
      await import('../../src/modules/notifications/notification-recovery.service.js');
    const { NotificationDispatchService } =
      await import('../../src/modules/notifications/notification-dispatch.service.js');
    const { NotificationMechanismService } =
      await import('../../src/modules/notifications/notification-mechanism.service.js');
    const { NotificationWorker } =
      await import('../../src/modules/notifications/notification-worker.js');

    const recovery = new NotificationRecoveryService(f.url, f.evidence, {
      url: f.url,
      useResourceClock: true,
      xactStatusOverride: () => null,
    });
    const dispatch = new NotificationDispatchService(
      f.db.prisma,
      f.attempts,
      f.repo,
      recovery,
      'http://127.0.0.1:5173',
      { url: f.url, useResourceClock: true },
      f.evidence,
    );
    const worker = new NotificationWorker(
      f.db.prisma,
      new NotificationMechanismService(f.db.prisma),
      f.intents,
      dispatch,
      { url: f.url, useResourceClock: true },
    );

    // Prepare slot 1 and abort R while xactStatusOverride simulates unresolved transaction status -> UNCERTAIN
    const r = await NotificationResourceSession.open(f.url);
    await f.attempts.prepare(f.n.id, r);
    await r.close();

    // 1. Before expires_at: recover marks UNCERTAIN; worker does NOT select or spend another slot
    expect(await recovery.recover(f.n.id)).toEqual({ outcome: 'UNCERTAIN' });
    await f.clock.set(new Date(f.n.expiresAt.getTime() - 1_000));
    const beforeCycle = await worker.runCycle();
    expect(beforeCycle.processed).toBe(0);
    const stillUncertain = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: f.n.id },
    });
    expect(stillUncertain.state).toBe('UNCERTAIN');
    expect(stillUncertain.reasonCode).toBe('OUTCOME_UNKNOWN');
    expect(stillUncertain.budgetUsed).toBe(1);

    // 2. Exactly at expires_at: worker automatically selects UNCERTAIN and transitions to EXPIRED/WINDOW_CLOSED
    await f.clock.set(f.n.expiresAt);
    const expiryCycle = await worker.runCycle();
    expect(expiryCycle.processed).toBe(1);

    const expiredNotice = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: f.n.id },
    });
    expect(expiredNotice.state).toBe('EXPIRED');
    expect(expiredNotice.reasonCode).toBe('WINDOW_CLOSED');
    expect(expiredNotice.budgetUsed).toBe(1);
    expect(expiredNotice.nextAttemptAt).toBeNull();

    // Zero new slots or captures; historical attempt preserves UNKNOWN/UNKNOWN (expiry is NOT proof of NOT_COMMITTED)
    expect(await f.db.prisma.notificationAttempt.count({ where: { notificationId: f.n.id } })).toBe(
      1,
    );
    expect(await f.db.prisma.demoMailCapture.count({ where: { notificationId: f.n.id } })).toBe(0);
    const histAttempt = await f.db.prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(histAttempt.startCertainty).toBe('UNKNOWN');
    expect(histAttempt.acceptanceCertainty).toBe('UNKNOWN');
    expect(histAttempt.resourceStartedAt).toBeNull();

    const expiryEvidence = await f.db.prisma.notificationEvidence.findFirst({
      where: { notificationId: f.n.id, newState: 'EXPIRED' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(expiryEvidence).not.toBeNull();
    expect(expiryEvidence!.certainty).toBe('UNKNOWN');
    expect(expiryEvidence!.previousState).toBe('UNCERTAIN');
    expect(expiryEvidence!.normalizedReason).toBe('WINDOW_CLOSED');
  } finally {
    await f.dispose();
  }
}, 30_000);

it('suppresses UNCERTAIN on revocation preserving UNKNOWN certainties without spending slots, and still reconciles positive historical acceptance (OBS-007-09)', async () => {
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
    await r.close();
    expect(await recovery.recover(f.n.id)).toEqual({ outcome: 'UNCERTAIN' });

    // Revoke consent while historical attempt remains unresolved
    await f.setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
        crypto.randomUUID(),
      )
      .expect(200);

    const suppressed = await recovery.recover(f.n.id);
    expect(suppressed).toMatchObject({
      outcome: 'RESOLVED',
      state: 'SUPPRESSED',
      reason: 'CONSENT_INELIGIBLE',
    });

    const noticeAfterRevoke = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: f.n.id },
    });
    expect(noticeAfterRevoke.state).toBe('SUPPRESSED');
    expect(noticeAfterRevoke.reasonCode).toBe('CONSENT_INELIGIBLE');
    expect(noticeAfterRevoke.budgetUsed).toBe(1);
    expect(await f.db.prisma.notificationAttempt.count({ where: { notificationId: f.n.id } })).toBe(
      1,
    );
    expect(await f.db.prisma.demoMailCapture.count({ where: { notificationId: f.n.id } })).toBe(0);

    const attempt = await f.db.prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(attempt.startCertainty).toBe('UNKNOWN');
    expect(attempt.acceptanceCertainty).toBe('UNKNOWN');

    const suppEv = await f.db.prisma.notificationEvidence.findFirst({
      where: { notificationId: f.n.id, newState: 'SUPPRESSED' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(suppEv).not.toBeNull();
    expect(suppEv!.certainty).toBe('UNKNOWN');
    expect(suppEv!.previousState).toBe('UNCERTAIN');

    // Positive historical acceptance reconciliation after EXPIRED/SUPPRESSED without duplicating captures
    const r2 = await setup();
    try {
      const rec2 = new NotificationRecoveryService(r2.url, r2.evidence, {
        url: r2.url,
        useResourceClock: true,
      });
      const sess = await NotificationResourceSession.open(r2.url);
      try {
        await r2.attempts.prepare(r2.n.id, sess);
        await r2.repo.materialize(r2.n.id, sess, r2.mail);
        await sess.commit();
      } finally {
        await sess.close();
      }
      await r2.db.prisma.$executeRaw`
        UPDATE administrative_notifications
        SET state='EXPIRED',reason_code='WINDOW_CLOSED',version=version+1
        WHERE id=${r2.n.id}::uuid`;
      const reconciled = await rec2.recover(r2.n.id);
      expect(reconciled.outcome).toBe('ACCEPTED_RECOVERED');
      expect(await r2.db.prisma.demoMailCapture.count({ where: { notificationId: r2.n.id } })).toBe(
        1,
      );
      const finalNotice = await r2.db.prisma.administrativeNotification.findUniqueOrThrow({
        where: { id: r2.n.id },
      });
      expect(finalNotice.state).toBe('ACCEPTED');
      expect(finalNotice.budgetUsed).toBe(1);
    } finally {
      await r2.dispose();
    }
  } finally {
    await f.dispose();
  }
}, 45_000);
