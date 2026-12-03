import { createHash } from 'node:crypto';
import type { ReportSql } from './report-transaction.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function canonicalUuid(value: string) {
  if (!uuid.test(value)) throw new Error('Invalid technical guard UUID.');
  return value.toLowerCase();
}

/** Stable session row identity, independent of cookies or boot secrets. */
export function reportSessionDigest(establishmentId: string, sessionRowId: string) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'spec009-report-session-v1',
        canonicalUuid(establishmentId),
        canonicalUuid(sessionRowId),
      ]),
    )
    .digest('hex');
}

export interface ReportGuardOwner {
  establishmentId: string;
  sessionDigest: string;
  token: string;
  ownerRunId: string;
  ownerInstanceId: string;
}
export interface HeldReportGuard extends ReportGuardOwner {
  slot: number;
}

export async function assertReportGuardBootstrap(sql: ReportSql, establishmentId: string) {
  const { rows } = await sql.query<{ generations: number; slots: number }>(
    `
    SELECT (SELECT count(*)::int FROM cache_generations WHERE establishment_id=$1::uuid) AS generations,
           (SELECT count(*)::int FROM report_admission_guard WHERE establishment_id=$1::uuid) AS slots`,
    [canonicalUuid(establishmentId)],
  );
  if (rows[0]?.generations !== 67 || rows[0]?.slots !== 4)
    throw new Error('Incomplete explicit report admission bootstrap.');
}

/** Use the already admitted short control transaction, never a new pool. */
export async function claimReportGuard(
  sql: ReportSql,
  owner: ReportGuardOwner,
): Promise<HeldReportGuard | null> {
  if (!/^[0-9a-f]{64}$/.test(owner.sessionDigest))
    throw new Error('Invalid stable session digest.');
  const { rows } = await sql.query<{ slot: number }>(
    'SELECT slot FROM spec009_claim_report_guard($1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid)',
    [
      canonicalUuid(owner.establishmentId),
      owner.sessionDigest,
      canonicalUuid(owner.token),
      canonicalUuid(owner.ownerRunId),
      canonicalUuid(owner.ownerInstanceId),
    ],
  );
  if (rows.length === 0) return null;
  if (
    rows.length !== 1 ||
    !Number.isInteger(rows[0]?.slot) ||
    rows[0]!.slot < 1 ||
    rows[0]!.slot > 4
  )
    throw new Error('Invalid physical report guard.');
  return { ...owner, slot: rows[0]!.slot };
}

/** Caller retains the tracker until all work is closed and this CAS reconciles. */
export async function releaseReportGuard(sql: ReportSql, owner: HeldReportGuard): Promise<boolean> {
  if (!Number.isInteger(owner.slot) || owner.slot < 1 || owner.slot > 4)
    throw new Error('Invalid report slot.');
  const { rows } = await sql.query<{ released: boolean }>(
    'SELECT spec009_release_report_guard($1::uuid,$2::smallint,$3::uuid,$4::uuid,$5::uuid) AS released',
    [
      canonicalUuid(owner.establishmentId),
      owner.slot,
      canonicalUuid(owner.token),
      canonicalUuid(owner.ownerRunId),
      canonicalUuid(owner.ownerInstanceId),
    ],
  );
  return rows[0]?.released === true;
}
