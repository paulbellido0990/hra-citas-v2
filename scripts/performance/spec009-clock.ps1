[CmdletBinding()]
param(
    [ValidateRange(2, 20)][int]$Samples = 3,
    [ValidateRange(5, 1000)][int]$IntervalMs = 25,
    [ValidateRange(1, 5000)][double]$MaxAllowedDriftMs = 250
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$sw = [Diagnostics.Stopwatch]::StartNew()
$utc0 = [DateTimeOffset]::UtcNow
$prevUtcMs = $utc0.ToUnixTimeMilliseconds()
$prevMonoMs = $sw.Elapsed.TotalMilliseconds
$maxDriftMs = 0.0
$jumped = $false
$regressed = $false

for ($i = 1; $i -lt $Samples; $i++) {
    Start-Sleep -Milliseconds $IntervalMs
    $monoMs = $sw.Elapsed.TotalMilliseconds
    $utcMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $dUtc = $utcMs - $prevUtcMs
    $dMono = $monoMs - $prevMonoMs
    if ($dUtc -lt 0) { $regressed = $true }
    $drift = [Math]::Abs($dUtc - $dMono)
    if ($drift -gt $maxDriftMs) { $maxDriftMs = $drift }
    if ($drift -gt $MaxAllowedDriftMs) { $jumped = $true }
    $prevUtcMs = $utcMs
    $prevMonoMs = $monoMs
}

$accredited = (-not $jumped) -and (-not $regressed) -and ($maxDriftMs -le $MaxAllowedDriftMs)
[pscustomobject]@{
    source        = 'utc-vs-monotonic-stopwatch'
    resolutionMs  = 1
    samples       = $Samples
    calibratedAt  = $utc0.UtcDateTime.ToString('o')
    maxDriftMs    = [Math]::Round($maxDriftMs, 3)
    jumped        = $jumped
    regressed     = $regressed
    accredited    = $accredited
} | ConvertTo-Json -Compress
