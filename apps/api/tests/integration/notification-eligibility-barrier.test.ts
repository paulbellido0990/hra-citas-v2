import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { runIdempotentTransaction } from '../../src/shared/http/idempotency.middleware.js';
import { createAppointmentsTestDatabase, queryOne, waitForBlock } from './appointments-fixture.js';

describe('SPEC-007 outer eligibility gate (T010/T011)', () => {
  let f: Awaited<ReturnType<typeof createAppointmentsTestDatabase>>;
  beforeAll(async () => {
    f = await createAppointmentsTestDatabase();
    f.deploy();
    await seedSyntheticData(f.db.prisma);
  }, 60_000);
  afterAll(async () => {
    await f?.dispose();
  });

  it('bounds participating source/writer transactions on the server without changing pool defaults', async () => {
    const { acquireEligibilityBarrier } =
      await import('../../src/shared/notifications/eligibility-barrier.js');
    const { NotificationResourceSession } =
      await import('../../src/modules/notifications/notification-resource-session.js');
    await f.db.prisma.$transaction(async (tx) => {
      await acquireEligibilityBarrier(tx, 'SHARED');
      const [row] = await tx.$queryRaw<
        { lock: string; statement: string; idle: string }[]
      >`SELECT current_setting('lock_timeout') AS lock,current_setting('statement_timeout') AS statement,current_setting('idle_in_transaction_session_timeout') AS idle`;
      expect(row).toEqual({ lock: '20s', statement: '20s', idle: '20s' });
    });
    const r = await NotificationResourceSession.open(f.url);
    try {
      const limits = await queryOne<{ lock: string; statement: string; idle: string }>(
        r.client,
        "SELECT current_setting('lock_timeout') AS lock,current_setting('statement_timeout') AS statement,current_setting('idle_in_transaction_session_timeout') AS idle",
      );
      expect(limits).toEqual({ lock: '1s', statement: '2s', idle: '2s' });
    } finally {
      await r.close();
    }
    const c = await f.connect();
    expect(
      (await queryOne<{ value: string }>(c, "SELECT current_setting('statement_timeout') AS value"))
        .value,
    ).toBe('0');
  });

  it('releases the eligibility barrier on the server when a holding client stays idle in transaction', async () => {
    const { acquirePgEligibilityBarrier } =
      await import('../../src/shared/notifications/eligibility-barrier.js');
    const abandoned = await f.connect(),
      writer = await f.connect(),
      observer = await f.connect();
    abandoned.on('error', () => {});
    await abandoned.query("BEGIN; SET LOCAL idle_in_transaction_session_timeout='200ms'");
    await writer.query('BEGIN');
    const apid = await queryOne<{ pid: number }>(abandoned, 'SELECT pg_backend_pid() AS pid');
    const wpid = await queryOne<{ pid: number }>(writer, 'SELECT pg_backend_pid() AS pid');
    try {
      await acquirePgEligibilityBarrier(abandoned, 'SHARED');
      const blocked = acquirePgEligibilityBarrier(writer, 'EXCLUSIVE');
      await waitForBlock(observer, wpid.pid, apid.pid);
      await blocked;
      const { locks } = await queryOne<{ locks: number }>(
        writer,
        "SELECT count(*)::int AS locks FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND granted",
      );
      expect(locks).toBe(1);
    } finally {
      await writer.query('ROLLBACK').catch(() => {});
      await abandoned.end().catch(() => {});
    }
  });

  it('runs beforeTransactionLocks before operation advisory and authorization, including replay', async () => {
    const account = await f.db.prisma.digitalAccount.create({
      data: { email: 'gate-order@synthetic.hra.local', passwordHash: 'synthetic-fixture' },
    });
    const calls: string[] = [];
    const options = {
      prisma: f.db.prisma,
      actorAccountId: account.id,
      operation: 'spec007-order',
      idempotencyKey: randomUUID(),
      requestHash: 'a'.repeat(64),
      beforeTransactionLocks: async (
        tx: Parameters<Parameters<typeof runIdempotentTransaction>[0]['handler']>[0],
      ) => {
        const [row] = await tx.$queryRaw<
          { count: number }[]
        >`SELECT count(*)::int AS count FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory'`;
        expect(row?.count).toBe(0);
        calls.push('before');
      },
      authorize: async () => {
        calls.push('authorize');
      },
      handler: async () => {
        calls.push('handler');
        return { status: 200, body: { ok: true } };
      },
    };
    const first = await runIdempotentTransaction(options);
    expect(first.replayed).toBe(false);
    expect(calls).toEqual(['before', 'authorize', 'handler']);
    calls.length = 0;
    expect((await runIdempotentTransaction(options)).replayed).toBe(true);
    expect(calls).toEqual(['before', 'authorize']);
  });

  it('allows shared sources, fences exclusive writers, and never reacquires or upgrades a held gate', async () => {
    const { acquirePgEligibilityBarrier } =
      await import('../../src/shared/notifications/eligibility-barrier.js');
    const a = await f.connect(),
      b = await f.connect(),
      writer = await f.connect(),
      observer = await f.connect();
    await a.query("BEGIN; SET LOCAL statement_timeout='1s'");
    await b.query('BEGIN');
    await writer.query('BEGIN');
    const apid = await queryOne<{ pid: number }>(a, 'SELECT pg_backend_pid() AS pid');
    const wpid = await queryOne<{ pid: number }>(writer, 'SELECT pg_backend_pid() AS pid');
    let blocked: Promise<unknown> | undefined;
    try {
      const held = await acquirePgEligibilityBarrier(a, 'SHARED');
      await acquirePgEligibilityBarrier(b, 'SHARED');
      blocked = acquirePgEligibilityBarrier(writer, 'EXCLUSIVE');
      await waitForBlock(observer, wpid.pid, apid.pid);
      expect(await acquirePgEligibilityBarrier(a, 'SHARED')).toBe(held);
      await expect(acquirePgEligibilityBarrier(a, 'EXCLUSIVE')).rejects.toThrow(/upgrade|mode/i);
      await a.query('COMMIT');
      await b.query('COMMIT');
      await blocked;
      const { locks } = await queryOne<{ locks: number }>(
        writer,
        "SELECT count(*)::int AS locks FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND granted",
      );
      expect(locks).toBe(1);
    } finally {
      await a.query('ROLLBACK');
      await b.query('ROLLBACK');
      await blocked?.catch(() => {});
      await writer.query('ROLLBACK');
    }
  });
});
