import { z } from 'zod';
import { getEnv } from '../config/env.js';
import { AuditRepository } from '../modules/audit/audit.repository.js';
import { createDatabaseContext } from '../shared/db/prisma.js';
import { assertSyntheticRecipient } from '../shared/delivery/contact-delivery.js';
import { resolveCorrelationId } from '../shared/observability/correlation.js';
import { hashPassword, validatePasswordPolicy } from '../shared/security/password.js';

async function main() {
  const env = getEnv();
  if (env.NODE_ENV === 'production' || process.argv.length !== 2)
    throw new Error('Contexto CLI inválido.');
  const email = assertSyntheticRecipient(
    z.email().max(254).parse(process.env.BOOTSTRAP_ADMIN_EMAIL),
    env.SYNTHETIC_EMAIL_DOMAIN,
  );
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!password || !validatePasswordPolicy(password, { email }).valid)
    throw new Error('Credencial inválida.');
  const hash = await hashPassword(password);
  const db = createDatabaseContext(env.DATABASE_URL);
  const audit = new AuditRepository(db.prisma);
  const correlationId = resolveCorrelationId();
  try {
    const created = await db.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'bootstrap-admin:' + email}, 0))`;
      const [role] = await tx.$queryRaw<{ id: string; is_privileged: boolean }[]>`
        SELECT id, is_privileged FROM roles WHERE code = 'ADMIN_SEGURIDAD' FOR SHARE
      `;
      if (!role?.is_privileged) throw new Error('Rol administrativo no disponible.');
      const current = await tx.digitalAccount.findUnique({
        where: { email },
        select: {
          id: true,
          accountRoles: { where: { roleId: role.id }, select: { roleId: true } },
        },
      });
      if (current) {
        if (!current.accountRoles.length)
          throw new Error('La dirección ya pertenece a otra cuenta.');
        return false;
      }
      const account = await tx.digitalAccount.create({
        data: {
          email,
          passwordHash: hash,
          status: 'ACTIVE',
          contactVerifiedAt: new Date(),
          mfaStatus: 'REQUIRED_UNCONFIGURED',
          accountRoles: { create: { roleId: role.id } },
        },
        select: { id: true },
      });
      await audit.recordSuccessInTransaction(tx, {
        action: 'BOOTSTRAP_ADMIN_CREATED',
        targetResource: 'digital_account',
        targetId: account.id,
        correlationId,
        metadata: { scope: 'mfa', channel: 'cli', mfaStatusTo: 'REQUIRED_UNCONFIGURED' },
      });
      return true;
    });
    process.stdout.write(
      created ? 'Administrador sintético creado.\n' : 'Administrador sintético ya aprovisionado.\n',
    );
  } catch (error) {
    await audit.recordNonSuccessIndependent({
      action: 'BOOTSTRAP_ADMIN_CREATED',
      targetResource: 'digital_account',
      correlationId,
      outcome: 'FAILED',
      reasonCode: 'ADMIN_BOOTSTRAP_FAILED',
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
  process.stderr.write('No fue posible aprovisionar el administrador sintético.\n');
  process.exitCode = 1;
}
