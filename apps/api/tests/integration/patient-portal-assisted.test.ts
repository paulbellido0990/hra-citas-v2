import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPatientPortalHttpFixture } from './patient-portal-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalHttpFixture>>;

describe('SPEC-006 Bounded Assisted Access & Differentiated Attribution (T037)', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await createPatientPortalHttpFixture();
  }, 60_000);

  afterAll(async () => {
    await f?.dispose();
  });

  it('executes manual intake -> SPEC-001 linking -> assisted booking ONLY with active holder grant, keeping actor/holder attribution differentiated and blocking impersonation or opt-in alteration', async () => {
    // Prepare published schedule with 2 slots on 2026-12-01
    await f.db.prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
    });
    const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
      where: { code: 'CONS-101' },
    });
    const physician = (
      await f.admission
        .send('post', '/admin/scheduling/physicians', {
          code: 'MED-SYN-ASSIST',
          displayName: 'Dr. Sintetico Asistido',
          specialtyIds: [room.specialtyId],
        })
        .expect(201)
    ).body;
    await f.admission
      .send('put', `/admin/scheduling/physicians/${physician.id}/availability`, {
        expectedVersion: physician.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [{ date: '2026-12-01', startLocal: '08:00', endLocal: '12:00' }],
      })
      .expect(200);
    const draft = (
      await f.admission
        .send('post', '/admin/scheduling/schedules', {
          date: '2026-12-01',
          shiftCode: 'AM',
          physicianId: physician.id,
          specialtyId: room.specialtyId,
          roomId: room.id,
          startLocal: '08:00',
          endLocal: '09:00',
          capacity: 2,
        })
        .expect(201)
    ).body;
    await f.admission
      .send('post', `/admin/scheduling/schedules/${draft.id}/publish`, {
        expectedVersion: draft.version,
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);

    // 1. ADMISION_HRA with MFA creates a manual synthetic patient record with SIS_SIMULATED_ELIGIBLE
    const createdRecord = (
      await f.admission
        .send(
          'post',
          '/admin/hospital-records',
          {
            syntheticDni: '90007777',
            hraHistoryCode: 'HRA-SYN-7777',
            fullName: 'Titular Asistido Sintetico',
            sisCoverageStatus: 'SIS_SIMULATED_ELIGIBLE',
          },
          randomUUID(),
        )
        .expect(201)
    ).body;

    // 2. ADMISION_HRA links the synthetic record to unlinkedPatient via SPEC-001
    await f.admission
      .send(
        'post',
        '/admin/hospital-record-links',
        {
          accountId: f.unlinkedPatient.account.id,
          hospitalRecordId: createdRecord.id,
          reason: 'Vinculación presencial asistida sintética',
        },
        randomUUID(),
      )
      .expect(201);

    // 3. Holder sees linked profile immediately on /patient-portal/summary with opt-in false
    const summaryBefore = (await f.unlinkedPatient.get('/patient-portal/summary').expect(200)).body;
    expect(summaryBefore.account.hasLinkedHospitalRecord).toBe(true);
    expect(summaryBefore.hospitalRecord.hraHistoryCode).toBe('HRA-SYN-7777');
    expect(summaryBefore.notificationConsent.granted).toBe(false);

    // 4. ADMISION_HRA CANNOT impersonate holder, alter opt-in RF-015, or open bulk directories
    await f.admission.get('/patient-portal/summary').expect(403);
    await f.admission
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(403);
    await f.admission.get('/admin/hospital-records').expect(404);

    // 5. Assisted booking WITHOUT grant -> denied (404 non-existent grant)
    const fakeGrantId = randomUUID();
    await f.admission
      .send('post', '/admin/appointments', { grantId: fakeGrantId, confirmed: true }, randomUUID())
      .expect(404);

    // 6. Holder creates a temporary SPEC-004 assistance grant for ADMISION_HRA
    const offer = (
      await f.unlinkedPatient
        .get(`/scheduling/availability?date=2026-12-01&physicianId=${physician.id}`)
        .expect(200)
    ).body;
    const slotId = (offer.items as Array<{ id: string }>)[0]!.id;

    const grant = (
      await f.unlinkedPatient
        .send(
          'post',
          '/appointments/assistance-grants',
          {
            purpose: 'BOOK',
            targetSlotId: slotId,
            modality: 'SIS',
            employeeAccountId: f.admission.account.id,
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;

    // 7. ADMISION_HRA executes assisted booking WITH active grant -> 201 CONFIRMED
    const assisted = await f.admission
      .send('post', '/admin/appointments', { grantId: grant.id, confirmed: true }, randomUUID())
      .expect(201);

    // 8. Differentiated attribution in security_audit_logs:
    //    - HOSPITAL_RECORD_CREATED: actor = admission, target = createdRecord.id
    //    - APPOINTMENT_CONFIRMED: actor = admission (executing operator), distinct from holder account
    const createAudit = await f.db.prisma.securityAuditLog.findFirstOrThrow({
      where: {
        action: 'HOSPITAL_RECORD_CREATED',
        actorAccountId: f.admission.account.id,
        targetId: createdRecord.id,
      },
    });
    expect(createAudit.actorAccountId).toBe(f.admission.account.id);
    expect(createAudit.actorAccountId).not.toBe(f.unlinkedPatient.account.id);

    const apptAudit = await f.db.prisma.securityAuditLog.findFirstOrThrow({
      where: {
        action: 'APPOINTMENT_CONFIRMED',
        correlationId: assisted.headers['x-correlation-id'],
      },
    });
    expect(apptAudit.actorAccountId).toBe(f.admission.account.id);
    expect(apptAudit.actorAccountId).not.toBe(f.unlinkedPatient.account.id);

    // 9. Holder's RF-015 notification opt-in remains completely untouched (false) after assisted booking
    const summaryAfter = (await f.unlinkedPatient.get('/patient-portal/summary').expect(200)).body;
    expect(summaryAfter.activity.totalAppointmentsCount).toBe(1);
    expect(summaryAfter.notificationConsent.granted).toBe(false);
  });

  it('denies assisted admin operations when MFA is missing or individual scope is absent', async () => {
    const unscopedAdmission = await schedulingActor(f.app, 'ADMISION_HRA');
    await unscopedAdmission
      .send('post', '/admin/hospital-records/lookup', { kind: 'SYNTHETIC_DNI', value: '90000001' })
      .expect(403);

    // MFA_PENDING session rejected with 401
    const pendingSession = await f.app.services.sessionService.createSession({
      accountId: f.admission.account.id,
      authLevel: 'MFA_PENDING',
    });
    const pendingCookie = `hra_sid=${pendingSession.rawToken}`;
    const csrfRes = await request(f.app.app)
      .get('/api/v1/auth/csrf-token')
      .set('Cookie', pendingCookie)
      .expect(200);
    const fullCookie = [
      pendingCookie,
      ...((csrfRes.headers['set-cookie'] ?? []) as string[]).map((c) => c.split(';')[0]!),
    ].join('; ');

    await request(f.app.app)
      .post('/api/v1/admin/hospital-records/lookup')
      .set('Cookie', fullCookie)
      .set('Origin', schedulingOrigin)
      .set('X-CSRF-Token', csrfRes.body.csrfToken)
      .send({ kind: 'SYNTHETIC_DNI', value: '90000001' })
      .expect(401);
  });
});
