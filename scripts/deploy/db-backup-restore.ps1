param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('backup', 'restore')]
  [string]$Action,

  [Parameter(Mandatory = $true)]
  [string]$ComposeFile,

  [Parameter(Mandatory = $true)]
  [string]$EnvFile,

  [string]$OutputDir,
  [string]$BackupFile,
  [string]$ManifestFile,
  [string]$ProjectName,
  [switch]$SimulatePostSwapFailure
)

$ErrorActionPreference = 'Stop'

$bashBin = (Get-Command bash -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $bashBin -and (Test-Path 'C:\Program Files\Git\bin\bash.exe')) {
  $bashBin = 'C:\Program Files\Git\bin\bash.exe'
}
if (-not $bashBin) {
  throw 'BASH_NOT_FOUND: Git Bash or POSIX bash is required to invoke backup-db.sh / restore-db.sh'
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$targetScript = if ($Action -eq 'backup') {
  Join-Path $scriptDir 'backup-db.sh'
} else {
  Join-Path $scriptDir 'restore-db.sh'
}

$argsList = @($targetScript, '--compose-file', $ComposeFile, '--env-file', $EnvFile)
if ($ProjectName) { $argsList += @('--project-name', $ProjectName) }
if ($Action -eq 'backup') {
  if (-not $OutputDir) { throw 'OutputDir is required for backup action' }
  $argsList += @('--output-dir', $OutputDir)
} else {
  if (-not $BackupFile -or -not $ManifestFile) {
    throw 'BackupFile and ManifestFile are required for restore action'
  }
  $argsList += @('--backup-file', $BackupFile, '--manifest-file', $ManifestFile)
  if ($SimulatePostSwapFailure) { $argsList += '--simulate-post-swap-failure' }
}

& $bashBin @argsList
exit $LASTEXITCODE
