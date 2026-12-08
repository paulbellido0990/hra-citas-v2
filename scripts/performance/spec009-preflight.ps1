Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'spec009-guards.ps1')

function Test-Spec009Basic {
    param([Parameter(Mandatory)]$Manifest, [Parameter(Mandatory)]$Context, [Parameter(Mandatory)]$Facts, [string[]]$ChildArguments = @())
    Assert-Spec009Manifest -Manifest $Manifest -Context $Context -ChildArguments $ChildArguments
    Assert-Spec009Condition ($Manifest.versions.node -cmatch '^24\.[0-9]+\.[0-9]+$') 'NODE_24_REQUIRED'
    Assert-Spec009Condition ($Manifest.versions.postgres -cmatch '^16\.[0-9]+$') 'POSTGRES_16_REQUIRED'
    Assert-Spec009Condition ($Manifest.versions.redis -ceq '8.12.0' -and $Manifest.versions.redisClient -ceq '6.4.0' -and $Manifest.versions.k6 -ceq '2.4.0') 'RATIFIED_PINS'
    Assert-Spec009Condition ($Facts.cpuCount -ge 1 -and $Facts.memoryBytes -gt 0 -and $Facts.requiredDiskBytes -gt 0 -and $Facts.freeDiskBytes -ge $Facts.requiredDiskBytes) 'BASIC_CAPACITY'
    $ports=@($Manifest.resources.postgres.port, $Manifest.resources.redis.port)
    if ($Manifest.resources.PSObject.Properties['http']) { $ports+=$Manifest.resources.http.port }
    if ($Manifest.resources.PSObject.Properties['apis']) { $ports+=@($Manifest.resources.apis | ForEach-Object { $_.port }) }
    foreach ($port in $ports) {
        Assert-Spec009Condition ($port -notin $Facts.occupiedPorts) 'PORT_OCCUPIED'
    }
    # This is an offline evaluation of explicit measured facts, not Ready or ACCEPT.
    'BASIC_OFFLINE_PASS'
}

function Test-Spec009Volume {
    param([Parameter(Mandatory)]$Manifest, [Parameter(Mandatory)]$Context, [Parameter(Mandatory)]$Facts, [string[]]$ChildArguments = @())
    Test-Spec009Basic -Manifest $Manifest -Context $Context -Facts $Manifest.basicFacts -ChildArguments $ChildArguments | Out-Null
    $fail = {
        param([string]$Code, [hashtable]$Details)
        if ($Manifest.PSObject.Properties['runDirectory'] -and (Test-Path -LiteralPath $Manifest.runDirectory)) {
            $shaFile = Join-Path $Manifest.runDirectory 'manifest.sha256'
            if (-not (Test-Path -LiteralPath $shaFile)) {
                $manifestPath = Join-Path $Manifest.runDirectory 'manifest.json'
                $json = $Manifest | ConvertTo-Json -Depth 30 -Compress
                $digest = Get-Spec009Digest $json
                [IO.File]::WriteAllText($manifestPath, $json, [Text.UTF8Encoding]::new($false))
                [IO.File]::WriteAllText($shaFile, $digest, [Text.UTF8Encoding]::new($false))
            }
            Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'PREFLIGHT_VOLUME_BLOCKED' -Data ($Details + @{ reason = $Code }) | Out-Null
        }
        throw $Code
    }
    if ($null -eq $Facts) { & $fail 'VOLUME_FACTS_REQUIRED' @{} }
    $targetRows = [int64]$Facts.targetRows
    if ($targetRows -lt 100000) { & $fail 'VOLUME_TARGET_ROWS_MINIMUM' @{ targetRows = $targetRows; required = 100000 } }
    $sampleRows = [int64]$Facts.sampleFixtureRows
    if ($sampleRows -lt 1 -or $sampleRows -gt 10000) { & $fail 'VOLUME_SMALL_SAMPLE_REQUIRED' @{ sampleFixtureRows = $sampleRows } }
    if (-not [bool]$Facts.domainRulesVerified) { & $fail 'VOLUME_DOMAIN_RULES_REQUIRED' @{ targetRows = $targetRows } }
    $chunkSize = [int64]$Facts.chunkSize
    if ($chunkSize -lt 1000 -or $chunkSize -gt 25000) { & $fail 'VOLUME_CHUNK_SIZE_INVALID' @{ chunkSize = $chunkSize } }
    $bytesTable = [int64]$Facts.bytesPerRowTable
    $bytesIndex = [int64]$Facts.bytesPerRowIndex
    $walMult = [double]$Facts.walMultiplier
    $evidenceBytes = [int64]$Facts.retainedEvidenceBytes
    $safety = [double]$Facts.safetyFactor
    if ($bytesTable -le 0 -or $bytesIndex -le 0 -or $walMult -lt 1 -or $evidenceBytes -le 0 -or $safety -lt 1) {
        & $fail 'VOLUME_ESTIMATE_INPUT_INVALID' @{}
    }
    $estimatedTableBytes = [int64]($targetRows * $bytesTable)
    $estimatedIndexBytes = [int64]($targetRows * $bytesIndex)
    $estimatedWalBytes = [int64][Math]::Ceiling(($estimatedTableBytes + $estimatedIndexBytes) * $walMult)
    $estimatedTotalBytes = [int64][Math]::Ceiling(($estimatedTableBytes + $estimatedIndexBytes + $estimatedWalBytes + $evidenceBytes) * $safety)
    $chunks = [int][Math]::Ceiling($targetRows / [double]$chunkSize)
    $estimatedPrepSeconds = [double]($chunks * [double]$Facts.estimatedSecondsPerChunk)
    if ([int64]$Facts.freeDiskBytes -lt $estimatedTotalBytes) {
        & $fail 'VOLUME_DISK_INSUFFICIENT' @{ freeDiskBytes = [int64]$Facts.freeDiskBytes; estimatedTotalBytes = $estimatedTotalBytes }
    }
    if ([int64]$Facts.availableMemoryBytes -lt (512 * 1024 * 1024)) {
        & $fail 'VOLUME_MEMORY_INSUFFICIENT' @{ availableMemoryBytes = [int64]$Facts.availableMemoryBytes }
    }
    if ($estimatedPrepSeconds -gt [double]$Facts.maxPrepSeconds) {
        & $fail 'VOLUME_PREP_TIME_EXCEEDED' @{ estimatedPrepSeconds = $estimatedPrepSeconds; maxPrepSeconds = [double]$Facts.maxPrepSeconds }
    }
    [pscustomobject]@{
        status               = 'VOLUME_PREFLIGHT_PASS'
        targetRows           = $targetRows
        sampleFixtureRows    = $sampleRows
        chunks               = $chunks
        chunkSize            = $chunkSize
        estimatedTableBytes  = $estimatedTableBytes
        estimatedIndexBytes  = $estimatedIndexBytes
        estimatedWalBytes    = $estimatedWalBytes
        retainedEvidenceBytes = $evidenceBytes
        estimatedTotalBytes  = $estimatedTotalBytes
        freeDiskBytes        = [int64]$Facts.freeDiskBytes
        estimatedPrepSeconds = $estimatedPrepSeconds
        domainRulesVerified  = $true
    } | ConvertTo-Json -Compress
}

function Write-Spec009PreflightBlock {
    param([Parameter(Mandatory)]$Manifest, [Parameter(Mandatory)]$Context, [Parameter(Mandatory)][string]$EventType, [Parameter(Mandatory)][string]$Code, [hashtable]$Details = @{})
    if ($Manifest.PSObject.Properties['runDirectory'] -and (Test-Path -LiteralPath $Manifest.runDirectory)) {
        $shaFile = Join-Path $Manifest.runDirectory 'manifest.sha256'
        if (-not (Test-Path -LiteralPath $shaFile)) {
            $manifestPath = Join-Path $Manifest.runDirectory 'manifest.json'
            $json = $Manifest | ConvertTo-Json -Depth 30 -Compress
            $digest = Get-Spec009Digest $json
            [IO.File]::WriteAllText($manifestPath, $json, [Text.UTF8Encoding]::new($false))
            [IO.File]::WriteAllText($shaFile, $digest, [Text.UTF8Encoding]::new($false))
        }
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type $EventType -Data ($Details + @{ reason = $Code }) | Out-Null
    }
    throw $Code
}

function Test-Spec009Intensive {
    param([Parameter(Mandatory)]$Manifest, [Parameter(Mandatory)]$Context, [Parameter(Mandatory)]$Facts, [string[]]$ChildArguments = @())
    Test-Spec009Basic -Manifest $Manifest -Context $Context -Facts $Manifest.basicFacts -ChildArguments $ChildArguments | Out-Null
    $block = { param([string]$Code, [hashtable]$Details = @{}) Write-Spec009PreflightBlock -Manifest $Manifest -Context $Context -EventType 'PREFLIGHT_INTENSIVE_BLOCKED' -Code $Code -Details $Details }
    if ($null -eq $Facts) { & $block 'INTENSIVE_FACTS_REQUIRED' }
    if ([string]::IsNullOrWhiteSpace($Facts.serviceHostId) -or [string]::IsNullOrWhiteSpace($Facts.generatorHostId) -or ($Facts.serviceHostId -ceq $Facts.generatorHostId)) {
        & $block 'INTENSIVE_SEPARATE_HOSTS_REQUIRED' @{ serviceHostId = $Facts.serviceHostId; generatorHostId = $Facts.generatorHostId }
    }
    if ([int]$Facts.serviceCpuCount -lt 16 -or [int64]$Facts.serviceMemoryBytes -lt (32L * 1024 * 1024 * 1024) -or [int64]$Facts.serviceFreeDiskBytes -lt (100L * 1024 * 1024 * 1024)) {
        & $block 'INTENSIVE_SERVICE_HOST_INSUFFICIENT' @{ cpu = $Facts.serviceCpuCount }
    }
    if ([int]$Facts.generatorCpuCount -lt 8 -or [int64]$Facts.generatorMemoryBytes -lt (16L * 1024 * 1024 * 1024) -or [int64]$Facts.generatorFreeDiskBytes -lt (50L * 1024 * 1024 * 1024)) {
        & $block 'INTENSIVE_GENERATOR_HOST_INSUFFICIENT' @{ cpu = $Facts.generatorCpuCount }
    }
    if ([double]$Facts.generatorCpuPct -ge 70 -or [double]$Facts.generatorRamPct -ge 75 -or [int64]$Facts.generatorSwapBytes -gt 0) {
        & $block 'INTENSIVE_GENERATOR_HEADROOM_EXCEEDED' @{ cpuPct = $Facts.generatorCpuPct; ramPct = $Facts.generatorRamPct; swap = $Facts.generatorSwapBytes }
    }
    if ([int]$Facts.pgMaxConnections -ne 80) { & $block 'INTENSIVE_PG_BUDGET_80_REQUIRED' @{ pgMaxConnections = $Facts.pgMaxConnections } }
    if ([bool]$Facts.fictitiousHashesAllowed -or [bool]$Facts.capacityInflationAllowed) {
        & $block 'INTENSIVE_SHORTCUTS_FORBIDDEN'
    }
    if ([int]$Facts.slotMinutes -ne 20 -or [int]$Facts.amSlotsPerShift -ne 12 -or [int]$Facts.pmSlotsPerShift -ne 9 -or [int]$Facts.horizonDays -ne 30 -or (-not [bool]$Facts.mondayToSaturdayOnly) -or (-not [bool]$Facts.patientSpecialtyDayUnique)) {
        & $block 'INTENSIVE_LEGAL_MATRIX_INVALID'
    }
    $targetUsers = [int64]$Facts.targetUsers
    $durationSec = [int64]$Facts.activeDurationSeconds
    $formulaMin = [int64][Math]::Ceiling($targetUsers * $durationSec * (2.0 / 30.0) * 1.25)
    $requiredOffer = if ($targetUsers -ge 3000 -and $formulaMin -lt 1000000) { 1000000L } else { $formulaMin }
    if ([int64]$Facts.plannedOfferSlots -lt $requiredOffer) {
        & $block 'INTENSIVE_OFFER_INSUFFICIENT' @{ planned = [int64]$Facts.plannedOfferSlots; required = $requiredOffer }
    }
    [pscustomobject]@{
        status            = 'INTENSIVE_PREFLIGHT_PASS'
        serviceHostId     = $Facts.serviceHostId
        generatorHostId   = $Facts.generatorHostId
        requiredOfferSlots = $requiredOffer
        plannedOfferSlots = [int64]$Facts.plannedOfferSlots
        pgMaxConnections  = [int]$Facts.pgMaxConnections
    } | ConvertTo-Json -Compress
}

function Test-Spec009Ready {
    param([Parameter(Mandatory)]$Manifest, [Parameter(Mandatory)]$Context, [Parameter(Mandatory)]$Facts, [string[]]$ChildArguments = @())
    Test-Spec009Basic -Manifest $Manifest -Context $Context -Facts $Manifest.basicFacts -ChildArguments $ChildArguments | Out-Null
    $block = { param([string]$Code, [hashtable]$Details = @{}) Write-Spec009PreflightBlock -Manifest $Manifest -Context $Context -EventType 'PREFLIGHT_READY_BLOCKED' -Code $Code -Details $Details }
    if ($null -eq $Facts) { & $block 'READY_FACTS_REQUIRED' }
    if ([int]$Facts.expiredSessionsCount -gt 0) { & $block 'READY_EXPIRED_SESSIONS' @{ expired = $Facts.expiredSessionsCount } }
    if ([int]$Facts.activeSessionsCount -lt 1) { & $block 'READY_SESSIONS_REQUIRED' }
    if ([int64]$Facts.availableOfferSlots -lt [int64]$Facts.requiredOfferSlots) {
        & $block 'READY_OFFER_EXHAUSTED' @{ available = $Facts.availableOfferSlots; required = $Facts.requiredOfferSlots }
    }
    if ([int]$Facts.bootstrapGenerations -ne 67 -or [int]$Facts.bootstrapGuardSlots -ne 4) {
        & $block 'READY_BOOTSTRAP_67_4_REQUIRED' @{ generations = $Facts.bootstrapGenerations; guardSlots = $Facts.bootstrapGuardSlots }
    }
    if (-not [bool]$Facts.guardsClean) { & $block 'READY_GUARDS_NOT_CLEAN' }
    if (-not [bool]$Facts.clockAccredited) { & $block 'READY_CLOCK_NOT_ACCREDITED' }
    if (-not [bool]$Facts.manifestImmutable) { & $block 'READY_MANIFEST_MUTABLE' }
    if ([int]$Facts.fictitiousHashesDetected -gt 0) { & $block 'READY_FICTITIOUS_HASH_DETECTED' }
    [pscustomobject]@{
        status               = 'READY_PREFLIGHT_PASS'
        profile              = $Facts.profile
        activeSessionsCount  = [int]$Facts.activeSessionsCount
        availableOfferSlots  = [int64]$Facts.availableOfferSlots
        bootstrapGenerations = 67
        bootstrapGuardSlots  = 4
    } | ConvertTo-Json -Compress
}
