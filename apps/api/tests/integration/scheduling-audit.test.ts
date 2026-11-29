import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import {
  AuditRepository,
  sanitizeAuditMetadata,
} from '../../src/modules/audit/audit.repository.js';
import { createSchedulingTestDatabase } from './scheduling-fixture.js';

it('retains typed capacity and revision evidence in real append-only audit rows', async () => {
  const fixture = await createSchedulingTestDatabase();
  try {
    fixture.deploy();
    const prisma = fixture.db.prisma;
    await seedSyntheticData(prisma);
    const audit = new AuditRepository(prisma);
    const correlationId = randomUUID();
    const targetId = randomUUID();
    const policyBeforeId = randomUUID();
    const policyAfterId = randomUUID();
    const actor = await prisma.digitalAccount.create({
      data: {
        email: 'audit.fixture@synthetic.hra.local',
        passwordHash: 'synthetic-fixture',
        contactVerifiedAt: new Date(),
        status: 'ACTIVE',
      },
    });
    await prisma.$transaction(async (tx) => {
      await audit.recordSuccessInTransaction(tx, {
        action: 'SCHEDULE_CAPACITY_UPDATED',
        targetResource: 'schedule',
        targetId,
        correlationId,
        actorAccountId: actor.id,
        reasonCode: 'CAPACITY_ADJUSTMENT',
        metadata: {
          scope: 'scheduling',
          capacityBefore: 7,
          capacityAfter: 5,
          policyBeforeId,
          policyAfterId,
          secret: 'synthetic-sentinel',
        },
      });
    });
    const saved = await prisma.securityAuditLog.findFirstOrThrow({ where: { correlationId } });
    expect(saved).toMatchObject({
      actorAccountId: actor.id,
      reasonCode: 'CAPACITY_ADJUSTMENT',
      targetId,
      metadata: {
        scope: 'scheduling',
        capacityBefore: 7,
        capacityAfter: 5,
        policyBeforeId,
        policyAfterId,
      },
    });
    expect(saved.metadata).not.toHaveProperty('secret');
  } finally {
    await fixture.dispose();
  }
}, 30_000);

it('rejects scheduling-only fields in unrelated audit scopes', () => {
  expect(
    sanitizeAuditMetadata({ scope: 'catalog', capacityBefore: 1, policyAfterId: randomUUID() }),
  ).toEqual({ scope: 'catalog' });
});
