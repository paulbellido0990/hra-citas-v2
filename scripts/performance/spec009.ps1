[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Preflight', 'Provision', 'Start', 'Run', 'Reconcile', 'Collect', 'Stop', 'Clean')][string]$Mode,
    [Parameter(Mandatory)][string]$Manifest,
    [ValidateSet('Basic', 'Volume', 'Intensive', 'Ready')][string]$Stage = 'Basic',
    [ValidateSet(1,2)][int]$Instances = 1
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'spec009-finalization.ps1')
. (Join-Path $PSScriptRoot 'spec009-preflight.ps1')
. (Join-Path $PSScriptRoot 'spec009-evidence.ps1')
. (Join-Path $PSScriptRoot 'spec009-reconcile.ps1')

Assert-Spec009Condition ([IO.Path]::IsPathRooted($Manifest)) 'ABSOLUTE_MANIFEST_REQUIRED'
$context = [pscustomobject]@{ runId=$env:SPEC009_RUN_ID; owner=$env:SPEC009_OWNER; repositoryRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..')) }
$run = [IO.File]::ReadAllText($Manifest) | ConvertFrom-Json
switch ($Mode) {
    'Preflight' {
        Assert-Spec009Manifest -Manifest $run -Context $context
        switch ($Stage) {
            'Basic' {
                # Measurements are supplied by the explicit supervisor, never inferred
                # from a successful ACCEPT. No resource connection is made here.
                Test-Spec009Basic -Manifest $run -Context $context -Facts $run.basicFacts
            }
            'Volume' {
                Test-Spec009Volume -Manifest $run -Context $context -Facts $run.volumeFacts
            }
            'Intensive' {
                Test-Spec009Intensive -Manifest $run -Context $context -Facts $run.intensiveFacts
            }
            'Ready' {
                Test-Spec009Ready -Manifest $run -Context $context -Facts $run.readyFacts
            }
            default { throw 'SPEC009_STAGE_NOT_YET_IMPLEMENTED' }
        }
    }
    'Provision' {
        Test-Spec009Basic -Manifest $run -Context $context -Facts $run.basicFacts | Out-Null
        Initialize-Spec009Manifest -Manifest $run -Context $context
        Invoke-Spec009Finalized -Manifest $run -Context $context -Work {
            Write-Spec009Event -Manifest $run -Context $context -Type 'SETUP_PROVISION' -Data @{ scope='Base process supervisor only; SQL and Redis remain unprovisioned' }
        }
    }
    'Start' {
        try {
            if ($Instances -eq 2) {
                Start-Spec009TwoApis -Manifest $run -Context $context -PlanPath (Join-Path $run.runDirectory 'apis-plan.json')
            } else { Start-Spec009BaseProcess -Manifest $run -Context $context -Node $run.setup.node -EntryFile $run.setup.entry | Out-Null }
        } catch { Stop-Spec009Run -Manifest $run -Context $context; throw }
    }
    'Collect' { Invoke-Spec009Collect -Manifest $run -Context $context }
    'Reconcile' { Invoke-Spec009Reconcile -Manifest $run -Context $context }
    'Stop' { Stop-Spec009Run -Manifest $run -Context $context }
    'Clean' { Clear-Spec009Run -Manifest $run -Context $context }
    default {
        # No unimplemented mode can create resources or silently pretend success.
        Invoke-Spec009Finalized -Manifest $run -Context $context -Work { throw 'SPEC009_MODE_NOT_YET_IMPLEMENTED' }
    }
}
