import type { Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import type { PermissionPair } from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';

export async function lockSchedulingEstablishment(tx: Prisma.TransactionClient): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM hra_establishment WHERE singleton_key = 1 FOR UPDATE
  `;
  if (!row)
    throw new HttpError(503, 'SCHEDULING_UNAVAILABLE', 'La programación no está disponible.');
  return row.id;
}

/** The clock projection consumes the already locked CTE row. Putting the
 * volatile clock inside the FOR UPDATE projection could timestamp before wait. */
export async function lockSchedulingEstablishmentAt(tx: Prisma.TransactionClient) {
  const [row] = await tx.$queryRaw<{ id: string; now: Date }[]>`
    WITH locked AS MATERIALIZED (
      SELECT id FROM hra_establishment WHERE singleton_key = 1 FOR UPDATE
    )
    SELECT id,clock_timestamp() AS now FROM locked
  `;
  if (!row)
    throw new HttpError(503, 'SCHEDULING_UNAVAILABLE', 'La programación no está disponible.');
  return { establishmentId: row.id, now: row.now };
}

// All account and permission rows must already be locked by the idempotency authorization callback.
export async function beginSchedulingWrite(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  permissions: readonly PermissionPair[],
  testClock?: () => Date,
) {
  const establishmentId = await lockSchedulingEstablishment(tx);
  const now = testClock
    ? testClock()
    : (await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`)[0].now;
  // Those grants and the session were locked before acquiring the singleton. The
  // second check also catches expiry during the wait, without changing lock order.
  for (const permission of permissions) {
    await authorizeInTransaction(tx, actor, permission, () => now, { requireMfa: true });
  }
  return { establishmentId, now };
}
