Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'spec009-finalization.ps1')

function Get-Spec009NodeBinary {
    foreach ($candidate in @('/home/usuario/.local/node-v24.23.0-linux-x64/bin/node', 'node')) {
        if ($candidate -eq 'node' -or (Test-Path -LiteralPath $candidate)) { return $candidate }
    }
    return 'node'
}

function Write-Spec009MinimumCustody {
    param(
        [Parameter(Mandatory)]$Manifest,
        [Parameter(Mandatory)]$Context,
        [Parameter(Mandatory)][string]$Reason,
        [string[]]$PendingAttempts = @()
    )
    $custodyPath = Join-Path $Manifest.runDirectory 'custody.json'
    $now = [DateTimeOffset]::UtcNow
    $retentionDays = if ($Manifest.closure.retentionDays) { [int]$Manifest.closure.retentionDays } else { 7 }
    $expiresAt = $now.AddDays($retentionDays)
    $escalateBefore = $expiresAt.AddDays(-1)
    if (-not (Test-Path -LiteralPath $custodyPath)) {
        $record = [ordered]@{
            status          = 'ACTIVE'
            custodian       = $Context.owner
            runId           = $Context.runId
            owner           = $Context.owner
            location        = $Manifest.runDirectory
            reason          = $Reason
            pendingAttempts = $PendingAttempts
            retentionDays   = $retentionDays
            createdAtUtc    = $now.UtcDateTime.ToString('o')
            expiresAtUtc    = $expiresAt.UtcDateTime.ToString('o')
            escalateBefore  = $escalateBefore.UtcDateTime.ToString('o')
            disposition     = 'Owner resolution required before Clean; retention not extended unilaterally'
        }
        [IO.File]::WriteAllText($custodyPath, ($record | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
    }
    $shaFile = Join-Path $Manifest.runDirectory 'manifest.sha256'
    if (-not (Test-Path -LiteralPath $shaFile)) {
        $manifestPath = Join-Path $Manifest.runDirectory 'manifest.json'
        $json = $Manifest | ConvertTo-Json -Depth 30 -Compress
        $digest = Get-Spec009Digest $json
        [IO.File]::WriteAllText($manifestPath, $json, [Text.UTF8Encoding]::new($false))
        [IO.File]::WriteAllText($shaFile, $digest, [Text.UTF8Encoding]::new($false))
    }
    $attemptList = if ($PendingAttempts.Count -gt 0) { $PendingAttempts } else { @('reconcile-pending') }
    Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'EVIDENCE_PENDING' -Data @{
        reason   = $Reason
        attempts = $attemptList
    } | Out-Null
    return $custodyPath
}

function Invoke-Spec009Collect {
    param([Parameter(Mandatory)]$Manifest, [Parameter(Mandatory)]$Context)
    Assert-Spec009Manifest -Manifest $Manifest -Context $Context
    $ledgerPath = Join-Path $Manifest.runDirectory 'ledger.ndjson'
    if (-not (Test-Path -LiteralPath $ledgerPath -PathType Leaf)) {
        throw 'SPEC009_COLLECT_EVIDENCE_MISSING'
    }
    $raw = [IO.File]::ReadAllText($ledgerPath).Trim()
    if ([string]::IsNullOrWhiteSpace($raw)) {
        throw 'SPEC009_COLLECT_EVIDENCE_MISSING'
    }
    $repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
    $ledgerModule = Join-Path $repoRoot 'apps/api/tests/load/spec009-ledger.js'
    $nodeBin = Get-Spec009NodeBinary
    $evalJs = @'
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const mod = await import(pathToFileURL(process.env.SPEC009_LEDGER_MOD).href);
const manifest = JSON.parse(readFileSync(process.env.SPEC009_MANIFEST_FILE, 'utf8'));
const lines = readFileSync(process.env.SPEC009_LEDGER_FILE, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0);
const events = lines.map((l) => JSON.parse(l));
const summaryPath = manifest.runDirectory + '/k6-summary.json';
const { existsSync } = await import('node:fs');
const k6 = existsSync(summaryPath) ? JSON.parse(readFileSync(summaryPath, 'utf8')) : null;
const result = mod.evaluateRunLedger(events, {
  windowStartUtc: manifest.windows.startUtc,
  windowCutUtc: manifest.windows.cutUtc,
  droppedIterations: Number(k6?.metrics?.dropped_iterations?.count ?? manifest.droppedIterations ?? 0),
  clock: manifest.clock,
  expectedRunId: manifest.runId,
});
const { attempts: _attempts, ...summary } = result;
console.log(JSON.stringify(summary));
'@
    $prevMod = $env:SPEC009_LEDGER_MOD
    $prevMan = $env:SPEC009_MANIFEST_FILE
    $prevLed = $env:SPEC009_LEDGER_FILE
    try {
        $env:SPEC009_LEDGER_MOD = $ledgerModule
        $env:SPEC009_MANIFEST_FILE = Join-Path $Manifest.runDirectory 'manifest.json'
        $env:SPEC009_LEDGER_FILE = $ledgerPath
        $out = & $nodeBin --input-type=module -e $evalJs
        if ($LASTEXITCODE -ne 0) { throw 'SPEC009_COLLECT_EVALUATION_FAILED' }
        $summaryText = ($out -join "`n").Trim()
        [IO.File]::WriteAllText((Join-Path $Manifest.runDirectory 'collect-summary.json'), $summaryText, [Text.UTF8Encoding]::new($false))
        return $summaryText
    } finally {
        $env:SPEC009_LEDGER_MOD = $prevMod
        $env:SPEC009_MANIFEST_FILE = $prevMan
        $env:SPEC009_LEDGER_FILE = $prevLed
    }
}
