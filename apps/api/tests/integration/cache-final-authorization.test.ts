import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  spec009Exchange,
  waitSpec009Envelope,
} from '../support/spec009-two-api-fixture.js';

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
          const gate = apis.arm('get', 1);
          const pending = spec009Exchange(
            apis.instances[1]!,
            actor.cookie,
            '/catalogs/specialties',
          );
          try {
            await gate.wait();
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
