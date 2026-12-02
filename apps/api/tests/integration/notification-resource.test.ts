import { randomUUID } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { expect, it } from 'vitest';
import {
  createNotificationSourceFixture,
  installNotificationResourceClock,
  queryOne,
  signal,
  waitForBlockedTransactions,
} from './notification-fixture.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { NotificationResourceSession } from '../../src/modules/notifications/notification-resource-session.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { composeNotification } from '../../src/modules/notifications/notification-message.js';
import { acquireEligibilityBarrier } from '../../src/shared/notifications/eligibility-barrier.js';

async function setup() {
  const f = await createNotificationSourceFixture();
  try {
    const { DemoMailCaptureRepository } =
      await import('../../src/modules/notifications/demo-mail-capture.repository.js');
    const { notificationPertinenceSql } =
      await import('../../src/modules/appointments/appointment-eligibility.js');
    const clock = await installNotificationResourceClock(f, f.source.eventAt);
    const n = (await new NotificationIntentService(f.db.prisma).materializeSource(f.source.id))!;
    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const attempts = new NotificationAttemptService(f.url, evidence);
    const repo = new DemoMailCaptureRepository(
      f.setup.app.services.env.CSRF_SECRET,
      evidence,
      notificationPertinenceSql,
      { url: f.url, useResourceClock: true },
    );
    const mail = await composeNotification(n.type, n.recipientEmail, 'http://127.0.0.1:5173');
    return { ...f, n, clock, repo, attempts, mail };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}

it('materializes complete verified MIME only once inside R and proves acceptance only after commit (T024/T025)', async () => {
  const f = await setup();
  try {
    const r = await NotificationResourceSession.open(f.url);
    try {
      await f.attempts.prepare(f.n.id, r);
      const nonce = r.nonce;
      Object.assign(r, { nonce: randomUUID() });
      await expect(f.repo.materialize(f.n.id, r, f.mail)).rejects.toThrow(/identity|slot|stale/i);
      Object.assign(r, { nonce });
      const first = await f.repo.materialize(f.n.id, r, f.mail);
      expect(first.kind).toBe('MATERIALIZED');
      expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
      const second = await f.repo.materialize(f.n.id, r, f.mail);
      expect(second.captureId).toBe(first.captureId);
      await r.commit();
      const capture = await f.db.prisma.demoMailCapture.findUniqueOrThrow({
        where: { notificationId: f.n.id },
      });
      expect(Buffer.from(capture.rfc822Bytes)).toEqual(f.mail.bytes);
      expect(capture.envelopeTo).toBe(f.n.recipientEmail);
      expect(capture.mimeSha256).toBe(f.mail.mimeSha256);
      expect(capture.resourceStartedAt).toEqual(f.source.eventAt);
      const attempt = await f.db.prisma.notificationAttempt.findUniqueOrThrow({
        where: { id: r.id },
      });
      expect(attempt).toMatchObject({
        startCertainty: 'CONFIRMED',
        acceptanceCertainty: 'ACCEPTED',
        consentRevisionChecked: 1,
      });
      for (const digest of [
        attempt.accountDigestChecked,
        attempt.linkDigestChecked,
        attempt.contactDigestChecked,
      ])
        expect(digest).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await r.close();
    }
  } finally {
    await f.dispose();
  }
}, 30_000);

it.each([
  ['status', 'ACCOUNT_INELIGIBLE'],
  ['role', 'ACCOUNT_INELIGIBLE'],
  ['contact', 'CONTACT_CHANGED'],
  ['verification', 'CONTACT_CHANGED'],
  ['link', 'LINK_CHANGED'],
] as const)(
  'revalidates %s from the current authority and suppresses without a start',
  async (change, reason) => {
    const f = await setup();
    try {
      await f.db.prisma.$transaction(async (tx) => {
        await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
        await tx.$queryRaw`SELECT id FROM digital_accounts WHERE id=${f.source.accountId}::uuid FOR UPDATE`;
        const where = { id: f.source.accountId! };
        if (change === 'status')
          await tx.digitalAccount.update({ where, data: { status: 'SUSPENDED' } });
        if (change === 'role')
          await tx.accountRole.deleteMany({ where: { accountId: f.source.accountId! } });
        if (change === 'contact')
          await tx.digitalAccount.update({
            where,
            data: { email: 'changed-' + randomUUID() + '@synthetic.hra.local' },
          });
        if (change === 'verification')
          await tx.digitalAccount.update({ where, data: { contactVerifiedAt: null } });
        if (change === 'link') {
          const other = await tx.hospitalRecord.findFirstOrThrow({ where: { accountLink: null } });
          await tx.accountHospitalLink.update({
            where: { accountId: f.source.accountId! },
            data: { hospitalRecordId: other.id },
          });
        }
      });
      const result = await f.attempts.execute(f.n.id, (r) => f.repo.materialize(f.n.id, r, f.mail));
      expect(result).toMatchObject({ kind: 'SUPPRESSED', reason });
      expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
      const attempt = await f.db.prisma.notificationAttempt.findFirstOrThrow();
      expect(attempt.startCertainty).toBe('NOT_STARTED');
      expect(attempt.accountDigestChecked).toBeNull();
    } finally {
      await f.dispose();
    }
  },
  30_000,
);

it('does not revive an old consent epoch or a cancelled confirmation', async () => {
  const f = await setup();
  try {
    for (const [granted, expectedVersion] of [
      [false, 1],
      [true, 2],
    ] as const) {
      await f.setup.patient
        .send(
          'put',
          '/patient-portal/notification-consent',
          { granted, expectedVersion, consentVersion: 'optin-v1' },
          randomUUID(),
        )
        .expect(200);
    }
    expect(
      await f.attempts.execute(f.n.id, (r) => f.repo.materialize(f.n.id, r, f.mail)),
    ).toMatchObject({ kind: 'SUPPRESSED', reason: 'CONSENT_INELIGIBLE' });
    expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
  } finally {
    await f.dispose();
  }
  const cancelled = await setup();
  try {
    await cancelled.setup.patient
      .send(
        'post',
        '/appointments/' + cancelled.source.appointmentId + '/cancel',
        { expectedVersion: 1, confirmed: true },
        randomUUID(),
      )
      .expect(200);
    expect(
      await cancelled.attempts.execute(cancelled.n.id, (r) =>
        cancelled.repo.materialize(cancelled.n.id, r, cancelled.mail),
      ),
    ).toMatchObject({ kind: 'SUPPRESSED', reason: 'EVENT_OBSOLETE' });
    expect(await cancelled.db.prisma.demoMailCapture.count()).toBe(0);
  } finally {
    await cancelled.dispose();
  }
}, 30_000);

it('suppresses after committed revocation without an actual start or reconstructed digests', async () => {
  const f = await setup();
  try {
    await f.setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);
    const result = await f.attempts.execute(f.n.id, (r) => f.repo.materialize(f.n.id, r, f.mail));
    expect(result.kind).toBe('SUPPRESSED');
    expect(result.reason).toBe('CONSENT_INELIGIBLE');
    expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
    const p = await f.db.prisma.notificationAttempt.findFirstOrThrow();
    expect(p.startCertainty).toBe('NOT_STARTED');
    expect(p.resourceStartedAt).toBeNull();
    expect(p.accountDigestChecked).toBeNull();
    expect(p.contactDigestChecked).toBeNull();
  } finally {
    await f.dispose();
  }
}, 30_000);

it('holds revocation behind the real resource write, preserves the valid start when commit is later', async () => {
  const f = await setup();
  try {
    const r = await NotificationResourceSession.open(f.url),
      observer = await f.connect();
    try {
      await f.attempts.prepare(f.n.id, r);
      await f.repo.materialize(f.n.id, r, f.mail);
      const revocation = f.setup.patient
        .send(
          'put',
          '/patient-portal/notification-consent',
          { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
          randomUUID(),
        )
        .then((x) => x);
      await waitForBlockedTransactions(observer, r.pid, 1);
      await f.clock.set(f.n.expiresAt);
      await r.commit();
      expect((await revocation).status).toBe(200);
      const capture = await f.db.prisma.demoMailCapture.findFirstOrThrow();
      expect(capture.resourceStartedAt.getTime()).toBeLessThan(f.n.expiresAt.getTime());
      expect(await f.db.prisma.demoMailCapture.count()).toBe(1);
    } finally {
      await r.close();
    }
  } finally {
    await f.dispose();
  }
}, 30_000);

it('samples time inside the materializing command after locks and rejects exactly-at-expiry', async () => {
  const f = await setup();
  try {
    const r = await NotificationResourceSession.open(f.url);
    try {
      await f.attempts.prepare(f.n.id, r);
      const reached = signal(),
        resume = signal();
      const materialization = f.repo.materialize(f.n.id, r, f.mail, {
        beforeCommand: async () => {
          reached.release();
          await resume.reached;
        },
      });
      await reached.reached;
      await f.clock.set(f.n.expiresAt);
      resume.release();
      expect((await materialization).kind).toBe('EXPIRED');
      await r.commit();
      expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
      expect(
        (await f.db.prisma.notificationAttempt.findUniqueOrThrow({ where: { id: r.id } }))
          .resourceStartedAt,
      ).toBeNull();
    } finally {
      await r.close();
    }
  } finally {
    await f.dispose();
  }
}, 30_000);

it('rolls back a real resource write without returning its spent budget or inventing surviving evidence', async () => {
  const f = await setup();
  try {
    const r = await NotificationResourceSession.open(f.url);
    await f.attempts.prepare(f.n.id, r);
    await f.repo.materialize(f.n.id, r, f.mail);
    await r.close();
    expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
    const attempt = await f.db.prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(attempt.startCertainty).toBe('UNKNOWN');
    expect(attempt.acceptanceCertainty).toBe('UNKNOWN');
    expect(attempt.resourceStartedAt).toBeNull();
    expect(attempt.accountDigestChecked).toBeNull();
    expect(attempt.linkDigestChecked).toBeNull();
    expect(attempt.contactDigestChecked).toBeNull();
    expect(
      (await f.db.prisma.administrativeNotification.findUniqueOrThrow({ where: { id: f.n.id } }))
        .budgetUsed,
    ).toBe(1);
    const fresh = await NotificationResourceSession.open(f.url);
    try {
      await expect(f.repo.materialize(f.n.id, fresh, f.mail)).rejects.toThrow(
        /identity|slot|prepared/i,
      );
    } finally {
      await fresh.close();
    }
  } finally {
    await f.dispose();
  }
}, 30_000);

it('terminates a suspended backend, commits revocation and rejects stale xid/nonce without capture', async () => {
  const f = await setup();
  try {
    const r = await NotificationResourceSession.open(f.url);
    await f.attempts.prepare(f.n.id, r);
    const c = await f.connect();
    await c.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$1 AND datname=current_database()',
      [r.pid],
    );
    await f.setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);
    await expect(f.repo.materialize(f.n.id, r, f.mail)).rejects.toThrow();
    await r.close();
    expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
    const fresh = await NotificationResourceSession.open(f.url);
    try {
      await expect(f.repo.materialize(f.n.id, fresh, f.mail)).rejects.toThrow(
        /identity|slot|prepared/i,
      );
    } finally {
      await fresh.close();
    }
  } finally {
    await f.dispose();
  }
}, 30_000);

it('server idle timeout ends an abandoned R before any subsequent command can start', async () => {
  const f = await setup();
  try {
    const r = await NotificationResourceSession.open(f.url);
    await f.attempts.prepare(f.n.id, r);
    const c = await f.connect(),
      deadline = performance.now() + 4000;
    let present = true;
    while (present && performance.now() < deadline) {
      const row = await queryOne<{ present: boolean }>(
        c,
        'SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND datname=current_database()) AS present',
        [r.pid],
      );
      present = row.present;
      if (present) await yieldTurn();
    }
    expect(present).toBe(false);
    await expect(f.repo.materialize(f.n.id, r, f.mail)).rejects.toThrow();
    await r.close();
    expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
  } finally {
    await f.dispose();
  }
}, 30_000);

it.each(['before', 'after'] as const)(
  'rolls back on real SQL failure %s the write and exposes no MIME/recipient in its error',
  async (position) => {
    const f = await setup();
    try {
      let failure: unknown;
      try {
        await f.attempts.execute(f.n.id, async (r) => {
          await f.repo.materialize(
            f.n.id,
            r,
            position === 'before' ? { ...f.mail, mimeSha256: '0'.repeat(64) } : f.mail,
          );
          await r.client.query('SELECT 1/0');
        });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).not.toContain(f.n.recipientEmail);
      expect(JSON.stringify(failure)).not.toContain(f.mail.bytes.toString('utf8'));
      expect(failure).not.toHaveProperty('detail');
      expect(failure).not.toHaveProperty('cause');
      expect(await f.db.prisma.demoMailCapture.count()).toBe(0);
      const attempt = await f.db.prisma.notificationAttempt.findFirstOrThrow();
      expect(attempt.resourceStartedAt).toBeNull();
      expect(attempt.startCertainty).toBe('UNKNOWN');
      expect(attempt.accountDigestChecked).toBeNull();
      expect(attempt.acceptanceCertainty).toBe('UNKNOWN');
      expect(
        (await f.db.prisma.administrativeNotification.findUniqueOrThrow({ where: { id: f.n.id } }))
          .budgetUsed,
      ).toBe(1);
    } finally {
      await f.dispose();
    }
  },
  30_000,
);

it('preserves the exact six-digit resource start in both capture and checked attempt evidence', async () => {
  const f = await setup();
  try {
    const c = await f.connect();
    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:00:00.123456Z'");
    await f.attempts.execute(f.n.id, (r) => f.repo.materialize(f.n.id, r, f.mail));
    const row = await queryOne<{ capture: string; attempt: string }>(
      c,
      `SELECT
      to_char(m.resource_started_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS capture,
      to_char(a.resource_started_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS attempt
      FROM demo_mail_captures m JOIN notification_attempts a ON a.id=m.attempt_id WHERE m.notification_id=$1`,
      [f.n.id],
    );
    expect(row.capture).toBe('2026-12-01T12:00:00.123456Z');
    expect(row.attempt).toBe(row.capture);
  } finally {
    await f.dispose();
  }
}, 30_000);

it('preserves six-digit microsecond precision when deferring before eligible_at (CONT-007-03)', async () => {
  const f = await setup();
  try {
    const c = await f.connect();
    const reminderId = randomUUID();
    await c.query(
      `INSERT INTO administrative_notifications
        (id,source_snapshot_id,source_event_id,account_id,assignment_id,type,establishment_id,link_id,
         recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id)
       SELECT $1::uuid,source_snapshot_id,source_event_id,account_id,assignment_id,'REMINDER',establishment_id,link_id,
         recipient_email,consent_event_id,consent_revision,'2026-12-01T12:00:00.654321Z'::timestamptz,
         '2026-12-02T10:00:00.654321Z'::timestamptz,event_at,starts_at,correlation_id
       FROM administrative_notifications WHERE id=$2::uuid`,
      [reminderId, f.n.id],
    );
    const mail = await composeNotification('REMINDER', f.n.recipientEmail, 'http://127.0.0.1:5173');
    await c.query("UPDATE spec007_test_clock SET at='2026-12-01T12:00:00.654320Z'");
    const result = await f.attempts.execute(reminderId, (r) =>
      f.repo.materialize(reminderId, r, mail),
    );
    expect(result).toEqual({ kind: 'DEFERRED', reason: 'NONE' });
    const row = await queryOne<{ next: string; eligible: string }>(
      c,
      `SELECT
      to_char(next_attempt_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS next,
      to_char(eligible_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS eligible
      FROM administrative_notifications WHERE id=$1`,
      [reminderId],
    );
    expect(row.next).toBe('2026-12-01T12:00:00.654321Z');
    expect(row.next).toBe(row.eligible);
  } finally {
    await f.dispose();
  }
}, 30_000);
