Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'spec009-finalization.ps1')

function Get-Spec009NodeBinary {
    $portableWindows = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'hra-spec009-tools/node-v24.23.0-win-x64/node.exe' } else { '' }
    foreach ($candidate in @($portableWindows, '/home/usuario/.local/node-v24.23.0-linux-x64/bin/node', 'node')) {
        if ($candidate -eq 'node' -or (Test-Path -LiteralPath $candidate)) { return $candidate }
    }
    return 'node'
}

function Invoke-Spec009NodeChild {
    param(
        [Parameter(Mandatory)][string]$ScriptPath,
        [string]$NodeBinary = (Get-Spec009NodeBinary)
    )
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $NodeBinary
    $info.Arguments = '"' + $ScriptPath + '"'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $child = $null
    try {
        $child = [Diagnostics.Process]::Start($info)
        $stdout = $child.StandardOutput.ReadToEndAsync()
        $stderr = $child.StandardError.ReadToEndAsync()
        $child.WaitForExit()
        return [pscustomobject]@{
            ExitCode = [int]$child.ExitCode
            Stdout   = [string]$stdout.Result
            Stderr   = [string]$stderr.Result
        }
    } finally {
        if ($child) { $child.Dispose() }
    }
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
    Assert-Spec009Manifest -Manifest $Manifest -Context $Context -AllowMissingSecrets
    $ledgerPath = Join-Path $Manifest.runDirectory 'ledger.ndjson'
    if (-not $Manifest.PSObject.Properties['comparison'] -and -not (Test-Path -LiteralPath $ledgerPath -PathType Leaf)) {
        throw 'SPEC009_COLLECT_EVIDENCE_MISSING'
    }
    $raw = if ($Manifest.PSObject.Properties['comparison']) { 'comparison' } else { [IO.File]::ReadAllText($ledgerPath).Trim() }
    if ([string]::IsNullOrWhiteSpace($raw)) {
        throw 'SPEC009_COLLECT_EVIDENCE_MISSING'
    }
    $repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
    $nodeBin = Get-Spec009NodeBinary
    $collector = Join-Path $PSScriptRoot 'spec009-collect.mjs'
    $prevMod = $env:SPEC009_LEDGER_MOD
    $prevMan = $env:SPEC009_MANIFEST_FILE
    $prevLed = $env:SPEC009_LEDGER_FILE
    try {
        $env:SPEC009_MANIFEST_FILE = Join-Path $Manifest.runDirectory 'manifest.json'
        $env:SPEC009_LEDGER_FILE = $ledgerPath
        $res = Invoke-Spec009NodeChild -ScriptPath $collector -NodeBinary $nodeBin
        if ($res.ExitCode -ne 0) { throw 'SPEC009_COLLECT_EVALUATION_FAILED' }
        $summaryText = $res.Stdout.Trim()
        [IO.File]::WriteAllText((Join-Path $Manifest.runDirectory 'collect-summary.json'), $summaryText, [Text.UTF8Encoding]::new($false))
        return $summaryText
    } finally {
        $env:SPEC009_LEDGER_MOD = $prevMod
        $env:SPEC009_MANIFEST_FILE = $prevMan
        $env:SPEC009_LEDGER_FILE = $prevLed
    }
}
