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
import { createRequire } from 'node:module';
import { readFileSync, appendFileSync } from 'node:fs';
const require = createRequire(process.env.SPEC009_REPO_ROOT + '/package.json');
const { Client } = require('pg');
const manifest = JSON.parse(readFileSync(process.env.SPEC009_MANIFEST_FILE, 'utf8'));
const url = new URL(process.env.SPEC009_RECONCILE_DB_URL);
const expectedDb = '/hra_test_spec009_' + manifest.runId.replaceAll('-', '').toLowerCase();
if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.pathname !== expectedDb) {
  throw new Error('SPEC009_RECONCILE_EXCLUSIVE_DB_REQUIRED');
}
const client = new Client({ connectionString: process.env.SPEC009_RECONCILE_DB_URL, connectionTimeoutMillis: 2000, statement_timeout: 5000 });
await client.connect();
try {
  const receipts = await client.query('SELECT key_digest FROM appointment_receipts');
  const known = new Set(receipts.rows.map((r) => r.key_digest));
  const lines = readFileSync(process.env.SPEC009_LEDGER_FILE, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0);
  const events = lines.map((l) => JSON.parse(l));
  const now = new Date().toISOString();
  const appended = [];
  for (const ev of events) {
    if (ev.type === 'FIN' && ev.receiptRef) {
      const rec = {
        type: 'RECONCILE',
        attemptId: ev.attemptId,
        reconciledAtUtc: now,
        durableOutcome: known.has(ev.receiptRef) ? 'CONFIRMED' : (ev.acceptanceClass === 'SUCCESS' ? 'INTEGRITY_VIOLATION' : 'NOT_CONFIRMED'),
        receiptRef: ev.receiptRef,
      };
      appendFileSync(process.env.SPEC009_LEDGER_FILE, JSON.stringify(rec) + '\n', 'utf8');
      appended.push(rec);
    }
  }
  const violations = appended.filter((r) => r.durableOutcome === 'INTEGRITY_VIOLATION').length;
  console.log(JSON.stringify({ runId: manifest.runId, reconciledAtUtc: now, integrityOutcome: violations > 0 ? 'VIOLATION' : 'RESOLVED', appended: appended.length, violations }));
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
