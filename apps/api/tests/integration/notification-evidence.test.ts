import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { createNotificationFixture } from './notification-fixture.js';

describe('SPEC-007 minimal durable evidence (T014/T015)', () => {
  let f: Awaited<ReturnType<typeof createNotificationFixture>>;
  beforeAll(async () => {
    f = await createNotificationFixture();
  }, 60_000);
  afterAll(async () => {
    await f?.dispose();
  });

  it('keeps evidence append-only and rejects an attributed PREPARED row', async () => {
    const client = await f.connect();
    const id = randomUUID();
    await client.query(
      `INSERT INTO notification_evidence(id,action,correlation_id,normalized_reason,certainty)
      VALUES($1,'NOTIFICATION_PREPARED',$2,'PREPARED','UNKNOWN')`,
      [id, randomUUID()],
    );
    await expect(
      client.query("UPDATE notification_evidence SET safe_metadata='{}' WHERE id=$1", [id]),
    ).rejects.toThrow(/Immutable/);
    await expect(
      client.query('DELETE FROM notification_evidence WHERE id=$1', [id]),
    ).rejects.toThrow(/Immutable/);
    await expect(
      client.query(
        `INSERT INTO notification_evidence(id,action,actor_account_id,correlation_id,normalized_reason,certainty)
      VALUES($1,'NOTIFICATION_PREPARED',$2,$3,'PREPARED','UNKNOWN')`,
        [randomUUID(), f.pacienteA.account.id, randomUUID()],
      ),
    ).rejects.toThrow();
  });

  it('persists P evidence and audit without acquiring an account FK, and fails closed on private metadata', async () => {
    const { NotificationEvidenceRepository } =
      await import('../../src/modules/notifications/notification-evidence.repository.js');
    const repo = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const accountLocker = await f.connect(),
      p = await f.connect();
    await accountLocker.query('BEGIN');
    await accountLocker.query('SELECT id FROM digital_accounts WHERE id=$1 FOR UPDATE', [
      f.pacienteA.account.id,
    ]);
    await p.query("BEGIN; SET LOCAL lock_timeout='1s'");
    const correlationId = randomUUID();
    try {
      await repo.recordPg(p, {
        action: 'NOTIFICATION_PREPARED',
        correlationId,
        reason: 'PREPARED',
        certainty: 'UNKNOWN',
        metadata: { budgetUsed: 1, ordinal: 1 },
      });
      await p.query('COMMIT');
    } finally {
      await p.query('ROLLBACK');
      await accountLocker.query('ROLLBACK');
    }
    const evidence = await f.db.prisma.notificationEvidence.findFirstOrThrow({
      where: { correlationId },
    });
    const audit = await f.db.prisma.securityAuditLog.findFirstOrThrow({ where: { correlationId } });
    expect(evidence.actorAccountId).toBeNull();
    expect(audit.actorAccountId).toBeNull();
    await expect(
      repo.recordPg(p, {
        action: 'NOTIFICATION_PREPARED',
        correlationId: randomUUID(),
        reason: 'PREPARED',
        certainty: 'UNKNOWN',
        metadata: { recipientEmail: f.pacienteA.account.email },
      }),
    ).rejects.toThrow();
    expect(await f.db.prisma.notificationEvidence.count({ where: { correlationId } })).toBe(1);
  });

  it('rolls back notification evidence when mandatory audit cannot be written', async () => {
    const { NotificationEvidenceRepository } =
      await import('../../src/modules/notifications/notification-evidence.repository.js');
    const repo = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const c = await f.connect(),
      correlationId = randomUUID();
    await c.query(`CREATE FUNCTION reject_notification_audit_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='NOTIFICATION_PREPARED' THEN RAISE EXCEPTION 'TEST audit unavailable'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER reject_notification_audit_test BEFORE INSERT ON security_audit_logs FOR EACH ROW EXECUTE FUNCTION reject_notification_audit_test()`);
    try {
      await expect(
        f.db.prisma.$transaction((tx) =>
          repo.record(tx, {
            action: 'NOTIFICATION_PREPARED',
            correlationId,
            reason: 'PREPARED',
            certainty: 'UNKNOWN',
          }),
        ),
      ).rejects.toThrow();
      expect(await f.db.prisma.notificationEvidence.count({ where: { correlationId } })).toBe(0);
    } finally {
      await c.query(
        'DROP TRIGGER reject_notification_audit_test ON security_audit_logs; DROP FUNCTION reject_notification_audit_test()',
      );
    }
  });
});
