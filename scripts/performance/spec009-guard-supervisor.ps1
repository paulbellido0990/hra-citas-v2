Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'spec009-resources.ps1')

# A single transient connection from maintenance4; the exclusive run lock
# serializes supervisor maintenance. Never borrow the suspended API channel.
function Repair-Spec009GuardOwner {
    param($Manifest, $Context, [string]$InstanceId, [string]$MaintenanceRole)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    Assert-Spec009Condition (Test-Spec009Uuid $InstanceId) 'EXACT_INSTANCE_REQUIRED'
    Assert-Spec009Condition ($MaintenanceRole -cmatch '^[a-z][a-z0-9_]{1,62}$') 'EXPLICIT_MAINTENANCE_ROLE_REQUIRED'
    $events = @(Get-Spec009Events -Manifest $Manifest -Context $Context)
    $receipts = @($events | Where-Object { $_.type -eq 'PROCESS_CREATED' -and $_.data.incarnation -ceq $InstanceId })
    Assert-Spec009Condition ($receipts.Count -eq 1) 'EXACT_PROCESS_RECEIPT_REQUIRED'
    $identity = $receipts[0].data
    $child = Get-Process -Id $identity.pid -ErrorAction SilentlyContinue
    if ($child -and -not $child.HasExited -and -not (Test-Spec009ProcessClosed -Identity $identity)) {
        # A matching live incarnation can reopen work. Inaccessibility, heartbeat
        # or age never establishes death. A recycled PID is never signalled.
        if ((Get-Spec009ProcessStamp $child) -ceq $identity.started) {
            return [pscustomobject]@{status='RETAINED_ALIVE'}
        }
    }
    $containers = @($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.kind -eq 'postgres' })
    $databases = @($events | Where-Object { $_.type -eq 'DATABASE_CREATED' })
    Assert-Spec009Condition ($containers.Count -eq 1 -and $databases.Count -eq 1) 'EXACT_DATABASE_RECEIPT_REQUIRED'
    $container = Get-Spec009Container -Manifest $Manifest -Context $Context -Identity $containers[0].data
    Assert-Spec009Condition ($container -and $container.State.Running -and -not $container.State.Paused) 'MAINTENANCE_DATABASE_UNAVAILABLE'
    $lockPath = Join-Path $Manifest.runDirectory 'maintenance.lock'
    Assert-Spec009ExternalPath -Path $lockPath -RepositoryRoot $Context.repositoryRoot -RunDirectory $Manifest.runDirectory
    $lock = $null
    try {
        $lock = [IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    } catch { return [pscustomobject]@{status='RETAINED_MAINTENANCE_BUSY'} }
    try {
        $prefix = @('exec','-i',$containers[0].data.id,'psql','-X','-v','ON_ERROR_STOP=1','-U',$MaintenanceRole,'-d',$Manifest.resources.postgres.database,'-qAt','-f','-')
        # One psql/connection, one transaction. The immutable database OID and
        # role are asserted before touching technical state. No output of SQL
        # connection strings, row bodies, session identities or credentials.
        $databaseOid = [long]$databases[0].data.databaseOid
        $databaseName = $Manifest.resources.postgres.database
        Assert-Spec009Condition ($databaseName -cmatch '^hra_test_spec009_[0-9a-f]{32}$') 'EXACT_DATABASE_REQUIRED'
        $runId = $Context.runId
        $sql = @"
BEGIN;
SET LOCAL statement_timeout='750ms'; SET LOCAL lock_timeout='750ms';
DO `$identity`$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datname='$databaseName' AND oid=$databaseOid)
    OR current_user<>'$MaintenanceRole' THEN RAISE EXCEPTION 'DATABASE_INCARNATION_OR_ROLE'; END IF;
END `$identity`$;
WITH remote AS MATERIALIZED (
 SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
 AND application_name IN ('spec009-pool:$InstanceId','spec009-notify:$InstanceId')) AS active
), owned AS MATERIALIZED (
 SELECT establishment_id,slot,token,owner_run_id,owner_instance_id FROM report_admission_guard
 WHERE owner_run_id='$runId'::uuid AND owner_instance_id='$InstanceId'::uuid AND NOT (SELECT active FROM remote)
), released AS MATERIALIZED (
 SELECT spec009_release_report_guard(establishment_id,slot,token,owner_run_id,owner_instance_id) AS ok FROM owned
)
SELECT CASE WHEN (SELECT active FROM remote) THEN 'RETAINED_REMOTE_WORK'
 WHEN EXISTS(SELECT 1 FROM released WHERE NOT ok) THEN 'RETAINED_CAS_UNPROVEN' ELSE 'RECONCILED' END;
COMMIT;
"@
        $output = Invoke-Spec009Docker -DockerArguments $prefix -InputText $sql
        $states = @($output -split '[\r\n]+' | Where-Object { $_ -in @('RETAINED_REMOTE_WORK','RETAINED_CAS_UNPROVEN','RECONCILED') })
        Assert-Spec009Condition ($states.Count -eq 1) 'MAINTENANCE_RESULT_UNPROVEN'
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'GUARD_SUPERVISOR_CHECK' -Data @{instanceId=$InstanceId;status=$states[0];maintenanceConnections=1;processDeathProven=$true}
        return [pscustomobject]@{status=$states[0]}
    } finally { if ($lock) { $lock.Dispose() } }
}

function Repair-Spec009RunGuards {
    param($Manifest, $Context)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    $events = @(Get-Spec009Events -Manifest $Manifest -Context $Context)
    $containers = @($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.kind -eq 'postgres' })
    $databases = @($events | Where-Object { $_.type -eq 'DATABASE_CREATED' })
    if (-not $databases.Count) { return }
    Assert-Spec009Condition ($containers.Count -eq 1 -and $databases.Count -eq 1) 'EXACT_DATABASE_RECEIPT_REQUIRED'
    $container=Get-Spec009Container -Manifest $Manifest -Context $Context -Identity $containers[0].data
    if (-not $container -or -not $container.State.Running -or $container.State.Paused) {
        $proofIndex=-1
        for ($i=0; $i -lt $events.Count; $i++) {
            if ($events[$i].type -eq 'GUARD_RUN_PROOF') { $proofIndex=$i }
            elseif ($events[$i].type -in @('PROCESS_INTENT','PROCESS_CREATED','CONTAINER_STARTED','RUN_RESUMED','STARTED')) { $proofIndex=-1 }
        }
        if ($proofIndex -ge 0 -and (-not $container -or -not $container.State.Paused)) { return }
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'EVIDENCE_PENDING' -Data @{attempts=@('guard-owner-proof');reason='DURABLE_GUARD_UNRECONCILED'}
        return
    }
    $prefix=@('exec','-i',$containers[0].data.id,'psql','-X','-v','ON_ERROR_STOP=1','-U','spec009_migrator','-d',$Manifest.resources.postgres.database,'-qAt','-f','-')
    $oid=[long]$databases[0].data.databaseOid
    $name=$Manifest.resources.postgres.database
    Assert-Spec009Condition ($name -cmatch '^hra_test_spec009_[0-9a-f]{32}$') 'EXACT_DATABASE_REQUIRED'
    # A negative isolation test may recreate its OWN empty database, but the
    # old application receipt must continue rejecting reuse. Teardown attests
    # the new exact OID/catalog only; it never grants application admission.
    $negative=@($events | Where-Object { $_.type -eq 'DATABASE_RECREATED_FOR_ISOLATION_NEGATIVE' })
    if ($negative.Count) {
        $rejected=@($events | Where-Object { $_.type -eq 'DATABASE_REUSE_REJECTED' })
        $processes=@($events | Where-Object { $_.type -in @('PROCESS_INTENT','PROCESS_CREATED') })
        Assert-Spec009Condition ($negative.Count -eq 1 -and $rejected.Count -eq 1 -and -not $processes.Count) 'NEGATIVE_TEARDOWN_SCOPE_REQUIRED'
        $receipt=$negative[0].data
        Assert-Spec009Condition ($receipt.database -ceq $name -and $receipt.incarnation -ceq $Manifest.resources.postgres.incarnation -and $receipt.oldDatabaseOid -ceq $databases[0].data.databaseOid -and $receipt.newDatabaseOid -cmatch '^\d+$' -and $receipt.newDatabaseOid -ne $receipt.oldDatabaseOid -and $receipt.emptyTemplate -ceq 'template0' -and $rejected[0].data.newDatabaseOid -ceq $receipt.newDatabaseOid) 'NEGATIVE_DATABASE_INCARNATION'
        $newOid=[long]$receipt.newDatabaseOid
        $catalog=Invoke-Spec009Docker -DockerArguments @('exec','-i',$containers[0].data.id,'psql','-X','-v','ON_ERROR_STOP=1','-U','spec009_migrator','-d','postgres','-qAt','-f','-') -InputText "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='$name' AND oid=$newOid AND pg_get_userbyid(datdba)='spec009_migrator');"
        Assert-Spec009Condition ($catalog -ceq 't') 'NEGATIVE_DATABASE_CATALOG_PROOF'
        $empty=Invoke-Spec009Docker -DockerArguments $prefix -InputText "SELECT current_database()='$name' AND (SELECT oid=$newOid FROM pg_database WHERE datname=current_database()) AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND c.relkind IN ('r','p','v','m','f'));"
        Assert-Spec009Condition ($empty -ceq 't') 'NEGATIVE_DATABASE_NOT_EMPTY'
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'GUARD_RUN_PROOF' -Data @{schemaPresent=$false;remaining=0;disposition='Owned empty isolation negative; application reuse rejected'}
        return
    }
    $scope="DO `$scope`$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datname='$name' AND oid=$oid) THEN RAISE EXCEPTION 'DATABASE_INCARNATION_OR_ROLE'; END IF; END `$scope`$; "
    $has=Invoke-Spec009Docker -DockerArguments $prefix -InputText ($scope+"SELECT to_regclass('public.report_admission_guard') IS NOT NULL;")
    if ($has -ceq 'f') {
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'GUARD_RUN_PROOF' -Data @{schemaPresent=$false;remaining=0}
        return
    }
    Assert-Spec009Condition ($has -ceq 't') 'GUARD_SCHEMA_UNPROVEN'
    foreach ($process in @($events | Where-Object { $_.type -eq 'PROCESS_CREATED' })) {
        $null=Repair-Spec009GuardOwner -Manifest $Manifest -Context $Context -InstanceId $process.data.incarnation -MaintenanceRole 'spec009_migrator'
    }
    $runId=$Context.runId
    $rows=Invoke-Spec009Docker -DockerArguments $prefix -InputText ($scope+"SELECT token::text FROM report_admission_guard WHERE owner_run_id='$runId'::uuid ORDER BY token;")
    $remaining=@($rows -split '[\r\n]+' | Where-Object { $_ })
    foreach ($attempt in $remaining) { Assert-Spec009Condition (Test-Spec009Uuid $attempt) 'GUARD_PROOF_UNPROVEN' }
    $prior=@($events | Where-Object { $_.type -eq 'EVIDENCE_PENDING' -and $_.data.reason -eq 'DURABLE_GUARD_UNRECONCILED' } | ForEach-Object { $_.data.attempts })
    $resolved=@($prior | Where-Object { $_ -notin $remaining })
    if ($resolved.Count) { Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'EVIDENCE_RECONCILED' -Data @{attempts=$resolved;reason='DURABLE_GUARD_PROVEN_CLOSED'} }
    if (-not $remaining.Count) { Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'GUARD_RUN_PROOF' -Data @{schemaPresent=$true;remaining=0} }
    if ($remaining.Count) {
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'EVIDENCE_PENDING' -Data @{attempts=$remaining;reason='DURABLE_GUARD_UNRECONCILED'}
    }
}

function Test-Spec009BackendClosed {
    param($Manifest, $Context, [string]$InstanceId, [int]$BackendPid, $BackendStart, [string]$ApplicationName)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    Assert-Spec009Condition ((Test-Spec009Uuid $InstanceId) -and $BackendPid -gt 0) 'FULL_BACKEND_IDENTITY_REQUIRED'
    Assert-Spec009Condition ($ApplicationName -cin @(('spec009-pool:'+$InstanceId),('spec009-notify:'+$InstanceId))) 'EXACT_BACKEND_APPLICATION_REQUIRED'
    try { $instant=Get-Spec009Instant $BackendStart } catch { throw 'SPEC009_FULL_BACKEND_START_REQUIRED' }
    $start=$instant.UtcDateTime.ToString('o')
    $events=@(Get-Spec009Events -Manifest $Manifest -Context $Context)
    $owners=@($events | Where-Object { $_.type -eq 'PROCESS_CREATED' -and $_.data.incarnation -ceq $InstanceId })
    $containers=@($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.kind -eq 'postgres' })
    $databases=@($events | Where-Object { $_.type -eq 'DATABASE_CREATED' })
    Assert-Spec009Condition ($owners.Count -eq 1 -and $containers.Count -eq 1 -and $databases.Count -eq 1) 'EXACT_OWNER_DATABASE_RECEIPTS_REQUIRED'
    $container=Get-Spec009Container -Manifest $Manifest -Context $Context -Identity $containers[0].data
    Assert-Spec009Condition ($container -and $container.State.Running -and -not $container.State.Paused) 'MAINTENANCE_DATABASE_UNAVAILABLE'
    $lockPath=Join-Path $Manifest.runDirectory 'maintenance.lock'
    Assert-Spec009ExternalPath -Path $lockPath -RepositoryRoot $Context.repositoryRoot -RunDirectory $Manifest.runDirectory
    $lock=$null
    try { $lock=[IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None) }
    catch { return $false }
    try {
        $oid=[long]$databases[0].data.databaseOid
        $database=$Manifest.resources.postgres.database
        Assert-Spec009Condition ($database -cmatch '^hra_test_spec009_[0-9a-f]{32}$') 'EXACT_DATABASE_REQUIRED'
        $sql="BEGIN; SET LOCAL statement_timeout='750ms'; SELECT NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid=$BackendPid AND backend_start='$start'::timestamptz AND application_name='$ApplicationName') AND EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datname='$database' AND oid=$oid); COMMIT;"
        $output=Invoke-Spec009Docker -DockerArguments @('exec','-i',$containers[0].data.id,'psql','-X','-v','ON_ERROR_STOP=1','-U','spec009_migrator','-d',$database,'-qAt','-f','-') -InputText $sql
        Assert-Spec009Condition ($output -in @('t','f')) 'BACKEND_CLOSURE_RESULT_UNPROVEN'
        return $output -ceq 't'
    } finally { if ($lock) { $lock.Dispose() } }
}
