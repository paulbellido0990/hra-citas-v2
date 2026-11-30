import { randomUUID } from 'node:crypto';
import { seedSyntheticReferralOrigins } from '../../prisma/seeds/synthetic.seed.js';
import { publishedAppointmentFixture } from './appointments-fixture.js';
import { createReferralsTestDatabase } from './referrals-fixture.js';
import { schedulingActor } from './scheduling-http-fixture.js';

export async function createReferredBookingFixture() {
  const db = await createReferralsTestDatabase();
  try {
    const f = await publishedAppointmentFixture(db);
    const prisma = db.db.prisma;
    await seedSyntheticReferralOrigins(prisma);
    await db.grantReferralScope(f.admission.account.id, [
      'read_work',
      'receive',
      'schedule',
      'record_return',
      'close',
    ]);
    const reviewer = await schedulingActor(f.app, 'ADMISION_HRA');
    await db.grantReferralScope(reviewer.account.id, ['read_work', 'start_review', 'decide']);
    const recipient = await schedulingActor(f.app, 'ADMISION_HRA');
    await db.grantReferralScope(recipient.account.id, ['read_work', 'schedule']);
    const slots = await f.patient.get(f.path).expect(200);
    const slot = slots.body.items[0];
    const origin = await prisma.referralOrigin.findFirstOrThrow();
    async function accepted(folio: string, accountId = f.patient.account.id) {
      const link = await prisma.accountHospitalLink.findUniqueOrThrow({ where: { accountId } });
      const { body } = await f.admission
        .send(
          'post',
          '/admin/referrals',
          {
            originId: origin.id,
            folio,
            patientId: link.hospitalRecordId,
            issueDate: '2026-12-01',
            requestedSpecialtyId: f.draft.specialtyId,
            sourceRef: 'SYN-SOURCE-001',
            sourceReceivedAt: f.clock.now().toISOString(),
          },
          randomUUID(),
        )
        .expect(201);
      const id = String(body.referralId);
      const root = '/admin/referrals/' + id;
      await reviewer
        .send('post', root + '/start-review', { expectedVersion: 1 }, randomUUID())
        .expect(200);
      await reviewer
        .send(
          'post',
          root + '/decide',
          {
            expectedVersion: 2,
            decision: 'ACCEPT',
            reasonCode: 'ADMINISTRATIVE_REQUIREMENTS_MET',
          },
          randomUUID(),
        )
        .expect(200);
      return { id, root, own: '/referrals/' + id, version: 3, patientId: link.hospitalRecordId };
    }
    async function book(folio: string) {
      const referral = await accepted(folio);
      const options = await f.patient
        .get(referral.own + '/scheduling-options?expectedVersion=3')
        .expect(200);
      const grant = await f.patient
        .send(
          'post',
          referral.own + '/scheduling-grants',
          {
            expectedVersion: 3,
            recipientOption: options.body.items[0].recipientOption,
            targetSlotId: slot.id,
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201);
      const saved = await prisma.assistanceGrant.findUniqueOrThrow({
        where: { id: grant.body.grantId },
      });
      const employee = saved.employeeAccountId === f.admission.account.id ? f.admission : recipient;
      const confirmed = await employee
        .send(
          'post',
          referral.root + '/schedule',
          {
            expectedVersion: 3,
            grantId: saved.id,
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201);
      return {
        ...referral,
        appointmentId: String(confirmed.body.appointmentId),
        ticketId: String(confirmed.body.ticketId),
        version: 4,
      };
    }
    async function outcome(appointmentId: string, result: 'ATTENDED' | 'NO_SHOW') {
      await prisma.outcomeScope.create({
        data: {
          employeeAccountId: f.admission.account.id,
          scheduleId: f.draft.id,
          fixtureRef: 'REFERRAL_TEST',
        },
      });
      f.clock.set(new Date(result === 'ATTENDED' ? slot.startsAt : slot.endsAt).toISOString());
      await prisma.session.updateMany({
        where: {
          accountId: { in: [f.admission.account.id, f.patient.account.id, recipient.account.id] },
        },
        data: { idleExpiresAt: new Date(f.clock.now().getTime() + 10 * 60_000) },
      });
      await f.admission.refreshCsrf();
      await recipient.refreshCsrf();
      return f.admission
        .send(
          'post',
          '/admin/appointments/' + appointmentId + '/outcome',
          {
            expectedVersion: 1,
            confirmed: true,
            result,
            reasonCode: result === 'ATTENDED' ? 'ATTENDANCE_CONFIRMED' : 'ABSENCE_CONFIRMED',
          },
          randomUUID(),
        )
        .expect(200);
    }
    return { ...db, ...f, reviewer, recipient, slot, accepted, book, outcome };
  } catch (cause) {
    await db.dispose();
    throw cause;
  }
}
