[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Preflight', 'Provision', 'Start', 'Run', 'Reconcile', 'Collect', 'Stop', 'Clean')][string]$Mode,
    [Parameter(Mandatory)][string]$Manifest,
    [ValidateSet('Basic', 'Volume', 'Intensive', 'Ready')][string]$Stage = 'Basic',
    [ValidateSet(1,2)][int]$Instances = 1,
    [ValidateSet('', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'Stress3000', 'Demand800')][string]$Profile = '',
    [ValidateSet('off', 'cold', 'warm')][string]$Cache = 'warm',
    [ValidateRange(0, 300)][int]$BoundedIterations = 0
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'spec009-finalization.ps1')
. (Join-Path $PSScriptRoot 'spec009-preflight.ps1')
. (Join-Path $PSScriptRoot 'spec009-evidence.ps1')
. (Join-Path $PSScriptRoot 'spec009-reconcile.ps1')

function Acquire-Spec009LabMutualExclusionLock {
    param([Parameter(Mandatory)][string]$LockDir, [Parameter(Mandatory)][string]$RunId, [Parameter(Mandatory)][string]$ProfileName)
    if (-not (Test-Path -LiteralPath $LockDir)) { [IO.Directory]::CreateDirectory($LockDir) | Out-Null }
    $lockPath = Join-Path $LockDir 'spec009-lab.lock'
    for ($attempt = 0; $attempt -lt 2; $attempt++) {
        try {
            $fs = [IO.File]::Open($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            try {
                $payload = ([ordered]@{
                    pid           = $PID
                    runId         = $RunId
                    profile       = $ProfileName
                    acquiredAtUtc = [DateTimeOffset]::UtcNow.UtcDateTime.ToString('o')
                } | ConvertTo-Json -Compress)
                $bytes = [Text.UTF8Encoding]::new($false).GetBytes($payload)
                $fs.Write($bytes, 0, $bytes.Length)
                $fs.Flush()
            } finally { $fs.Dispose() }
            return $lockPath
        } catch [IO.IOException] {
            if (Test-Path -LiteralPath $lockPath -PathType Leaf) {
                $stale = $false
                try {
                    $existing = [IO.File]::ReadAllText($lockPath) | ConvertFrom-Json
                    if ($existing -and $existing.pid) {
                        $holder = Get-Process -Id ([int]$existing.pid) -ErrorAction SilentlyContinue
                        if (-not $holder) { $stale = $true }
                    }
                } catch { $stale = $false }
                if ($stale) {
                    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
                    continue
                }
            }
            throw 'SPEC009_LAB_MUTUAL_EXCLUSION_LOCKED'
        }
    }
    throw 'SPEC009_LAB_MUTUAL_EXCLUSION_LOCKED'
}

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
        if ($run.PSObject.Properties['readyFacts'] -and -not $run.PSObject.Properties['evaluation']) {
            $boundProfile = if ($run.PSObject.Properties['comparison']) { 'F' } else { [string]$run.readyFacts.profile }
            $purpose = if ($run.PSObject.Properties['boundedOptions']) { 'bounded' } else { 'acceptance' }
            $binding = [ordered]@{ profile=$boundProfile; purpose=$purpose; configurationSha=$run.configurationSha; bindingSha=(Get-Spec009Digest ($boundProfile + '|' + $purpose + '|' + $run.configurationSha)) }
            $run | Add-Member -NotePropertyName 'evaluation' -NotePropertyValue ([pscustomobject]$binding)
        }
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
    'Run' {
        Assert-Spec009Manifest -Manifest $run -Context $context
        Assert-Spec009Condition (-not [string]::IsNullOrWhiteSpace($Profile)) 'SPEC009_RUN_PROFILE_REQUIRED'
        # Mandatory Preflight -Stage Ready gate before every Run (I5 stage 4)
        Assert-Spec009Condition ([bool]($run.PSObject.Properties['readyFacts'])) 'READY_FACTS_REQUIRED'
        Test-Spec009Ready -Manifest $run -Context $context -Facts $run.readyFacts | Out-Null
        $boundProfile = if ($run.PSObject.Properties['evaluation']) { [string]$run.evaluation.profile } elseif ($run.PSObject.Properties['comparison']) { 'F' } else { [string]$run.readyFacts.profile }
        $declaredProfile = if ($run.PSObject.Properties['comparison']) { 'F' } else { [string]$run.readyFacts.profile }
        Assert-Spec009Condition ($boundProfile -ceq $Profile -and $boundProfile -ceq $declaredProfile) 'PROFILE_MISMATCH'
        $purpose = if ($BoundedIterations -gt 0) { 'bounded' } else { 'acceptance' }
        $declaredPurpose = if ($run.PSObject.Properties['evaluation']) { [string]$run.evaluation.purpose } elseif ($run.PSObject.Properties['boundedOptions']) { 'bounded' } else { 'acceptance' }
        Assert-Spec009Condition ($purpose -ceq $declaredPurpose) 'PROFILE_CONFIGURATION_MISMATCH'
        if ($run.PSObject.Properties['evaluation']) {
            $purpose = if ($BoundedIterations -gt 0) { 'bounded' } else { 'acceptance' }
            Assert-Spec009Condition ($run.evaluation.purpose -ceq $purpose -and $run.evaluation.configurationSha -ceq $run.configurationSha -and $run.evaluation.bindingSha -ceq (Get-Spec009Digest ($boundProfile + '|' + $purpose + '|' + $run.configurationSha))) 'PROFILE_CONFIGURATION_MISMATCH'
        }

        $runnerMap = @{
            A          = 'apps/api/tests/load/spec009-baseline.k6.js'
            B          = 'apps/api/tests/load/spec009-navigation.k6.js'
            C          = 'apps/api/tests/load/spec009-capacity.k6.js'
            D          = 'apps/api/tests/load/spec009-contention.k6.js'
            E          = 'apps/api/tests/load/spec009-independent-slots.k6.js'
            F          = 'scripts/performance/spec009-compare.ps1'
            G          = 'apps/api/tests/load/spec009-cache-efficiency.k6.js'
            H          = 'apps/api/tests/load/spec009-cache-fault.k6.js'
            Stress3000 = 'apps/api/tests/load/spec009-stress.k6.js'
            Demand800  = 'apps/api/tests/load/spec009-demand.k6.js'
        }
        $runnerRel = $runnerMap[$Profile]
        $runnerFull = Join-Path $context.repositoryRoot $runnerRel
        Assert-Spec009Condition (Test-Path -LiteralPath $runnerFull -PathType Leaf) 'SPEC009_RUNNER_MISSING'

        $lockDir = if (-not [string]::IsNullOrWhiteSpace($env:SPEC009_LOCK_DIR)) { $env:SPEC009_LOCK_DIR } else { Split-Path -Parent $run.runDirectory }
        $lockPath = Acquire-Spec009LabMutualExclusionLock -LockDir $lockDir -RunId $run.runId -ProfileName $Profile
        try {
            Write-Spec009Event -Manifest $run -Context $context -Type 'RUN_STARTED' -Data @{
                profile           = $Profile
                cache             = $Cache
                runner            = $runnerRel
                boundedIterations = $BoundedIterations
                atUtc             = [DateTimeOffset]::UtcNow.UtcDateTime.ToString('o')
            } | Out-Null

            if ($Profile -eq 'F') {
                Assert-Spec009Condition ([bool]$run.PSObject.Properties['comparison']) 'SPEC009_COMPARE_RUNS_REQUIRED'
                & $runnerFull -Manifest $Manifest -CompareProfile $run.comparison.profile -RunDir1 $run.comparison.runDir1 -RunDir2 $run.comparison.runDir2
            } else {
                $saved = @{}
                foreach ($name in @('SPEC009_MANIFEST_FILE', 'SPEC009_RUNNER_FILE', 'SPEC009_BOUNDED_ITERATIONS', 'SPEC009_SUPERVISOR_INCARNATION')) {
                    $saved[$name] = [Environment]::GetEnvironmentVariable($name)
                }
                try {
                    $env:SPEC009_MANIFEST_FILE = $Manifest
                    $env:SPEC009_RUNNER_FILE = $runnerFull
                    $env:SPEC009_BOUNDED_ITERATIONS = [string]$BoundedIterations
                    $nodeBin = Get-Spec009NodeBinary
                    $nodeFull = if (Test-Path -LiteralPath $nodeBin) { [IO.Path]::GetFullPath($nodeBin) } else { (Get-Command $nodeBin -ErrorAction Stop).Source }
                    $nodeDigest = (Get-FileHash -LiteralPath $nodeFull -Algorithm SHA256).Hash.ToLowerInvariant()
                    $supIncarnation = 'runner-supervisor-' + $Profile + '-' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                    $env:SPEC009_SUPERVISOR_INCARNATION = $supIncarnation
                    Write-Spec009Event -Manifest $run -Context $context -Type 'PROCESS_INTENT' -Data @{
                        incarnation      = $supIncarnation
                        kind             = 'runner-supervisor'
                        executable       = $nodeFull
                        executableDigest = $nodeDigest
                    } | Out-Null
                    $res = Invoke-Spec009NodeChild -ScriptPath (Join-Path $PSScriptRoot 'spec009-runner.mjs') -NodeBinary $nodeFull
                    $code = $res.ExitCode
                    $out = $res.Stdout.Trim()
                    Write-Spec009Event -Manifest $run -Context $context -Type 'RUN_FINISHED' -Data @{ profile=$Profile; runner=$runnerRel; exitCode=$code } | Out-Null
                    if ($code -ne 0) { throw ("SPEC009_RUNNER_EXIT:" + $code) }
                    $out
                } finally {
                    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
                }
            }
        } finally {
            Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
        }
    }
    'Collect' { Invoke-Spec009Collect -Manifest $run -Context $context }
    'Reconcile' { Invoke-Spec009Reconcile -Manifest $run -Context $context }
    'Stop' { Stop-Spec009Run -Manifest $run -Context $context }
    'Clean' { Clear-Spec009Run -Manifest $run -Context $context | ConvertTo-Json -Depth 20 -Compress }
    default {
        # No unimplemented mode can create resources or silently pretend success.
        Invoke-Spec009Finalized -Manifest $run -Context $context -Work { throw 'SPEC009_MODE_NOT_YET_IMPLEMENTED' }
    }
}
