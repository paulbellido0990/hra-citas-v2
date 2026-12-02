import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { PoolClient } from 'pg';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';

const contract = JSON.parse(
  readFileSync(
    new URL('../../../../specs/008-reports-audit/contracts/reports-openapi.json', import.meta.url),
    'utf8',
  ),
) as {
  paths: Record<
    string,
    { get: { responses: Record<string, { content: { 'application/json': { schema: object } } }> } }
  >;
  components: { schemas: Record<string, object> };
};
const ajv = new Ajv2020({ strict: true, strictRequired: false });
ajv.addFormat('date', (value) => z.iso.date().safeParse(value).success);
ajv.addFormat('date-time', (value) => z.iso.datetime({ offset: true }).safeParse(value).success);
function checkSuccess(path: string, body: unknown) {
  const schema = contract.paths[path]!.get.responses['200']!.content['application/json'].schema;
  const schemas = JSON.stringify({ ...schema, $defs: contract.components.schemas }).replaceAll(
    '#/components/schemas/',
    '#/$defs/',
  );
  const validate = ajv.compile(JSON.parse(schemas) as object);
  expect(validate(body), ajv.errorsText(validate.errors)).toBe(true);
}

it('enforces report scope, accepted inputs, closed projections and evidence before delivery', async () => {
  const f = await createReportHttpFixture();
  try {
    const web = request(f.app.app);
    const read = '/api/v1/admin/reports/appointments';
    const options = read + '/filters/specialty';
    const actor = await f.createActor('ADMISION_HRA');
    const cookie = 'hra_sid=' + actor.session;
    await web.get(read).expect(401).expect('Cache-Control', 'no-store');
    await web.get(read).set('Cookie', cookie).expect(403);
    await web.get(options).set('Cookie', cookie).expect(403);
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: actor.id,
        establishmentId: hra.id,
        action: 'appointments_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    for (const invalid of [
      { from: '2026-12-02' },
      { from: '2026-02-30', to: '2026-03-01' },
      { state: 'UNKNOWN' },
      { modality: 'OTHER' },
      { origin: 'X' },
    ]) {
      await web.get(read).set('Cookie', cookie).query(invalid).expect(400);
    }
    await web
      .get(read)
      .set('Cookie', cookie)
      .query({ from: '2026-01-01', to: '2026-02-01' })
      .expect(422);
    await web.get(options).set('Cookie', cookie).query({ offset: 10001 }).expect(400);
    await web
      .get(read + '/filters/origin')
      .set('Cookie', cookie)
      .expect(400);
    const catalogId = randomUUID();
    const list = await web
      .get(options)
      .set('Cookie', cookie)
      .set('X-Correlation-Id', catalogId)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    checkSuccess('/api/v1/admin/reports/{family}/filters/{dimension}', list.body);
    const specialties = await f.db.prisma.specialty.findMany({
      where: { establishmentId: hra.id, isSynthetic: true },
      orderBy: { code: 'asc' },
    });
    expect(list.body).toEqual({
      items: specialties.map(({ code, name }) => ({ code, label: name })),
      nextOffset: null,
    });
    const countBefore = specialties.length;
    await f.db.prisma.specialty.createMany({
      data: Array.from({ length: 51 }, (_, index) => {
        const code = 'ZZ-REPORT-' + String(index).padStart(3, '0');
        return {
          establishmentId: hra.id,
          code,
          codeNormalized: code,
          name: code,
          nameNormalized: code,
        };
      }),
    });
    const firstPage = (await web.get(options).set('Cookie', cookie).expect(200)).body;
    const nextPage = (
      await web
        .get(options)
        .set('Cookie', cookie)
        .query({ offset: firstPage.nextOffset })
        .expect(200)
    ).body;
    expect(firstPage).toMatchObject({ nextOffset: 50 });
    expect(firstPage.items).toHaveLength(50);
    expect(nextPage).toMatchObject({ nextOffset: null });
    expect(nextPage.items).toHaveLength(countBefore + 1);
    expect(firstPage.items.at(-1).code < nextPage.items[0].code).toBe(true);
    const blocker = await f.db.pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM digital_accounts WHERE id=$1 FOR UPDATE', [actor.id]);
      const first = web
        .get(read)
        .set('Cookie', cookie)
        .then((response) => response);
      await vi.waitFor(
        async () => {
          const { rowCount } = await f.db.pool.query(`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%digital_accounts%FOR UPDATE%'`);
          expect(rowCount).toBeGreaterThan(0);
        },
        { interval: 10, timeout: 1_000 },
      );
      const second = await web
        .get(read)
        .set('Cookie', cookie)
        .expect(429)
        .expect('Retry-After', '1');
      expect(second.body.report).toBeUndefined();
      const unavailable = await first;
      expect(unavailable.status).toBe(503);
      expect(unavailable.body.report).toBeUndefined();
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    const reportId = randomUUID();
    const result = await web
      .get(read)
      .set('Cookie', cookie)
      .set('X-Correlation-Id', reportId)
      .query({ from: '2026-12-02', to: '2026-12-02', state: 'CONFIRMED', modality: 'SIS' })
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(Object.keys(result.body).sort()).toEqual(['exportSeal', 'report']);
    checkSuccess(read, result.body);
    expect(result.body.exportSeal).toBeNull();
    expect(result.body.report).toMatchObject({
      family: 'appointments',
      zone: 'America/Lima',
      cut: expect.stringMatching(/\.\d{6}Z$/),
      requestedFilters: { state: 'CONFIRMED', modality: 'SIS' },
      appointments: { effectiveFilters: { state: 'CONFIRMED', modality: 'SIS' } },
      cancellations: { effectiveFilters: { modality: 'SIS' } },
      capacity: { effectiveFilters: {} },
      rescheduling: { effectiveFilters: {} },
    });
    expect(result.body.report.capacity.effectiveFilters).toEqual({});
    const leased: PoolClient[] = [];
    try {
      while (leased.length < f.db.pool.options.max) leased.push(await f.db.pool.connect());
      const failed = await web
        .get(read)
        .set('Cookie', cookie)
        .expect(503)
        .expect('Cache-Control', 'no-store');
      expect(failed.body).not.toHaveProperty('report');
    } finally {
      for (const connection of leased) connection.release();
    }
    for (const [correlationId, reportVariant] of [
      [catalogId, 'FILTER_OPTIONS'],
      [reportId, 'REPORT'],
    ]) {
      expect(
        await f.db.prisma.securityAuditLog.findFirst({ where: { correlationId } }),
      ).toMatchObject({
        action: 'REPORT_QUERIED',
        actorAccountId: actor.id,
        outcome: 'SUCCESS',
        ipAddress: null,
        metadata: { reportVariant, reportFamily: 'appointments' },
      });
    }
    await f.db.pool.query(`ALTER TABLE security_audit_logs ADD CONSTRAINT spec008_test_no_report
      CHECK (action <> 'REPORT_QUERIED' OR outcome <> 'SUCCESS') NOT VALID`);
    for (const endpoint of [options, read]) {
      const failed = await web.get(endpoint).set('Cookie', cookie).expect(500);
      expect(failed.body.items).toBeUndefined();
      expect(failed.body.report).toBeUndefined();
    }
  } finally {
    await f.dispose();
  }
}, 60_000);
