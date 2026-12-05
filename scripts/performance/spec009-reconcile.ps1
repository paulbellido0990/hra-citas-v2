Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'spec009-evidence.ps1')

function Invoke-Spec009Reconcile {
    param([Parameter(Mandatory)]$Manifest, [Parameter(Mandatory)]$Context)
    Assert-Spec009Manifest -Manifest $Manifest -Context $Context
    $ledgerPath = Join-Path $Manifest.runDirectory 'ledger.ndjson'
    if (-not (Test-Path -LiteralPath $ledgerPath -PathType Leaf)) {
        Write-Spec009MinimumCustody -Manifest $Manifest -Context $Context -Reason 'RECONCILE_LEDGER_MISSING' | Out-Null
        throw 'SPEC009_RECONCILE_FAILED_CUSTODY_ACTIVE'
    }
    $dbUrl = $env:SPEC009_RECONCILE_DB_URL
    if ([string]::IsNullOrWhiteSpace($dbUrl)) {
        Write-Spec009MinimumCustody -Manifest $Manifest -Context $Context -Reason 'RECONCILE_DB_URL_MISSING' | Out-Null
        throw 'SPEC009_RECONCILE_FAILED_CUSTODY_ACTIVE'
    }
    $repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
    $nodeBin = Get-Spec009NodeBinary
    $reconcileJs = @'
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, appendFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(process.env.SPEC009_REPO_ROOT + '/package.json');
const { Client } = require('pg');
const manifest = JSON.parse(readFileSync(process.env.SPEC009_MANIFEST_FILE, 'utf8'));
const url = new URL(process.env.SPEC009_RECONCILE_DB_URL);
const expectedDb = '/hra_test_spec009_' + manifest.runId.replaceAll('-', '').toLowerCase();
if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.pathname !== expectedDb) {
  throw new Error('SPEC009_RECONCILE_EXCLUSIVE_DB_REQUIRED');
}

const EXPECTED_CSV_HEADERS = [
  'entorno', 'familia', 'corte_utc', 'zona', 'desde', 'hasta',
  'universo', 'base_fecha', 'filtros_efectivos', 'indicador',
  'definicion', 'valor', 'unidad',
];

function parseCsv(raw) {
  const text = raw.startsWith('\ufeff') ? raw.slice(1) : raw;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let malformed = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else { field += ch; }
    } else if (ch === '"') {
      if (field.length > 0) malformed++;
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else if (ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
    } else {
      field += ch;
    }
  }
  if (inQuotes) malformed++;
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return { rows, malformed };
}

const client = new Client({
  connectionString: process.env.SPEC009_RECONCILE_DB_URL,
  application_name: 'spec009-reconcile-oracle:' + manifest.runId,
  connectionTimeoutMillis: 2000,
  statement_timeout: 5000,
});
await client.connect();
try {
  const counts = (await client.query(`
    SELECT
      (SELECT count(*)::int FROM appointments) AS appointments,
      (SELECT count(*)::int FROM appointment_occupancies) AS occupancies,
      (SELECT count(*)::int FROM appointment_receipts) AS receipts,
      (SELECT count(*)::int FROM appointment_assignments) AS assignments,
      (SELECT count(*)::int FROM appointment_events) AS events,
      (SELECT count(*)::int FROM referrals) AS referrals,
      (SELECT count(*)::int FROM administrative_notifications) AS notifications,
      (SELECT count(*)::int FROM security_audit_logs) AS audit_logs
  `)).rows[0];
  const chk = (await client.query(`
    SELECT
      (SELECT count(*)::int FROM (SELECT slot_id FROM appointment_occupancies GROUP BY slot_id HAVING count(*) > 1) d) AS dup_occ,
      (SELECT count(*)::int FROM (SELECT actor_account_id, operation, key_digest FROM appointment_receipts GROUP BY actor_account_id, operation, key_digest HAVING count(*) > 1) d) AS dup_rec,
      (SELECT count(*)::int FROM (SELECT patient_id, specialty_id, local_date FROM appointment_occupancies GROUP BY patient_id, specialty_id, local_date HAVING count(*) > 1) d) AS dup_patient_spec_day,
      (SELECT count(*)::int FROM (SELECT referral_id FROM appointments WHERE state = 'CONFIRMED' AND referral_id IS NOT NULL GROUP BY referral_id HAVING count(*) > 1) d) AS dup_referral_active,
      (SELECT count(*)::int FROM (SELECT source_event_id, account_id, type, assignment_id FROM administrative_notifications GROUP BY source_event_id, account_id, type, assignment_id HAVING count(*) > 1) d) AS dup_notifications,
      (SELECT count(*)::int FROM appointment_receipts r WHERE r.result_status = 201 AND (r.result_projection->>'appointmentId') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.id::text = r.result_projection->>'appointmentId')) AS orphan_rec,
      (SELECT count(*)::int FROM appointments a WHERE a.state = 'CONFIRMED' AND NOT EXISTS (SELECT 1 FROM appointment_occupancies o WHERE o.appointment_id = a.id)) AS confirmed_no_occ,
      (SELECT count(*)::int FROM appointments a WHERE a.state = 'CONFIRMED' AND NOT EXISTS (SELECT 1 FROM appointment_assignments aa JOIN appointment_tickets at ON at.assignment_id = aa.id WHERE aa.appointment_id = a.id)) AS confirmed_no_assign,
      (SELECT count(*)::int FROM appointments a WHERE a.state = 'CONFIRMED' AND NOT EXISTS (SELECT 1 FROM appointment_events ae WHERE ae.appointment_id = a.id AND ae.kind = 'CONFIRMED')) AS confirmed_no_event,
      (SELECT count(*)::int FROM appointment_receipts r JOIN appointments a ON a.id::text = r.result_projection->>'appointmentId' WHERE r.operation = 'APPOINTMENT_CONFIRM_OWN' AND NOT EXISTS (SELECT 1 FROM account_hospital_links l WHERE l.account_id = r.actor_account_id AND l.hospital_record_id = a.patient_id)) AS cross_actor_receipt,
      (SELECT count(*)::int FROM appointment_receipts r WHERE r.result_status = 201 AND (r.result_projection->>'appointmentId') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM security_audit_logs s WHERE s.action = 'APPOINTMENT_CONFIRMED' AND s.outcome = 'SUCCESS' AND s.target_id = r.result_projection->>'appointmentId')) AS missing_audit_receipt
  `)).rows[0];

  const receipts = await client.query('SELECT key_digest FROM appointment_receipts');
  const known = new Set(receipts.rows.map((r) => r.key_digest));
  // Catalog mutations use the existing generic idempotency store, not
  // appointment_receipts. Require both the committed response and its audit.
  const catalogReceipts = await client.query(`
    SELECT r.idempotency_key FROM idempotency_records r
    JOIN specialties s ON s.id::text = r.response_body->>'id'
    WHERE r.operation = 'updateSpecialty' AND r.response_status = 200
    AND EXISTS (SELECT 1 FROM security_audit_logs a
      WHERE a.action = 'SPECIALTY_UPDATED' AND a.outcome = 'SUCCESS'
      AND a.target_id = s.id::text AND a.actor_account_id = r.actor_account_id)
  `);
  const knownCatalog = new Set(catalogReceipts.rows.map((r) => createHash('sha256').update(r.idempotency_key).digest('hex')));
  const lines = readFileSync(process.env.SPEC009_LEDGER_FILE, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0);
  const events = lines.map((l) => JSON.parse(l));

  // Build unique mutation attempt map (EMIT + optional FIN + existing RECONCILE)
  const keyOf = (id) => `${id.runId}|${id.actorOpaque}|${id.ordinal}`;
  const attempts = new Map();
  const alreadyReconciled = new Set();
  for (const ev of events) {
    if (!ev.attemptId) continue;
    const k = keyOf(ev.attemptId);
    if (ev.type === 'EMIT') {
      const cur = attempts.get(k) || { attemptId: ev.attemptId };
      cur.category = ev.category;
      cur.operationId = ev.operationId;
      attempts.set(k, cur);
    } else if (ev.type === 'FIN') {
      const cur = attempts.get(k) || { attemptId: ev.attemptId };
      cur.fin = ev;
      attempts.set(k, cur);
    } else if (ev.type === 'RECONCILE') {
      alreadyReconciled.add(k);
    }
  }

  const now = new Date().toISOString();
  const appended = [];
  let unbackedSuccessAttempts = 0;
  for (const [k, item] of attempts.entries()) {
    if (item.category !== 'M' || alreadyReconciled.has(k)) continue;
    const fin = item.fin;
    const receiptRef = fin?.receiptRef;
    let durableOutcome = 'NOT_CONFIRMED';
    let note;
    if (receiptRef) {
      const source = item.operationId === 'updateSpecialty' ? knownCatalog : known;
      if (source.has(receiptRef)) {
        durableOutcome = 'CONFIRMED';
      } else if (fin?.acceptanceClass === 'SUCCESS') {
        durableOutcome = 'INTEGRITY_VIOLATION';
        unbackedSuccessAttempts++;
        note = 'Claimed SUCCESS receipt absent from durable appointment_receipts';
      }
    } else if (fin?.acceptanceClass === 'SUCCESS') {
      durableOutcome = 'INTEGRITY_VIOLATION';
      unbackedSuccessAttempts++;
      note = 'Claimed SUCCESS mutation without durable receiptRef';
    }
    const rec = {
      type: 'RECONCILE',
      attemptId: item.attemptId,
      reconciledAtUtc: now,
      durableOutcome,
      ...(receiptRef ? { receiptRef } : {}),
      ...(note ? { note } : {}),
    };
    appendFileSync(process.env.SPEC009_LEDGER_FILE, JSON.stringify(rec) + '\n', 'utf8');
    appended.push(rec);
  }

  // Independent CSV export verification from runDirectory/csv-exports/*.json
  let csvExportsChecked = 0;
  let csvDigestMismatches = 0;
  let csvMalformedRows = 0;
  let csvDuplicateRows = 0;
  let csvCountMismatches = 0;
  let csvUnauthorizedLeaks = 0;
  const csvDir = join(manifest.runDirectory, 'csv-exports');
  if (existsSync(csvDir)) {
    for (const file of readdirSync(csvDir).filter((f) => f.endsWith('.json')).sort()) {
      const item = JSON.parse(readFileSync(join(csvDir, file), 'utf8'));
      csvExportsChecked++;
      const rawBuf = item.csvBodyBase64
        ? Buffer.from(String(item.csvBodyBase64), 'base64')
        : Buffer.from(String(item.csvBody), 'utf8');
      const rawText = rawBuf.toString('utf8');
      if (item.contentDigest !== undefined) {
        const actual = 'sha-256=:' + createHash('sha256').update(rawBuf).digest('base64') + ':';
        if (actual !== String(item.contentDigest).trim()) csvDigestMismatches++;
      }
      if (Array.isArray(item.forbiddenTokens)) {
        const lower = rawText.toLowerCase();
        for (const tok of item.forbiddenTokens) {
          if (tok && lower.includes(String(tok).toLowerCase())) csvUnauthorizedLeaks++;
        }
      }
      const { rows, malformed } = parseCsv(rawText);
      csvMalformedRows += malformed;
      if (rows.length < 2 || rows[0].length !== EXPECTED_CSV_HEADERS.length || rows[0].some((c, i) => c !== EXPECTED_CSV_HEADERS[i])) {
        csvMalformedRows++;
        continue;
      }
      const seen = new Set();
      const vals = new Map();
      for (let r = 1; r < rows.length; r++) {
        const cols = rows[r];
        if (cols.length !== EXPECTED_CSV_HEADERS.length) { csvMalformedRows++; continue; }
        if (cols[1] !== item.family) csvUnauthorizedLeaks++;
        const dk = `${cols[1]}|${cols[6]}|${cols[7]}|${cols[8]}|${cols[9]}`;
        if (seen.has(dk)) csvDuplicateRows++; else seen.add(dk);
        const num = Number(cols[11]);
        if (Number.isFinite(num)) {
          const vk = `${cols[6]}|${cols[9]}`;
          if (!vals.has(vk)) vals.set(vk, num);
        }
      }
      if (item.family === 'appointments') {
        const vt = vals.get('citas|total_visible');
        if (vt === undefined || vt < 0 || vt > counts.appointments) csvCountMismatches++;
        else if (item.expectedVisibleTotal !== undefined && vt !== item.expectedVisibleTotal) csvCountMismatches++;
      } else {
        const te = Array.from(vals.entries()).find(([k]) => k.endsWith('|total'));
        const tv = te ? te[1] : undefined;
        if (tv === undefined || tv < 0 || tv > counts.referrals) csvCountMismatches++;
        else if (item.expectedVisibleTotal !== undefined && tv !== item.expectedVisibleTotal) csvCountMismatches++;
      }
    }
  }

  const integrity = {
    appointments: counts.appointments,
    occupancies: counts.occupancies,
    receipts: counts.receipts,
    assignments: counts.assignments,
    events: counts.events,
    referrals: counts.referrals,
    notifications: counts.notifications,
    auditLogs: counts.audit_logs,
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
    csvExportsChecked,
    csvDigestMismatches,
    csvMalformedRows,
    csvDuplicateRows,
    csvCountMismatches,
    csvUnauthorizedLeaks,
  };
  const violations =
    integrity.duplicateOccupancies +
    integrity.duplicateReceipts +
    integrity.duplicatePatientSpecialtyDay +
    integrity.duplicateReferralActiveAppointments +
    integrity.duplicateNotifications +
    integrity.orphanReceipts +
    integrity.confirmedWithoutOccupancy +
    integrity.confirmedWithoutAssignment +
    integrity.confirmedWithoutEvent +
    integrity.crossActorReceiptLeakage +
    integrity.missingAuditForConfirmedReceipts +
    integrity.unbackedSuccessAttempts +
    integrity.csvDigestMismatches +
    integrity.csvMalformedRows +
    integrity.csvDuplicateRows +
    integrity.csvCountMismatches +
    integrity.csvUnauthorizedLeaks;
  console.log(JSON.stringify({
    runId: manifest.runId,
    reconciledAtUtc: now,
    integrityOutcome: violations > 0 ? 'VIOLATION' : 'RESOLVED',
    appended: appended.length,
    violations,
    integrity,
  }));
} finally {
  await client.end();
}
'@
    $prevRoot = $env:SPEC009_REPO_ROOT
    $prevMan = $env:SPEC009_MANIFEST_FILE
    $prevLed = $env:SPEC009_LEDGER_FILE
    try {
        $env:SPEC009_REPO_ROOT = $repoRoot
        $env:SPEC009_MANIFEST_FILE = Join-Path $Manifest.runDirectory 'manifest.json'
        $env:SPEC009_LEDGER_FILE = $ledgerPath
        $out = & $nodeBin --input-type=module -e $reconcileJs 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Spec009MinimumCustody -Manifest $Manifest -Context $Context -Reason 'RECONCILE_SQL_UNREACHABLE_OR_FAILED' | Out-Null
            throw 'SPEC009_RECONCILE_FAILED_CUSTODY_ACTIVE'
        }
        $text = ($out -join "`n").Trim()
        [IO.File]::WriteAllText((Join-Path $Manifest.runDirectory 'reconcile-summary.json'), $text, [Text.UTF8Encoding]::new($false))
        return $text
    } finally {
        $env:SPEC009_REPO_ROOT = $prevRoot
        $env:SPEC009_MANIFEST_FILE = $prevMan
        $env:SPEC009_LEDGER_FILE = $prevLed
    }
}
