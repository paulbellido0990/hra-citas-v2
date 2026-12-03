import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';
import { schedulingActor } from './scheduling-http-fixture.js';

it('reconciles the six referral states and rejects a cohort over the row limit', async () => {
  const f = await createReferredBookingFixture();
  try {
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    const origin = await f.db.prisma.referralOrigin.findFirstOrThrow();
    const subject = await f.db.prisma.accountHospitalLink.findUniqueOrThrow({
      where: { accountId: f.patient.account.id },
    });
    await f.grantReferralScope(f.reviewer.account.id, ['observe']);
    const receptionist = await schedulingActor(f.app, 'ADMISION_HRA');
    await f.grantReferralScope(receptionist.account.id, ['receive']);
    await f.db.prisma.reportScope.create({
      data: {
        accountId: f.admission.account.id,
        establishmentId: hra.id,
        action: 'referrals_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    for (const state of ['RECEIVED', 'IN_REVIEW', 'OBSERVED', 'REJECTED']) {
      const intake = await receptionist
        .send(
          'post',
          '/admin/referrals',
          {
            originId: origin.id,
            patientId: subject.hospitalRecordId,
            folio: 'SYN-REPORT-' + state.replaceAll('_', '-'),
            issueDate: '2026-12-01',
            requestedSpecialtyId: f.draft.specialtyId,
            sourceRef: 'SYN-SOURCE-001',
            sourceReceivedAt: f.clock.now().toISOString(),
          },
          randomUUID(),
        )
        .expect(201);
      const root = '/admin/referrals/' + intake.body.referralId;
      if (state === 'RECEIVED') continue;
      await f.reviewer
        .send('post', root + '/start-review', { expectedVersion: 1 }, randomUUID())
        .expect(200);
      if (state === 'OBSERVED')
        await f.reviewer
          .send(
            'post',
            root + '/observe',
            { expectedVersion: 2, reasonCode: 'ADMINISTRATIVE_INFORMATION_INCOMPLETE' },
            randomUUID(),
          )
          .expect(200);
      if (state === 'REJECTED')
        await f.reviewer
          .send(
            'post',
            root + '/decide',
            {
              expectedVersion: 2,
              decision: 'REJECT',
              reasonCode: 'ADMINISTRATIVE_REQUIREMENTS_NOT_MET',
            },
            randomUUID(),
          )
          .expect(200);
    }
    await f.accepted('SYN-REPORT-ACCEPTED');
    const closed = await f.book('SYN-REPORT-CLOSED');
    await f.patient
      .send(
        'post',
        '/appointments/' + closed.appointmentId + '/cancel',
        { expectedVersion: 1, confirmed: true },
        randomUUID(),
      )
      .expect(200);
    const options = (
      await f.patient.get(closed.own + '/scheduling-options?expectedVersion=4').expect(200)
    ).body;
    const consent = (
      await f.patient
        .send(
          'post',
          closed.own + '/scheduling-grants',
          {
            expectedVersion: 4,
            recipientOption: options.items[0].recipientOption,
            targetSlotId: f.slot.id,
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    const grant = await f.db.prisma.assistanceGrant.findUniqueOrThrow({
      where: { id: consent.grantId },
    });
    const scheduler =
      grant.employeeAccountId === f.admission.account.id ? f.admission : f.recipient;
    const replacement = (
      await scheduler
        .send(
          'post',
          closed.root + '/schedule',
          {
            expectedVersion: 4,
            grantId: grant.id,
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    expect(replacement.appointmentId).not.toBe(closed.appointmentId);
    await f.outcome(replacement.appointmentId, 'NO_SHOW');
    await f.admission
      .send('post', closed.root + '/return', { expectedVersion: 5 }, randomUUID())
      .expect(201);
    await f.admission
      .send(
        'post',
        closed.root + '/close',
        { expectedVersion: 6, reasonCode: 'ADMINISTRATIVE_FOLLOWUP_COMPLETED' },
        randomUUID(),
      )
      .expect(200);
    await f.db.pool.query(
      `UPDATE sessions SET idle_expires_at=clock_timestamp()+interval '30 minutes',
        absolute_expires_at=clock_timestamp()+interval '1 hour' WHERE account_id=$1`,
      [f.admission.account.id],
    );
    const specialty = await f.db.prisma.specialty.findUniqueOrThrow({
      where: { id: f.draft.specialtyId },
    });
    const url =
      '/admin/reports/referrals?from=2026-12-01&to=2026-12-01&origin=' +
      origin.code +
      '&specialty=' +
      specialty.code;
    const control = await f.db.pool.query<{ state: string; total: number }>(
      'SELECT state,count(*)::int total FROM referrals WHERE origin_id=$1 GROUP BY state',
      [origin.id],
    );
    const summary = (await f.admission.get(url).expect(200)).body.report.referrals.values;
    expect(summary.states).toEqual(
      Object.fromEntries(control.rows.map(({ state, total }) => [state, total])),
    );
    expect(summary.states).toEqual({
      RECEIVED: 1,
      IN_REVIEW: 1,
      OBSERVED: 1,
      ACCEPTED: 1,
      REJECTED: 1,
      CLOSED: 1,
    });
    expect(summary).toMatchObject({
      total: 6,
      historicallyScheduledReferrals: 1,
      historicallyCommittedAppointments: 2,
      activeConfirmedReferrals: 0,
    });

    const client = await f.connect();
    await client.query('BEGIN');
    try {
      await client.query(
        `WITH samples AS (
          SELECT gen_random_uuid() AS id, gen_random_uuid() AS revision, tag, at
          FROM (VALUES ('BEFORE', '2026-12-02T04:59:59.999999Z'::timestamptz),
                       ('AFTER', '2026-12-02T05:00:00.000000Z'::timestamptz)) boundary(tag, at)
        ), receipts AS (
          INSERT INTO referrals
            (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id)
          SELECT id, $1, 'SYN-MIDNIGHT-'||tag, $2, $3, $4, at, revision FROM samples
          RETURNING id, received_at, current_revision_id
        ), revisions AS (
          INSERT INTO referral_revisions
            (id, referral_id, ordinal, recorded_by, recorded_at, issue_date, requested_specialty_id, source_ref, source_received_at)
          SELECT current_revision_id,id,1,$5,received_at,'2026-12-01',$6,'SYN-SOURCE-001',received_at
          FROM receipts RETURNING id, referral_id, recorded_at
        )
        INSERT INTO referral_events
          (id,referral_id,sequence,revision_id,actor_account_id,to_state,action,occurred_at,correlation_id)
        SELECT gen_random_uuid(),referral_id,1,id,$5,'RECEIVED','RECEIVE',recorded_at,gen_random_uuid()
        FROM revisions`,
        [
          origin.id,
          hra.id,
          subject.hospitalRecordId,
          origin.label,
          f.admission.account.id,
          specialty.id,
        ],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    const firstDay = await f.admission.get(url).expect(200);
    expect(firstDay.body.report.referrals.values.total).toBe(7);
    const secondDay = await f.admission.get(url.replaceAll('2026-12-01', '2026-12-02')).expect(200);
    expect(secondDay.body.report.referrals.values.total).toBe(1);

    await client.query('BEGIN');
    try {
      await client.query(
        `
        WITH source AS MATERIALIZED (SELECT gen_random_uuid() AS id, gen_random_uuid() AS revision, i FROM generate_series(1,10001) i)
        INSERT INTO referrals (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id)
        SELECT id,$1,'SYN-LIMIT-'||i,$2,$3,$4,'2026-12-01T14:00Z',revision FROM source`,
        [origin.id, hra.id, subject.hospitalRecordId, origin.label],
      );
      await client.query(
        `INSERT INTO referral_revisions (id,referral_id,ordinal,recorded_by,recorded_at,issue_date,requested_specialty_id,source_ref,source_received_at)
        SELECT current_revision_id,id,1,$1,received_at,'2026-12-01',$2,'SYN-SOURCE-001',received_at FROM referrals WHERE folio LIKE 'SYN-LIMIT-%'`,
        [f.admission.account.id, specialty.id],
      );
      await client.query(
        `INSERT INTO referral_events (id,referral_id,sequence,revision_id,actor_account_id,to_state,action,occurred_at,correlation_id)
        SELECT gen_random_uuid(),id,1,current_revision_id,$1,'RECEIVED','RECEIVE',received_at,gen_random_uuid()
        FROM referrals WHERE folio LIKE 'SYN-LIMIT-%'`,
        [f.admission.account.id],
      );
      await client.query('COMMIT');
    } catch (cause) {
      await client.query('ROLLBACK');
      throw cause;
    }
    const limited = await f.admission.get(url).expect(422);
    expect(limited.body).toMatchObject({ code: 'REPORT_LIMIT_EXCEEDED' });
    expect(limited.body).not.toHaveProperty('report');
  } finally {
    await f.dispose();
  }
}, 60_000);

it('counts canonical booked and unbooked referrals at the same cut without exposing their identities', async () => {
  const f = await createReferredBookingFixture();
  try {
    const book = await f.book('REPORT-HRA-WITH-BOOKING');
    await f.accepted('REPORT-HRA-UNBOOKED', f.other.account.id);
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: f.admission.account.id,
        establishmentId: hra.id,
        action: 'referrals_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    await f.db.pool.query(
      `UPDATE sessions SET idle_expires_at=clock_timestamp()+interval '30 minutes',
      absolute_expires_at=clock_timestamp()+interval '1 hour' WHERE account_id=$1`,
      [f.admission.account.id],
    );
    const control = await f.db.pool.query<{ expected: number }>(
      "SELECT count(*)::int AS expected FROM referrals WHERE state='ACCEPTED'",
    );
    const received = await f.admission
      .get('/admin/reports/referrals?from=2026-12-01&to=2026-12-01&state=ACCEPTED')
      .expect(200);
    expect(received.body.report.referrals.values).toMatchObject({
      total: control.rows[0]!.expected,
      states: { ACCEPTED: 2 },
      historicallyScheduledReferrals: 1,
      historicallyCommittedAppointments: 1,
      activeConfirmedReferrals: 1,
      pendingReferrals: 0,
      inconsistentReferrals: 0,
      attempts: { COMMITTED: 1, PENDING: 0, NOT_COMMITTED: 0 },
    });
    expect(received.text).not.toContain(book.id);
    expect(received.text).not.toContain(book.appointmentId);
    expect(received.text).not.toContain('REPORT-HRA-');
    expect(await f.db.prisma.referralSchedulingAttempt.count()).toBe(1);
    const attempt = await f.db.prisma.referralSchedulingAttempt.findFirstOrThrow({
      where: { referralId: book.id },
    });
    const planned = {
      referralId: book.id,
      grantId: attempt.grantId,
      actorAccountId: attempt.actorAccountId,
      requestedVersion: attempt.requestedVersion,
      intentDigest: attempt.intentDigest,
      openedAt: new Date(),
    };
    const rejected = await f.db.prisma.referralSchedulingAttempt.create({
      data: { ...planned, keyDigest: '1'.repeat(64) },
    });
    await f.db.prisma.referralSchedulingAttempt.update({
      where: { id: rejected.id },
      data: { status: 'NOT_COMMITTED', resolvedAt: new Date() },
    });
    await f.db.prisma.referralSchedulingAttempt.create({
      data: { ...planned, keyDigest: '2'.repeat(64) },
    });
    const pending = await f.admission
      .get('/admin/reports/referrals?from=2026-12-01&to=2026-12-01&state=ACCEPTED')
      .expect(200);
    expect(pending.body.report.referrals.values).toMatchObject({
      historicallyScheduledReferrals: 1,
      activeConfirmedReferrals: 1,
      pendingReferrals: 1,
      attempts: { PENDING: 1, COMMITTED: 1, NOT_COMMITTED: 1 },
    });
    const before = await f.db.prisma.appointmentReceipt.count();
    // Inject inconsistency into this disposable TEST database and restore its immutable trigger.
    await f.db.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`ALTER TABLE appointment_receipts DISABLE TRIGGER appointment_receipt_immutable`;
      await tx.appointmentReceipt.updateMany({
        where: {
          actorAccountId: attempt.actorAccountId,
          keyDigest: attempt.keyDigest,
          operation: 'scheduleReferredAppointment',
        },
        data: { resultProjection: { synthetic: 'inconsistent-evidence' } },
      });
      await tx.$executeRaw`ALTER TABLE appointment_receipts ENABLE TRIGGER appointment_receipt_immutable`;
    });
    const inconsistent = await f.admission
      .get('/admin/reports/referrals?from=2026-12-01&to=2026-12-01&state=ACCEPTED')
      .expect(200);
    expect(inconsistent.body.report.referrals.values).toMatchObject({
      historicallyScheduledReferrals: 0,
      historicallyCommittedAppointments: 0,
      activeConfirmedReferrals: 0,
      inconsistentReferrals: 1,
      attempts: { COMMITTED: 1 },
    });
    expect(await f.db.prisma.referralSchedulingAttempt.count()).toBe(3);
    expect(await f.db.prisma.appointmentReceipt.count()).toBe(before);
  } finally {
    await f.dispose();
  }
}, 60_000);
