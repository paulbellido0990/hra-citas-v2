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
