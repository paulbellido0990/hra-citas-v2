[CmdletBinding()]
param(
    [ValidateRange(2, 20)][int]$Samples = 3,
    [ValidateRange(5, 1000)][int]$IntervalMs = 25,
    [ValidateRange(1, 5000)][double]$MaxAllowedDriftMs = 250,
    [ValidateRange(1, 1000)][double]$MaxReadWidthMs = 20,
    [ValidateRange(0, 10)][int]$MaxPreemptedRetries = 3,
    [string]$InputBracketsJson = '',
    [string]$InputBracketsBase64 = ''
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$calibratedAt = [DateTimeOffset]::UtcNow.UtcDateTime.ToString('o')
$brackets = New-Object System.Collections.Generic.List[object]

if (-not [string]::IsNullOrWhiteSpace($InputBracketsBase64)) {
    $decoded = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($InputBracketsBase64))
    $parsed = ConvertFrom-Json -InputObject $decoded
    foreach ($item in @($parsed | ForEach-Object { $_ })) { $brackets.Add($item) }
} elseif (-not [string]::IsNullOrWhiteSpace($InputBracketsJson)) {
    $parsed = ConvertFrom-Json -InputObject $InputBracketsJson
    foreach ($item in @($parsed | ForEach-Object { $_ })) { $brackets.Add($item) }
} else {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $cleanCollected = 0
    $preemptedCollected = 0
    $maxAttempts = $Samples + $MaxPreemptedRetries
    for ($attempt = 0; $attempt -lt $maxAttempts -and $cleanCollected -lt $Samples; $attempt++) {
        if ($attempt -gt 0) { Start-Sleep -Milliseconds $IntervalMs }
        $monoBefore = $sw.Elapsed.TotalMilliseconds
        $utcMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $monoAfter = $sw.Elapsed.TotalMilliseconds
        $brackets.Add([pscustomobject]@{
            monoBefore = $monoBefore
            utcMs      = $utcMs
            monoAfter  = $monoAfter
        })
        if (($monoAfter - $monoBefore) -le $MaxReadWidthMs) {
            $cleanCollected++
        } else {
            $preemptedCollected++
        }
    }
}

$cleanList = New-Object System.Collections.Generic.List[object]
$preemptedSamples = 0
$observedMaxReadWidthMs = 0.0
foreach ($b in $brackets) {
    $mBefore = [double]$b.monoBefore
    $mAfter = [double]$b.monoAfter
    $width = $mAfter - $mBefore
    if ($width -lt 0) { $width = [Math]::Abs($width) }
    if ($width -gt $observedMaxReadWidthMs) { $observedMaxReadWidthMs = $width }
    if ($width -gt $MaxReadWidthMs) {
        $preemptedSamples++
    } else {
        $cleanList.Add([pscustomobject]@{
            monoBefore = $mBefore
            utcMs      = [double]$b.utcMs
            monoAfter  = $mAfter
            width      = $width
        })
    }
}

$maxDriftMs = 0.0
$maxDriftLowerBoundMs = 0.0
$jumped = $false
$regressed = $false
$uncertain = ($cleanList.Count -lt $Samples)

for ($i = 1; $i -lt $cleanList.Count; $i++) {
    $prev = $cleanList[$i - 1]
    $cur = $cleanList[$i]
    $dUtc = $cur.utcMs - $prev.utcMs
    if ($dUtc -lt 0) { $regressed = $true }
    $dMonoMin = $cur.monoBefore - $prev.monoAfter
    $dMonoMax = $cur.monoAfter - $prev.monoBefore
    if ($dUtc -lt $dMonoMin) {
        $driftLower = $dMonoMin - $dUtc
    } elseif ($dUtc -gt $dMonoMax) {
        $driftLower = $dUtc - $dMonoMax
    } else {
        $driftLower = 0.0
    }
    $driftUpper = [Math]::Max([Math]::Abs($dUtc - $dMonoMin), [Math]::Abs($dUtc - $dMonoMax))
    if ($driftLower -gt $maxDriftLowerBoundMs) { $maxDriftLowerBoundMs = $driftLower }
    if ($driftUpper -gt $maxDriftMs) { $maxDriftMs = $driftUpper }
    if ($driftLower -gt $MaxAllowedDriftMs) {
        $jumped = $true
    } elseif ($driftUpper -gt $MaxAllowedDriftMs) {
        $uncertain = $true
    }
}

$accredited = (-not $jumped) -and (-not $regressed) -and (-not $uncertain) -and ($cleanList.Count -ge $Samples) -and ($maxDriftMs -le $MaxAllowedDriftMs)
$reason = if ($regressed) {
    'CLOCK_REGRESSED'
} elseif ($jumped) {
    'CLOCK_JUMP_PROVEN'
} elseif ($uncertain) {
    if ($preemptedSamples -gt 0) { 'PREEMPTED_SAMPLE_UNCERTAIN' } else { 'DRIFT_UNCERTAIN' }
} else {
    'ACCREDITED'
}

[pscustomobject]@{
    source               = 'utc-vs-monotonic-bracketed'
    resolutionMs         = 1
    samples              = $Samples
    cleanSamples         = $cleanList.Count
    preemptedSamples     = $preemptedSamples
    maxReadWidthMs       = [Math]::Round($observedMaxReadWidthMs, 3)
    calibratedAt         = $calibratedAt
    maxDriftMs           = [Math]::Round($maxDriftMs, 3)
    maxDriftLowerBoundMs = [Math]::Round($maxDriftLowerBoundMs, 3)
    jumped               = $jumped
    regressed            = $regressed
    uncertain            = $uncertain
    accredited           = $accredited
    reason               = $reason
} | ConvertTo-Json -Compress
