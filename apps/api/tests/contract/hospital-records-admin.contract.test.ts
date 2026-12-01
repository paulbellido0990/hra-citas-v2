import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPatientPortalHttpFixture } from '../integration/patient-portal-fixture.js';
import { schedulingOrigin } from '../integration/scheduling-http-fixture.js';
import { expectPatientPortalResponse } from './patient-portal-openapi-contract.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalHttpFixture>>;

describe('Admin Hospital Records OpenAPI 3.1.1 live contract (T013)', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await createPatientPortalHttpFixture({ abuseRegisterThreshold: 20 });
  }, 60_000);

  afterAll(async () => {
    await f?.dispose();
  });

  function sendAdmin(
    actor: Fixture['admission'],
    method: 'get' | 'post' | 'patch',
    route: string,
    body?: object,
    idemKey?: string,
  ) {
    const cid = randomUUID();
    const creds = actor.syntheticHttpCredentials();
    const req = request(f.app.app)
      [method]('/api/v1' + route)
      .set('Cookie', creds.cookies)
      .set('Origin', schedulingOrigin)
      .set('X-Correlation-Id', cid);
    if (method !== 'get') {
      req.set('X-CSRF-Token', creds.csrf);
    }
    if (idemKey !== undefined) {
      req.set('Idempotency-Key', idemKey);
    }
    return { cid, req: body ? req.send(body) : req };
  }

  it('validates all 5 administrative operations, required Idempotency-Key and error responses against Ajv 2020', async () => {
    // Missing Idempotency-Key -> 400 INVALID_IDEMPOTENCY_KEY
    const missingKey = sendAdmin(f.admission, 'post', '/admin/hospital-records', {
      syntheticDni: '90004101',
      hraHistoryCode: 'HRA-SYN-4101',
      fullName: 'Contrato Paciente Uno',
    });
    const missingRes = await missingKey.req;
    expectPatientPortalResponse('createSyntheticHospitalRecord', missingRes, 400, missingKey.cid);
    expect(missingRes.body.code).toBe('INVALID_IDEMPOTENCY_KEY');

    // Create -> 201 and idempotent replay -> 201 + Idempotency-Replayed: true
    const createKey = 'idem-create-' + randomUUID();
    const payload = {
      syntheticDni: '90004101',
      hraHistoryCode: 'HRA-SYN-4101',
      fullName: 'Contrato Paciente Uno',
      sisCoverageStatus: 'SIS_SIMULATED_ELIGIBLE',
    };
    const c1 = sendAdmin(f.admission, 'post', '/admin/hospital-records', payload, createKey);
    const created = await c1.req;
    expectPatientPortalResponse('createSyntheticHospitalRecord', created, 201, c1.cid);
    expect(created.headers['idempotency-replayed']).toBeUndefined();

    const c2 = sendAdmin(f.admission, 'post', '/admin/hospital-records', payload, createKey);
    const replayed = await c2.req;
    expectPatientPortalResponse('createSyntheticHospitalRecord', replayed, 201, c2.cid);
    expect(replayed.headers['idempotency-replayed']).toBe('true');
    expect(replayed.body.id).toBe(created.body.id);

    // Lookup -> 200
    const l1 = sendAdmin(f.admission, 'post', '/admin/hospital-records/lookup', {
      kind: 'SYNTHETIC_DNI',
      value: '90004101',
    });
    const looked = await l1.req;
    expectPatientPortalResponse('lookupSyntheticHospitalRecord', looked, 200, l1.cid);
    expect(looked.body.id).toBe(created.body.id);

    // GET detail -> 200
    const g1 = sendAdmin(f.admission, 'get', `/admin/hospital-records/${created.body.id}`);
    const detail = await g1.req;
    expectPatientPortalResponse('getAdminHospitalRecord', detail, 200, g1.cid);

    // PATCH rejecting immutable syntheticDni -> 400
    const badPatch = sendAdmin(
      f.admission,
      'patch',
      `/admin/hospital-records/${created.body.id}`,
      {
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'Nombre Cambiado',
        syntheticDni: '90009999',
      },
      'idem-badpatch-' + randomUUID(),
    );
    const badPatchRes = await badPatch.req;
    expectPatientPortalResponse('correctSyntheticHospitalRecord', badPatchRes, 400, badPatch.cid);

    // Advance clock before SIS change
    f.clock.set('2026-12-01T12:05:00Z');
    const patchKey = 'idem-patch-' + randomUUID();
    const p1 = sendAdmin(
      f.admission,
      'patch',
      `/admin/hospital-records/${created.body.id}`,
      {
        expectedVersion: 1,
        reasonCode: 'ADMINISTRATIVE_DATA_CORRECTION',
        fullName: 'Contrato Paciente Uno Corregido',
        sisCoverageStatus: 'SIS_UNVERIFIED',
      },
      patchKey,
    );
    const patched = await p1.req;
    expectPatientPortalResponse('correctSyntheticHospitalRecord', patched, 200, p1.cid);
    expect(patched.body.version).toBe(2);

    const p2 = sendAdmin(
      f.admission,
      'patch',
      `/admin/hospital-records/${created.body.id}`,
      {
        expectedVersion: 1,
        reasonCode: 'ADMINISTRATIVE_DATA_CORRECTION',
        fullName: 'Contrato Paciente Uno Corregido',
        sisCoverageStatus: 'SIS_UNVERIFIED',
      },
      patchKey,
    );
    const patchedReplay = await p2.req;
    expectPatientPortalResponse('correctSyntheticHospitalRecord', patchedReplay, 200, p2.cid);
    expect(patchedReplay.headers['idempotency-replayed']).toBe('true');

    // GET corrections history -> 200
    const h1 = sendAdmin(
      f.admission,
      'get',
      `/admin/hospital-records/${created.body.id}/corrections?limit=10`,
    );
    const history = await h1.req;
    expectPatientPortalResponse('listHospitalRecordCorrections', history, 200, h1.cid);
    expect(history.body.items).toHaveLength(1);
  });
});
