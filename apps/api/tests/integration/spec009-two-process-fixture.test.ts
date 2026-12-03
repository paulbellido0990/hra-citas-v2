import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';

// Load after provisioning an owned TEST target: RED records the absent reusable
// fixture, while finally still exercises real Stop/Clean of that run.
async function implementation() {
  const module = '../support/spec009-two-api-fixture.js';
  return import(module);
}

describe('SPEC009 I1 two real compiled Express processes and I4 rollback', () => {
  it('serves independently with shared ephemeral configuration and SQL <=80', async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        const { startSpec009TwoApis } = await implementation();
        const apis = await startSpec009TwoApis(f);
        try {
          expect(new Set(apis.instances.map((api: { pid: number }) => api.pid)).size).toBe(2);
          expect(apis.instances.every((api: { pid: number }) => api.pid !== process.pid)).toBe(
            true,
          );
          expect(
            new Set(apis.instances.map((api: { instanceId: string }) => api.instanceId)).size,
          ).toBe(2);
          expect(new Set(apis.instances.map((api: { port: number }) => api.port)).size).toBe(2);
          expect(apis.instances[0].configurationProof).toBe(apis.instances[1].configurationProof);
          expect(apis.instances[0].buildDigest).toMatch(/^[a-f0-9]{64}$/);
          expect(apis.instances[0].buildDigest).toBe(apis.instances[1].buildDigest);
          expect(await apis.proveReusedPidRejected()).toBe(true);
          for (const api of apis.instances) {
            expect(api.node).toMatch(/^24\./);
            expect(api.bootstrap).toEqual({ generations: 67, guards: 4 });
            const health = await fetch(`${api.url}/health`, { signal: AbortSignal.timeout(1000) });
            expect(health.status).toBe(200);
            const ready = await fetch(`${api.url}/ready`, { signal: AbortSignal.timeout(5000) });
            expect(ready.status).toBe(200);
            const denied = await fetch(`${api.url}/api/v1/auth/me`, {
              signal: AbortSignal.timeout(2000),
            });
            expect(denied.status).toBe(401);
            expect(denied.headers.get('cache-control')).toBe('no-store');
          }
          const csrf = await fetch(`${apis.instances[0].url}/api/v1/auth/csrf-token`, {
            signal: AbortSignal.timeout(2000),
          });
          expect(csrf.status).toBe(200);
          const body = (await csrf.json()) as { csrfToken: string };
          const cookies = csrf.headers
            .getSetCookie()
            .map((cookie) => cookie.split(';')[0])
            .join('; ');
          const crossed = await fetch(`${apis.instances[1].url}/api/v1/auth/login`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie: cookies,
              'x-csrf-token': body.csrfToken,
              origin: apis.instances[0].url,
            },
            body: '{}',
            signal: AbortSignal.timeout(2000),
          });
          // Real cross-process cookie/HMAC acceptance reaches input validation.
          expect(crossed.status).toBe(400);
          const activity = await f.client
            .query(`SELECT current_setting('max_connections')::int AS maximum,
          count(*)::int AS total, count(*) FILTER (WHERE application_name LIKE 'spec009-pool:%')::int AS api
          FROM pg_stat_activity`);
          expect(activity.rows[0].maximum).toBe(80);
          expect(activity.rows[0].total).toBeLessThanOrEqual(80);
          expect(activity.rows[0].api).toBeGreaterThanOrEqual(2);
          const roles = await f.client.query(
            `SELECT rolcanlogin,rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname='spec009_api'`,
          );
          expect(roles.rows[0]).toEqual({
            rolcanlogin: true,
            rolsuper: false,
            rolcreatedb: false,
            rolcreaterole: false,
          });
          const privilege = await f.client
            .query(`SELECT has_table_privilege('spec009_api','cache_generations','UPDATE') AS generation,
          has_table_privilege('spec009_api','report_admission_guard','DELETE') AS guard,
          has_function_privilege('spec009_api','spec009_bootstrap_report_guards(uuid)','EXECUTE') AS bootstrap`);
          expect(privilege.rows[0]).toEqual({ generation: false, guard: false, bootstrap: false });
          const events = readFileSync(apis.operationsPath, 'utf8')
            .split(/\r?\n/)
            .filter(Boolean)
            .map((s) => JSON.parse(JSON.parse(s).payload));
          expect(events.filter((e) => e.type === 'API_READY')).toHaveLength(2);
          expect(events.filter((e) => e.type === 'API_START_CHECK')).toHaveLength(2);
          expect(events.some((e) => /nginx/i.test(JSON.stringify(e)))).toBe(false);
          await apis.close();
          await apis.close();
          expect(await apis.observeClosed()).toEqual({ processes: 0, listeners: 0, backends: 0 });
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120000);

  for (const fault of ['second-exit', 'second-port', 'second-secret'] as const) {
    it(`rolls back the first real API after ${fault}`, async () => {
      await withSpec009GenerationDatabase(
        async (f) => {
          const { startSpec009TwoApis } = await implementation();
          try {
            await startSpec009TwoApis(f, { fault });
            throw new Error('Expected a causal second-instance startup failure');
          } catch (error) {
            const observation = (error as { rollback?: unknown }).rollback;
            expect(observation).toMatchObject({
              firstReady: true,
              processes: 0,
              listeners: 0,
              backends: 0,
            });
          }
          await delay(10);
        },
        { redis: true, twoApis: true },
      );
    }, 120000);
  }
});
