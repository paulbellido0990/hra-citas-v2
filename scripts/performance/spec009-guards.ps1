# Offline only: this file never reads credentials, connects or creates resources.
Set-StrictMode -Version Latest

function Assert-Spec009Condition {
    param([bool]$Condition, [string]$Code)
    if (-not $Condition) { throw "SPEC009_$Code" }
}

function Test-Spec009Uuid {
    param($Value)
    return $Value -is [string] -and $Value -cmatch '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
}

function Assert-Spec009ExternalPath {
    param([string]$Path, [string]$RepositoryRoot, [string]$RunDirectory)
    Assert-Spec009Condition ([IO.Path]::IsPathRooted($Path)) 'ABSOLUTE_PATH_REQUIRED'
    $full = [IO.Path]::GetFullPath($Path).TrimEnd([IO.Path]::DirectorySeparatorChar)
    $repo = [IO.Path]::GetFullPath($RepositoryRoot).TrimEnd([IO.Path]::DirectorySeparatorChar)
    $run = [IO.Path]::GetFullPath($RunDirectory).TrimEnd([IO.Path]::DirectorySeparatorChar)
    $comparison = [StringComparison]::OrdinalIgnoreCase
    Assert-Spec009Condition (-not ($full.Equals($repo, $comparison) -or $full.StartsWith($repo + [IO.Path]::DirectorySeparatorChar, $comparison))) 'EXTERNAL_PATH_REQUIRED'
    Assert-Spec009Condition ($full.Equals($run, $comparison) -or $full.StartsWith($run + [IO.Path]::DirectorySeparatorChar, $comparison)) 'RUN_PATH_REQUIRED'
    # Reject junctions/symlinks anywhere in the path, including existing parents.
    $cursor = $full
    while ($cursor) {
        if (Test-Path -LiteralPath $cursor) {
            $entry = Get-Item -LiteralPath $cursor -Force
            Assert-Spec009Condition (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'REPARSE_PATH_REJECTED'
        }
        $parent = [IO.Path]::GetDirectoryName($cursor)
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
}

function Assert-Spec009Arguments {
    param([string[]]$ChildArguments = @())
    foreach ($argument in $ChildArguments) {
        Assert-Spec009Condition ($argument -notmatch '(?i)(password|passwd|secret|token|cookie|csrf|database_url|redis_url|env-file|dotenv|--require|--import|--eval|^-e$|^-r$|://[^/\s]*@)') 'UNSAFE_CHILD_ARGUMENT'
    }
}

function Assert-Spec009NoPublicSecrets {
    param($Value)
    if ($null -eq $Value) { return }
    if ($Value -is [string]) {
        Assert-Spec009Condition ($Value -notmatch '://[^/\s]*@') 'SECRET_URL_IN_MANIFEST'
    } elseif ($Value -is [System.Management.Automation.PSCustomObject]) {
        foreach ($property in $Value.PSObject.Properties) {
            Assert-Spec009Condition ($property.Name -notmatch '(?i)(password|passwd|token|cookie|csrf|encryption.?key|seal.?key|^(secret|credential)s?$)') 'SECRET_FIELD_IN_MANIFEST'
            Assert-Spec009NoPublicSecrets $property.Value
        }
    } elseif ($Value -is [array]) {
        foreach ($item in $Value) { Assert-Spec009NoPublicSecrets $item }
    }
}

function Assert-Spec009Manifest {
    param([Parameter(Mandatory)]$Manifest, [Parameter(Mandatory)]$Context, [string[]]$ChildArguments = @(), [switch]$AllowMissingSecrets)
    Assert-Spec009NoPublicSecrets $Manifest
    Assert-Spec009Condition ($Manifest.manifestVersion -eq 1) 'MANIFEST_VERSION'
    Assert-Spec009Condition (Test-Spec009Uuid $Manifest.runId) 'RUN_ID'
    Assert-Spec009Condition ($Manifest.runId -ceq $Context.runId -and $Manifest.owner -ceq $Context.owner -and -not [string]::IsNullOrWhiteSpace($Context.owner)) 'OWNER_OR_RUN'
    Assert-Spec009Condition ($Manifest.codeSha -cmatch '^[a-f0-9]{40}$' -and $Manifest.configurationSha -cmatch '^[a-f0-9]{64}$') 'REVISION'
    Assert-Spec009Condition ($Manifest.environment.NODE_ENV -ceq 'test' -and $Manifest.environment.source -ceq 'explicit' -and $Manifest.environment.loadDotEnv -ceq $false) 'EXPLICIT_TEST_ENVIRONMENT'
    Assert-Spec009ExternalPath -Path $Manifest.runDirectory -RepositoryRoot $Context.repositoryRoot -RunDirectory $Manifest.runDirectory
    Assert-Spec009ExternalPath -Path $Manifest.secretFile -RepositoryRoot $Context.repositoryRoot -RunDirectory $Manifest.runDirectory
    if (-not $AllowMissingSecrets) {
        Assert-Spec009Condition (Test-Path -LiteralPath $Manifest.secretFile -PathType Leaf) 'EXTERNAL_SECRET_FILE_REQUIRED'
    }
    Assert-Spec009Condition ($Manifest.closure.retentionDays -eq 7 -and $Manifest.closure.stopIndependentOfAccept -ceq $true -and $Manifest.closure.preservePendingEvidence -ceq $true) 'CLOSURE_POLICY'
    $ports = @()
    foreach ($kind in @('postgres', 'redis')) {
        $resource = $Manifest.resources.$kind
        Assert-Spec009Condition ($resource.runId -ceq $Context.runId -and $resource.owner -ceq $Context.owner -and $resource.exclusive -ceq $true) 'RESOURCE_OWNER'
        Assert-Spec009Condition (Test-Spec009Uuid $resource.incarnation) 'RESOURCE_INCARNATION'
        Assert-Spec009Condition ($resource.host -ceq '127.0.0.1' -and $resource.port -is [ValueType] -and $resource.port -ge 49152 -and $resource.port -le 65535 -and [int]$resource.port -eq $resource.port) 'EXCLUSIVE_LOOPBACK_PORT'
        $suffix = if ($kind -eq 'postgres') { 'pg' } else { 'redis' }
        Assert-Spec009Condition ($resource.container -ceq "spec009-$($Context.runId)-$suffix") 'EXACT_CONTAINER'
        $ports += $resource.port
    }
    if ($Manifest.resources.PSObject.Properties['http']) {
        $http=$Manifest.resources.http
        Assert-Spec009Condition ($http.runId -ceq $Context.runId -and $http.owner -ceq $Context.owner -and $http.exclusive -ceq $true -and (Test-Spec009Uuid $http.incarnation)) 'HTTP_RESOURCE_OWNER'
        Assert-Spec009Condition ($http.host -ceq '127.0.0.1' -and $http.port -is [ValueType] -and $http.port -ge 49152 -and $http.port -le 65535 -and [int]$http.port -eq $http.port -and $http.port -notin $ports) 'HTTP_EXCLUSIVE_LOOPBACK_PORT'
    }
    if ($Manifest.resources.PSObject.Properties['apis']) {
        Assert-Spec009Condition ($Manifest.topology.instances -in @(1,2) -and @($Manifest.resources.apis).Count -eq $Manifest.topology.instances -and -not $Manifest.resources.PSObject.Properties['http']) 'TWO_API_TOPOLOGY'
        foreach ($api in $Manifest.resources.apis) {
            Assert-Spec009Condition ($api.runId -ceq $Context.runId -and $api.owner -ceq $Context.owner -and $api.exclusive -ceq $true -and (Test-Spec009Uuid $api.incarnation)) 'API_RESOURCE_OWNER'
            Assert-Spec009Condition ($api.host -ceq '127.0.0.1' -and $api.port -is [ValueType] -and $api.port -ge 49152 -and $api.port -le 65535 -and [int]$api.port -eq $api.port -and $api.port -notin $ports) 'API_EXCLUSIVE_LOOPBACK_PORT'
            $ports += $api.port
        }
    }
    Assert-Spec009Condition ($ports[0] -ne $ports[1]) 'DISTINCT_PORTS'
    $database = 'hra_test_spec009_' + $Context.runId.Replace('-', '')
    Assert-Spec009Condition ($Manifest.resources.postgres.database -ceq $database -and $Manifest.resources.redis.database -ceq 0) 'EXACT_DATABASE'
    Assert-Spec009Arguments -ChildArguments $ChildArguments
    # No connection permission is implied: Provision must still attest actual IDs.
}
