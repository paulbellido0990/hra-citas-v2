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
