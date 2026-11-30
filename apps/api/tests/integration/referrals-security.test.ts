import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  seedSyntheticData,
  seedSyntheticReferralOrigins,
} from '../../prisma/seeds/synthetic.seed.js';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import type { Prisma } from '../../src/generated/prisma/client.js';
import type { AccessActor } from '../../src/modules/access-control/transactional-authz.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { enforceReferralBudget } from '../../src/modules/referrals/referral-authorization.js';
import { runReferralTransaction } from '../../src/modules/referrals/referral-transaction.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { createReferralsTestDatabase } from './referrals-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

let fixture: Awaited<ReturnType<typeof createReferralsTestDatabase>>;
let app: ReturnType<typeof createApp>;
let audit: AuditRepository;
let referral: string;
const correlationId = randomUUID();
const operation = 'startReferralReview';

beforeAll(async () => {
  fixture = await createReferralsTestDatabase();
  fixture.deploy();
  await seedSyntheticData(fixture.db.prisma);
  await seedSyntheticReferralOrigins(fixture.db.prisma);
  audit = new AuditRepository(fixture.db.prisma);
  app = createApp({
    db: fixture.db,
    logger: createLogger({ level: 'silent' }),
    env: parseEnv({
      ...process.env,
      DATABASE_URL: fixture.url,
      NODE_ENV: 'test',
      COOKIE_SECURE: 'false',
      WEB_BASE_URL: schedulingOrigin,
    }),
  });
  const clerk = await schedulingActor(app, 'ADMISION_HRA');
  const f = fixture.db.prisma;
  const [establishment, holder, service, origin] = await Promise.all([
    f.hraEstablishment.findFirstOrThrow(),
    f.hospitalRecord.findFirstOrThrow(),
    f.specialty.findFirstOrThrow(),
    f.referralOrigin.findFirstOrThrow(),
  ]);
  referral = randomUUID();
  const revision = randomUUID();
  const now = new Date();
  await f.$transaction(async (tx) => {
    await tx.referral.create({
      data: {
        id: referral,
        originId: origin.id,
        folio: 'SYN-SECURITY',
        establishmentId: establishment.id,
        patientId: holder.id,
        originLabelAtReceipt: origin.label,
        receivedAt: now,
        currentRevisionId: revision,
      },
    });
    await tx.referralRevision.create({
      data: {
        id: revision,
        referralId: referral,
        ordinal: 1,
        recordedBy: clerk.account.id,
        recordedAt: now,
        issueDate: now,
        requestedSpecialtyId: service.id,
        sourceRef: 'SYN-SOURCE-001',
        sourceReceivedAt: now,
      },
    });
    await tx.referralEvent.create({
      data: {
        referralId: referral,
        sequence: 1,
        revisionId: revision,
        actorAccountId: clerk.account.id,
        toState: 'RECEIVED',
        action: 'RECEIVE',
        occurredAt: now,
        correlationId,
      },
    });
  });
}, 45_000);

afterAll(async () => {
  await fixture?.dispose();
});

it('uses separate abuse budgets for each actor and referral operation', async () => {
  const first = await employee();
  const second = await employee();
  const store = app.services.abuseProtection;
  const max = parseEnv({ ...process.env, DATABASE_URL: fixture.url }).ABUSE_REGISTER_THRESHOLD;
  for (let attempt = 1; attempt < max; attempt++) {
    await enforceReferralBudget(store, first, 'receive', correlationId);
  }
  await expect(enforceReferralBudget(store, first, 'receive', correlationId)).rejects.toMatchObject(
    { statusCode: 429, retryAfterSeconds: expect.any(Number) },
  );
  await expect(
    enforceReferralBudget(store, first, 'schedule', correlationId),
  ).resolves.toBeUndefined();
  await expect(
    enforceReferralBudget(store, second, 'receive', correlationId),
  ).resolves.toBeUndefined();
});

async function employee(level?: 'MFA_PENDING' | 'MFA_VERIFIED') {
  const { cookie } = await schedulingActor(app, 'ADMISION_HRA', level);
  const result = await app.services.sessionService.validateSession({
    rawToken: cookie.split('=')[1]!,
  });
  if (!result.valid) throw new Error('Expected a valid synthetic employee session.');
  return { session: result.session };
}

async function review(
  actor: AccessActor,
  suppliedKey: string,
  mutate: (tx: Prisma.TransactionClient) => Promise<void>,
  target = referral,
) {
  return runReferralTransaction({
    prisma: fixture.db.prisma,
    audit,
    actor,
    correlationId,
    permission: { resource: 'referral', action: 'start_review' },
    operation,
    action: 'REFERRAL_REVIEW_STARTED',
    referralId: target,
    suppliedKey,
    intent: { referralId: target },
    mutate: async ({ tx }: { tx: Prisma.TransactionClient }) => {
      await mutate(tx);
      return { status: 200, body: { referralId: referral }, targetId: referral };
    },
  });
}

it('denies a worker with no individual scope and denies a pending MFA session', async () => {
  const authorized = await employee();
  const pending = await employee('MFA_PENDING');
  await fixture.grantReferralScope(pending.session.accountId, ['start_review']);
  const effect = vi.fn(async () => {});
  await expect(review(authorized, randomUUID(), effect)).rejects.toMatchObject({ statusCode: 403 });
  await expect(review(pending, randomUUID(), effect)).rejects.toMatchObject({
    statusCode: 401,
    code: 'MFA_REQUIRED',
  });
  expect(effect).not.toHaveBeenCalled();
});

it('rejects a missing object and denies a revoked session before consulting its receipt', async () => {
  const actor = await employee();
  await fixture.grantReferralScope(actor.session.accountId, ['start_review']);
  const effect = vi.fn(async () => {});
  await expect(review(actor, randomUUID(), effect, randomUUID())).rejects.toMatchObject({
    statusCode: 404,
  });
  const key = randomUUID();
  await review(actor, key, effect);
  await fixture.db.prisma.session.update({
    where: { id: actor.session.sessionId },
    data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'PASSWORD_RECOVERY' },
  });
  await expect(review(actor, key, effect)).rejects.toMatchObject({ statusCode: 401 });
  expect(effect).toHaveBeenCalledTimes(1);
});

it('rejects replay after revoking an individual grant and does not repeat the effect', async () => {
  const authorized = await employee();
  await fixture.grantReferralScope(authorized.session.accountId, ['start_review']);
  const effect = vi.fn(async () => {});
  const key = randomUUID();
  expect(await review(authorized, key, effect)).toMatchObject({ status: 200, replayed: false });
  expect(await review(authorized, key, effect)).toMatchObject({ status: 200, replayed: true });
  await fixture.db.prisma.referralScope.updateMany({
    where: { accountId: authorized.session.accountId },
    data: { revokedAt: new Date() },
  });
  await expect(review(authorized, key, effect)).rejects.toMatchObject({ statusCode: 403 });
  expect(effect).toHaveBeenCalledTimes(1);
});

it('rolls back the effect and durable receipt if success audit cannot be written', async () => {
  const authorized = await employee();
  await fixture.grantReferralScope(authorized.session.accountId, ['start_review']);
  const denial = vi
    .spyOn(audit, 'recordSuccessInTransaction')
    .mockRejectedValueOnce(new Error('Synthetic audit write failure'));
  const code = 'SYN-SECURITY-ROLLBACK';
  try {
    await expect(
      review(authorized, randomUUID(), async (tx) => {
        await tx.referralOrigin.create({ data: { code, label: 'Prueba transaccional' } });
      }),
    ).rejects.toMatchObject({ statusCode: 500 });
  } finally {
    denial.mockRestore();
  }
  const prisma = fixture.db.prisma;
  expect(await prisma.referralOrigin.count({ where: { code } })).toBe(0);
  expect(
    await prisma.referralReceipt.count({ where: { actorAccountId: authorized.session.accountId } }),
  ).toBe(0);
  expect(
    await prisma.securityAuditLog.findMany({
      where: { actorAccountId: authorized.session.accountId, correlationId },
      select: { outcome: true, metadata: true },
    }),
  ).toEqual([{ outcome: 'FAILED', metadata: { scope: 'referrals' } }]);
});
