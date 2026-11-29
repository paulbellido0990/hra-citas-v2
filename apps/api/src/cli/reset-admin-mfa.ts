import { z } from 'zod';
import { getEnv } from '../config/env.js';
import { AuditRepository } from '../modules/audit/audit.repository.js';
import { lockMfaAccounts, MfaService, resetReasonSchema } from '../modules/auth/mfa.service.js';
import { createSessionService } from '../modules/auth/session.service.js';
import { createDatabaseContext } from '../shared/db/prisma.js';
import { assertSyntheticRecipient } from '../shared/delivery/contact-delivery.js';
import { createPostgresAbuseProtectionStore } from '../shared/security/abuse-protection.js';
import { resolveCorrelationId } from '../shared/observability/correlation.js';

async function main() {
  const env = getEnv();
  if (env.NODE_ENV === 'production' || process.argv.length !== 2)
    throw new Error('Contexto CLI inválido.');
  const email = assertSyntheticRecipient(
    z.email().max(254).parse(process.env.RESET_ADMIN_EMAIL),
    env.SYNTHETIC_EMAIL_DOMAIN,
  );
  const reason = resetReasonSchema.parse(process.env.RESET_ADMIN_REASON);
  const db = createDatabaseContext(env.DATABASE_URL);
  const audit = new AuditRepository(db.prisma);
  const mfa = new MfaService(
    db.prisma,
    createSessionService(env, db.prisma, audit),
    audit,
    env,
    createPostgresAbuseProtectionStore(env, db.pool, audit),
  );
  try {
    await db.prisma.$transaction(async (tx) => {
      const account = await tx.digitalAccount.findUniqueOrThrow({
        where: { email },
        select: { id: true },
      });
      await lockMfaAccounts(tx, account.id);
      await tx.digitalAccount.findUniqueOrThrow({
        where: { id: account.id, email },
        select: { id: true },
      });
      await mfa.resetLocked(tx, account.id, reason);
    });
    process.stdout.write('Restablecimiento MFA sintético completo.\n');
  } catch (error) {
    await audit.recordNonSuccessIndependent({
      action: 'MFA_RESET_BY_ADMIN',
      targetResource: 'mfa',
      correlationId: resolveCorrelationId(),
      outcome: 'FAILED',
      reasonCode: 'LOCAL_MFA_RESET_FAILED',
      metadata: { scope: 'mfa', channel: 'cli' },
    });
    throw error;
  } finally {
    await db.disconnect();
  }
}
try {
  await main();
} catch {
  process.stderr.write('No fue posible restablecer el MFA del administrador sintético.\n');
  process.exitCode = 1;
}
