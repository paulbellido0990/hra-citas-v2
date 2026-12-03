import { randomUUID } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import { ResourceAdmission } from '../../src/shared/db/resource-admission.js';
import { NotificationResourceSession } from '../../src/modules/notifications/notification-resource-session.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationRecoveryService } from '../../src/modules/notifications/notification-recovery.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';

it('reserves R+P atomically before opening and retains both through actual end rather than a resolved end call', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    const resources = new ResourceAdmission({ runId: f.runId, instanceId: randomUUID() });
    const http = await resources.acquireHttp();
    const r = await resources.withHttp(http, () =>
      NotificationResourceSession.open(f.connection, resources),
    );
    let extra: NotificationResourceSession | undefined;
    try {
      // Existing unbounded behavior opens a second real R: this is the causal RED.
      await expect(
        NotificationResourceSession.open(f.connection, resources).then((value) => {
          extra = value;
        }),
      ).rejects.toMatchObject({ code: 'RESOURCE_CAPACITY' });
      expect(resources.snapshot().notifications).toEqual({ pair: 2, recovery: 0 });
      const p = r.openPrepareClient();
      try {
        await p.connect();
        expect((await p.query('SELECT 1 AS value')).rows[0].value).toBe(1);
        expect(r.xid).toMatch(/^\d+$/);
        const fence = await f.client.query(
          'SELECT pg_try_advisory_xact_lock(17008,$1::int) AS acquired',
          [r.resourceLockKey],
        );
        expect(fence.rows[0].acquired).toBe(false);
        expect(() => r.openPrepareClient()).toThrow();
        const fakeEndAck = vi.spyOn(p, 'end').mockResolvedValueOnce(undefined);
        try {
          await p.end();
        } finally {
          fakeEndAck.mockRestore();
        }
        await r.close();
        http.finish();
        expect(resources.snapshot().http.active).toBe(1);
        expect(resources.snapshot().notifications.pair).toBe(2);
        await expect(
          NotificationResourceSession.open(f.connection, resources),
        ).rejects.toMatchObject({ code: 'RESOURCE_CAPACITY' });
      } finally {
        await p.end();
      }
      expect(resources.snapshot().notifications).toEqual({ pair: 0, recovery: 0 });
      expect(resources.snapshot().http.active).toBe(0);
      const postmortem = r.openPrepareClient();
      try {
        await postmortem.connect();
        expect(resources.snapshot().notifications.pair).toBe(2);
        expect(
          (await postmortem.query('SELECT pg_xact_status($1::xid8) AS status', [r.xid])).rows[0]
            .status,
        ).toBe('aborted');
      } finally {
        await postmortem.end();
      }
      expect(resources.snapshot().notifications.pair).toBe(0);

      const next = await NotificationResourceSession.open(f.connection, resources);
      await next.close();
      expect(resources.snapshot().notifications.pair).toBe(0);
    } finally {
      await extra?.close();
      await r.close();
      http.finish();
      resources.close();
    }
  });
}, 120000);

it('bounds the recovery service shared by worker and route-requested recovery to one real dedicated connection in addition to the pair', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    await f.migrate(false);
    const db = createDatabaseContext(f.connection, {
      resources: { runId: f.runId, instanceId: randomUUID() },
    });
    const evidence = new NotificationEvidenceRepository(new AuditRepository(db.prisma));
    const recovery = new NotificationRecoveryService(
      f.connection,
      evidence,
      undefined,
      db.resources,
    );
    const attempts = new NotificationAttemptService(
      f.connection,
      evidence,
      undefined,
      db.resources,
    );
    const r = await NotificationResourceSession.open(f.connection, db.resources);
    let pending: Promise<unknown> | undefined;
    let preparation: Promise<unknown> | undefined;
    try {
      await f.client.query(
        'BEGIN; LOCK TABLE administrative_notifications IN ACCESS EXCLUSIVE MODE',
      );
      preparation = attempts.prepare(randomUUID(), r).catch((error) => error);
      pending = recovery.recover(randomUUID());
      const terminal = pending.catch((error) => error);
      const deadline = performance.now() + 1000;
      while (true) {
        await f.client.query('SELECT pg_stat_clear_snapshot()');
        const observed = await f.client.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name=$1 AND cardinality(pg_blocking_pids(pid))>0`,
          [`spec009-notify:${db.resources!.options.instanceId}`],
        );
        if (observed.rows[0].n === 2) break;
        if (performance.now() > deadline)
          throw new Error('Recovery SQL did not reach real lock barrier');
        await yieldTurn();
      }
      expect(db.resources!.snapshot().notifications).toEqual({ pair: 2, recovery: 1 });
      const observed = await f.client.query(
        'SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name=$1',
        [`spec009-notify:${db.resources!.options.instanceId}`],
      );
      expect(observed.rows[0].n).toBe(3);
      await expect(recovery.recover(randomUUID())).rejects.toMatchObject({
        code: 'RESOURCE_CAPACITY',
      });
      await f.client.query('ROLLBACK');
      expect(await terminal).toBeInstanceOf(Error);
      expect(await preparation).toBeInstanceOf(Error);
      expect(db.resources!.snapshot().notifications.recovery).toBe(0);
    } finally {
      await f.client.query('ROLLBACK').catch(() => {});
      await pending?.catch(() => {});
      await preparation;
      await r.close();
      await db.disconnect();
    }
  });
}, 120000);
