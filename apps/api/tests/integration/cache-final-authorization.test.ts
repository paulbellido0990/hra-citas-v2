import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Prisma } from '../../src/generated/prisma/client.js';
import {
  authorizeAndLockInTransaction,
  type AccessActor,
} from '../../src/modules/access-control/transactional-authz.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  spec009Exchange,
  waitSpec009Envelope,
  withSpec009Oracle,
} from '../support/spec009-two-api-fixture.js';

it('T049 lock evidence is transaction-bound and never replaces final session revalidation', async () => {
  const actor = { session: { accountId: randomUUID(), sessionId: randomUUID() } } as AccessActor;
  let status = 'ACTIVE';
  const now = new Date();
  const read = vi.fn(async (query: Prisma.Sql | TemplateStringsArray) => {
    const text = Array.isArray(query) ? query.join('?') : (query as Prisma.Sql).sql;
    if (text.includes('AS "accountId"'))
      return [
        {
          accountId: actor.session.accountId,
          status,
          authLevel: 'STANDARD',
          idleExpiresAt: new Date(now.getTime() + 10000),
          absoluteExpiresAt: new Date(now.getTime() + 20000),
          accountStatus: 'ACTIVE',
          mfaStatus: 'NOT_REQUIRED',
          contactVerifiedAt: now,
        },
      ];
    if (text.includes('SELECT r.is_privileged'))
      return [{ is_privileged: false, code: 'PACIENTE' }];
    if (text.includes('SELECT p.resource'))
      return [{ resource: 'hra_catalog', action: 'read_active' }];
    return [{ id: actor.session.accountId }];
  });
  const tx = { $queryRaw: read } as unknown as Prisma.TransactionClient;
  const permission = { resource: 'hra_catalog', action: 'read_active' };
  const locks = await authorizeAndLockInTransaction(tx, actor, permission, () => now);
  expect(
    locks,
    'a successful first authorization issues opaque transaction evidence',
  ).toBeDefined();
  expect(read).toHaveBeenCalledTimes(5);
  await authorizeAndLockInTransaction(tx, actor, permission, () => now, { locks });
  expect(read).toHaveBeenCalledTimes(6);
  const other = { $queryRaw: vi.fn() } as unknown as Prisma.TransactionClient;
  await expect(
    authorizeAndLockInTransaction(other, actor, permission, () => now, { locks }),
  ).rejects.toThrow('AUTHORIZATION_LOCK_EVIDENCE_MISMATCH');
  await expect(
    authorizeAndLockInTransaction(tx, actor, { ...permission, action: 'changed' }, () => now, {
      locks,
    }),
  ).rejects.toThrow('AUTHORIZATION_LOCK_EVIDENCE_MISMATCH');
  status = 'REVOKED';
  await expect(
    authorizeAndLockInTransaction(tx, actor, permission, () => now, { locks }),
  ).rejects.toMatchObject({ statusCode: 401 });
});

it('T049 reused authorization keeps the original PostgreSQL session lock until transaction completion', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      const writer = await f.connect();
      let unlock!: () => void, entered!: () => void;
      const ready = new Promise<void>((r) => {
          entered = r;
        }),
        release = new Promise<void>((r) => {
          unlock = r;
        });
      let work: Promise<unknown> | undefined, update: Promise<unknown> | undefined;
      try {
        const actor = {
          session: { accountId: actors.patient.accountId, sessionId: actors.patient.sessionId },
        } as AccessActor;
        const permission = { resource: 'hra_catalog', action: 'read_active' };
        work = withSpec009Oracle(f, (prisma) =>
          prisma.$transaction(async (tx) => {
            const locks = await authorizeAndLockInTransaction(
              tx,
              actor,
              permission,
              () => new Date(),
            );
            entered();
            await release;
            await authorizeAndLockInTransaction(tx, actor, permission, () => new Date(), { locks });
          }),
        );
        void work.catch(() => {});
        await ready;
        await writer.query('BEGIN');
        const pid = (await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        update = writer.query(
          "UPDATE sessions SET status='REVOKED',revoked_at=clock_timestamp(),revoked_reason='ROLE_CHANGED' WHERE id=$1",
          [actors.patient.sessionId],
        );
        const end = performance.now() + 1000;
        let blocked = false;
        do {
          blocked = (
            await f.client.query('SELECT cardinality(pg_blocking_pids($1))>0 AS held', [pid])
          ).rows[0].held;
          if (blocked) break;
          await delay(2);
        } while (performance.now() < end);
        expect(blocked, 'original SQL lock must still block actual revocation').toBe(true);
        unlock();
        await work;
        await update;
        await writer.query('ROLLBACK');
      } finally {
        unlock();
        await work?.catch(() => {});
        await update?.catch(() => {});
        await writer.query('ROLLBACK').catch(() => {});
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

for (const kind of ['session', 'role', 'mfa', 'grant'] as const) {
  it(`T038 denies a ${kind} revoked after the real GET before final authorization`, async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          prepare: async () => {
            actors = await seedSpec009Actors(f);
          },
        });
        try {
          const actor = kind === 'mfa' ? actors.admin : actors.patient;
          expect(
            (await spec009Exchange(apis.instances[0]!, actor.cookie, '/catalogs/specialties'))
              .status,
          ).toBe(200);
          await waitSpec009Envelope(f, 'specialties');
          for (const index of [0, 1]) {
            for (const suffix of ['', '?limit=98']) {
              const denied = await spec009Exchange(
                apis.instances[index]!,
                'hra_sid=synthetic-invalid-session',
                '/catalogs/specialties' + suffix,
              );
              expect(denied.status).toBe(401);
              expect(denied.body).not.toHaveProperty('items');
            }
          }
          // Warm API-1's authenticated pool and real Redis GET path before arming the barrier
          // so cold pool checkout cannot starve the foreground Redis budget on loaded CI runners.
          expect(
            (await spec009Exchange(apis.instances[1]!, actor.cookie, '/catalogs/specialties'))
              .status,
          ).toBe(200);
          const gate = apis.arm('get', 1);
          const pending = spec009Exchange(
            apis.instances[1]!,
            actor.cookie,
            '/catalogs/specialties',
          );
          try {
            const arrived = await gate.wait(pending);
            expect(arrived.phase).toBe('get');
            expect(arrived.hit).toBe(true);
            if (kind === 'session')
              await f.client.query(
                "UPDATE sessions SET status='REVOKED',revoked_at=clock_timestamp(),revoked_reason='ROLE_CHANGED' WHERE id=$1",
                [actor.sessionId],
              );
            if (kind === 'role')
              await f.client.query('DELETE FROM account_roles WHERE account_id=$1', [
                actor.accountId,
              ]);
            if (kind === 'mfa')
              await f.client.query(
                "UPDATE digital_accounts SET mfa_status='REQUIRED_UNCONFIGURED' WHERE id=$1",
                [actor.accountId],
              );
            if (kind === 'grant')
              await f.client.query(
                "DELETE FROM role_permissions WHERE permission_id IN(SELECT id FROM permissions WHERE resource='hra_catalog' AND action='read_active')",
              );
            gate.release();
            const denied = await pending;
            expect([401, 403]).toContain(denied.status);
            expect(denied.body).not.toHaveProperty('items');
            expect(denied.headers.get('cache-control')).toBe('no-store');
            const audit = await f.client.query(
              "SELECT count(*)::int AS n FROM security_audit_logs WHERE actor_account_id=$1 AND action='AUTHORIZATION_DENIED'",
              [actor.accountId],
            );
            expect(audit.rows[0].n).toBeGreaterThan(0);
          } finally {
            gate.release();
            await pending.catch(() => {});
          }
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120000);
}

it('T038 a revoked origin leader cannot deny a different authorized coalesced reader', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      try {
        const barrier = apis.arm('origin', 0);
        const leader = spec009Exchange(
          apis.instances[0]!,
          actors.patient.cookie,
          '/catalogs/specialties?limit=99',
        );
        let follower: ReturnType<typeof spec009Exchange> | undefined;
        try {
          await barrier.wait();
          follower = spec009Exchange(
            apis.instances[0]!,
            actors.patient2.cookie,
            '/catalogs/specialties?limit=99',
          );
          await barrier.follower();
          await f.client.query(
            "UPDATE sessions SET status='REVOKED',revoked_at=clock_timestamp(),revoked_reason='ROLE_CHANGED' WHERE id=$1",
            [actors.patient.sessionId],
          );
          barrier.release();
          expect((await leader).status).toBe(401);
          expect((await follower).status, 'each follower owns its access decision').toBe(200);
        } finally {
          barrier.release();
          await leader.catch(() => {});
          await follower?.catch(() => {});
        }
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
