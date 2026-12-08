import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  spec009Exchange,
  prepareSpec009Write,
  publishSpec009Offer,
} from '../support/spec009-two-api-fixture.js';

it('T056 real login cookie and CSRF cross replicas, replay once, rotate and revoke without affinity', async () => {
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
        const [a, b] = apis.instances;
        const login = await spec009Exchange(a!, '', '/auth/login', 'POST', {
          email: actors.patient.email,
          password: actors.patient.password,
        });
        expect(login.status).toBe(200);
        const cookie = login.headers
          .getSetCookie()
          .find((s) => s.startsWith('hra_sid='))!
          .split(';')[0]!;
        expect(cookie).toMatch(/^hra_sid=.+/);
        for (const api of apis.instances)
          expect((await spec009Exchange(api, cookie, '/auth/me')).status).toBe(200);
        const offer = await publishSpec009Offer(f, apis, actors);
        const prepared = await prepareSpec009Write(a!, cookie);
        const key = randomUUID(),
          body = { targetSlotId: offer.slots[0]!.id, modality: 'SIS', confirmed: true };
        const first = await spec009Exchange(b!, cookie, '/appointments', 'POST', body, {
          prepared,
          key,
        });
        expect(first.status).toBe(201);
        const replay = await spec009Exchange(a!, cookie, '/appointments', 'POST', body, {
          prepared,
          key,
        });
        expect(replay.status).toBe(201);
        expect(replay.body).toEqual(first.body);
        expect(
          (
            await spec009Exchange(
              b!,
              cookie,
              '/appointments',
              'POST',
              { ...body, targetSlotId: offer.slots[1]!.id },
              { prepared, key },
            )
          ).status,
        ).toBe(409);
        await f.client.query('DELETE FROM account_hospital_links WHERE account_id=$1', [
          actors.patient.accountId,
        ]);
        const deniedReplay = await spec009Exchange(b!, cookie, '/appointments', 'POST', body, {
          prepared,
          key,
        });
        expect(deniedReplay.status).toBe(403);
        expect(deniedReplay.body.code).toBe('PATIENT_LINK_REQUIRED');
        const rotated = await spec009Exchange(
          b!,
          cookie,
          '/auth/login',
          'POST',
          { email: actors.patient.email, password: actors.patient.password },
          { prepared },
        );
        expect(rotated.status).toBe(200);
        const next = rotated.headers
          .getSetCookie()
          .find((s) => s.startsWith('hra_sid='))!
          .split(';')[0]!;
        expect(next).not.toBe(cookie);
        for (const api of apis.instances)
          expect((await spec009Exchange(api, cookie, '/auth/me')).status).toBe(401);
        const logoutHeaders = await prepareSpec009Write(b!, next);
        expect(
          (
            await spec009Exchange(a!, next, '/auth/logout', 'POST', undefined, {
              prepared: logoutHeaders,
            })
          ).status,
        ).toBe(204);
        for (const api of apis.instances)
          expect((await spec009Exchange(api, next, '/auth/me')).status).toBe(401);
        expect(
          (await f.client.query('SELECT count(*)::int AS n FROM appointment_occupancies')).rows[0]
            .n,
        ).toBe(1);
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T049 joined session and patient reads preserve monotonic activity, expiry, suspension and missing-link denials', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        prepare: async () => {
          actors = await seedSpec009Actors(f, 3);
        },
      });
      try {
        const offer = await publishSpec009Offer(f, apis, actors);
        await f.client.query(
          "UPDATE sessions SET last_activity_at=clock_timestamp()-interval '5 minutes',idle_expires_at=clock_timestamp()+interval '1 minute' WHERE id=$1",
          [actors.patient.sessionId],
        );
        const before = (
          await f.client.query(
            'SELECT last_activity_at,idle_expires_at FROM sessions WHERE id=$1',
            [actors.patient.sessionId],
          )
        ).rows[0];
        expect(
          (await spec009Exchange(apis.instances[1]!, actors.patient.cookie, '/auth/me')).status,
        ).toBe(200);
        const after = (
          await f.client.query(
            'SELECT last_activity_at,idle_expires_at,absolute_expires_at FROM sessions WHERE id=$1',
            [actors.patient.sessionId],
          )
        ).rows[0];
        expect(after.last_activity_at.getTime()).toBeGreaterThan(before.last_activity_at.getTime());
        expect(after.idle_expires_at.getTime()).toBeGreaterThan(before.idle_expires_at.getTime());
        expect(after.idle_expires_at.getTime()).toBeLessThanOrEqual(
          after.absolute_expires_at.getTime(),
        );
        await f.client.query(
          "UPDATE sessions SET idle_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
          [actors.patient.sessionId],
        );
        for (const api of apis.instances)
          expect((await spec009Exchange(api, actors.patient.cookie, '/auth/me')).status).toBe(401);
        await f.client.query(
          "UPDATE sessions SET idle_expires_at=clock_timestamp()-interval '2 seconds',absolute_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
          [actors.patient2.sessionId],
        );
        for (const api of apis.instances)
          expect((await spec009Exchange(api, actors.patient2.cookie, '/auth/me')).status).toBe(401);
        await f.client.query("UPDATE digital_accounts SET status='SUSPENDED' WHERE id=$1", [
          actors.admin.accountId,
        ]);
        for (const api of apis.instances)
          expect((await spec009Exchange(api, actors.admin.cookie, '/auth/me')).status).toBe(401);
        const states = (
          await f.client.query(
            'SELECT id,status,revoked_reason FROM sessions WHERE id=ANY($1::uuid[])',
            [[actors.patient.sessionId, actors.patient2.sessionId, actors.admin.sessionId]],
          )
        ).rows;
        for (const actor of [actors.patient, actors.patient2])
          expect(states.find((r) => r.id === actor.sessionId).status).toBe('EXPIRED');
        expect(states.find((r) => r.id === actors.admin.sessionId)).toMatchObject({
          status: 'REVOKED',
          revoked_reason: 'ACCOUNT_SUSPENDED',
        });
        for (const reason of ['SESSION_IDLE_EXPIRED', 'SESSION_ABSOLUTE_EXPIRED'])
          expect(
            (
              await f.client.query(
                'SELECT count(*)::int AS n FROM security_audit_logs WHERE reason_code=$1',
                [reason],
              )
            ).rows[0].n,
          ).toBe(1);

        const unlinked = actors.patients[2]!;
        await f.client.query('DELETE FROM account_hospital_links WHERE account_id=$1', [
          unlinked.accountId,
        ]);
        for (const api of apis.instances) {
          const denied = await spec009Exchange(api, unlinked.cookie, '/appointments', 'POST', {
            targetSlotId: offer.slots[0]!.id,
            modality: 'SIS',
            confirmed: true,
          });
          expect(denied.status).toBe(403);
          expect(denied.body.code).toBe('PATIENT_LINK_REQUIRED');
        }
        expect(
          (await f.client.query('SELECT count(*)::int AS n FROM appointment_receipts')).rows[0].n,
        ).toBe(0);
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T056 both replicas enforce shared role, MFA and grant revocation and RF065 PostgreSQL counters', async () => {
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
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.admin.cookie, '/catalogs/specialties')).status,
          ).toBe(200);
        await f.client.query(
          "UPDATE digital_accounts SET mfa_status='REQUIRED_UNCONFIGURED' WHERE id=$1",
          [actors.admin.accountId],
        );
        for (const api of apis.instances)
          expect([401, 403]).toContain(
            (await spec009Exchange(api, actors.admin.cookie, '/catalogs/specialties')).status,
          );
        await f.client.query('DELETE FROM account_roles WHERE account_id=$1', [
          actors.patient2.accountId,
        ]);
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.patient2.cookie, '/catalogs/specialties')).status,
          ).toBe(403);
        await f.client.query(
          "DELETE FROM role_permissions WHERE permission_id IN(SELECT id FROM permissions WHERE resource='hra_catalog' AND action='read_active')",
        );
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties')).status,
          ).toBe(403);
        for (let i = 0; i < 6; i++) {
          const reply = await spec009Exchange(apis.instances[i % 2]!, '', '/auth/login', 'POST', {
            email: 'absent-synthetic@hra.local',
            password: 'Invalid synthetic password!',
          });
          expect(reply.status).toBe(i < 4 ? 401 : 429);
          if (i >= 4) expect(reply.body.code).toBe('ABUSE_LIMIT_TRIGGERED');
        }
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
