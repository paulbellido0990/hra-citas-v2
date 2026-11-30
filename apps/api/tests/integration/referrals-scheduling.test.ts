import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';
import { expectReferralResponse } from '../contract/referrals-openapi-contract.js';

let fixture: Awaited<ReturnType<typeof createReferredBookingFixture>>;
beforeAll(async () => {
  fixture = await createReferredBookingFixture();
}, 45_000);
afterAll(async () => await fixture?.dispose());

it('projects a verified booking only after a scoped confirmation with a durable receipt', async () => {
  const ref = await fixture.accepted('SYN-REFERRED-INTEGRATION');
  const { patient, admission, recipient, slot } = fixture;
  const initial = await patient.get(ref.own).expect(200);
  expect(initial.body).toMatchObject({
    state: 'ACCEPTED',
    programming: 'NOT_SCHEDULED',
    appointmentId: null,
  });
  const { body: options } = await patient
    .get(ref.own + '/scheduling-options?expectedVersion=3')
    .expect(200);
  const { body: grant } = await patient
    .send(
      'post',
      ref.own + '/scheduling-grants',
      {
        expectedVersion: 3,
        recipientOption: options.items[0].recipientOption,
        targetSlotId: slot.slotId ?? slot.id,
        confirmed: true,
      },
      randomUUID(),
    )
    .expect(201);
  const found = await admission.get('/admin/referrals/assigned-scheduling-grants').expect(200);
  const receiver = found.body.items.length ? admission : recipient;
  const originalKey = randomUUID();
  const intent = { expectedVersion: 3, grantId: grant.grantId, confirmed: true };
  const { body: confirmed } = await receiver
    .send('post', ref.root + '/schedule', intent, originalKey)
    .expect(201);
  const own = await patient.get(ref.own).expect(200);
  expect(own.body).toMatchObject({
    programming: 'CONFIRMED',
    appointmentId: confirmed.appointmentId,
    ticketId: confirmed.ticketId,
  });
  const prisma = fixture.db.prisma;
  expect(
    await prisma.appointment.findUniqueOrThrow({ where: { id: confirmed.appointmentId } }),
  ).toHaveProperty('referralId', ref.id);
  expect(
    await prisma.appointmentOccupancy.count({ where: { appointmentId: confirmed.appointmentId } }),
  ).toBe(1);
  expect(
    await prisma.appointmentTicket.count({
      where: { assignment: { appointmentId: confirmed.appointmentId } },
    }),
  ).toBe(1);
  expect(
    await prisma.appointmentReceipt.count({
      where: { actorAccountId: receiver.account.id, operation: 'scheduleReferredAppointment' },
    }),
  ).toBe(1);
  expect(
    await prisma.referralEvent.count({ where: { referralId: ref.id, action: 'SCHEDULE' } }),
  ).toBe(1);
  expect(
    await prisma.assistanceGrant.findUniqueOrThrow({ where: { id: grant.grantId } }),
  ).toHaveProperty('resultAppointmentId', confirmed.appointmentId);
  const replay = await receiver
    .send('post', ref.root + '/schedule', intent, originalKey)
    .expect(201);
  expect(replay.body).toEqual(confirmed);
  expect(replay.headers['idempotency-replayed']).toBe('true');
  const summaries = await patient.get('/appointments/' + confirmed.appointmentId).expect(200);
  expect(summaries.body).toHaveProperty('appointment.modality', 'REFERRED');
  await patient
    .send(
      'post',
      '/appointments/' + confirmed.appointmentId + '/cancel',
      {
        expectedVersion: 1,
        confirmed: true,
      },
      randomUUID(),
    )
    .expect(200);
  const cancelled = await patient.get(ref.own).expect(200);
  expect(cancelled.body).toMatchObject({
    state: 'ACCEPTED',
    programming: 'CANCELLED',
    appointmentId: confirmed.appointmentId,
    ticketId: confirmed.ticketId,
  });
  const renewedOptions = await patient
    .get(ref.own + '/scheduling-options?expectedVersion=4')
    .expect(200);
  const nextGrant = await patient
    .send(
      'post',
      ref.own + '/scheduling-grants',
      {
        expectedVersion: 4,
        recipientOption: renewedOptions.body.items[0].recipientOption,
        targetSlotId: slot.id,
        confirmed: true,
      },
      randomUUID(),
    )
    .expect(201);
  const newGrant = await prisma.assistanceGrant.findUniqueOrThrow({
    where: { id: nextGrant.body.grantId },
  });
  const nextReceiver = newGrant.employeeAccountId === admission.account.id ? admission : recipient;
  const replacement = await nextReceiver
    .send(
      'post',
      ref.root + '/schedule',
      {
        expectedVersion: 4,
        grantId: newGrant.id,
        confirmed: true,
      },
      randomUUID(),
    )
    .expect(201);
  expect(replacement.body.appointmentId).not.toBe(confirmed.appointmentId);
  expect(
    await prisma.appointment.findUniqueOrThrow({ where: { id: confirmed.appointmentId } }),
  ).toMatchObject({ state: 'CANCELLED', referralId: ref.id });
  expect(
    await prisma.appointment.count({ where: { referralId: ref.id, state: 'CONFIRMED' } }),
  ).toBe(1);
  expect(
    await prisma.appointmentTicket.count({
      where: { assignment: { appointment: { referralId: ref.id } } },
    }),
  ).toBe(2);
});

it('rejects a revoked recipient during issue or consumption and denies the generic assisted confirmation', async () => {
  const ref = await fixture.accepted('SYN-REFERRED-REVOCATION', fixture.other.account.id);
  const { other, slot, admission, recipient } = fixture;
  const optionsPath = ref.own + '/scheduling-options?expectedVersion=3';
  const { body } = await other.get(optionsPath).expect(200);
  const workers = [admission, recipient].sort((a, b) => a.account.id.localeCompare(b.account.id));
  const revoked = workers[0]!;
  const active = workers[1]!;
  const prisma = fixture.db.prisma;
  const setRevoked = (id: string) =>
    prisma.referralScope.updateMany({
      where: { accountId: id, action: 'schedule' },
      data: { revokedAt: fixture.clock.now() },
    });
  await setRevoked(revoked.account.id);
  const slotId = (await other.get(fixture.path).expect(200)).body.items.find(
    (available: { id: string }) => available.id !== slot.id,
  ).id;
  const payload = {
    expectedVersion: 3,
    recipientOption: body.items[0].recipientOption,
    targetSlotId: slotId,
    confirmed: true,
  };
  await other.send('post', ref.own + '/scheduling-grants', payload, randomUUID()).expect(404);
  const available = await other.get(optionsPath).expect(200);
  expect(available.body.items).toHaveLength(1);
  const grant = await other
    .send(
      'post',
      ref.own + '/scheduling-grants',
      {
        ...payload,
        recipientOption: available.body.items[0].recipientOption,
      },
      randomUUID(),
    )
    .expect(201);
  await active
    .send(
      'post',
      '/admin/appointments',
      { grantId: grant.body.grantId, confirmed: true },
      randomUUID(),
    )
    .expect(404);
  await setRevoked(active.account.id);
  await active
    .send(
      'post',
      ref.root + '/schedule',
      { expectedVersion: 3, grantId: grant.body.grantId, confirmed: true },
      randomUUID(),
    )
    .expect(403);
  expect((await other.get(optionsPath).expect(200)).body.items).toEqual([]);
  const revokedResponse = await other
    .send(
      'post',
      ref.own + '/scheduling-grants/' + grant.body.grantId + '/revoke',
      {},
      randomUUID(),
    )
    .expect(204);
  expectReferralResponse(
    'revokeOwnReferredSchedulingGrant',
    revokedResponse,
    204,
    String(revokedResponse.headers['x-correlation-id']),
  );
  expect(await prisma.appointment.count({ where: { referralId: ref.id } })).toBe(0);
});
