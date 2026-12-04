[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Manifest,
    [ValidateSet('A', 'C', 'E')][string]$CompareProfile = 'A'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'spec009-preflight.ps1')

# Profile F: 1 vs 2 API comparison with identical demand, data, and fixed PG_MAX_CONNECTIONS = 80.
# NO_LOAD_BALANCER: direct addressing to owned API instances only (no NGINX/proxy).
$PG_MAX_CONNECTIONS = 80
$TOPOLOGY_POLICY = 'NO_LOAD_BALANCER'

Assert-Spec009Condition ([IO.Path]::IsPathRooted($Manifest)) 'ABSOLUTE_MANIFEST_REQUIRED'
$context = [pscustomobject]@{
    runId          = $env:SPEC009_RUN_ID
    owner          = $env:SPEC009_OWNER
    repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
}
$run = [IO.File]::ReadAllText($Manifest) | ConvertFrom-Json
Assert-Spec009Manifest -Manifest $run -Context $context
$runnerMap = @{
    A = 'apps/api/tests/load/spec009-baseline.k6.js'
    C = 'apps/api/tests/load/spec009-capacity.k6.js'
    E = 'apps/api/tests/load/spec009-independent-slots.k6.js'
}
$runnerPath = Join-Path $context.repositoryRoot $runnerMap[$CompareProfile]
Assert-Spec009Condition (Test-Path -LiteralPath $runnerPath -PathType Leaf) 'COMPARE_RUNNER_MISSING'

[pscustomobject]@{
    status            = 'COMPARE_PLAN_VALIDATED'
    profile           = 'F'
    baseProfile       = $CompareProfile
    runner            = $runnerMap[$CompareProfile]
    instancesCompared = @(1, 2)
    pgMaxConnections  = $PG_MAX_CONNECTIONS
    topologyPolicy    = $TOPOLOGY_POLICY
    linearScalingAssumed = $false
} | ConvertTo-Json -Compress
