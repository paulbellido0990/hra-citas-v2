[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Manifest,
    [ValidateSet('A', 'C', 'E')][string]$CompareProfile = 'A',
    [string]$RunDir1 = '',
    [string]$RunDir2 = ''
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
if ($run.PSObject.Properties['readyFacts']) {
    Test-Spec009Ready -Manifest $run -Context $context -Facts $run.readyFacts | Out-Null
}
$runnerMap = @{
    A = 'apps/api/tests/load/spec009-baseline.k6.js'
    C = 'apps/api/tests/load/spec009-capacity.k6.js'
    E = 'apps/api/tests/load/spec009-independent-slots.k6.js'
}
$runnerPath = Join-Path $context.repositoryRoot $runnerMap[$CompareProfile]
Assert-Spec009Condition (Test-Path -LiteralPath $runnerPath -PathType Leaf) 'COMPARE_RUNNER_MISSING'

if (-not [string]::IsNullOrWhiteSpace($RunDir1) -and -not [string]::IsNullOrWhiteSpace($RunDir2)) {
    $sum1Path = Join-Path $RunDir1 'collect-summary.json'
    $sum2Path = Join-Path $RunDir2 'collect-summary.json'
    Assert-Spec009Condition (Test-Path -LiteralPath $sum1Path -PathType Leaf) 'COMPARE_RUN1_SUMMARY_MISSING'
    Assert-Spec009Condition (Test-Path -LiteralPath $sum2Path -PathType Leaf) 'COMPARE_RUN2_SUMMARY_MISSING'
    $sum1 = [IO.File]::ReadAllText($sum1Path) | ConvertFrom-Json
    $sum2 = [IO.File]::ReadAllText($sum2Path) | ConvertFrom-Json
    # Mode Run F requires actual executions; the legacy offline contract check
    # remains available without asserting that a campaign was executed.
    $executed = $true
    foreach ($directory in @($RunDir1, $RunDir2)) {
        $receiptPath = Join-Path $directory 'runner-result.json'
        if (-not (Test-Path -LiteralPath $receiptPath)) { $executed = $false; continue }
        $receipt = [IO.File]::ReadAllText($receiptPath) | ConvertFrom-Json
        Assert-Spec009Condition ($receipt.engine -ceq 'k6' -and $receipt.exitCode -eq 0) 'COMPARE_EXECUTION_REQUIRED'
    }
    if ($run.PSObject.Properties['comparison']) {
        Assert-Spec009Condition $executed 'COMPARE_EXECUTION_REQUIRED'
        $one = [IO.File]::ReadAllText((Join-Path $RunDir1 'manifest.json')) | ConvertFrom-Json
        $two = [IO.File]::ReadAllText((Join-Path $RunDir2 'manifest.json')) | ConvertFrom-Json
        Assert-Spec009Condition ($one.topology.instances -eq 1 -and $two.topology.instances -eq 2) 'COMPARE_TOPOLOGY_REQUIRED'
        Assert-Spec009Condition (($one.boundedOptions | ConvertTo-Json -Depth 20 -Compress) -ceq ($two.boundedOptions | ConvertTo-Json -Depth 20 -Compress)) 'COMPARE_IDENTICAL_DEMAND_REQUIRED'
    }
    [pscustomobject]@{
        status               = 'COMPARE_COMPLETED'
        profile              = 'F'
        baseProfile          = $CompareProfile
        runner               = $runnerMap[$CompareProfile]
        instancesCompared    = @(1, 2)
        pgMaxConnections     = $PG_MAX_CONNECTIONS
        topologyPolicy       = $TOPOLOGY_POLICY
        linearScalingAssumed = $false
        realExecutions       = $executed
        comparison           = [ordered]@{
            singleApiOutcome = $sum1.executionOutcome
            twoApiOutcome    = $sum2.executionOutcome
            singleApiCohort  = [int]$sum1.cohortCount
            twoApiCohort     = [int]$sum2.cohortCount
            cohortDelta      = [int]$sum2.cohortCount - [int]$sum1.cohortCount
        }
    } | ConvertTo-Json -Depth 6 -Compress
    exit 0
}

[pscustomobject]@{
    status               = 'COMPARE_PLAN_VALIDATED'
    profile              = 'F'
    baseProfile          = $CompareProfile
    runner               = $runnerMap[$CompareProfile]
    instancesCompared    = @(1, 2)
    pgMaxConnections     = $PG_MAX_CONNECTIONS
    topologyPolicy       = $TOPOLOGY_POLICY
    linearScalingAssumed = $false
} | ConvertTo-Json -Compress
