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

function Stop-Spec009Run {
    param($Manifest, $Context)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    $problems = @()
    try { Resolve-Spec009ResourceIntents -Manifest $Manifest -Context $Context }
    catch { $problems += 'RESOURCE_RECEIPT_UNPROVEN' }
    $events = @(Get-Spec009Events -Manifest $Manifest -Context $Context)
    foreach ($event in @($events | Where-Object { $_.type -eq 'PROCESS_CREATED' })) {
        $identity = $event.data
        $child = Get-Process -Id $identity.pid -ErrorAction SilentlyContinue
        if (-not $child -or $child.HasExited) { continue }
        try {
            # PID alone is insufficient; a recycled PID is never signalled.
            Assert-Spec009Condition ((Get-Spec009ProcessStamp $child) -ceq $identity.started -and [IO.Path]::GetFullPath($child.Path) -ieq $identity.executable -and (Get-FileHash -LiteralPath $child.Path -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $identity.executableDigest) 'PROCESS_IDENTITY'
            $child.Kill()
            Assert-Spec009Condition ($child.WaitForExit(5000)) 'PROCESS_CLOSE_UNPROVEN'
        } catch { $problems += 'PROCESS_CLOSE_UNPROVEN' }
    }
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
