import { Client } from 'pg';
import {
  evaluateRunLedger,
  type EvaluatedAttempt,
  type LedgerEvent,
  type ReconcileEvent,
} from '../load/spec009-ledger.js';

export interface DurableIntegritySummary {
  appointments: number;
  occupancies: number;
  receipts: number;
  assignments: number;
  events: number;
  referrals: number;
  notifications: number;
  auditLogs: number;
  duplicateOccupancies: number;
  duplicateReceipts: number;
  orphanReceipts: number;
  unbackedSuccessAttempts: number;
}

export interface ReconciliationReport {
  runId: string;
  reconciledAtUtc: string;
  integrityOutcome: 'RESOLVED' | 'VIOLATION' | 'PENDING';
  integrity: DurableIntegritySummary;
  reconcileEvents: ReconcileEvent[];
  mergedAttempts: EvaluatedAttempt[];
}

function assertExclusiveTestUrl(connectionString: string, runId: string) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('SPEC009_ORACLE_TEST_ENV_REQUIRED');
  }
  const url = new URL(connectionString);
  const expectedDb = `/hra_test_spec009_${runId.replaceAll('-', '').toLowerCase()}`;
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.pathname !== expectedDb ||
    Number(url.port) < 49152 ||
    Number(url.port) > 65535
  ) {
    throw new Error('SPEC009_ORACLE_EXCLUSIVE_DB_REQUIRED');
  }
}

/** Strictly independent SQL reconciliation oracle (T078).
 * Queries PostgreSQL tables directly via raw SQL without importing or invoking
 * any application domain service or evaluator. Appends RECONCILE events without
 * overwriting observed operationalOutcome or acceptanceClass (T/S). */
export async function reconcileSpec009LedgerAgainstSql(
  connectionString: string,
  runId: string,
  events: readonly LedgerEvent[],
): Promise<ReconciliationReport> {
  assertExclusiveTestUrl(connectionString, runId);
  const client = new Client({
    connectionString,
    application_name: `spec009-load-oracle:${runId}`,
    connectionTimeoutMillis: 2000,
    statement_timeout: 5000,
  });
  await client.connect();
  try {
    const counts = await client.query<{
      appointments: number;
      occupancies: number;
      receipts: number;
      assignments: number;
      events: number;
      referrals: number;
      notifications: number;
      audit_logs: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM appointments) AS appointments,
        (SELECT count(*)::int FROM appointment_occupancies) AS occupancies,
        (SELECT count(*)::int FROM appointment_receipts) AS receipts,
        (SELECT count(*)::int FROM appointment_assignments) AS assignments,
        (SELECT count(*)::int FROM appointment_events) AS events,
        (SELECT count(*)::int FROM referrals) AS referrals,
        (SELECT count(*)::int FROM administrative_notifications) AS notifications,
        (SELECT count(*)::int FROM security_audit_logs) AS audit_logs
    `);
    const dupOcc = await client.query<{ n: number }>(`
      SELECT count(*)::int AS n FROM (
        SELECT slot_id FROM appointment_occupancies GROUP BY slot_id HAVING count(*) > 1
      ) d
    `);
    const dupRec = await client.query<{ n: number }>(`
      SELECT count(*)::int AS n FROM (
        SELECT actor_account_id, operation, key_digest FROM appointment_receipts
        GROUP BY actor_account_id, operation, key_digest HAVING count(*) > 1
      ) d
    `);
    const orphanRec = await client.query<{ n: number }>(`
      SELECT count(*)::int AS n FROM appointment_receipts r
      WHERE r.result_status = 201
        AND (r.result_projection->>'appointmentId') IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM appointments a WHERE a.id::text = r.result_projection->>'appointmentId'
        )
    `);

    const receiptRows = await client.query<{ key_digest: string }>(
      'SELECT key_digest FROM appointment_receipts',
    );
    const knownReceipts = new Set(receiptRows.rows.map((r) => r.key_digest));

    const reconciledAtUtc = new Date().toISOString();
    const prelim = evaluateRunLedger(events, {
      windowStartUtc: '1970-01-01T00:00:00.000Z',
      windowCutUtc: '2999-12-31T23:59:59.000Z',
      clock: { accredited: true, maxDriftMs: 0, jumped: false, regressed: false },
      expectedRunId: runId,
    });

    const reconcileEvents: ReconcileEvent[] = [];
    let unbackedSuccessAttempts = 0;

    for (const attempt of prelim.attempts) {
      if (attempt.category !== 'M') continue;
      const attemptId = {
        runId: attempt.runId,
        actorOpaque: attempt.actorOpaque,
        ordinal: attempt.ordinal,
      };
      if (attempt.receiptRef) {
        if (knownReceipts.has(attempt.receiptRef)) {
          reconcileEvents.push({
            type: 'RECONCILE',
            attemptId,
            reconciledAtUtc,
            durableOutcome: 'CONFIRMED',
            receiptRef: attempt.receiptRef,
          });
        } else if (attempt.acceptanceClass === 'SUCCESS') {
          unbackedSuccessAttempts++;
          reconcileEvents.push({
            type: 'RECONCILE',
            attemptId,
            reconciledAtUtc,
            durableOutcome: 'INTEGRITY_VIOLATION',
            receiptRef: attempt.receiptRef,
            note: 'Claimed SUCCESS receipt absent from durable appointment_receipts',
          });
        } else {
          reconcileEvents.push({
            type: 'RECONCILE',
            attemptId,
            reconciledAtUtc,
            durableOutcome: 'NOT_CONFIRMED',
            receiptRef: attempt.receiptRef,
          });
        }
      } else if (attempt.acceptanceClass === 'SUCCESS') {
        unbackedSuccessAttempts++;
        reconcileEvents.push({
          type: 'RECONCILE',
          attemptId,
          reconciledAtUtc,
          durableOutcome: 'INTEGRITY_VIOLATION',
          note: 'Claimed SUCCESS mutation without durable receiptRef',
        });
      } else {
        reconcileEvents.push({
          type: 'RECONCILE',
          attemptId,
          reconciledAtUtc,
          durableOutcome: 'NOT_CONFIRMED',
        });
      }
    }

    const merged = evaluateRunLedger([...events, ...reconcileEvents], {
      windowStartUtc: '1970-01-01T00:00:00.000Z',
      windowCutUtc: '2999-12-31T23:59:59.000Z',
      clock: { accredited: true, maxDriftMs: 0, jumped: false, regressed: false },
      expectedRunId: runId,
    });

    const row = counts.rows[0]!;
    const integrity: DurableIntegritySummary = {
      appointments: row.appointments,
      occupancies: row.occupancies,
      receipts: row.receipts,
      assignments: row.assignments,
      events: row.events,
      referrals: row.referrals,
      notifications: row.notifications,
      auditLogs: row.audit_logs,
      duplicateOccupancies: dupOcc.rows[0]!.n,
      duplicateReceipts: dupRec.rows[0]!.n,
      orphanReceipts: orphanRec.rows[0]!.n,
      unbackedSuccessAttempts,
    };

    const hasViolation =
      integrity.duplicateOccupancies > 0 ||
      integrity.duplicateReceipts > 0 ||
      integrity.orphanReceipts > 0 ||
      integrity.unbackedSuccessAttempts > 0;

    return {
      runId,
      reconciledAtUtc,
      integrityOutcome: hasViolation ? 'VIOLATION' : 'RESOLVED',
      integrity,
      reconcileEvents,
      mergedAttempts: merged.attempts,
    };
  } finally {
    await client.end();
  }
}
