import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';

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
    const reportId = randomUUID();
    const result = await web
      .get(read)
      .set('Cookie', cookie)
      .set('X-Correlation-Id', reportId)
      .query({ from: '2026-12-02', to: '2026-12-02', state: 'CONFIRMED', modality: 'SIS' })
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(Object.keys(result.body).sort()).toEqual(['exportSeal', 'report']);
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
