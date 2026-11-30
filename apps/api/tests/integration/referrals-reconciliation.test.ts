import { terminalAppointmentForReturn } from '../../src/modules/referrals/referral-return.service.js';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import {
  readAttempt,
  scheduleReferral,
} from '../../src/modules/referrals/referral-scheduling.service.js';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';
import { runWithCorrelationId } from '../../src/shared/observability/correlation.js';
import { queryOne, waitForBlockedTransactions } from './appointments-fixture.js';

let f: Awaited<ReturnType<typeof createReferredBookingFixture>>;
function gate<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}
afterEach(async () => {
  await f?.dispose();
});

async function prepare() {
  f = await createReferredBookingFixture();
  const ref = await f.accepted('SYN-RECONCILE');
  const options = await f.patient
    .get(ref.own + '/scheduling-options?expectedVersion=3')
    .expect(200);
  const grant = await f.patient
    .send(
      'post',
      ref.own + '/scheduling-grants',
      {
        expectedVersion: 3,
        recipientOption: options.body.items[0].recipientOption,
        targetSlotId: f.slot.id,
        confirmed: true,
      },
      randomUUID(),
    )
    .expect(201);
  const saved = await f.db.prisma.assistanceGrant.findUniqueOrThrow({
    where: { id: grant.body.grantId },
  });
  const receiver = saved.employeeAccountId === f.admission.account.id ? f.admission : f.recipient;
  const other = receiver === f.admission ? f.recipient : f.admission;
  const actor = await f.app.services.sessionService.validateSession({
    rawToken: receiver.cookie.slice('hra_sid='.length),
  });
  if (!actor.valid) throw new Error('Expected synthetic MFA session.');
  const input = { expectedVersion: 3, grantId: saved.id, confirmed: true as const };
  return { ref, receiver, other, actor: { session: actor.session }, input };
}

it('resolves an abandoned durable admission before the late executor and gates own projections', async () => {
  const { ref, actor, receiver, other, input } = await prepare();
  const key = randomUUID();
  const attempt = gate<string>();
  const release = gate<void>();
  const late = runWithCorrelationId(randomUUID(), () =>
    scheduleReferral({
      prisma: f.db.prisma,
      audit: new AuditRepository(f.db.prisma),
      actor,
      referralId: ref.id,
      input,
      key,
      clock: f.clock.now,
      afterAdmission: async (id) => {
        attempt.resolve(id);
        await release.promise;
      },
    }),
  );
  const observed = late.then(
    () => null,
    (error: unknown) => error,
  );
  try {
    const id = await Promise.race([
      attempt.promise,
      late.then(() => {
        throw new Error('Expected a paused executor');
      }),
    ]);
    const sql = await f.connect();
    await expect(
      sql.query(
        `
      INSERT INTO referral_scheduling_attempts(id,referral_id,actor_account_id,grant_id,requested_version,key_digest,intent_digest,opened_at)
      SELECT gen_random_uuid(),referral_id,actor_account_id,grant_id,requested_version,repeat('f',64),intent_digest,opened_at
      FROM referral_scheduling_attempts WHERE id=$1
    `,
        [id],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    expect((await f.patient.get(ref.own).expect(200)).body).toMatchObject({
      state: 'ACCEPTED',
      programming: 'PENDING_VERIFICATION',
      appointmentId: null,
      ticketId: null,
    });
    await receiver.send('post', ref.root + '/schedule', input, randomUUID()).expect(409);
    const res = await other
      .send('post', ref.root + '/scheduling-attempts/' + id + '/reconcile', {}, randomUUID())
      .expect(200);
    expect(res.body).toMatchObject({ status: 'NOT_COMMITTED' });
  } finally {
    release.resolve();
  }
  expect(await observed).toMatchObject({
    statusCode: 409,
    code: 'APPOINTMENT_INTENT_NOT_COMMITTED',
  });
  expect(await f.db.prisma.appointment.count()).toBe(0);
  await receiver.send('post', ref.root + '/schedule', input, randomUUID()).expect(201);
}, 25_000);

it('reconciles to COMMITTED after waiting for an executor and recovers the discarded response', async () => {
  const { ref, actor, receiver, other, input } = await prepare();
  const audit = new AuditRepository(f.db.prisma);
  const release = gate<void>();
  const inside = gate<number>();
  const original = audit.recordSuccessInTransaction.bind(audit);
  vi.spyOn(audit, 'recordSuccessInTransaction').mockImplementationOnce(async (tx, data) => {
    const rows = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
    inside.resolve(rows[0].pid);
    await release.promise;
    return original(tx, data);
  });
  const key = randomUUID();
  const booking = runWithCorrelationId(randomUUID(), () =>
    scheduleReferral({
      prisma: f.db.prisma,
      audit,
      actor,
      referralId: ref.id,
      input,
      key,
      clock: f.clock.now,
    }),
  );
  void booking.catch(() => undefined);
  let resolution;
  try {
    const pid = await Promise.race([
      inside.promise,
      booking.then(() => {
        throw new Error('Expected the live executor barrier.');
      }),
    ]);
    const observer = await f.connect();
    const { id } = await queryOne<{ id: string }>(
      observer,
      'SELECT id FROM referral_scheduling_attempts WHERE referral_id=$1',
      [ref.id],
    );
    resolution = other
      .send('post', ref.root + '/scheduling-attempts/' + id + '/reconcile', {}, randomUUID())
      .then((response) => response);
    await waitForBlockedTransactions(observer, pid, 1);
  } finally {
    release.resolve();
  }
  await booking; // Treat its returned body as lost by the caller.
  expect(await resolution).toMatchObject({ status: 200, body: { status: 'COMMITTED' } });
  const recovered = await receiver.send('post', ref.root + '/schedule', input, key).expect(201);
  expect(recovered.headers['idempotency-replayed']).toBe('true');
  expect(await f.db.prisma.appointment.count()).toBe(1);
  expect(await f.db.prisma.appointmentTicket.count()).toBe(1);
}, 25_000);

it('rejects a controlled incompatible committed receipt without modifying physical history', async () => {
  const { ref, receiver, input } = await prepare();
  const key = randomUUID();
  const confirmed = (await receiver.send('post', ref.root + '/schedule', input, key).expect(201))
    .body;
  const prisma = f.db.prisma;
  const received = await prisma.appointmentReceipt.findFirstOrThrow({
    where: { actorAccountId: receiver.account.id, operation: 'scheduleReferredAppointment' },
  });
  await prisma.$transaction(async (tx) => {
    const readOnlyProjection = new Proxy(tx, {
      get(target, property, receiver) {
        if (property === 'appointmentReceipt')
          return {
            findUnique: async () => ({
              ...received,
              resultProjection: { ...confirmed, ticketId: randomUUID() },
            }),
          };
        return Reflect.get(target, property, receiver);
      },
    });
    await expect(
      readAttempt(readOnlyProjection, ref.id, confirmed.attemptId),
    ).rejects.toMatchObject({ statusCode: 409, code: 'REFERRAL_EVIDENCE_INCONSISTENT' });
    await expect(terminalAppointmentForReturn(readOnlyProjection, ref.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'REFERRAL_EVIDENCE_INCONSISTENT',
    });
    const missingAttempt = new Proxy(tx, {
      get(target, property, receiver) {
        if (property === 'referralSchedulingAttempt') return { findMany: async () => [] };
        return Reflect.get(target, property, receiver);
      },
    });
    await expect(terminalAppointmentForReturn(missingAttempt, ref.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'REFERRAL_EVIDENCE_INCONSISTENT',
    });
  });
  expect(
    await prisma.referralSchedulingAttempt.findUniqueOrThrow({
      where: { id: confirmed.attemptId },
    }),
  ).toMatchObject({
    status: 'COMMITTED',
    appointmentId: confirmed.appointmentId,
  });
  expect(await prisma.appointmentTicket.count()).toBe(1);
  expect(await prisma.appointment.count()).toBe(1);
}, 25_000);

it('keeps failed commit evidence pending and lets a different authorized actor reconcile after revocation', async () => {
  const { ref, receiver, other, input } = await prepare();
  const connection = await f.connect();
  await connection.query(`
    CREATE FUNCTION fail_referred_booking_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.action='REFERRAL_SCHEDULED' AND NEW.outcome='SUCCESS' THEN
        RAISE EXCEPTION 'synthetic audit failure';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fail_referred_booking_audit BEFORE INSERT ON security_audit_logs
      FOR EACH ROW EXECUTE FUNCTION fail_referred_booking_audit();
  `);
  const key = randomUUID();
  const response = await receiver.send('post', ref.root + '/schedule', input, key).expect(503);
  expect(response.body.code).toBe('REFERRAL_RESULT_UNCERTAIN');
  const prisma = f.db.prisma;
  const pending = await prisma.referralSchedulingAttempt.findFirstOrThrow({
    where: { referralId: ref.id },
  });
  expect(pending.status).toBe('PENDING');
  expect(await prisma.appointment.count()).toBe(0);
  expect(
    await prisma.assistanceGrant.findUniqueOrThrow({ where: { id: input.grantId } }),
  ).toMatchObject({ consumedAt: null });
  expect(
    (await receiver.send('post', ref.root + '/schedule', input, key).expect(202)).body,
  ).toMatchObject({ attemptId: pending.id, status: 'PENDING' });
  expect(
    (await receiver.send('post', ref.root + '/schedule', input, randomUUID()).expect(409)).body
      .code,
  ).toBe('REFERRAL_SCHEDULING_PENDING');
  await prisma.referralScope.updateMany({
    where: { accountId: receiver.account.id, action: 'schedule' },
    data: { revokedAt: f.clock.now() },
  });
  await receiver.send('post', ref.root + '/schedule', input, key).expect(403);
  await other
    .send('post', ref.root + '/scheduling-attempts/' + pending.id + '/reconcile', {}, randomUUID())
    .expect(200);
  expect(
    await prisma.referralSchedulingAttempt.findUniqueOrThrow({ where: { id: pending.id } }),
  ).toMatchObject({ status: 'NOT_COMMITTED', appointmentId: null });
  expect(
    await prisma.appointmentReceipt.count({ where: { operation: 'scheduleReferredAppointment' } }),
  ).toBe(0);
}, 25_000);
