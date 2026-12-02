import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import request, { type Response } from 'supertest';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';
import { schedulingOrigin } from '../integration/scheduling-http-fixture.js';

type Schema = Record<string, unknown>;
type Reply = {
  content: Record<string, { schema: Schema }>;
  headers?: Record<string, { required?: boolean; schema: Schema }>;
};
type Contract = {
  paths: Record<string, Record<string, { operationId: string; responses: Record<string, Reply> }>>;
  components: { schemas: Record<string, Schema> };
};
const contract = JSON.parse(
  readFileSync(
    new URL('../../../../specs/008-reports-audit/contracts/reports-openapi.json', import.meta.url),
    'utf8',
  ),
) as Contract;
const ajv = new Ajv2020({ strict: true, strictRequired: false });
ajv.addFormat('uuid', (value) => z.uuid().safeParse(value).success);
ajv.addFormat('date', (value) => z.iso.date().safeParse(value).success);
ajv.addFormat('date-time', (value) => z.iso.datetime({ offset: true }).safeParse(value).success);

it('validates real successful responses for all 11 operations in the assembled service', async () => {
  const f = await createReportHttpFixture();
  try {
    const admin = await f.createActor('ADMIN_SEGURIDAD');
    const reader = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.createMany({
      data: (
        [
          'appointments_read',
          'appointments_export',
          'referrals_read',
          'referrals_export',
          'diagnostics_read',
        ] as const
      ).map((action) => ({
        accountId: reader.id,
        establishmentId: hra.id,
        action,
        generation: randomUUID(),
        updatedAt: new Date(),
      })),
    });
    const web = request.agent(f.app.app);
    const base = '/api/v1/admin';
    const cookies = { admin: 'hra_sid=' + admin.session, reader: 'hra_sid=' + reader.session };
    const get = (path: string, actor?: keyof typeof cookies) => {
      const response = web.get(path);
      if (actor) response.set('Cookie', cookies[actor]);
      return response.expect(200);
    };
    const covers = new Set<string>();
    function check(endpoint: string, method: string, response: Response) {
      const definition = contract.paths[endpoint]![method]!;
      const schema = definition.responses['200']!;
      covers.add(definition.operationId);
      for (const [key, header] of Object.entries(schema.headers ?? {})) {
        const value = response.headers[key.toLowerCase()];
        if (header.required) expect(value, key).toBeDefined();
        if (value !== undefined)
          expect(
            ajv.validate(header.schema, header.schema.type === 'integer' ? Number(value) : value),
            key,
          ).toBe(true);
      }
      if (schema.content['text/csv']) {
        const bytes = Buffer.from(response.text, 'utf8');
        expect(bytes.length).toBe(Number(response.headers['content-length']));
        expect(response.headers['content-digest']).toBe(
          'sha-256=:' + createHash('sha256').update(bytes).digest('base64') + ':',
        );
      } else {
        const definition = JSON.parse(
          JSON.stringify({
            ...schema.content['application/json']!.schema,
            $defs: contract.components.schemas,
          }).replaceAll('#/components/schemas/', '#/$defs/'),
        ) as Schema;
        const validate = ajv.compile(definition);
        expect(validate(response.body), ajv.errorsText(validate.errors)).toBe(true);
      }
    }
    check('/health', 'get', await get('/health'));
    check('/ready', 'get', await get('/ready'));
    const reports = base + '/reports';
    check(reports + '/capabilities', 'get', await get(reports + '/capabilities', 'reader'));
    check(
      reports + '/{family}/filters/{dimension}',
      'get',
      await get(reports + '/referrals/filters/origin', 'reader'),
    );
    const appointments = await get(reports + '/appointments', 'reader');
    check(reports + '/appointments', 'get', appointments);
    const referrals = await get(reports + '/referrals', 'reader');
    check(reports + '/referrals', 'get', referrals);
    check(base + '/audit-logs/actions', 'get', await get(base + '/audit-logs/actions', 'admin'));
    check(
      base + '/observability/metrics',
      'get',
      await get(base + '/observability/metrics', 'reader'),
    );
    const scopes = base + '/accounts/' + reader.id + '/report-scopes';
    const before = await get(scopes, 'admin');
    check(base + '/accounts/{accountId}/report-scopes', 'get', before);
    const csrf = (actor: keyof typeof cookies) => get('/api/v1/auth/csrf-token', actor);
    const adminCsrf = (await csrf('admin')).body.csrfToken;
    const current = before.body.actions.find(
      (item: { action: string }) => item.action === 'appointments_read',
    );
    const put = await web
      .put(scopes + '/appointments_read')
      .set('Cookie', cookies.admin)
      .set('Origin', schedulingOrigin)
      .set('X-CSRF-Token', adminCsrf)
      .set('Idempotency-Key', randomUUID())
      .send({ enabled: true, revision: current.revision })
      .expect(200);
    check(base + '/accounts/{accountId}/report-scopes/{action}', 'put', put);
    const readerCsrf = (await csrf('reader')).body.csrfToken;
    for (const [family, response] of [
      ['appointments', appointments],
      ['referrals', referrals],
    ] as const) {
      const exported = await web
        .post(reports + '/' + family + '/export')
        .set('Cookie', cookies.reader)
        .set('Origin', schedulingOrigin)
        .set('X-CSRF-Token', readerCsrf)
        .send({ seal: response.body.exportSeal })
        .expect(200);
      check(reports + '/{family}/export', 'post', exported);
      expect(exported.text).toContain(response.body.report.cut);
      if (family === 'referrals')
        expect(exported.text).toContain(response.body.report.referralNotice);
    }
    expect(covers.size).toBe(11);
    expect(covers).toEqual(
      new Set(
        Object.values(contract.paths).flatMap((item) =>
          Object.values(item).map((value) => value.operationId),
        ),
      ),
    );
  } finally {
    await f.dispose();
  }
}, 60_000);
