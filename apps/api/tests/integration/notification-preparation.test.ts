import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { createNotificationSourceFixture, queryOne, waitForBlock } from './notification-fixture.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';

it('reserves exactly one durable slot across concurrent P and lost-receipt replay; preparation is not start (T022/T023)', async () => {
  const f = await createNotificationSourceFixture();
  try {
    const { NotificationResourceSession } =
      await import('../../src/modules/notifications/notification-resource-session.js');
    const { NotificationAttemptService } =
      await import('../../src/modules/notifications/notification-attempt.service.js');
    const n = await new NotificationIntentService(f.db.prisma).materializeSource(f.source.id);
    const attempts = new NotificationAttemptService(
      f.url,
      new NotificationEvidenceRepository(new AuditRepository(f.db.prisma)),
    );
    const r = await NotificationResourceSession.open(f.url);
    try {
      const [first, second] = await Promise.all([
        attempts.prepare(n!.id, r),
        attempts.prepare(n!.id, r),
      ]);
      expect(first.id).toBe(second.id);
      expect(first.resource_xid).toBe(r.xid);
      expect((await attempts.prepare(n!.id, r)).id).toBe(first.id);
      const client = await f.connect();
      const { count } = await queryOne<{ count: number }>(
        client,
        'SELECT count(*)::int AS count FROM notification_attempts WHERE notification_id=$1',
        [n!.id],
      );
      expect(count).toBe(1);
      expect(first).toMatchObject({
        ordinal: 1,
        start_certainty: 'UNKNOWN',
        acceptance_certainty: 'UNKNOWN',
        resource_started_at: null,
        account_digest_checked: null,
        link_digest_checked: null,
        contact_digest_checked: null,
      });
      expect(
        (await f.db.prisma.administrativeNotification.findUniqueOrThrow({ where: { id: n!.id } }))
          .budgetUsed,
      ).toBe(1);
    } finally {
      await r.close();
    }
  } finally {
    await f.dispose();
  }
}, 30_000);

it('does not reacquire SHARED in P behind a queued exclusive writer; a dead R still spends its prepared slot', async () => {
  const f = await createNotificationSourceFixture();
  try {
    const { NotificationResourceSession } =
      await import('../../src/modules/notifications/notification-resource-session.js');
    const { NotificationAttemptService } =
      await import('../../src/modules/notifications/notification-attempt.service.js');
    const n = await new NotificationIntentService(f.db.prisma).materializeSource(f.source.id);
    const attempts = new NotificationAttemptService(
      f.url,
      new NotificationEvidenceRepository(new AuditRepository(f.db.prisma)),
    );
    const r = await NotificationResourceSession.open(f.url),
      writer = await f.connect(),
      observer = await f.connect();
    await writer.query('BEGIN');
    const { pid } = await queryOne<{ pid: number }>(writer, 'SELECT pg_backend_pid() AS pid');
    const queued = writer.query('SELECT pg_advisory_xact_lock(17007,0)');
    try {
      await waitForBlock(observer, pid, r.pid);
      await attempts.prepare(n!.id, r);
    } finally {
      await r.close();
      await queued;
      await writer.query('ROLLBACK');
    }
    const dead = await NotificationResourceSession.open(f.url);
    await dead.close();
    const another = await new NotificationIntentService(f.db.prisma).materializeSource(f.source.id);
    await expect(attempts.prepare(another!.id, dead)).rejects.toThrow(/unresolved|active/i);
    expect(
      (await f.db.prisma.administrativeNotification.findUniqueOrThrow({ where: { id: n!.id } }))
        .budgetUsed,
    ).toBe(1);
    const c = await f.connect();
    const stored = await queryOne<{ start_certainty: string; resource_started_at: null }>(
      c,
      'SELECT start_certainty,resource_started_at FROM notification_attempts WHERE notification_id=$1',
      [n!.id],
    );
    expect(stored).toEqual({ start_certainty: 'UNKNOWN', resource_started_at: null });
  } finally {
    await f.dispose();
  }
}, 30_000);

it('domain-separates all three canonical HMAC digests without treating them as authority or start evidence', async () => {
  const { checkedRevalidationDigests } =
    await import('../../src/modules/notifications/notification-attempt.service.js');
  const secret = 'synthetic-test-root-secret-with-at-least-32-characters';
  const input = {
    attemptId: '00000000-0000-4000-8000-000000000001',
    accountId: '00000000-0000-4000-8000-000000000002',
    status: 'ACTIVE' as const,
    patientRole: true,
    linkId: '00000000-0000-4000-8000-000000000003',
    hospitalRecordId: '00000000-0000-4000-8000-000000000004',
    email: 'holder@synthetic.hra.local',
    contactVerifiedAt: '2026-12-01T12:00:00.123456Z',
  };
  const actual = checkedRevalidationDigests(secret, input);
  const key = createHmac('sha256', secret).update('spec007/revalidation/key/v1').digest();
  const expected = createHmac('sha256', key)
    .update(
      JSON.stringify([
        'spec007/revalidation/v1',
        'account_digest_checked',
        input.attemptId,
        input.accountId,
        input.status,
        input.patientRole,
      ]),
    )
    .digest('hex');
  expect(actual.account_digest_checked).toBe(expected);
  expect(
    new Set([
      actual.account_digest_checked,
      actual.link_digest_checked,
      actual.contact_digest_checked,
    ]).size,
  ).toBe(3);
  expect(
    checkedRevalidationDigests(secret, { ...input, attemptId: input.linkId })
      .account_digest_checked,
  ).not.toBe(expected);
  expect(() => checkedRevalidationDigests('short', input)).toThrow();
  expect(JSON.stringify(actual)).not.toContain(input.email);
  expect(actual).not.toHaveProperty('start_certainty');
});

it('recovers a preparation whose COMMIT completed but connection died before response delivery', async () => {
  const f = await createNotificationSourceFixture();
  try {
    const { NotificationResourceSession } =
      await import('../../src/modules/notifications/notification-resource-session.js');
    const { NotificationAttemptService } =
      await import('../../src/modules/notifications/notification-attempt.service.js');
    const n = await new NotificationIntentService(f.db.prisma).materializeSource(f.source.id);
    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const r = await NotificationResourceSession.open(f.url),
      observer = await f.connect();
    try {
      await observer.query('BEGIN; SELECT pg_advisory_xact_lock(17009,0)');
      const observerId = await queryOne<{ pid: number }>(
        observer,
        'SELECT pg_backend_pid() AS pid',
      );
      const lossy = new NotificationAttemptService(f.url, evidence, {
        commit: async (p) => {
          const { pid } = await queryOne<{ pid: number }>(p, 'SELECT pg_backend_pid() AS pid');
          const committed = p.query('COMMIT; SELECT pg_advisory_xact_lock_shared(17009,0)');
          const outcome = committed.then(
            () => null,
            (error) => error as Error,
          );
          await waitForBlock(observer, pid, observerId.pid);
          const receipt = await queryOne<{ count: number }>(
            observer,
            'SELECT count(*)::int AS count FROM notification_attempts WHERE notification_id=$1',
            [n!.id],
          );
          expect(receipt.count).toBe(1);
          await observer.query(
            'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$1 AND datname=current_database()',
            [pid],
          );
          const error = await outcome;
          if (error) throw error;
        },
      });
      await expect(lossy.prepare(n!.id, r)).rejects.toThrow();
      await observer.query('ROLLBACK');
      const recovered = await new NotificationAttemptService(f.url, evidence).prepare(n!.id, r);
      expect(recovered.id).toBe(r.id);
      expect(recovered.ordinal).toBe(1);
      expect(
        (await f.db.prisma.administrativeNotification.findUniqueOrThrow({ where: { id: n!.id } }))
          .budgetUsed,
      ).toBe(1);
    } finally {
      await observer.query('ROLLBACK');
      await r.close();
    }
  } finally {
    await f.dispose();
  }
}, 30_000);

it('persists a spent null-evidence slot even when R terminated before P committed', async () => {
  const f = await createNotificationSourceFixture();
  try {
    const { NotificationResourceSession } =
      await import('../../src/modules/notifications/notification-resource-session.js');
    const { NotificationAttemptService } =
      await import('../../src/modules/notifications/notification-attempt.service.js');
    const n = await new NotificationIntentService(f.db.prisma).materializeSource(f.source.id);
    const r = await NotificationResourceSession.open(f.url);
    await r.close();
    const p = await new NotificationAttemptService(
      f.url,
      new NotificationEvidenceRepository(new AuditRepository(f.db.prisma)),
    ).prepare(n!.id, r);
    expect(p.resource_xid).toBe(r.xid);
    expect(p.ordinal).toBe(1);
    expect(p.start_certainty).toBe('UNKNOWN');
    expect(p.resource_started_at).toBeNull();
    expect(p.account_digest_checked).toBeNull();
    expect(p.link_digest_checked).toBeNull();
    expect(p.contact_digest_checked).toBeNull();
    expect(
      (await f.db.prisma.administrativeNotification.findUniqueOrThrow({ where: { id: n!.id } }))
        .budgetUsed,
    ).toBe(1);
  } finally {
    await f.dispose();
  }
}, 30_000);
