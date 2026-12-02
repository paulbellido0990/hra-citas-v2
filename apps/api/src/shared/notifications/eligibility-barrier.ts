import type { Client, PoolClient } from 'pg';
import type { Prisma } from '../../generated/prisma/client.js';

export type EligibilityMode = 'SHARED' | 'EXCLUSIVE';
export type EligibilityBarrier = Readonly<{ tx: object; mode: EligibilityMode; xid: string }>;
const held = new WeakMap<
  object,
  { xid: string; mode: EligibilityMode; result: Promise<EligibilityBarrier> }
>();
const issued = new WeakSet<EligibilityBarrier>();

async function acquire(
  tx: object,
  xid: string,
  mode: EligibilityMode,
  lock: () => Promise<unknown>,
): Promise<EligibilityBarrier> {
  const existing = held.get(tx);
  if (existing?.xid === xid) {
    if (existing.mode !== mode)
      throw new Error('Eligibility gate mode change/upgrade is forbidden.');
    return existing.result;
  }
  const result = (async () => {
    await lock();
    const context = Object.freeze({ tx, xid, mode });
    issued.add(context);
    return context;
  })();
  held.set(tx, { xid, mode, result });
  return result;
}

const SOURCE_SERVER_LIMITS_SQL = `SELECT
  CASE WHEN current_setting('lock_timeout')='0' THEN set_config('lock_timeout','20s',true) END,
  CASE WHEN current_setting('statement_timeout')='0' THEN set_config('statement_timeout','20s',true) END,
  CASE WHEN current_setting('idle_in_transaction_session_timeout')='0' THEN set_config('idle_in_transaction_session_timeout','20s',true) END`;

export async function acquireEligibilityBarrier(
  tx: Prisma.TransactionClient,
  mode: EligibilityMode,
) {
  await tx.$executeRawUnsafe(SOURCE_SERVER_LIMITS_SQL);
  const [row] = await tx.$queryRaw<{ xid: string }[]>`SELECT pg_current_xact_id()::text AS xid`;
  if (!row) throw new Error('Missing eligibility transaction identity.');
  return acquire(tx, row.xid, mode, () =>
    mode === 'SHARED'
      ? tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(17007,0)`
      : tx.$executeRaw`SELECT pg_advisory_xact_lock(17007,0)`,
  );
}

/** Caller owns a dedicated, already-open transaction; never accepts an HTTP connection/clock. */
export async function acquirePgEligibilityBarrier(tx: Client | PoolClient, mode: EligibilityMode) {
  await tx.query(SOURCE_SERVER_LIMITS_SQL);
  const { rows } = await tx.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid');
  if (!rows[0]) throw new Error('Missing eligibility transaction identity.');
  return acquire(tx, rows[0].xid, mode, () =>
    tx.query(
      mode === 'SHARED'
        ? 'SELECT pg_advisory_xact_lock_shared(17007,0)'
        : 'SELECT pg_advisory_xact_lock(17007,0)',
    ),
  );
}

export function assertEligibilityBarrier(tx: object, context: EligibilityBarrier) {
  if (!issued.has(context) || context.tx !== tx || held.get(tx)?.xid !== context.xid) {
    throw new Error('Source capture requires the outer transaction eligibility barrier.');
  }
}
