Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'spec009-resources.ps1')

function Invoke-Spec009Finalized {
    param($Manifest, $Context, [scriptblock]$Work)
    try { & $Work } finally { Stop-Spec009Run -Manifest $Manifest -Context $Context }
}

function Clear-Spec009Run {
    param($Manifest, $Context)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    Stop-Spec009Run -Manifest $Manifest -Context $Context
    $events = @(Get-Spec009Events -Manifest $Manifest -Context $Context)
    $resolved = @($events | Where-Object { $_.type -eq 'EVIDENCE_RECONCILED' } | ForEach-Object { $_.data.attempts })
    $pending = @($events | Where-Object { $_.type -eq 'EVIDENCE_PENDING' -and @($_.data.attempts | Where-Object { $_ -notin $resolved }).Count -gt 0 })
    if ($pending.Count) {
        $prior = @($events | Where-Object { $_.type -eq 'CUSTODY' })
        if ($prior.Count) { return $prior[0].data }
        $expiry = ([DateTimeOffset]::Parse($events[0].at)).AddDays(7).ToString('o')
        $custody = [ordered]@{
            status='CUSTODY'; custodian=$Context.owner; runId=$Context.runId
            location=$Manifest.runDirectory; reason=$pending[0].data.reason
            attempts=$pending[0].data.attempts; identities=$Manifest.resources
            disposition='Owner resolution of durable evidence before deletion'
            expiresAt=$expiry; escalateBefore=([DateTimeOffset]::Parse($expiry)).AddDays(-1).ToString('o')
        }
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'CUSTODY' -Data $custody
        return [pscustomobject]$custody
    }
    # Evidence/inventory remains append-only. No wildcard or recursive deletion.
    Assert-Spec009ExternalPath -Path $Manifest.secretFile -RepositoryRoot $Context.repositoryRoot -RunDirectory $Manifest.runDirectory
    if (Test-Path -LiteralPath $Manifest.secretFile) { Remove-Item -LiteralPath $Manifest.secretFile -Force }
    Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'CLEAN_ELIGIBLE' -Data @{ status='CLEAN'; scope='Setup external secrets; no provisioned database' }
    return [pscustomobject]@{ status='CLEAN' }
}
