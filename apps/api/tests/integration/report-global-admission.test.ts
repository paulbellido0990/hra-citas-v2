import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { generateOpaqueToken } from '../../src/shared/security/tokens.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  spec009Exchange,
} from '../support/spec009-two-api-fixture.js';

it('T057/T059 four global report guards survive API death until automatic exact-owner reconciliation', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const cookies: string[] = [];
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        observeCache: true,
        prepare: async () => {
          actors = await seedSpec009Actors(f);
          for (let i = 0; i < 5; i++) {
            const account = randomUUID(),
              session = randomUUID(),
              token = generateOpaqueToken();
            await f.client.query(
              `INSERT INTO digital_accounts(id,email,password_hash,status,contact_verified_at,mfa_status,created_at,updated_at) SELECT $1,$2,password_hash,'ACTIVE',clock_timestamp(),'ENABLED',clock_timestamp(),clock_timestamp() FROM digital_accounts WHERE id=$3`,
              [account, `report-${i}@synthetic.hra.local`, actors.admission.accountId],
            );
            await f.client.query(
              'INSERT INTO account_roles(account_id,role_id) SELECT $1,role_id FROM account_roles WHERE account_id=$2',
              [account, actors.admission.accountId],
            );
            await f.client.query(
              `INSERT INTO sessions(id,account_id,token_hash,auth_level,status,idle_expires_at,absolute_expires_at,created_at,last_activity_at) VALUES($1,$2,$3,'MFA_VERIFIED','ACTIVE',clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '4 hours',clock_timestamp(),clock_timestamp())`,
              [session, account, token.tokenHash],
            );
            await f.client.query(
              `INSERT INTO report_scopes(account_id,establishment_id,action,generation,updated_at) SELECT $1,establishment_id,action,gen_random_uuid(),clock_timestamp() FROM report_scopes WHERE account_id=$2`,
              [account, actors.admission.accountId],
            );
            cookies.push('hra_sid=' + token.rawToken);
          }
        },
      });
      const release = apis.instances.map((_, i) => apis.holdCachePhase('report', i));
      let reports:
        Promise<PromiseSettledResult<Awaited<ReturnType<typeof spec009Exchange>>>[]> | undefined;
      let peak = 0;
      const sample = async () => {
        const result = await f.client.query(
          `SELECT (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database()) AS physical,(SELECT count(*)::int FROM report_admission_guard WHERE token IS NOT NULL) AS held`,
        );
        peak = Math.max(peak, result.rows[0].physical);
        return result.rows[0].held as number;
      };
      try {
        const day = (
          await f.client.query(
            "SELECT (clock_timestamp() AT TIME ZONE 'America/Lima')::date::text AS day",
          )
        ).rows[0].day;
        const route = `/admin/reports/appointments?from=${day}&to=${day}`;
        reports = Promise.allSettled(
          cookies
            .slice(0, 4)
            .map((cookie, i) => spec009Exchange(apis.instances[i % 2]!, cookie, route)),
        );
        const deadline = performance.now() + 650;
        while ((await sample()) !== 4 && performance.now() < deadline) await delay(2);
        expect(await sample()).toBe(4);
        const busy = await spec009Exchange(apis.instances[1]!, cookies[4]!, route);
        expect(busy.status).toBe(429);
        expect(busy.body.code).toBe('REPORT_BUSY');
        expect(busy.headers.get('retry-after')).toBe('1');
        await apis.kill(0);
        release[1]!();
        const outcomes = await reports;
        const end = performance.now() + 5000;
        let remaining = await sample();
        while (remaining !== 0 && performance.now() < end) {
          await delay(25);
          remaining = await sample();
        }
        if (remaining)
          console.info(
            'SPEC009_GUARD_DIAGNOSTIC',
            JSON.stringify({
              owners: (
                await f.client.query(
                  'SELECT owner_instance_id FROM report_admission_guard WHERE token IS NOT NULL',
                )
              ).rows,
              outcomes: outcomes.map((r) =>
                r.status === 'fulfilled'
                  ? { status: r.value.status, code: r.value.body.code }
                  : { status: 'connection_closed' },
              ),
              live: await apis.inspectCache(1),
              physical: apis.physicalSnapshot(),
            }),
          );
        expect(
          remaining,
          'automatic supervisor must reclaim dead API only after remote closure',
        ).toBe(0);
        expect((await spec009Exchange(apis.instances[1]!, cookies[4]!, route)).status).toBe(200);
        await sample();
        expect(peak).toBeGreaterThan(1);
        expect(peak).toBeLessThanOrEqual(80);
        console.info(
          'SPEC009_GLOBAL_REPORTS',
          JSON.stringify({
            peakPhysical: peak,
            remaining,
            deadInstance: apis.instances[0]!.instanceId,
          }),
        );
      } finally {
        for (const done of release) done();
        await reports;
        await apis.close();
        expect(await apis.observeClosed()).toEqual({ processes: 0, listeners: 0, backends: 0 });
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T057/T059 samples physical primary connections during simultaneous SQL admission in both APIs', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        observeCache: true,
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      const blocker = await f.connect();
      let locked = false;
      let work: Promise<Awaited<ReturnType<typeof spec009Exchange>>[]> | undefined;
      try {
        await blocker.query('BEGIN;LOCK TABLE cache_generations IN ACCESS EXCLUSIVE MODE');
        locked = true;
        work = Promise.all(
          Array.from({ length: 40 }, (_, i) =>
            spec009Exchange(
              apis.instances[i % 2]!,
              actors.patients[i % 2]!.cookie,
              '/catalogs/specialties',
            ),
          ),
        );
        let peak = 0;
        let waitingOnLockPeak = 0;
        let simultaneous: [number, number] = [0, 0];
        let simultaneousObserved = false;
        const end = performance.now() + 2500;
        do {
          const [pgSample, inspect0, inspect1] = await Promise.all([
            f.client.query(
              `SELECT
                 count(*)::int AS physical,
                 count(*) FILTER (WHERE state = 'active' AND wait_event_type = 'Lock')::int AS waiting_on_lock
               FROM pg_stat_activity
               WHERE datname = current_database()`,
            ),
            apis.inspectCache(0),
            apis.inspectCache(1),
          ]);
          const physical = pgSample.rows[0].physical as number;
          const waitingOnLock = pgSample.rows[0].waiting_on_lock as number;
          const fg0 = inspect0.admission.sql.foreground ?? 0;
          const fg1 = inspect1.admission.sql.foreground ?? 0;
          peak = Math.max(peak, physical);
          waitingOnLockPeak = Math.max(waitingOnLockPeak, waitingOnLock);
          if (fg0 === 17 && fg1 === 17) {
            simultaneous = [17, 17];
            simultaneousObserved = true;
          } else if (!simultaneousObserved) {
            simultaneous = [Math.max(simultaneous[0], fg0), Math.max(simultaneous[1], fg1)];
          }
          if (simultaneousObserved && peak >= 35) break;
          await delay(10);
        } while (performance.now() < end);
        const observer = apis.physicalSnapshot();
        const observedPeak = Math.max(peak, observer.peak);
        if (!simultaneousObserved || observedPeak < 35) {
          console.info(
            'SPEC009_PHYSICAL_BUDGET_DIAGNOSTIC',
            JSON.stringify({
              peak,
              observedPeak,
              waitingOnLockPeak,
              simultaneous,
              simultaneousObserved,
              observer,
            }),
          );
        }
        expect(simultaneousObserved).toBe(true);
        expect(simultaneous).toEqual([17, 17]);
        expect(observedPeak).toBeGreaterThanOrEqual(35);
        expect(observedPeak).toBeLessThanOrEqual(80);
        await blocker.query('ROLLBACK');
        locked = false;
        const replies = await work;
        for (const reply of replies) {
          expect([200, 503]).toContain(reply.status);
          if (reply.status === 503) {
            expect(reply.body.code).toBe('SERVICE_UNAVAILABLE');
            expect(reply.headers.get('retry-after')).toBe('1');
            expect(reply.headers.get('cache-control')).toBe('no-store');
          }
        }
        const finalObserver = apis.physicalSnapshot();
        expect(finalObserver.peak).toBeLessThanOrEqual(80);
        console.info(
          'SPEC009_PHYSICAL_BUDGET',
          JSON.stringify({
            peak: observedPeak,
            waitingOnLockPeak,
            simultaneous,
            observer: finalObserver,
          }),
        );
      } finally {
        if (locked) await blocker.query('ROLLBACK');
        await work?.catch(() => {});
        await apis.close();
        expect(await apis.observeClosed()).toEqual({ processes: 0, listeners: 0, backends: 0 });
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
