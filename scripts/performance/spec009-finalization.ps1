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
    $custodyFile = Join-Path $Manifest.runDirectory 'custody.json'
    if (Test-Path -LiteralPath $custodyFile -PathType Leaf) {
        $custodyDoc = [IO.File]::ReadAllText($custodyFile) | ConvertFrom-Json
        if ($custodyDoc.status -ceq 'ACTIVE') { throw 'SPEC009_CUSTODY_ACTIVE' }
    }
    $events = @(Get-Spec009Events -Manifest $Manifest -Context $Context)
    $resolved = @($events | Where-Object { $_.type -eq 'EVIDENCE_RECONCILED' } | ForEach-Object { $_.data.attempts })
    $pending = @($events | Where-Object { $_.type -eq 'EVIDENCE_PENDING' -and @($_.data.attempts | Where-Object { $_ -notin $resolved }).Count -gt 0 })
    if ($pending.Count) {
        $prior = @($events | Where-Object { $_.type -eq 'CUSTODY' })
        if ($prior.Count) {
            $existing = $prior[0].data
            $existing.expiresAt = (Get-Spec009Instant $existing.expiresAt).UtcDateTime.ToString('o')
            $existing.escalateBefore = (Get-Spec009Instant $existing.escalateBefore).UtcDateTime.ToString('o')
            return $existing
        }
        $expiry = (Get-Spec009Instant $events[0].at).AddDays(7).UtcDateTime.ToString('o')
        $custody = [ordered]@{
            status='CUSTODY'; custodian=$Context.owner; runId=$Context.runId
            location=$Manifest.runDirectory; reason=$pending[0].data.reason
            attempts=$pending[0].data.attempts; identities=$Manifest.resources
            disposition='Owner resolution of durable evidence before deletion'
            expiresAt=$expiry; escalateBefore=(Get-Spec009Instant $expiry).AddDays(-1).UtcDateTime.ToString('o')
        }
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'CUSTODY' -Data $custody
        return [pscustomobject]$custody
    }
    foreach ($event in @($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' })) {
        $container = Get-Spec009Container -Manifest $Manifest -Context $Context -Identity $event.data
        if ($container) {
            Assert-Spec009Condition (-not $container.State.Running) 'CONTAINER_CLOSE_UNPROVEN'
            $null = Invoke-Spec009Docker -DockerArguments @('rm', $event.data.id)
            Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'CONTAINER_REMOVED' -Data @{ id=$event.data.id; incarnation=$event.data.incarnation }
        }
    }
    foreach ($event in @($events | Where-Object { $_.type -eq 'VOLUME_CREATED' })) {
        $identity = $event.data
        Assert-Spec009Condition ($identity.name -ceq ('spec009-' + $Context.runId + '-pgdata') -and $identity.incarnation -ceq $Manifest.resources.postgres.incarnation) 'EXACT_VOLUME_RECEIPT'
        $removed = @($events | Where-Object { $_.type -eq 'VOLUME_REMOVED' -and $_.data.name -ceq $identity.name })
        if (-not $removed.Count) {
            $volume = @((Invoke-Spec009Docker -DockerArguments @('volume', 'inspect', $identity.name)) | ConvertFrom-Json)[0]
            Assert-Spec009Condition ($volume.Name -ceq $identity.name -and $volume.Labels.'hra.spec009.run' -ceq $Context.runId -and $volume.Labels.'hra.spec009.owner' -ceq $Context.owner -and $volume.Labels.'hra.spec009.incarnation' -ceq $identity.incarnation) 'VOLUME_OWNERSHIP'
            $null = Invoke-Spec009Docker -DockerArguments @('volume', 'rm', $identity.name)
            Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'VOLUME_REMOVED' -Data @{ name=$identity.name; incarnation=$identity.incarnation }
        }
    }
    # Evidence/inventory remains append-only. No wildcard or recursive deletion.
    Assert-Spec009ExternalPath -Path $Manifest.secretFile -RepositoryRoot $Context.repositoryRoot -RunDirectory $Manifest.runDirectory
    if (Test-Path -LiteralPath $Manifest.secretFile) { Remove-Item -LiteralPath $Manifest.secretFile -Force }
    Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'CLEAN_ELIGIBLE' -Data @{ status='CLEAN'; scope='Setup external secrets; no provisioned database' }
    return [pscustomobject]@{ status='CLEAN' }
}
