[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Seed', 'Auth')][string]$Action,
    [Parameter(Mandatory)][string]$Manifest,
    [ValidateRange(1, 3000)][int]$PatientCount = 4
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'spec009-guards.ps1')

Assert-Spec009Condition ([IO.Path]::IsPathRooted($Manifest)) 'ABSOLUTE_MANIFEST_REQUIRED'
$context = [pscustomobject]@{
    runId          = $env:SPEC009_RUN_ID
    owner          = $env:SPEC009_OWNER
    repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
}
$run = [IO.File]::ReadAllText($Manifest) | ConvertFrom-Json
Assert-Spec009Manifest -Manifest $run -Context $context
if ($PatientCount -gt 128) {
    Assert-Spec009Condition ($run.PSObject.Properties['intensiveFacts']) 'INTENSIVE_PREFLIGHT_REQUIRED_FOR_MASS_FIXTURE'
}
[pscustomobject]@{
    status       = 'FIXTURE_GUARD_VERIFIED'
    action       = $Action
    runId        = $run.runId
    patientCount = $PatientCount
    externalDir  = $run.runDirectory
} | ConvertTo-Json -Compress
