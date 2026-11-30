import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createLogger } from '../../src/shared/observability/logger.js';
import { createReferralHttpFixture } from './referrals-fixture.js';

it('keeps rejected synthetic secrets out of referral responses, Pino and persistent audit', async () => {
  const lines: string[] = [];
  const fixture = await createReferralHttpFixture(
    createLogger({
      level: 'info',
      destination: {
        write(line: string) {
          lines.push(line);
        },
      },
    }),
  );
  try {
    const clerk = await fixture.employee(['receive', 'read_work']);
    const secret = 'TEST-PRIVATE-' + randomUUID();
    const state = await clerk
      .send(
        'post',
        '/admin/referrals',
        {
          ...fixture.intake('SYN-PRIVACY'),
          password: secret,
        },
        randomUUID(),
      )
      .expect(400);
    const malformed = await clerk.get('/admin/referrals/' + secret).expect(400);
    const audit = await fixture.db.prisma.securityAuditLog.findMany({
      where: { correlationId: String(state.headers['x-correlation-id']) },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      outcome: 'DENIED',
      targetId: null,
      actorAccountId: clerk.account.id,
    });
    expect(lines.length).toBeGreaterThan(0);
    expect(JSON.stringify([state.body, malformed.body, audit, lines])).not.toContain(secret);
    expect(await fixture.db.prisma.referral.count()).toBe(0);
  } finally {
    await fixture.dispose();
  }
}, 25_000);
