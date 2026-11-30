import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPatientPortalHttpFixture } from '../integration/patient-portal-fixture.js';
import { schedulingOrigin } from '../integration/scheduling-http-fixture.js';
import { expectPatientPortalResponse } from './patient-portal-openapi-contract.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalHttpFixture>>;

describe('Patient Portal Summary OpenAPI 3.1.1 live contract (T026)', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await createPatientPortalHttpFixture();
  }, 60_000);

  afterAll(async () => {
    await f?.dispose();
  });

  function callSummary(actor?: Fixture['pacienteA']) {
    const cid = randomUUID();
    const req = request(f.app.app)
      .get('/api/v1/patient-portal/summary')
      .set('Origin', schedulingOrigin)
      .set('X-Correlation-Id', cid);
    if (actor) {
      req.set('Cookie', actor.syntheticHttpCredentials().cookies);
    }
    return { cid, req };
  }

  it('validates linked, unlinked, unauthenticated and forbidden responses against PatientPortalSummaryResponse', async () => {
    // Linked PACIENTE -> 200
    const linked = callSummary(f.pacienteA);
    const linkedRes = await linked.req;
    expectPatientPortalResponse('getPatientPortalSummary', linkedRes, 200, linked.cid);
    expect(linkedRes.headers['cache-control']).toBe('no-store');
    expect(linkedRes.body.account.hasLinkedHospitalRecord).toBe(true);
    expect(linkedRes.body.hospitalRecord).not.toBeNull();
    expect(linkedRes.body.hospitalRecord.maskedSyntheticDni).toMatch(/^\*{4}\d{4}$/);
    expect(linkedRes.body.hospitalRecord.sisCoverage.status).toBe('SIS_SIMULATED_ELIGIBLE');
    expect(linkedRes.body.linkingGuidance).toBeNull();
    expect('linked' in linkedRes.body).toBe(false);

    // Unlinked verified PACIENTE -> 200 with account.hasLinkedHospitalRecord = false, hospitalRecord = null, empty activity
    const unlinked = callSummary(f.unlinkedPatient);
    const unlinkedRes = await unlinked.req;
    expectPatientPortalResponse('getPatientPortalSummary', unlinkedRes, 200, unlinked.cid);
    expect(unlinkedRes.body.account.hasLinkedHospitalRecord).toBe(false);
    expect(unlinkedRes.body.hospitalRecord).toBeNull();
    expect(typeof unlinkedRes.body.linkingGuidance).toBe('string');
    expect(unlinkedRes.body.activity).toEqual({
      totalAppointmentsCount: 0,
      pendingImpactsCount: 0,
      upcomingConfirmedAppointments: [],
      activeReferralsCount: 0,
      acceptedWithoutAppointmentCount: 0,
      pendingVerificationReferralsCount: 0,
      latestReferrals: [],
    });

    // Unauthenticated -> 401
    const anon = callSummary();
    const anonRes = await anon.req;
    expectPatientPortalResponse('getPatientPortalSummary', anonRes, 401, anon.cid);

    // Work roles (ADMISION_HRA, ADMIN_SEGURIDAD) -> 403
    const adm = callSummary(f.admission);
    const admRes = await adm.req;
    expectPatientPortalResponse('getPatientPortalSummary', admRes, 403, adm.cid);
  });
});
