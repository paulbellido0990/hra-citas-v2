Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'spec009-guards.ps1')

function Get-Spec009Instant {
    param($Value)
    # PowerShell 7 parses JSON ISO timestamps as DateTime; Windows PowerShell
    # preserves strings. Normalize the instant without a locale round trip.
    if ($Value -is [DateTimeOffset]) { return $Value }
    if ($Value -is [DateTime]) { return [DateTimeOffset]$Value.ToUniversalTime() }
    return [DateTimeOffset]::Parse([string]$Value, [Globalization.CultureInfo]::InvariantCulture)
}

function Get-Spec009Digest {
    param([string]$Text)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Initialize-Spec009Manifest {
    param($Manifest, $Context)
    Assert-Spec009Manifest -Manifest $Manifest -Context $Context
    foreach ($field in @('topology', 'resources', 'phases', 'windows', 'clock')) {
        Assert-Spec009Condition ($null -ne $Manifest.$field) 'PERFIL_RUN_FIELD_REQUIRED'
    }
    $manifestPath = Join-Path $Manifest.runDirectory 'manifest.json'
    $digestPath = Join-Path $Manifest.runDirectory 'manifest.sha256'
    $json = $Manifest | ConvertTo-Json -Depth 30 -Compress
    $digest = Get-Spec009Digest $json
    if (Test-Path -LiteralPath $manifestPath) {
        Assert-Spec009Condition ([IO.File]::ReadAllText($digestPath) -ceq $digest -and (Get-Spec009Digest ([IO.File]::ReadAllText($manifestPath))) -ceq $digest) 'IMMUTABLE_MANIFEST'
    } else {
        [IO.File]::WriteAllText($manifestPath, $json, [Text.UTF8Encoding]::new($false))
        [IO.File]::WriteAllText($digestPath, $digest, [Text.UTF8Encoding]::new($false))
    }
}

function Assert-Spec009FrozenManifest {
    param($Manifest, $Context)
    Assert-Spec009Manifest -Manifest $Manifest -Context $Context -AllowMissingSecrets
    $manifestPath = Join-Path $Manifest.runDirectory 'manifest.json'
    $digestPath = Join-Path $Manifest.runDirectory 'manifest.sha256'
    $digest = Get-Spec009Digest ($Manifest | ConvertTo-Json -Depth 30 -Compress)
    Assert-Spec009Condition ([IO.File]::ReadAllText($digestPath) -ceq $digest -and (Get-Spec009Digest ([IO.File]::ReadAllText($manifestPath))) -ceq $digest) 'IMMUTABLE_MANIFEST'
}

function Get-Spec009Events {
    param($Manifest, $Context)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    $eventPath = Join-Path $Manifest.runDirectory 'operations.ndjson'
    if (-not (Test-Path -LiteralPath $eventPath)) { return }
    $previous = '0' * 64
    foreach ($line in [IO.File]::ReadAllLines($eventPath)) {
        $record = $line | ConvertFrom-Json
        Assert-Spec009Condition ($record.previous -ceq $previous -and $record.digest -ceq (Get-Spec009Digest ($previous + '|' + $record.payload))) 'OPERATIONAL_LOG_DAMAGED'
        $event = $record.payload | ConvertFrom-Json
        Assert-Spec009Condition ($event.runId -ceq $Context.runId -and $event.owner -ceq $Context.owner) 'EVENT_OWNER'
        $previous = $record.digest
        $event
    }
}

function Write-Spec009Event {
    param($Manifest, $Context, [string]$Type, $Data)
    Assert-Spec009FrozenManifest -Manifest $Manifest -Context $Context
    Assert-Spec009NoPublicSecrets ([pscustomobject]$Data)
    $eventPath = Join-Path $Manifest.runDirectory 'operations.ndjson'
    # Exclusive writer lock; do not interleave append-only records.
    $stream = [IO.File]::Open($eventPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::Read)
    try {
        $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8, $true, 1024, $true)
        $content = $reader.ReadToEnd(); $reader.Dispose()
        $previous = '0' * 64
        if ($content) {
            $last = ($content.TrimEnd() -split "`n")[-1] | ConvertFrom-Json
            $previous = $last.digest
        }
        $payload = [ordered]@{ runId=$Context.runId; owner=$Context.owner; at=[DateTime]::UtcNow.ToString('o'); type=$Type; data=$Data } | ConvertTo-Json -Depth 30 -Compress
        $record = [ordered]@{ previous=$previous; payload=$payload; digest=(Get-Spec009Digest ($previous + '|' + $payload)) } | ConvertTo-Json -Depth 30 -Compress
        $bytes = [Text.Encoding]::UTF8.GetBytes($record + "`n")
        $null = $stream.Seek(0, [IO.SeekOrigin]::End)
        $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true)
    } finally { $stream.Dispose() }
}
