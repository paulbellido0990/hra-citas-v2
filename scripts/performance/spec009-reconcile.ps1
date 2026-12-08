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
    $reconciler = Join-Path $PSScriptRoot 'spec009-reconcile.mjs'
    $prevRoot = $env:SPEC009_REPO_ROOT
    $prevMan = $env:SPEC009_MANIFEST_FILE
    $prevLed = $env:SPEC009_LEDGER_FILE
    try {
        $env:SPEC009_REPO_ROOT = $repoRoot
        $env:SPEC009_MANIFEST_FILE = Join-Path $Manifest.runDirectory 'manifest.json'
        $env:SPEC009_LEDGER_FILE = $ledgerPath
        try {
            $res = Invoke-Spec009NodeChild -ScriptPath $reconciler -NodeBinary $nodeBin
        } catch {
            Write-Spec009MinimumCustody -Manifest $Manifest -Context $Context -Reason 'RECONCILE_PROCESS_FAILED' | Out-Null
            throw 'SPEC009_RECONCILE_FAILED_CUSTODY_ACTIVE'
        }
        if ($res.ExitCode -ne 0) {
            Write-Spec009MinimumCustody -Manifest $Manifest -Context $Context -Reason 'RECONCILE_SQL_UNREACHABLE_OR_FAILED' | Out-Null
            throw 'SPEC009_RECONCILE_FAILED_CUSTODY_ACTIVE'
        }
        $text = $res.Stdout.Trim()
        [IO.File]::WriteAllText((Join-Path $Manifest.runDirectory 'reconcile-summary.json'), $text, [Text.UTF8Encoding]::new($false))
        $parsed = $text | ConvertFrom-Json
        if ($parsed.integrityOutcome -ceq 'PENDING') {
            $pending = if ($parsed.PSObject.Properties['pendingAttempts'] -and $parsed.pendingAttempts) { @($parsed.pendingAttempts) } else { @('reconcile-pending') }
            Write-Spec009MinimumCustody -Manifest $Manifest -Context $Context -Reason 'RECONCILE_DURABLE_UNCERTAINTY_PENDING' -PendingAttempts $pending | Out-Null
        }
        return $text
    } finally {
        $env:SPEC009_REPO_ROOT = $prevRoot
        $env:SPEC009_MANIFEST_FILE = $prevMan
        $env:SPEC009_LEDGER_FILE = $prevLed
    }
}
