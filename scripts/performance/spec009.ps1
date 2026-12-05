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

            if ($BoundedIterations -gt 0) {
                $nodeBin = Get-Spec009NodeBinary
                $ledgerPath = Join-Path $run.runDirectory 'ledger.ndjson'
                $boundedRunnerJs = @'
import { createHash } from 'node:crypto';
import { readFileSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ledgerMod = await import(pathToFileURL(process.env.SPEC009_LEDGER_MOD).href);
const manifest = JSON.parse(readFileSync(process.env.SPEC009_MANIFEST_FILE, 'utf8'));
const sessionsDoc = JSON.parse(readFileSync(process.env.SPEC009_SESSIONS_FILE, 'utf8'));
const iterations = Number(process.env.SPEC009_BOUNDED_ITERATIONS);
const profile = process.env.SPEC009_PROFILE;
const ledgerFile = process.env.SPEC009_LEDGER_FILE;
const apis = manifest.resources.apis.map((a) => ({
  url: `http://${a.host}:${a.port}`,
  instanceId: a.incarnation,
}));
const origin = manifest.origin || apis[0].url;
const macro = ledgerMod.buildMacrocycle21_6_3();
const actor = sessionsDoc.sessions[0];
const slotIds = Array.isArray(sessionsDoc.partitions?.[0]?.slotIds) ? sessionsDoc.partitions[0].slotIds : [];
let slotCursor = 0;
let appointmentId = null;
let version = 1;
let written = 0;

for (let i = 0; i < iterations; i++) {
  const step = profile === 'C' || profile === 'Stress3000' || profile === 'Demand800'
    ? macro[i % macro.length]
    : profile === 'B' || profile === 'G' || profile === 'H'
      ? { operationId: ['listActiveSpecialties', 'listActiveConsultationRooms', 'listAvailability'][i % 3], category: 'F' }
      : { operationId: i % 2 === 0 ? 'listActiveSpecialties' : 'confirmOwnAppointment', category: i % 2 === 0 ? 'F' : 'M' };
  const ordinal = i + 1;
  const target = apis[ordinal % apis.length];
  const correlationId = ledgerMod.deterministicUuidV4(202699, 1, ordinal);
  const idempotencyKey = step.category === 'M' ? ledgerMod.deterministicUuidV4(202700, 1, ordinal) : null;
  const receiptDigest = idempotencyKey ? createHash('sha256').update(idempotencyKey, 'utf8').digest('hex') : null;
  let method = 'GET';
  let path = '/api/v1/catalogs/specialties?limit=20';
  let body = undefined;
  let expectedStatuses = [200];
  let legitimacy = { legitimate: true, source: 'LEGITIMATE' };

  if (step.operationId === 'listActiveConsultationRooms') {
    path = '/api/v1/catalogs/consultation-rooms?limit=20';
  } else if (step.operationId === 'listAvailability') {
    path = '/api/v1/scheduling/availability?limit=20';
  } else if (step.operationId === 'getPatientPortalSummary') {
    path = '/api/v1/patient-portal/summary';
  } else if (step.operationId === 'listOwnAppointments') {
    path = '/api/v1/appointments';
  } else if (step.operationId === 'confirmOwnAppointment') {
    method = 'POST';
    path = '/api/v1/appointments';
    const slotId = slotIds[slotCursor++] || '';
    if (!slotId) legitimacy = { legitimate: false, source: 'FIXTURE_DEFECT' };
    body = JSON.stringify({ targetSlotId: slotId, modality: 'SIS', confirmed: true });
    expectedStatuses = [201];
  } else if (step.operationId === 'rescheduleOwnAppointment') {
    method = 'POST';
    const targetSlotId = slotIds[slotCursor++] || '';
    if (!appointmentId || !targetSlotId) legitimacy = { legitimate: false, source: 'FIXTURE_DEFECT' };
    path = `/api/v1/appointments/${appointmentId}/reschedule`;
    body = JSON.stringify({ expectedVersion: version, confirmed: true, targetSlotId, reasonCode: 'PATIENT_REQUEST' });
    expectedStatuses = [200];
  } else if (step.operationId === 'cancelOwnAppointment') {
    method = 'POST';
    if (!appointmentId) legitimacy = { legitimate: false, source: 'FIXTURE_DEFECT' };
    path = `/api/v1/appointments/${appointmentId}/cancel`;
    body = JSON.stringify({ expectedVersion: version, confirmed: true });
    expectedStatuses = [200];
  }

  const emittedMs = Date.now();
  const emit = ledgerMod.buildEmitEvent({
    runId: manifest.runId,
    actorOpaque: actor.actorOpaque,
    ordinal,
    operationId: step.operationId,
    category: step.category,
    instanceId: target.instanceId,
    emittedMs,
    legitimacy,
    correlationId,
    idempotencyDigest: receiptDigest,
  });
  appendFileSync(ledgerFile, JSON.stringify(emit) + '\n', 'utf8');
  written++;

  const headers = {
    cookie: actor.cookie,
    'x-correlation-id': correlationId,
    ...(method === 'POST' ? {
      'content-type': 'application/json',
      'x-csrf-token': actor.csrfToken,
      'idempotency-key': idempotencyKey,
      origin,
    } : {}),
  };
  let status = 0;
  let respBody = '';
  try {
    const reply = await fetch(`${target.url}${path}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(8000),
    });
    status = reply.status;
    respBody = await reply.text();
  } catch {
    status = 0;
    respBody = '';
  }
  const finishedMs = Date.now();
  if (step.operationId === 'confirmOwnAppointment' && status === 201) {
    const parsed = JSON.parse(respBody);
    appointmentId = parsed.appointmentId;
    version = Number(parsed.version ?? 1);
  } else if (step.operationId === 'rescheduleOwnAppointment' && status === 200) {
    const parsed = JSON.parse(respBody);
    version = Number(parsed.version ?? version + 1);
  } else if (step.operationId === 'cancelOwnAppointment' && status === 200) {
    appointmentId = null;
    version = 1;
  }

  const classified = ledgerMod.classifyHttpAttempt({ status, body: respBody }, expectedStatuses);
  const fin = ledgerMod.buildFinEvent({
    runId: manifest.runId,
    actorOpaque: actor.actorOpaque,
    ordinal,
    emittedMs,
    finishedMs,
    ...classified,
    receiptRef: receiptDigest,
  });
  appendFileSync(ledgerFile, JSON.stringify(fin) + '\n', 'utf8');
  written++;
}

console.log(JSON.stringify({
  status: 'BOUNDED_RUN_COMPLETED',
  profile,
  boundedValidation: true,
  claimsTargetCapacity: false,
  iterations,
  eventsWritten: written,
}));
'@
                $prevMod = $env:SPEC009_LEDGER_MOD
                $prevMan = $env:SPEC009_MANIFEST_FILE
                $prevSes = $env:SPEC009_SESSIONS_FILE
                $prevLed = $env:SPEC009_LEDGER_FILE
                $prevIt  = $env:SPEC009_BOUNDED_ITERATIONS
                $prevPr  = $env:SPEC009_PROFILE
                try {
                    $env:SPEC009_LEDGER_MOD = Join-Path $context.repositoryRoot 'apps/api/tests/load/spec009-ledger.js'
                    $env:SPEC009_MANIFEST_FILE = $Manifest
                    $env:SPEC009_SESSIONS_FILE = $run.sessionFile
                    $env:SPEC009_LEDGER_FILE = $ledgerPath
                    $env:SPEC009_BOUNDED_ITERATIONS = [string]$BoundedIterations
                    $env:SPEC009_PROFILE = $Profile
                    $runOut = & $nodeBin --input-type=module -e $boundedRunnerJs 2>&1
                    if ($LASTEXITCODE -ne 0) { throw ("SPEC009_BOUNDED_RUN_FAILED:" + ($runOut -join ' ')) }
                    Write-Spec009Event -Manifest $run -Context $context -Type 'RUN_FINISHED' -Data @{
                        profile           = $Profile
                        boundedValidation = $true
                        status            = 'COMPLETED'
                    } | Out-Null
                    ($runOut -join "`n").Trim()
                } finally {
                    $env:SPEC009_LEDGER_MOD = $prevMod
                    $env:SPEC009_MANIFEST_FILE = $prevMan
                    $env:SPEC009_SESSIONS_FILE = $prevSes
                    $env:SPEC009_LEDGER_FILE = $prevLed
                    $env:SPEC009_BOUNDED_ITERATIONS = $prevIt
                    $env:SPEC009_PROFILE = $prevPr
                }
            } elseif (-not [string]::IsNullOrWhiteSpace($env:SPEC009_K6_BIN) -and (Test-Path -LiteralPath $env:SPEC009_K6_BIN)) {
                & $env:SPEC009_K6_BIN run $runnerFull
                $code = $LASTEXITCODE
                Write-Spec009Event -Manifest $run -Context $context -Type 'RUN_FINISHED' -Data @{
                    profile  = $Profile
                    exitCode = $code
                } | Out-Null
                if ($code -ne 0) { throw ("SPEC009_K6_EXIT:" + $code) }
            } else {
                throw 'SPEC009_K6_BINARY_REQUIRED'
            }
        } finally {
            Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
        }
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
