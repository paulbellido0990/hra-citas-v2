import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';

it('preserves health and exposes independent minimal readiness', async () => {
  const contract = JSON.parse(
    readFileSync(
      new URL(
        '../../../../specs/008-reports-audit/contracts/reports-openapi.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  const fixture = await createReportHttpFixture();
  try {
    const web = request(fixture.app.app);
    const health = await web.get('/health').expect(200);
    expect(health.body).toEqual({ status: 'ok', service: 'hra-citas-v2-api' });
    const ready = await web.get('/ready').expect(200).expect('Cache-Control', 'no-store');
    expect(
      ajv.validate(
        contract.paths['/ready'].get.responses['200'].content['application/json'].schema,
        ready.body,
      ),
    ).toBe(true);
    expect(ready.headers['x-correlation-id']).toMatch(/^[\da-f-]{36}$/);
  } finally {
    await fixture.dispose();
  }
}, 60_000);
