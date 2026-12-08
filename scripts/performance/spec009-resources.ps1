Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'spec009-manifest.ps1')

function Get-Spec009ProcessStamp {
    param([Diagnostics.Process]$Process)
    if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
        return $Process.StartTime.ToUniversalTime().Ticks.ToString()
    }
    # /proc field 22 is the stable boot-relative start tick. Deriving wall-clock
    # StartTime in different .NET supervisors can introduce rounding drift.
    $stat = [IO.File]::ReadAllText('/proc/' + $Process.Id + '/stat')
    $fields = $stat.Substring($stat.LastIndexOf(') ') + 2) -split ' '
    return 'linux:' + $fields[19]
}

function Invoke-Spec009Docker {
    param([string[]]$DockerArguments, [string]$InputText)
    # Used only with exact registered identities. Never print inspect output,
    # which can contain container environment, or pass credentials on the CLI.
    Assert-Spec009Arguments -ChildArguments $DockerArguments
    Assert-Spec009Condition (@($DockerArguments | Where-Object { $_ -match '["\r\n]' }).Count -eq 0) 'SAFE_DOCKER_ARGUMENTS'
    $info = New-Object Diagnostics.ProcessStartInfo
    $dockerCommandName = if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) { 'docker.exe' } else { 'docker' }
    $info.FileName = (Get-Command $dockerCommandName -ErrorAction Stop).Source
    $info.Arguments = ($DockerArguments | ForEach-Object { '"' + $_ + '"' }) -join ' '
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.RedirectStandardInput = $true
    if ($InputText) { Assert-Spec009Condition ([Text.Encoding]::UTF8.GetByteCount($InputText) -le 4096) 'BOUNDED_CHILD_INPUT_REQUIRED' }
    $child = [Diagnostics.Process]::Start($info)
    if ($InputText) { $child.StandardInput.Write($InputText) }
    $child.StandardInput.Close()
    $output = $child.StandardOutput.ReadToEndAsync()
    $errors = $child.StandardError.ReadToEndAsync()
    if (-not $child.WaitForExit(10000)) { $child.Kill(); throw 'SPEC009_DOCKER_TIMEOUT' }
    if ($child.ExitCode -ne 0) { throw 'SPEC009_DOCKER_OPERATION_FAILED' }
    $null = $errors.Result
    return $output.Result.Trim()
}

function Get-Spec009Container {
    param($Manifest, $Context, $Identity)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    Assert-Spec009Condition ($Identity.id -cmatch '^[a-f0-9]{64}$' -and $Identity.kind -in @('postgres', 'redis')) 'EXACT_CONTAINER_RECEIPT'
    $expected = $Manifest.resources.($Identity.kind)
    Assert-Spec009Condition ($Identity.incarnation -ceq $expected.incarnation) 'CONTAINER_INCARNATION'
    $found = Invoke-Spec009Docker -DockerArguments @('ps', '-a', '--no-trunc', '--format', '{{.ID}}', '--filter', ('id=' + $Identity.id))
    if (-not $found) { return $null }
    Assert-Spec009Condition ($found -ceq $Identity.id) 'EXACT_CONTAINER_ID'
    $info = @( (Invoke-Spec009Docker -DockerArguments @('inspect', $Identity.id)) | ConvertFrom-Json )[0]
    Assert-Spec009Condition ($info.Id -ceq $Identity.id -and $info.Name -ceq ('/' + $expected.container) -and $info.Config.Labels.'hra.spec009.run' -ceq $Context.runId -and $info.Config.Labels.'hra.spec009.owner' -ceq $Context.owner -and $info.Config.Labels.'hra.spec009.incarnation' -ceq $Identity.incarnation) 'CONTAINER_OWNERSHIP'
    return $info
}

function Start-Spec009BaseProcess {
    param($Manifest, $Context, [string]$Node, [string]$EntryFile)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    Assert-Spec009ExternalPath -Path $EntryFile -RepositoryRoot $Context.repositoryRoot -RunDirectory $Manifest.runDirectory
    Assert-Spec009Condition ($EntryFile -notmatch '["\r\n]' -and [IO.Path]::IsPathRooted($Node)) 'SAFE_EXECUTABLE_PATH'
    if ($env:OS -eq 'Windows_NT' -or [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
        $reportedVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($Node).ProductVersion
    } else {
        $versionInfo = New-Object Diagnostics.ProcessStartInfo
        $versionInfo.FileName = $Node
        $versionInfo.Arguments = '--version'
        $versionInfo.UseShellExecute = $false
        $versionInfo.RedirectStandardOutput = $true
        $versionInfo.RedirectStandardError = $true
        $versionInfo.RedirectStandardInput = $true
        $versionInfo.EnvironmentVariables.Remove('NODE_OPTIONS')
        $versionProcess = [Diagnostics.Process]::Start($versionInfo)
        $versionProcess.StandardInput.Close()
        if (-not $versionProcess.WaitForExit(3000)) { $versionProcess.Kill(); throw 'SPEC009_NODE_VERSION_TIMEOUT' }
        Assert-Spec009Condition ($versionProcess.ExitCode -eq 0) 'NODE_VERSION_FAILED'
        $reportedVersion = $versionProcess.StandardOutput.ReadToEnd().Trim().TrimStart('v')
    }
    Assert-Spec009Condition ($reportedVersion -cmatch '^24\.[0-9]+\.[0-9]+$') 'NODE_24_REQUIRED'
    $incarnation = [Guid]::NewGuid().ToString()
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $Node
    $info.Arguments = '"' + $EntryFile + '"'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    # Do not use supervisor stdio as child stdio. On Windows Framework other
    # inheritable handles can remain: recovery observes OS exit, then closure.
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.RedirectStandardInput = $true
    $info.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $info.WorkingDirectory = $Manifest.runDirectory
    $info.EnvironmentVariables.Clear()
    foreach ($key in @('PATH', 'SystemRoot', 'TEMP', 'TMP')) {
        $value = [Environment]::GetEnvironmentVariable($key)
        if ($value) { $info.EnvironmentVariables[$key] = $value }
    }
    $info.EnvironmentVariables['NODE_ENV'] = 'test'
    $info.EnvironmentVariables['SPEC009_RUN_ID'] = $Context.runId
    $info.EnvironmentVariables['SPEC009_INSTANCE_ID'] = $incarnation
    # Record intent before creation. A process is never returned until its exact
    # PID/start/executable identity has been durably appended; rollback on failure.
    Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'PROCESS_INTENT' -Data @{ incarnation=$incarnation; entry=$EntryFile; entryDigest=(Get-FileHash -LiteralPath $EntryFile -Algorithm SHA256).Hash.ToLowerInvariant() }
    $child = $null
    try {
        $child = [Diagnostics.Process]::Start($info)
        $child.StandardInput.Close()
        $started = Get-Spec009ProcessStamp $child
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'PROCESS_CREATED' -Data @{ incarnation=$incarnation; pid=$child.Id; started=$started; executable=[IO.Path]::GetFullPath($Node); executableDigest=(Get-FileHash -LiteralPath $Node -Algorithm SHA256).Hash.ToLowerInvariant() }
        return $child
    } catch {
        if ($child -and -not $child.HasExited) { $child.Kill(); $child.WaitForExit(5000) | Out-Null }
        throw
    }
}

function Resolve-Spec009ResourceIntents {
    param($Manifest, $Context)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    $events = @(Get-Spec009Events -Manifest $Manifest -Context $Context)
    # A durable intent precedes creation. Lost ACK/supervisor death can leave a
    # resource without CREATED. Resolve only that exact name, then prove every
    # owner/incarnation label before appending its recovered receipt.
    foreach ($intent in @($events | Where-Object { $_.type -eq 'CONTAINER_INTENT' })) {
        $identity = $intent.data
        $expected = $Manifest.resources.($identity.kind)
        Assert-Spec009Condition ($identity.kind -in @('postgres','redis') -and $identity.name -ceq $expected.container -and $identity.incarnation -ceq $expected.incarnation) 'EXACT_CONTAINER_INTENT'
        $registered = @($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.incarnation -ceq $identity.incarnation })
        if ($registered.Count) { continue }
        $found = Invoke-Spec009Docker -DockerArguments @('ps','-a','--no-trunc','--format','{{.ID}}','--filter',('name=^/' + $identity.name + '$'))
        if (-not $found) { continue }
        $receipt = [pscustomobject]@{id=$found;kind=$identity.kind;incarnation=$identity.incarnation;recovered=$true}
        $null = Get-Spec009Container -Manifest $Manifest -Context $Context -Identity $receipt
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'CONTAINER_CREATED' -Data $receipt
    }
    foreach ($intent in @($events | Where-Object { $_.type -eq 'VOLUME_INTENT' })) {
        $identity = $intent.data
        Assert-Spec009Condition ($identity.name -ceq ('spec009-' + $Context.runId + '-pgdata') -and $identity.incarnation -ceq $Manifest.resources.postgres.incarnation) 'EXACT_VOLUME_INTENT'
        $registered = @($events | Where-Object { $_.type -eq 'VOLUME_CREATED' -and $_.data.name -ceq $identity.name })
        if ($registered.Count) { continue }
        $found = Invoke-Spec009Docker -DockerArguments @('volume','ls','--format','{{.Name}}','--filter',('name=^' + $identity.name + '$'))
        if (-not $found) { continue }
        Assert-Spec009Condition ($found -ceq $identity.name) 'EXACT_VOLUME_NAME'
        $volume = @((Invoke-Spec009Docker -DockerArguments @('volume','inspect',$identity.name)) | ConvertFrom-Json)[0]
        Assert-Spec009Condition ($volume.Name -ceq $identity.name -and $volume.Labels.'hra.spec009.run' -ceq $Context.runId -and $volume.Labels.'hra.spec009.owner' -ceq $Context.owner -and $volume.Labels.'hra.spec009.incarnation' -ceq $identity.incarnation) 'VOLUME_OWNERSHIP'
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'VOLUME_CREATED' -Data @{name=$identity.name;incarnation=$identity.incarnation;recovered=$true}
    }
}

function Assert-Spec009ProcessIdentity {
    param($Child, $Identity)
    Assert-Spec009Condition ((Get-Spec009ProcessStamp $Child) -ceq $Identity.started -and [IO.Path]::GetFullPath($Child.Path) -ieq $Identity.executable -and (Get-FileHash -LiteralPath $Child.Path -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $Identity.executableDigest) 'PROCESS_IDENTITY'
}

# Kernel termination is separate from identity validation and from SQL cleanup.
# A child may exit between reading its birth stamp and signalling it. Unknown
# access errors or a live recycled PID never constitute proof or permit a kill.
function Test-Spec009ProcessClosed {
    param($Identity)
    $lookupErrors=@()
    $probe=Get-Process -Id $Identity.pid -ErrorAction SilentlyContinue -ErrorVariable +lookupErrors
    if (-not $probe) {
        return @($lookupErrors | Where-Object { $_.FullyQualifiedErrorId -notlike 'NoProcessFoundForGivenId*' }).Count -eq 0
    }
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        try {
            $stat=[IO.File]::ReadAllText('/proc/'+$Identity.pid+'/stat')
            $fields=$stat.Substring($stat.LastIndexOf(') ')+2) -split ' '
            # Zombies have finished executing and closed descriptors, but are
            # not necessarily reaped yet. Birth must still match the receipt
            # before accepting HasExited, so recycled-PID zombies stay unclosed.
            return ($fields[0] -in @('Z','X') -and ('linux:'+$fields[19]) -ceq $Identity.started)
        } catch {
            $cause=$_.Exception
            while ($cause.InnerException) { $cause=$cause.InnerException }
            if ($cause -isnot [IO.FileNotFoundException] -and $cause -isnot [IO.DirectoryNotFoundException]) { return $false }
            # The process may have vanished after Get-Process returned a stale
            # object. Only a new, unambiguous kernel absence proves closure.
        }
    } else {
        try { if ($probe.HasExited) { return $true } } catch { return $false }
    }
    $afterErrors=@()
    $after=Get-Process -Id $Identity.pid -ErrorAction SilentlyContinue -ErrorVariable +afterErrors
    return (-not $after -and @($afterErrors | Where-Object { $_.FullyQualifiedErrorId -notlike 'NoProcessFoundForGivenId*' }).Count -eq 0)
}

function Get-Spec009UnclosedProcessCount {
    param($Manifest, $Context)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    $unclosed = 0
    foreach ($event in @(Get-Spec009Events -Manifest $Manifest -Context $Context | Where-Object { $_.type -eq 'PROCESS_CREATED' })) {
        if (-not (Test-Spec009ProcessClosed -Identity $event.data)) { $unclosed++ }
    }
    return $unclosed
}

function Stop-Spec009ChildProcesses {
    param([Parameter(Mandatory)][int]$ParentPid)
    $children = @()
    if ([Environment]::OSVersion.Platform -eq [PlatformID]::Unix) {
        foreach ($entry in @(Get-ChildItem -LiteralPath '/proc' -Directory -ErrorAction SilentlyContinue)) {
            if ($entry.Name -notmatch '^\d+$') { continue }
            $cid = [int]$entry.Name
            if ($cid -eq $ParentPid) { continue }
            try {
                $stat = [IO.File]::ReadAllText("/proc/$cid/stat")
                $rparen = $stat.LastIndexOf(') ')
                if ($rparen -gt 0) {
                    $fields = $stat.Substring($rparen + 2).Split(' ')
                    if ($fields.Length -ge 2 -and [int]$fields[1] -eq $ParentPid) { $children += $cid }
                }
            } catch { }
        }
    } else {
        try {
            $procs = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId = " + $ParentPid) -ErrorAction SilentlyContinue)
            foreach ($p in $procs) { $children += [int]$p.ProcessId }
        } catch { }
    }
    foreach ($cid in $children) {
        Stop-Spec009ChildProcesses -ParentPid $cid
        try {
            $cproc = Get-Process -Id $cid -ErrorAction SilentlyContinue
            if ($cproc -and -not $cproc.HasExited) {
                $cproc.Kill()
                $null = $cproc.WaitForExit(3000)
            }
        } catch { }
    }
}

function Test-Spec009SameBirthStamp {
    param($Identity)
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        try {
            $stat = [IO.File]::ReadAllText('/proc/' + $Identity.pid + '/stat')
            $rparen = $stat.LastIndexOf(') ')
            if ($rparen -le 0) { return $false }
            $fields = $stat.Substring($rparen + 2) -split ' '
            return ($fields.Length -gt 19 -and ('linux:' + $fields[19]) -ceq $Identity.started)
        } catch {
            return $false
        }
    }
    try {
        $p = Get-Process -Id $Identity.pid -ErrorAction Stop
        return ((Get-Spec009ProcessStamp $p) -ceq $Identity.started)
    } catch {
        return $false
    }
}

function Stop-Spec009Processes {
    param($Manifest, $Context)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    $events=@(Get-Spec009Events -Manifest $Manifest -Context $Context)
    $problems=@()
    foreach ($event in @($events | Where-Object { $_.type -eq 'PROCESS_CREATED' })) {
        $identity=$event.data
        if (Test-Spec009ProcessClosed -Identity $identity) { continue }
        $stage='lookup';$failure=$null;$failureMsg=$null;$closed=$false
        $sw = [Diagnostics.Stopwatch]::StartNew()
        while (-not $closed -and $sw.ElapsedMilliseconds -lt 5000) {
            if (Test-Spec009ProcessClosed -Identity $identity) { $closed = $true; break }
            try {
                $stage='lookup'
                $child=Get-Process -Id $identity.pid -ErrorAction Stop
                $stage='identity'
                Assert-Spec009ProcessIdentity -Child $child -Identity $identity
                $stage='signal'
                Stop-Spec009ChildProcesses -ParentPid ([int]$identity.pid)
                if (-not $child.HasExited) { $child.Kill() }
                $stage='wait'
                $remaining = [Math]::Max(50, 5000 - [int]$sw.ElapsedMilliseconds)
                try { $null = $child.WaitForExit($remaining) } catch { $failure=$_.Exception.GetType().FullName; $failureMsg=$_.Exception.Message }
            } catch {
                $failure=$_.Exception.GetType().FullName
                $failureMsg=$_.Exception.Message
            }
            if (Test-Spec009ProcessClosed -Identity $identity) { $closed = $true; break }
            # Fail closed immediately on explicit identity/digest mismatch or recycled PID:
            # never wait on or signal a foreign or forged process.
            if ($failureMsg -ceq 'SPEC009_PROCESS_IDENTITY') { break }
            if ($stage -in @('lookup', 'identity') -and -not (Test-Spec009SameBirthStamp -Identity $identity)) {
                if (Test-Spec009ProcessClosed -Identity $identity) { $closed = $true }
                break
            }
            Start-Sleep -Milliseconds 25
        }
        if ($closed) {
            Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'PROCESS_CLOSED_PROVEN' -Data @{pid=$identity.pid;incarnation=$identity.incarnation;started=$identity.started;stage=$stage;oracle='kernel termination'}
        } else {
            Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'PROCESS_STOP_UNPROVEN' -Data @{pid=$identity.pid;incarnation=$identity.incarnation;stage=$stage;failureType=$failure}
            $problems+='PROCESS_CLOSE_UNPROVEN'
        }
    }
    Assert-Spec009Condition ($problems.Count -eq 0) 'PROCESS_CLOSE_UNPROVEN'
}

function Stop-Spec009Run {
    param($Manifest, $Context)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    $problems = @()
    try { Resolve-Spec009ResourceIntents -Manifest $Manifest -Context $Context }
    catch { $problems += 'RESOURCE_RECEIPT_UNPROVEN' }
    $events = @(Get-Spec009Events -Manifest $Manifest -Context $Context)
    try { Stop-Spec009Processes -Manifest $Manifest -Context $Context } catch { $problems += 'PROCESS_CLOSE_UNPROVEN' }
    # Durable reconciliation is best effort and never delays process/container
    # Stop indefinitely. Failure preserves evidence and blocks destructive Clean.
    try {
        . (Join-Path $PSScriptRoot 'spec009-guard-supervisor.ps1')
        Repair-Spec009RunGuards -Manifest $Manifest -Context $Context
    } catch {
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'EVIDENCE_PENDING' -Data @{attempts=@('guard-owner-proof');reason='DURABLE_GUARD_UNRECONCILED'}
    }
    foreach ($event in @($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' })) {
        try {
            $container = Get-Spec009Container -Manifest $Manifest -Context $Context -Identity $event.data
            if ($container -and $container.State.Running) {
                $null = Invoke-Spec009Docker -DockerArguments @('stop', '--time', '3', $event.data.id)
                $container = Get-Spec009Container -Manifest $Manifest -Context $Context -Identity $event.data
                Assert-Spec009Condition (-not $container.State.Running) 'CONTAINER_CLOSE_UNPROVEN'
            }
        } catch { $problems += 'CONTAINER_CLOSE_UNPROVEN' }
    }
    if ($problems.Count) {
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'STOP_UNPROVEN' -Data @{ reason='process identity or closure unproved' }
        throw 'SPEC009_STOP_UNPROVEN'
    }
    Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'STOPPED' -Data @{ scope='Registered base processes and exclusive containers'; sqlGuard='durable proof or retained custody; independent of Stop' }
}

# Plan bytes are sealed by an append-only receipt before Start. Every child
# repeats the frozen-manifest, build inventory and endpoint checks independently.
function Start-Spec009TwoApis {
    param($Manifest, $Context, [string]$PlanPath)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    Assert-Spec009ExternalPath -Path $PlanPath -RepositoryRoot $Context.repositoryRoot -RunDirectory $Manifest.runDirectory
    $receipts=@(Get-Spec009Events -Manifest $Manifest -Context $Context | Where-Object { $_.type -eq 'API_PLAN' })
    Assert-Spec009Condition ($receipts.Count -eq 1 -and $receipts[0].data.path -ceq $PlanPath -and $receipts[0].data.digest -ceq (Get-FileHash -LiteralPath $PlanPath -Algorithm SHA256).Hash.ToLowerInvariant()) 'SEALED_API_PLAN'
    $plan=[IO.File]::ReadAllText($PlanPath)|ConvertFrom-Json
    Assert-Spec009Condition (@($plan.instances).Count -eq 2 -and @($Manifest.resources.apis).Count -eq 2) 'TWO_API_TOPOLOGY'
    $acks=@()
    try {
        for ($i=0; $i -lt 2; $i++) {
            Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
            $api=$plan.instances[$i];$target=$Manifest.resources.apis[$i]
            foreach ($file in @($plan.inventoryPath,$api.entry,$api.ready,$api.registration,$api.privateConfig)) {
                Assert-Spec009ExternalPath -Path $file -RepositoryRoot $Context.repositoryRoot -RunDirectory $Manifest.runDirectory
            }
            Assert-Spec009Condition ($api.host -ceq $target.host -and $api.port -eq $target.port -and $api.entryDigest -ceq (Get-FileHash -LiteralPath $api.entry -Algorithm SHA256).Hash.ToLowerInvariant()) 'API_ENTRY_OR_ENDPOINT'
            Assert-Spec009Condition ($plan.buildRoot -ceq [IO.Path]::GetFullPath((Join-Path $Context.repositoryRoot 'apps/api/dist'))) 'COMPILED_BUILD_REQUIRED'
            Assert-Spec009Condition ($plan.buildDigest -ceq (Get-FileHash -LiteralPath $plan.inventoryPath -Algorithm SHA256).Hash.ToLowerInvariant()) 'BUILD_INVENTORY_DIGEST'
            $inventory=[IO.File]::ReadAllText($plan.inventoryPath)|ConvertFrom-Json
            $actual=@(Get-ChildItem -LiteralPath $plan.buildRoot -Recurse -File)
            Assert-Spec009Condition ($actual.Count -eq $inventory.Count -and @($actual | Where-Object { ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 }).Count -eq 0) 'BUILD_INVENTORY_COUNT'
            foreach ($item in $inventory) {
                Assert-Spec009Condition ($item.path -notmatch '(^/|\\|(^|/)\.\.(/|$))') 'BUILD_RELATIVE_PATH'
                $buildFile=[IO.Path]::GetFullPath((Join-Path $plan.buildRoot $item.path))
                Assert-Spec009Condition ($buildFile.StartsWith($plan.buildRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -and (Get-FileHash -LiteralPath $buildFile -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $item.sha256) 'BUILD_CHANGED'
            }
            # A pre-start SQL attestation belongs to this exclusive Provision,
            # and each actual API repeats the 67+4 SELECT before listening.
            $bootstrap=@(Get-Spec009Events -Manifest $Manifest -Context $Context | Where-Object { $_.type -eq 'API_BOOTSTRAP' })
            Assert-Spec009Condition ($bootstrap.Count -eq 1 -and $bootstrap[0].data.generations -eq 67 -and $bootstrap[0].data.guards -eq 4) 'EXPLICIT_API_BOOTSTRAP'
            Assert-Spec009Condition ($api.privateDigest -ceq (Get-FileHash -LiteralPath $api.privateConfig -Algorithm SHA256).Hash.ToLowerInvariant()) 'API_PRIVATE_CONFIGURATION_CHANGED'
            Assert-Spec009Condition (Test-Spec009Uuid $plan.establishmentId) 'API_HRA_REQUIRED'
            $events=@(Get-Spec009Events -Manifest $Manifest -Context $Context)
            $pg=@($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.kind -eq 'postgres' })
            $db=@($events | Where-Object { $_.type -eq 'DATABASE_CREATED' })
            $redis=@($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.kind -eq 'redis' })
            Assert-Spec009Condition ($pg.Count -eq 1 -and $db.Count -eq 1 -and $redis.Count -eq 1) 'API_DEPENDENCY_RECEIPTS'
            foreach ($dependency in @($pg[0].data,$redis[0].data)) {
                $container=Get-Spec009Container -Manifest $Manifest -Context $Context -Identity $dependency
                Assert-Spec009Condition ($container -and $container.State.Running -and -not $container.State.Paused) 'API_DEPENDENCY_UNAVAILABLE'
            }
            $oid=[long]$db[0].data.databaseOid;$systemId=[string]$db[0].data.systemIdentifier
            Assert-Spec009Condition ($systemId -cmatch '^\d+$') 'API_SERVER_IDENTITY'
            $database=$Manifest.resources.postgres.database;$cluster='spec009-'+$Manifest.resources.postgres.incarnation
            $hra=$plan.establishmentId
            $sql="BEGIN; SET LOCAL statement_timeout='750ms'; SELECT current_database()='$database' AND current_user='spec009_migrator' AND (SELECT oid=$oid AND pg_get_userbyid(datdba)='spec009_migrator' FROM pg_database WHERE datname=current_database()) AND (SELECT system_identifier::text='$systemId' FROM pg_control_system()) AND current_setting('cluster_name')='$cluster' AND current_setting('max_connections')='80' AND (SELECT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole FROM pg_roles WHERE rolname='spec009_api') AND NOT has_table_privilege('spec009_api','cache_generations','UPDATE') AND NOT has_table_privilege('spec009_api','report_admission_guard','DELETE') AND (SELECT count(*)=67 FROM cache_generations WHERE establishment_id='$hra'::uuid) AND (SELECT count(*)=4 FROM report_admission_guard WHERE establishment_id='$hra'::uuid); COMMIT;"
            $lock=[IO.File]::Open((Join-Path $Manifest.runDirectory 'maintenance.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
            try { $proof=Invoke-Spec009Docker -DockerArguments @('exec','-i',$pg[0].data.id,'psql','-X','-v','ON_ERROR_STOP=1','-U','spec009_migrator','-d',$database,'-qAt','-f','-') -InputText $sql }
            finally { $lock.Dispose() }
            Assert-Spec009Condition ($proof -ceq 't') 'API_DATABASE_IDENTITY_OR_BOOTSTRAP'
            Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'API_START_CHECK' -Data @{slot=$i;port=$api.port;buildDigest=$plan.buildDigest}
            $child=Start-Spec009BaseProcess -Manifest $Manifest -Context $Context -Node $plan.node -EntryFile $api.entry
            $identity=@(Get-Spec009Events -Manifest $Manifest -Context $Context | Where-Object { $_.type -eq 'PROCESS_CREATED' -and $_.data.pid -eq $child.Id })[-1].data
            [IO.File]::WriteAllText($api.registration,$identity.incarnation)
            $clock=[Diagnostics.Stopwatch]::StartNew()
            while (-not (Test-Path -LiteralPath $api.ready)) {
                Assert-Spec009Condition (-not $child.HasExited -and $clock.ElapsedMilliseconds -lt 8000) 'API_BOOT_FAILED'
                [Threading.Thread]::Sleep(10)
            }
            $ack=[IO.File]::ReadAllText($api.ready)|ConvertFrom-Json
            Assert-Spec009Condition ($ack.runId -ceq $Context.runId -and $ack.instanceId -ceq $identity.incarnation -and $ack.pid -eq $child.Id -and $ack.port -eq $api.port -and $ack.host -ceq $api.host -and $ack.buildDigest -ceq $plan.buildDigest -and $ack.configurationProof -ceq $plan.configurationProof -and $ack.node -cmatch '^24\.' -and $ack.bootstrap.generations -eq 67 -and $ack.bootstrap.guards -eq 4) 'API_HANDSHAKE'
            Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'API_READY' -Data $ack
            $acks+=$ack
        }
        ConvertTo-Json -InputObject @($acks) -Depth 8 -Compress
    } catch {
        Write-Spec009Event -Manifest $Manifest -Context $Context -Type 'API_START_FAILED' -Data @{ready=$acks.Count;reason='Startup or handshake failed'}
        Stop-Spec009Processes -Manifest $Manifest -Context $Context
        throw
    }
}
