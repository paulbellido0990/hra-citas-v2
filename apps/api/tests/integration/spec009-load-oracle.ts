import { createHash } from 'node:crypto';
import { Client } from 'pg';
import {
  evaluateRunLedger,
  type EvaluatedAttempt,
  type LedgerEvent,
  type ReconcileEvent,
} from '../load/spec009-ledger.js';

export interface CsvExportOracleInput {
  family: 'appointments' | 'referrals';
  csvBody: string | Buffer;
  contentDigest?: string;
  expectedVisibleTotal?: number;
  forbiddenTokens?: readonly string[];
}

export interface ReconcileOracleOptions {
  csvExports?: readonly CsvExportOracleInput[];
}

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
  duplicatePatientSpecialtyDay: number;
  duplicateReferralActiveAppointments: number;
  duplicateNotifications: number;
  orphanReceipts: number;
  confirmedWithoutOccupancy: number;
  confirmedWithoutAssignment: number;
  confirmedWithoutEvent: number;
  crossActorReceiptLeakage: number;
  missingAuditForConfirmedReceipts: number;
  unbackedSuccessAttempts: number;
  unresolvedAttempts: number;
  activeTransactions: number;
  csvExportsChecked: number;
  csvDigestMismatches: number;
  csvMalformedRows: number;
  csvDuplicateRows: number;
  csvCountMismatches: number;
  csvUnauthorizedLeaks: number;
}

export interface ReconciliationReport {
  runId: string;
  reconciledAtUtc: string;
  integrityOutcome: 'RESOLVED' | 'VIOLATION' | 'PENDING';
  integrity: DurableIntegritySummary;
  reconcileEvents: ReconcileEvent[];
  mergedAttempts: EvaluatedAttempt[];
}

const EXPECTED_CSV_HEADERS = [
  'entorno',
  'familia',
  'corte_utc',
  'zona',
  'desde',
  'hasta',
  'universo',
  'base_fecha',
  'filtros_efectivos',
  'indicador',
  'definicion',
  'valor',
  'unidad',
];

function parseRfc4180Csv(raw: string): { rows: string[][]; malformed: number } {
  const text = raw.startsWith('\ufeff') ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let malformed = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      if (field.length > 0) malformed++;
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (inQuotes) malformed++;
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return { rows, malformed };
}

export function reconcileCsvExportsIndependently(
  exports: readonly CsvExportOracleInput[],
  sqlCounts: { appointments: number; referrals: number },
) {
  let csvExportsChecked = 0;
  let csvDigestMismatches = 0;
  let csvMalformedRows = 0;
  let csvDuplicateRows = 0;
  let csvCountMismatches = 0;
  let csvUnauthorizedLeaks = 0;

  for (const item of exports) {
    csvExportsChecked++;
    const rawBuf = Buffer.isBuffer(item.csvBody) ? item.csvBody : Buffer.from(item.csvBody, 'utf8');
    const rawText = rawBuf.toString('utf8');
    if (item.contentDigest !== undefined) {
      const actualDigest = 'sha-256=:' + createHash('sha256').update(rawBuf).digest('base64') + ':';
      if (actualDigest !== item.contentDigest.trim()) {
        csvDigestMismatches++;
      }
    }

    if (item.forbiddenTokens?.length) {
      const lowerBody = rawText.toLowerCase();
      for (const token of item.forbiddenTokens) {
        if (token && lowerBody.includes(token.toLowerCase())) {
          csvUnauthorizedLeaks++;
        }
      }
    }

    const { rows, malformed } = parseRfc4180Csv(rawText);
    csvMalformedRows += malformed;
    if (rows.length < 2) {
      csvMalformedRows++;
      continue;
    }
    const header = rows[0]!;
    if (
      header.length !== EXPECTED_CSV_HEADERS.length ||
      header.some((col, idx) => col !== EXPECTED_CSV_HEADERS[idx])
    ) {
      csvMalformedRows++;
      continue;
    }

    const seenKeys = new Set<string>();
    const values = new Map<string, number>();

    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r]!;
      if (cols.length !== EXPECTED_CSV_HEADERS.length) {
        csvMalformedRows++;
        continue;
      }
      const familia = cols[1]!;
      const universo = cols[6]!;
      const baseFecha = cols[7]!;
      const filtros = cols[8]!;
      const indicador = cols[9]!;
      const valor = cols[11]!;
      if (familia !== item.family) {
        csvUnauthorizedLeaks++;
      }
      const dedupKey = `${familia}|${universo}|${baseFecha}|${filtros}|${indicador}`;
      if (seenKeys.has(dedupKey)) {
        csvDuplicateRows++;
      } else {
        seenKeys.add(dedupKey);
      }
      const numeric = Number(valor);
      if (Number.isFinite(numeric)) {
        const valKey = `${universo}|${indicador}`;
        if (!values.has(valKey)) values.set(valKey, numeric);
      }
    }

    if (item.family === 'appointments') {
      const visibleTotal = values.get('citas|total_visible');
      if (visibleTotal === undefined || visibleTotal < 0 || visibleTotal > sqlCounts.appointments) {
        csvCountMismatches++;
      } else if (
        item.expectedVisibleTotal !== undefined &&
        visibleTotal !== item.expectedVisibleTotal
      ) {
        csvCountMismatches++;
      }
      const elegibles = values.get('capacidad|elegibles');
      const ocupados = values.get('capacidad|ocupados');
      const libres = values.get('capacidad|libres');
      if (
        elegibles !== undefined &&
        ocupados !== undefined &&
        libres !== undefined &&
        libres !== elegibles - ocupados
      ) {
        csvCountMismatches++;
      }
    } else {
      const totalEntry = Array.from(values.entries()).find(([k]) => k.endsWith('|total'));
      const totalVal = totalEntry?.[1];
      if (totalVal === undefined || totalVal < 0 || totalVal > sqlCounts.referrals) {
        csvCountMismatches++;
      } else if (
        item.expectedVisibleTotal !== undefined &&
        totalVal !== item.expectedVisibleTotal
      ) {
        csvCountMismatches++;
      }
    }
  }

  return {
    csvExportsChecked,
    csvDigestMismatches,
    csvMalformedRows,
    csvDuplicateRows,
    csvCountMismatches,
    csvUnauthorizedLeaks,
  };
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

/** Strictly independent SQL + CSV reconciliation oracle (T078).
 * Queries PostgreSQL tables directly via raw SQL without importing or invoking
 * any application domain service or evaluator. Appends RECONCILE events without
 * overwriting observed operationalOutcome or acceptanceClass (T/S). */
export async function reconcileSpec009LedgerAgainstSql(
  connectionString: string,
  runId: string,
  events: readonly LedgerEvent[],
  options: ReconcileOracleOptions = {},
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

    const checks = await client.query<{
      dup_occ: number;
      dup_rec: number;
      dup_patient_spec_day: number;
      dup_referral_active: number;
      dup_notifications: number;
      orphan_rec: number;
      confirmed_no_occ: number;
      confirmed_no_assign: number;
      confirmed_no_event: number;
      cross_actor_receipt: number;
      missing_audit_receipt: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM (
          SELECT slot_id FROM appointment_occupancies GROUP BY slot_id HAVING count(*) > 1
        ) d) AS dup_occ,
        (SELECT count(*)::int FROM (
          SELECT actor_account_id, operation, key_digest FROM appointment_receipts
          GROUP BY actor_account_id, operation, key_digest HAVING count(*) > 1
        ) d) AS dup_rec,
        (SELECT count(*)::int FROM (
          SELECT patient_id, specialty_id, local_date FROM appointment_occupancies
          GROUP BY patient_id, specialty_id, local_date HAVING count(*) > 1
        ) d) AS dup_patient_spec_day,
        (SELECT count(*)::int FROM (
          SELECT referral_id FROM appointments
          WHERE state = 'CONFIRMED' AND referral_id IS NOT NULL
          GROUP BY referral_id HAVING count(*) > 1
        ) d) AS dup_referral_active,
        (SELECT count(*)::int FROM (
          SELECT source_event_id, account_id, type, assignment_id
          FROM administrative_notifications
          GROUP BY source_event_id, account_id, type, assignment_id HAVING count(*) > 1
        ) d) AS dup_notifications,
        (SELECT count(*)::int FROM appointment_receipts r
          WHERE r.result_status = 201
            AND (r.result_projection->>'appointmentId') IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM appointments a WHERE a.id::text = r.result_projection->>'appointmentId'
            )
        ) AS orphan_rec,
        (SELECT count(*)::int FROM appointments a
          WHERE a.state = 'CONFIRMED'
            AND NOT EXISTS (SELECT 1 FROM appointment_occupancies o WHERE o.appointment_id = a.id)
        ) AS confirmed_no_occ,
        (SELECT count(*)::int FROM appointments a
          WHERE a.state = 'CONFIRMED'
            AND NOT EXISTS (
              SELECT 1 FROM appointment_assignments aa
              JOIN appointment_tickets at ON at.assignment_id = aa.id
              WHERE aa.appointment_id = a.id
            )
        ) AS confirmed_no_assign,
        (SELECT count(*)::int FROM appointments a
          WHERE a.state = 'CONFIRMED'
            AND NOT EXISTS (
              SELECT 1 FROM appointment_events ae
              WHERE ae.appointment_id = a.id AND ae.kind = 'CONFIRMED'
            )
        ) AS confirmed_no_event,
        (SELECT count(*)::int FROM appointment_receipts r
          JOIN appointments a ON a.id::text = r.result_projection->>'appointmentId'
          WHERE r.operation = 'APPOINTMENT_CONFIRM_OWN'
            AND NOT EXISTS (
              SELECT 1 FROM account_hospital_links l
              WHERE l.account_id = r.actor_account_id AND l.hospital_record_id = a.patient_id
            )
        ) AS cross_actor_receipt,
        (SELECT count(*)::int FROM appointment_receipts r
          WHERE r.result_status = 201
            AND (r.result_projection->>'appointmentId') IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM security_audit_logs s
              WHERE s.action = 'APPOINTMENT_CONFIRMED'
                AND s.outcome = 'SUCCESS'
                AND s.target_id = r.result_projection->>'appointmentId'
            )
        ) AS missing_audit_receipt
    `);

    const receiptRows = await client.query<{ key_digest: string }>(
      'SELECT key_digest FROM appointment_receipts',
    );
    const knownReceipts = new Set(receiptRows.rows.map((r) => r.key_digest));

    const catalogReceiptRows = await client.query<{ idempotency_key: string }>(`
      SELECT r.idempotency_key FROM idempotency_records r
      JOIN specialties s ON s.id::text = r.response_body->>'id'
      WHERE r.operation = 'updateSpecialty' AND r.response_status = 200
      AND EXISTS (SELECT 1 FROM security_audit_logs a
        WHERE a.action = 'SPECIALTY_UPDATED' AND a.outcome = 'SUCCESS'
        AND a.target_id = s.id::text AND a.actor_account_id = r.actor_account_id)
    `);
    const knownCatalogReceipts = new Set(
      catalogReceiptRows.rows.map((r) =>
        createHash('sha256').update(r.idempotency_key).digest('hex'),
      ),
    );

    const activeTxRow = await client.query<{ active_tx: number }>(`
      SELECT count(*)::int AS active_tx
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND (xact_start IS NOT NULL OR state IN ('active', 'idle in transaction', 'idle in transaction (aborted)'))
    `);
    const activeTransactions = activeTxRow.rows[0]?.active_tx ?? 0;

    const reconciledAtUtc = new Date().toISOString();
    const prelim = evaluateRunLedger(events, {
      windowStartUtc: '1970-01-01T00:00:00.000Z',
      windowCutUtc: '2999-12-31T23:59:59.000Z',
      clock: { accredited: true, maxDriftMs: 0, jumped: false, regressed: false },
      expectedRunId: runId,
    });

    const reconcileEvents: ReconcileEvent[] = [];
    let unbackedSuccessAttempts = 0;
    let unresolvedAttempts = 0;

    for (const attempt of prelim.attempts) {
      if (attempt.category !== 'M') continue;
      const attemptId = {
        runId: attempt.runId,
        actorOpaque: attempt.actorOpaque,
        ordinal: attempt.ordinal,
      };
      const lookupDigest = attempt.receiptRef || attempt.idempotencyDigest || null;
      const source =
        attempt.operationId === 'updateSpecialty' ? knownCatalogReceipts : knownReceipts;
      const ambiguousOutcome =
        attempt.censored ||
        attempt.operationalOutcome === 'TIMEOUT' ||
        attempt.operationalOutcome === 'UNCERTAIN' ||
        attempt.operationalOutcome === 'INTERRUPTED' ||
        attempt.operationalOutcome === 'INCOMPLETE';

      if (lookupDigest && source.has(lookupDigest)) {
        reconcileEvents.push({
          type: 'RECONCILE',
          attemptId,
          reconciledAtUtc,
          durableOutcome: 'CONFIRMED',
          receiptRef: lookupDigest,
        });
      } else if (attempt.acceptanceClass === 'SUCCESS') {
        unbackedSuccessAttempts++;
        reconcileEvents.push({
          type: 'RECONCILE',
          attemptId,
          reconciledAtUtc,
          durableOutcome: 'INTEGRITY_VIOLATION',
          ...(lookupDigest ? { receiptRef: lookupDigest } : {}),
          note: lookupDigest
            ? 'Claimed SUCCESS receipt absent from durable appointment_receipts'
            : 'Claimed SUCCESS mutation without durable receiptRef',
        });
      } else if (ambiguousOutcome && (!lookupDigest || activeTransactions > 0)) {
        unresolvedAttempts++;
        reconcileEvents.push({
          type: 'RECONCILE',
          attemptId,
          reconciledAtUtc,
          durableOutcome: 'UNRESOLVED',
          ...(lookupDigest ? { receiptRef: lookupDigest } : {}),
          note:
            activeTransactions > 0
              ? 'Active in-flight SQL transaction prevents negative confirmation'
              : 'Missing FIN and idempotencyDigest prevents negative confirmation',
        });
      } else {
        reconcileEvents.push({
          type: 'RECONCILE',
          attemptId,
          reconciledAtUtc,
          durableOutcome: 'NOT_CONFIRMED',
          ...(lookupDigest ? { receiptRef: lookupDigest } : {}),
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
    const chk = checks.rows[0]!;
    const csvSummary = reconcileCsvExportsIndependently(options.csvExports ?? [], {
      appointments: row.appointments,
      referrals: row.referrals,
    });

    const integrity: DurableIntegritySummary = {
      appointments: row.appointments,
      occupancies: row.occupancies,
      receipts: row.receipts,
      assignments: row.assignments,
      events: row.events,
      referrals: row.referrals,
      notifications: row.notifications,
      auditLogs: row.audit_logs,
      duplicateOccupancies: chk.dup_occ,
      duplicateReceipts: chk.dup_rec,
      duplicatePatientSpecialtyDay: chk.dup_patient_spec_day,
      duplicateReferralActiveAppointments: chk.dup_referral_active,
      duplicateNotifications: chk.dup_notifications,
      orphanReceipts: chk.orphan_rec,
      confirmedWithoutOccupancy: chk.confirmed_no_occ,
      confirmedWithoutAssignment: chk.confirmed_no_assign,
      confirmedWithoutEvent: chk.confirmed_no_event,
      crossActorReceiptLeakage: chk.cross_actor_receipt,
      missingAuditForConfirmedReceipts: chk.missing_audit_receipt,
      unbackedSuccessAttempts,
      unresolvedAttempts,
      activeTransactions,
      ...csvSummary,
    };

    const hasViolation =
      integrity.duplicateOccupancies > 0 ||
      integrity.duplicateReceipts > 0 ||
      integrity.duplicatePatientSpecialtyDay > 0 ||
      integrity.duplicateReferralActiveAppointments > 0 ||
      integrity.duplicateNotifications > 0 ||
      integrity.orphanReceipts > 0 ||
      integrity.confirmedWithoutOccupancy > 0 ||
      integrity.confirmedWithoutAssignment > 0 ||
      integrity.confirmedWithoutEvent > 0 ||
      integrity.crossActorReceiptLeakage > 0 ||
      integrity.missingAuditForConfirmedReceipts > 0 ||
      integrity.unbackedSuccessAttempts > 0 ||
      integrity.csvDigestMismatches > 0 ||
      integrity.csvMalformedRows > 0 ||
      integrity.csvDuplicateRows > 0 ||
      integrity.csvCountMismatches > 0 ||
      integrity.csvUnauthorizedLeaks > 0;

    return {
      runId,
      reconciledAtUtc,
      integrityOutcome: hasViolation
        ? 'VIOLATION'
        : unresolvedAttempts > 0
          ? 'PENDING'
          : 'RESOLVED',
      integrity,
      reconcileEvents,
      mergedAttempts: merged.attempts,
    };
  } finally {
    await client.end();
  }
}
