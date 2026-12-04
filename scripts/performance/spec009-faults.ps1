[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('PauseRedis', 'UnpauseRedis', 'StopRedis', 'StartRedis')][string]$Fault,
    [Parameter(Mandatory)][string]$Manifest
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'spec009-finalization.ps1')

Assert-Spec009Condition ([IO.Path]::IsPathRooted($Manifest)) 'ABSOLUTE_MANIFEST_REQUIRED'
$context = [pscustomobject]@{
    runId          = $env:SPEC009_RUN_ID
    owner          = $env:SPEC009_OWNER
    repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
}
$run = [IO.File]::ReadAllText($Manifest) | ConvertFrom-Json
Assert-Spec009FrozenManifest -Manifest $run -Context $context
$redis = $run.resources.redis
Assert-Spec009Condition ($redis.container -ceq ("spec009-" + $context.runId + "-redis")) 'OWNED_REDIS_ONLY'

$dockerCmd = switch ($Fault) {
    'PauseRedis'   { @('pause', $redis.container) }
    'UnpauseRedis' { @('unpause', $redis.container) }
    'StopRedis'    { @('stop', '-t', '2', $redis.container) }
    'StartRedis'   { @('start', $redis.container) }
}
$null = Invoke-Spec009Docker -DockerArguments $dockerCmd
Write-Spec009Event -Manifest $run -Context $context -Type 'FAULT_INJECTED' -Data @{
    fault     = $Fault
    container = $redis.container
    atUtc     = [DateTimeOffset]::UtcNow.UtcDateTime.ToString('o')
} | Out-Null
[pscustomobject]@{ status = 'FAULT_APPLIED'; fault = $Fault; container = $redis.container } | ConvertTo-Json -Compress
