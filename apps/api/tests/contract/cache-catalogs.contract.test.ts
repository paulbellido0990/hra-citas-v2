import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  withSpec009Oracle,
} from '../support/spec009-two-api-fixture.js';
import { SpecialtyService } from '../../src/modules/catalogs/specialty.service.js';
import { ConsultationRoomService } from '../../src/modules/catalogs/consultation-room.service.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { createSessionService } from '../../src/modules/auth/session.service.js';
import { parseEnv } from '../../src/config/env.js';

type Page = { items: { id: string }[]; nextCursor: string | null };
const load = createRequire(import.meta.url)('js-yaml').load;
const contract = load(
  readFileSync(
    new URL('../../../../specs/002-hra-catalogs/contracts/catalogs-openapi.yaml', import.meta.url),
    'utf8',
  ),
);
const ajv = new Ajv2020({ strict: false });
ajv.addFormat('uuid', /^[a-f0-9-]{36}$/i);
ajv.addFormat('date-time', (s: string) => Number.isFinite(Date.parse(s)));
for (const [name, schema] of Object.entries(contract.components.schemas))
  ajv.addSchema(
    JSON.parse(
      JSON.stringify(schema).replaceAll(
        '#/components/schemas/',
        'https://hra.invalid/spec009-catalog/',
      ),
    ),
    'https://hra.invalid/spec009-catalog/' + name,
  );

it('T035 preserves exact SQL/off, cold and hot catalog DTOs, pagination, filters and private-route exclusion', async () => {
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
        const read = async (index: number, route: string) => {
          const correlation = randomUUID();
          const reply = await fetch(apis.instances[index]!.url + '/api/v1' + route, {
            headers: { cookie: actors.patient.cookie, 'x-correlation-id': correlation },
            signal: AbortSignal.timeout(3000),
          });
          expect(reply.status).toBe(200);
          expect(reply.headers.get('cache-control')).toBe('no-store');
          expect(reply.headers.get('x-correlation-id')).toBe(correlation);
          return (await reply.json()) as Page;
        };
        await withSpec009Oracle(f, async (prisma) => {
          const audit = new AuditRepository(prisma);
          const env = parseEnv({
            NODE_ENV: 'test',
            DATABASE_URL: f.connection,
            COOKIE_SECURE: 'false',
            CSRF_SECRET: 'synthetic-oracle-only-key-'.repeat(2),
            MFA_ENCRYPTION_KEY: 'a'.repeat(64),
          });
          const session = await createSessionService(env, prisma, audit).validateSession({
            rawToken: actors.patient.cookie.slice('hra_sid='.length),
            touchActivity: false,
          });
          if (!session.valid) throw new Error('Synthetic oracle session invalid');
          const actor = { session: session.session };
          const services = {
            specialties: new SpecialtyService(prisma, audit, () => new Date()),
            'consultation-rooms': new ConsultationRoomService(prisma, audit, () => new Date()),
          };
          for (const family of ['specialties', 'consultation-rooms'] as const) {
            const sql = await services[family].listActive(actor, { limit: 1 });
            const sourceBarrier = apis.arm('page', 0);
            const loading = read(0, `/catalogs/${family}?limit=1`);
            let cold: Page;
            try {
              await sourceBarrier.wait();
              sourceBarrier.release();
              cold = await loading;
            } finally {
              sourceBarrier.release();
              await loading.catch(() => {});
            }

            expect(cold).toEqual(sql);
            const end = performance.now() + 1600;
            let keys: string[] = [];
            do {
              keys = (await f.redis!.command([
                'KEYS',
                `hra:spec009:${f.runId}:v1:${family === 'specialties' ? 'specialties' : 'rooms'}:*`,
              ])) as string[];
              if (keys.some((k) => !k.endsWith(':publish'))) break;
              await delay(10);
            } while (performance.now() < end);
            expect
              .soft(
                keys.filter((k) => !k.endsWith(':publish')).length,
                'new cache integration must publish actual envelopes',
              )
              .toBeGreaterThan(0);
            const noOrigin = apis.arm('page', 1);
            const hot = await read(1, `/catalogs/${family}?limit=1`);
            expect(noOrigin.arrived(), 'a valid hot read must avoid the canonical page SQL').toBe(
              false,
            );
            noOrigin.cancel();
            expect(hot).toEqual(sql);
            const schema =
              contract.paths[`/catalogs/${family}`].get.responses['200'].content['application/json']
                .schema;
            const validate = ajv.compile(
              JSON.parse(
                JSON.stringify(schema).replaceAll(
                  '#/components/schemas/',
                  'https://hra.invalid/spec009-catalog/',
                ),
              ),
            );
            expect(validate(hot), ajv.errorsText(validate.errors)).toBe(true);
            if (cold.nextCursor) {
              const next = await read(1, `/catalogs/${family}?limit=1&cursor=${cold.nextCursor}`);
              expect(next).toEqual(
                await services[family].listActive(actor, { limit: 1, cursor: cold.nextCursor }),
              );
            }
          }
        });
        const before = await f.redis!.command(['DBSIZE']);
        const establishment = await read(0, '/establishment');
        expect(establishment).toHaveProperty('address');
        expect(await f.redis!.command(['DBSIZE'])).toBe(before);
        const keys = (await f.redis!.command(['KEYS', `hra:spec009:${f.runId}:v1:*`])) as string[];
        for (const key of keys.filter((k) => !k.endsWith(':publish'))) {
          const raw = (await f.redis!.command(['GET', key])) as string;
          expect(raw).not.toMatch(
            /"(?:address|contactChannel|email|password|tokenHash|accountId|patientId)"/,
          );
        }
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T035 off mode on both real APIs bypasses Redis and retains the same catalog contract', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'off',
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      try {
        for (const family of ['specialties', 'consultation-rooms']) {
          const replies = await Promise.all(
            apis.instances.map((api) =>
              fetch(api.url + '/api/v1/catalogs/' + family + '?limit=1', {
                headers: { cookie: actors.patient.cookie },
                signal: AbortSignal.timeout(3000),
              }),
            ),
          );
          expect(replies.map((r) => r.status)).toEqual([200, 200]);
          expect(replies.every((r) => r.headers.get('cache-control') === 'no-store')).toBe(true);
          const pages = await Promise.all(replies.map((r) => r.json()));
          expect(pages[0]).toEqual(pages[1]);
        }
        expect(await f.redis!.command(['DBSIZE'])).toBe(0);
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
