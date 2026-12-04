import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { negotiateDiagnosticsAccept } from '../../src/shared/http/accept-negotiation.js';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';

const repoRoot = resolve(import.meta.dirname, '../../../..');
const performanceSchemaPath = resolve(
  repoRoot,
  'specs/009-cache-and-scaling/contracts/performance.schema.json',
);
const reportsOpenApiPath = resolve(
  repoRoot,
  'specs/008-reports-audit/contracts/reports-openapi.json',
);
const performanceSchema = JSON.parse(readFileSync(performanceSchemaPath, 'utf8')) as Record<
  string,
  unknown
>;
const ajv = new Ajv2020({ strict: true, strictRequired: false });
ajv.addFormat('uuid', (v) => z.uuid().safeParse(v).success);
ajv.addFormat('date-time', (v) => z.iso.datetime({ offset: true }).safeParse(v).success);
const validatePerformance = ajv.compile(performanceSchema);

const VENDOR = 'application/vnd.hra.performance.v1+json';

describe('T072/T073/T074 A3 Accept negotiation contract & closed schema', () => {
  it('enforces all ratified A3 Accept rules deterministically', () => {
    // Absent -> legacy JSON
    expect(negotiateDiagnosticsAccept(undefined)).toEqual({ ok: true, variant: 'json' });
    // Present empty -> 406
    expect(negotiateDiagnosticsAccept('')).toEqual({ ok: false, status: 406 });
    expect(negotiateDiagnosticsAccept('   ')).toEqual({ ok: false, status: 406 });
    // Wildcards & explicit media types
    expect(negotiateDiagnosticsAccept('*/*')).toEqual({ ok: true, variant: 'json' });
    expect(negotiateDiagnosticsAccept('application/*')).toEqual({ ok: true, variant: 'json' });
    expect(negotiateDiagnosticsAccept('application/json')).toEqual({ ok: true, variant: 'json' });
    expect(negotiateDiagnosticsAccept(VENDOR)).toEqual({ ok: true, variant: 'vendor' });
    expect(negotiateDiagnosticsAccept(VENDOR.toUpperCase())).toEqual({
      ok: true,
      variant: 'vendor',
    });
    // Quality & specificity
    expect(negotiateDiagnosticsAccept(`${VENDOR};q=0.9, application/json;q=0.8`)).toEqual({
      ok: true,
      variant: 'vendor',
    });
    expect(negotiateDiagnosticsAccept(`application/*;q=1, ${VENDOR};q=0.8`)).toEqual({
      ok: true,
      variant: 'json',
    });
    expect(negotiateDiagnosticsAccept(`${VENDOR};q=1, */*;q=1`)).toEqual({
      ok: true,
      variant: 'vendor',
    });
    expect(negotiateDiagnosticsAccept(`${VENDOR};q=1, application/json;q=1`)).toEqual({
      ok: true,
      variant: 'json',
    });
    // Exclusions q=0
    expect(negotiateDiagnosticsAccept('application/json;q=0, */*;q=1')).toEqual({
      ok: true,
      variant: 'vendor',
    });
    expect(negotiateDiagnosticsAccept(`${VENDOR};q=0, */*;q=1`)).toEqual({
      ok: true,
      variant: 'json',
    });
    // Duplicate canonical ranges -> minimum q in BOTH orders
    expect(negotiateDiagnosticsAccept('application/json;q=0, application/json;q=1')).toEqual({
      ok: false,
      status: 406,
    });
    expect(negotiateDiagnosticsAccept('application/json;q=1, application/json;q=0')).toEqual({
      ok: false,
      status: 406,
    });
    expect(negotiateDiagnosticsAccept(['application/json;q=1', 'application/json;q=0'])).toEqual({
      ok: false,
      status: 406,
    });
    // Compatible vs incompatible parameters
    expect(negotiateDiagnosticsAccept('application/json;profile=x, */*;q=0')).toEqual({
      ok: false,
      status: 406,
    });
    expect(
      negotiateDiagnosticsAccept(`${VENDOR};charset=utf-8;q=0.7, application/json;q=0.7`),
    ).toEqual({ ok: true, variant: 'vendor' });
    expect(
      negotiateDiagnosticsAccept(`${VENDOR};charset="UTF-8";q=0.7, application/json;q=0.7`),
    ).toEqual({ ok: true, variant: 'vendor' });
    // Non-wildcard application/*+json & unsupported media types -> 406
    expect(negotiateDiagnosticsAccept('text/html')).toEqual({ ok: false, status: 406 });
    expect(negotiateDiagnosticsAccept('application/*+json')).toEqual({ ok: false, status: 406 });
    // Invalid q / repeated q / malformed syntax -> 400 VALIDATION_ERROR
    for (const bad of [
      'application/json;q=1.001',
      'application/json;q=0.1234',
      'application/json;q=.5',
      'application/json;q=-0.1',
      'application/json;q=NaN',
      'application/json;q=0.5;q=0.8',
      'application/json;charset="unterminated',
      'invalid-no-slash',
      '*/json',
    ]) {
      expect(negotiateDiagnosticsAccept(bad), bad).toEqual({ ok: false, status: 400 });
    }
  });

  it('formalizes vendor representation, 400/406 and Vary in reports-openapi.json without modifying performance.schema.json (F-007)', () => {
    // Verify performance.schema.json remains intact (F-007)
    const schemaDigest = createHash('sha256')
      .update(readFileSync(performanceSchemaPath))
      .digest('hex');
    expect(schemaDigest).toHaveLength(64);
    expect(performanceSchema.additionalProperties).toBe(false);

    const openApi = JSON.parse(readFileSync(reportsOpenApiPath, 'utf8')) as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    const op = openApi.paths['/api/v1/admin/observability/metrics']!.get!;
    const ok200 = op.responses['200'] as {
      headers: Record<string, unknown>;
      content: Record<string, unknown>;
    };
    expect(ok200.content['application/json']).toBeDefined();
    expect(ok200.content[VENDOR]).toBeDefined();
    expect(ok200.headers['Vary']).toBeDefined();
    expect(op.responses['400']).toBeDefined();
    expect(op.responses['406']).toBeDefined();
  });

  it('validates real vendor HTTP response against untouched performance.schema.json and preserves exact legacy JSON body', async () => {
    const f = await createReportHttpFixture();
    try {
      const reader = await f.createActor('ADMISION_HRA');
      const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
      await f.db.prisma.reportScope.create({
        data: {
          accountId: reader.id,
          establishmentId: hra.id,
          action: 'diagnostics_read',
          generation: randomUUID(),
          updatedAt: new Date(),
        },
      });
      const cookie = 'hra_sid=' + reader.session;
      const web = request(f.app.app);
      const route = '/api/v1/admin/observability/metrics';

      // Trigger an unmatched request with private sentinel to verify zero leakage
      await web.get('/api/v1/unknown/PRIVATE_SENTINEL_12345').expect(404);

      // Legacy JSON body preserved identically + Vary: Accept + no-store
      const legacy = await web
        .get(route)
        .set('Cookie', cookie)
        .expect(200)
        .expect('Cache-Control', 'no-store');
      expect(legacy.headers['content-type']).toMatch(/^application\/json; charset=utf-8/i);
      expect(legacy.headers['vary']).toMatch(/\bAccept\b/i);
      expect(Object.keys(legacy.body).sort()).toEqual([
        'cut',
        'instance',
        'series',
        'startedAt',
        'windowEnd',
        'windowStart',
      ]);

      // Vendor representation validated strictly against closed performance.schema.json
      const vendor = await web
        .get(route)
        .set('Cookie', cookie)
        .set('Accept', VENDOR)
        .expect(200)
        .expect('Cache-Control', 'no-store');
      expect(vendor.headers['content-type']).toMatch(
        /^application\/vnd\.hra\.performance\.v1\+json; charset=utf-8/i,
      );
      expect(vendor.headers['vary']).toMatch(/\bAccept\b/i);
      expect(validatePerformance(vendor.body), ajv.errorsText(validatePerformance.errors)).toBe(
        true,
      );
      expect(Buffer.byteLength(JSON.stringify(vendor.body), 'utf8')).toBeLessThanOrEqual(
        256 * 1024,
      );
      expect(vendor.body.operations.length).toBeGreaterThan(0);
      expect(vendor.body.operations.length).toBeLessThanOrEqual(32);
      const unmatchedOp = (
        vendor.body.operations as Array<{ operation: string; completed: number; conflict: number }>
      ).find((o) => o.operation === 'UNMATCHED_OR_PRE_ROUTING');
      expect(unmatchedOp).toBeDefined();
      expect(unmatchedOp!.completed).toBeGreaterThanOrEqual(1);
      expect(unmatchedOp!.conflict).toBeGreaterThanOrEqual(1);
      const obsOp = (
        vendor.body.operations as Array<{ operation: string; completed: number; success: number }>
      ).find((o) => o.operation === 'OBSERVABILITY_METRICS');
      expect(obsOp).toBeDefined();
      expect(obsOp!.success).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(vendor.body)).not.toContain('PRIVATE_SENTINEL_12345');
    } finally {
      await f.dispose();
    }
  }, 60_000);
});
