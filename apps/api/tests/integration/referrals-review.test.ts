import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { deriveAdvisoryLockKey } from '../../src/shared/http/idempotency.middleware.js';
import { queryOne, waitForBlockedTransactions } from './appointments-fixture.js';
import { createReferralHttpFixture } from './referrals-fixture.js';

let fixture: Awaited<ReturnType<typeof createReferralHttpFixture>>;
beforeAll(async () => {
  fixture = await createReferralHttpFixture();
}, 45_000);
afterAll(async () => {
  await fixture?.dispose();
});
const reason = {
  ACCEPT: 'ADMINISTRATIVE_REQUIREMENTS_MET',
  REJECT: 'ADMINISTRATIVE_REQUIREMENTS_NOT_MET',
} as const;

async function prepareReview(folio: string) {
  const preparer = await fixture.employee([
    'receive',
    'start_review',
    'observe',
    'correct',
    'resubmit',
    'decide',
  ]);
  const evaluator = await fixture.employee(['start_review', 'observe', 'decide', 'read_work']);
  const intake = fixture.intake(folio);
  const { body } = await preparer
    .send('post', '/admin/referrals', intake, randomUUID())
    .expect(201);
  return {
    preparer,
    evaluator,
    intake,
    id: String(body.referralId),
    root: '/admin/referrals/' + body.referralId,
  };
}

it('segregates the preparing actor and preserves identity-error evidence and history', async () => {
  const { preparer, evaluator, root, id, intake } = await prepareReview('SYN-SEPARATION');
  const post = (worker: typeof preparer, path: string, body: object) =>
    worker.send('post', root + '/' + path, body, randomUUID());
  await post(preparer, 'start-review', { expectedVersion: 1 }).expect(403);
  await post(evaluator, 'start-review', { expectedVersion: 1 }).expect(200);
  await post(preparer, 'observe', { expectedVersion: 2, reasonCode: 'IDENTITY_ERROR' }).expect(403);
  await post(preparer, 'decide', {
    expectedVersion: 2,
    decision: 'REJECT',
    reasonCode: reason.REJECT,
  }).expect(403);
  await post(evaluator, 'observe', { expectedVersion: 2, reasonCode: 'IDENTITY_ERROR' }).expect(
    200,
  );
  await post(preparer, 'resubmit', { expectedVersion: 3 }).expect(409);
  const record = await fixture.db.prisma.referral.findUniqueOrThrow({
    where: { id },
    include: { events: { orderBy: { sequence: 'asc' } }, revisions: true },
  });
  expect(record).toMatchObject({
    state: 'OBSERVED',
    version: 3,
    identityError: true,
    patientId: intake.patientId,
    originId: intake.originId,
    folio: intake.folio,
  });
  expect(record.events.map(({ action }) => action)).toEqual(['RECEIVE', 'START_REVIEW', 'OBSERVE']);
  expect(record.revisions).toHaveLength(1);
});

it.each(['ACCEPT', 'REJECT'] as const)(
  'serializes %s first and never creates a booking or a slot',
  async (winner) => {
    const { evaluator, root, id } = await prepareReview('SYN-DECISION-' + winner);
    const other = await fixture.employee(['decide']);
    await evaluator
      .send('post', root + '/start-review', { expectedVersion: 1 }, randomUUID())
      .expect(200);
    const losingDecision = winner === 'ACCEPT' ? 'REJECT' : 'ACCEPT';
    const losingKey = randomUUID();
    const lock = deriveAdvisoryLockKey(other.account.id, 'decideReferral', losingKey);
    const blocker = await fixture.connect();
    const observer = await fixture.connect();
    const appointmentCount = await fixture.db.prisma.appointment.count();
    const slotCount = await fixture.db.prisma.availabilitySlot.count();
    const { pid } = await queryOne<{ pid: number }>(blocker, 'SELECT pg_backend_pid() AS pid');
    await blocker.query('BEGIN');
    await blocker.query('SELECT pg_advisory_xact_lock($1::bigint)', [lock]);
    const loser = other
      .send(
        'post',
        root + '/decide',
        { expectedVersion: 2, decision: losingDecision, reasonCode: reason[losingDecision] },
        losingKey,
      )
      .then((response) => response);
    try {
      await waitForBlockedTransactions(observer, pid, 1);
      await evaluator
        .send(
          'post',
          root + '/decide',
          { expectedVersion: 2, decision: winner, reasonCode: reason[winner] },
          randomUUID(),
        )
        .expect(200);
    } finally {
      await blocker.query('ROLLBACK');
    }
    expect((await loser).status).toBe(409);
    const record = await fixture.db.prisma.referral.findUniqueOrThrow({
      where: { id },
      include: { events: true },
    });
    expect(record.state).toBe(winner === 'ACCEPT' ? 'ACCEPTED' : 'REJECTED');
    expect(
      record.events.filter(({ action }) => action === 'ACCEPT' || action === 'REJECT'),
    ).toHaveLength(1);
    expect(await fixture.db.prisma.appointment.count()).toBe(appointmentCount);
    expect(await fixture.db.prisma.availabilitySlot.count()).toBe(slotCount);
  },
  12_000,
);

it('denies a decision whose grant is revoked during an observable idempotency lock wait', async () => {
  const { evaluator, root, id } = await prepareReview('SYN-DECISION-REVOKE');
  await evaluator
    .send('post', root + '/start-review', { expectedVersion: 1 }, randomUUID())
    .expect(200);
  const key = randomUUID();
  const lock = deriveAdvisoryLockKey(evaluator.account.id, 'decideReferral', key);
  const blocker = await fixture.connect();
  const observer = await fixture.connect();
  const { pid } = await queryOne<{ pid: number }>(blocker, 'SELECT pg_backend_pid() AS pid');
  await blocker.query('BEGIN');
  await blocker.query('SELECT pg_advisory_xact_lock($1::bigint)', [lock]);
  const decision = evaluator
    .send(
      'post',
      root + '/decide',
      { expectedVersion: 2, decision: 'ACCEPT', reasonCode: reason.ACCEPT },
      key,
    )
    .then((response) => response);
  try {
    await waitForBlockedTransactions(observer, pid, 1);
    await observer.query('BEGIN');
    await observer.query('SELECT id FROM digital_accounts WHERE id=$1 FOR UPDATE', [
      evaluator.account.id,
    ]);
    await observer.query(
      "UPDATE referral_scopes SET revoked_at=clock_timestamp() WHERE account_id=$1 AND action='decide'",
      [evaluator.account.id],
    );
    await observer.query('COMMIT');
  } finally {
    await blocker.query('ROLLBACK');
  }
  expect((await decision).status).toBe(403);
  expect((await fixture.db.prisma.referral.findUniqueOrThrow({ where: { id } })).state).toBe(
    'IN_REVIEW',
  );
}, 12_000);

it('preserves assessment and records failure independently when decision audit is rejected', async () => {
  const { evaluator, root, id } = await prepareReview('SYN-DECISION-ROLLBACK');
  await evaluator
    .send('post', root + '/start-review', { expectedVersion: 1 }, randomUUID())
    .expect(200);
  const client = await fixture.connect();
  await client.query(`
    CREATE FUNCTION forbid_test_referral_success() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.action = 'REFERRAL_ACCEPTED' AND NEW.outcome = 'SUCCESS' THEN
        RAISE EXCEPTION 'synthetic audit fault';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER forbid_test_referral_success BEFORE INSERT ON security_audit_logs
      FOR EACH ROW EXECUTE FUNCTION forbid_test_referral_success();
  `);
  try {
    const reply = await evaluator
      .send(
        'post',
        root + '/decide',
        { expectedVersion: 2, decision: 'ACCEPT', reasonCode: reason.ACCEPT },
        randomUUID(),
      )
      .expect(500);
    const prisma = fixture.db.prisma;
    expect(await prisma.referral.findUniqueOrThrow({ where: { id } })).toMatchObject({
      state: 'IN_REVIEW',
      version: 2,
    });
    expect(await prisma.referralEvent.count({ where: { referralId: id, action: 'ACCEPT' } })).toBe(
      0,
    );
    expect(
      await prisma.referralReceipt.count({ where: { targetId: id, operation: 'decideReferral' } }),
    ).toBe(0);
    expect(
      await prisma.securityAuditLog.findMany({
        where: { correlationId: String(reply.headers['x-correlation-id']) },
        select: { outcome: true, action: true },
      }),
    ).toEqual([{ outcome: 'FAILED', action: 'REFERRAL_ACCEPTED' }]);
  } finally {
    await client.query(
      'DROP TRIGGER forbid_test_referral_success ON security_audit_logs; DROP FUNCTION forbid_test_referral_success()',
    );
  }
});
