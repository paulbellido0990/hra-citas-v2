[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$DatabaseUrl,
    [Parameter(Mandatory)][string]$RunId
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($env:NODE_ENV -cne 'test') { throw 'SPEC009_SQL_OBSERVER_TEST_ENV_REQUIRED' }
if ($RunId -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$') {
    throw 'SPEC009_SQL_OBSERVER_INVALID_RUN_ID'
}
$uri = [Uri]$DatabaseUrl
if ($uri.Scheme -notin @('postgres', 'postgresql')) { throw 'SPEC009_SQL_OBSERVER_INVALID_SCHEME' }
if ($uri.Host -notin @('127.0.0.1', 'localhost', '::1', '[::1]')) { throw 'SPEC009_SQL_OBSERVER_LOOPBACK_REQUIRED' }
$expectedDb = '/hra_test_spec009_' + ($RunId.ToLowerInvariant().Replace('-', ''))
if ($uri.AbsolutePath -cne $expectedDb) { throw 'SPEC009_SQL_OBSERVER_EXCLUSIVE_DB_REQUIRED' }
if ($uri.Port -lt 49152 -or $uri.Port -gt 65535) { throw 'SPEC009_SQL_OBSERVER_EPHEMERAL_PORT_REQUIRED' }

$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$nodeBin = $null
foreach ($candidate in @('/home/usuario/.local/node-v24.23.0-linux-x64/bin/node', 'node')) {
    if ($candidate -eq 'node' -or (Test-Path -LiteralPath $candidate)) {
        $nodeBin = $candidate
        break
    }
}

$js = @'
import { createRequire } from 'node:module';
const require = createRequire(process.env.SPEC009_REPO_ROOT + '/package.json');
const { Client } = require('pg');

function classifyStatic(sql) {
  const s = String(sql || '');
  if (/\bhra_establishment\b/i.test(s) && /\bFOR\s+UPDATE\b/i.test(s)) return 'HRA_LOCK';
  if (/\bcache_generations\b/i.test(s)) return 'CACHE_VECTOR';
  if (/\bclock_timestamp\b/i.test(s)) return 'CACHE_GATE';
  if (/\breport_admission_guards\b/i.test(s)) return 'GUARD_CONTROL';
  if (/\b(sessions|accounts|account_roles|mfa_factors)\b/i.test(s)) return 'AUTH';
  if (/\b(specialties|consultation_rooms|availability_slots)\b/i.test(s)) return 'CACHE_PAYLOAD';
  if (/\b(appointments|appointment_occupancies|appointment_receipts)\b/i.test(s)) return 'BOOKING';
  if (/\b(referrals|referral_)\b/i.test(s)) return 'REFERRALS';
  if (/\b(notification_|notifications)\b/i.test(s)) return 'NOTIFICATIONS';
  if (/\b(audit_logs)\b/i.test(s)) return 'AUDIT';
  return 'OTHER';
}

const client = new Client({
  connectionString: process.env.SPEC009_OBSERVER_DB_URL,
  application_name: 'spec009-sql-observer:' + process.env.SPEC009_OBSERVER_RUN_ID,
  connectionTimeoutMillis: 2000,
  statement_timeout: 2000,
});
await client.connect();
try {
  const act = await client.query(`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE state = 'active')::int AS active,
      count(*) FILTER (WHERE state = 'idle')::int AS idle,
      count(*) FILTER (WHERE state = 'idle in transaction')::int AS idle_in_tx,
      count(*) FILTER (WHERE wait_event_type IS NOT NULL AND state = 'active')::int AS waiting,
      coalesce(max(EXTRACT(EPOCH FROM (clock_timestamp() - xact_start)) * 1000) FILTER (WHERE xact_start IS NOT NULL), 0)::float8 AS max_tx_age_ms
    FROM pg_stat_activity
    WHERE datname = current_database()
  `);
  const locks = await client.query(`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE NOT granted)::int AS waiting,
      mode,
      locktype
    FROM pg_locks
    WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
       OR database IS NULL
    GROUP BY mode, locktype
  `);
  const blocking = await client.query(`
    SELECT
      count(*) FILTER (WHERE cardinality(pg_blocking_pids(pid)) > 0)::int AS blocked_count,
      coalesce(max(cardinality(pg_blocking_pids(pid))), 0)::int AS max_blockers
    FROM pg_stat_activity
    WHERE datname = current_database()
  `);
  let statements = { available: false, reason: 'extension_not_installed', operations: [] };
  const ext = await client.query(`SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'`);
  if (ext.rowCount > 0) {
    try {
      const rows = await client.query(`
        SELECT query, calls::bigint AS calls, total_exec_time::float8 AS total_ms
        FROM pg_stat_statements
        WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
        ORDER BY total_exec_time DESC
        LIMIT 64
      `);
      const grouped = new Map();
      for (const row of rows.rows) {
        const label = classifyStatic(row.query);
        const cur = grouped.get(label) || { label, calls: 0, totalMs: 0 };
        cur.calls += Number(row.calls);
        cur.totalMs += Number(row.total_ms);
        grouped.set(label, cur);
      }
      statements = {
        available: true,
        operations: [...grouped.values()].map((e) => ({
          label: e.label,
          calls: e.calls,
          totalMs: Number(e.totalMs.toFixed(3)),
        })),
      };
    } catch {
      statements = { available: false, reason: 'view_unavailable', operations: [] };
    }
  }
  const lockTotal = locks.rows.reduce((sum, r) => sum + Number(r.total), 0);
  const lockWaiting = locks.rows.reduce((sum, r) => sum + Number(r.waiting), 0);
  const a = act.rows[0];
  const b = blocking.rows[0];
  console.log(JSON.stringify({
    runId: process.env.SPEC009_OBSERVER_RUN_ID,
    observedAtUtc: new Date().toISOString(),
    activity: {
      total: a.total,
      active: a.active,
      idle: a.idle,
      idleInTransaction: a.idle_in_tx,
      waiting: a.waiting,
      maxTransactionAgeMs: Number(Number(a.max_tx_age_ms).toFixed(3)),
    },
    locks: {
      total: lockTotal,
      waiting: lockWaiting,
      byTypeMode: locks.rows.map((r) => ({ locktype: r.locktype, mode: r.mode, total: r.total, waiting: r.waiting })),
    },
    blocking: {
      blockedCount: b.blocked_count,
      maxBlockers: b.max_blockers,
    },
    statements,
  }));
} finally {
  await client.end();
}
'@

$prevUrl = $env:SPEC009_OBSERVER_DB_URL
$prevRun = $env:SPEC009_OBSERVER_RUN_ID
$prevRoot = $env:SPEC009_REPO_ROOT
try {
    $env:SPEC009_OBSERVER_DB_URL = $DatabaseUrl
    $env:SPEC009_OBSERVER_RUN_ID = $RunId
    $env:SPEC009_REPO_ROOT = $repoRoot
    & $nodeBin --input-type=module -e $js
    if ($LASTEXITCODE -ne 0) { throw 'SPEC009_SQL_OBSERVER_EXECUTION_FAILED' }
} finally {
    $env:SPEC009_OBSERVER_DB_URL = $prevUrl
    $env:SPEC009_OBSERVER_RUN_ID = $prevRun
    $env:SPEC009_REPO_ROOT = $prevRoot
}
