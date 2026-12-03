[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Manifest,
    [Parameter(Mandatory)][string]$EstablishmentId,
    [Parameter(Mandatory)][string]$MigratorRole
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'spec009-resources.ps1')
Assert-Spec009Condition ([IO.Path]::IsPathRooted($Manifest)) 'ABSOLUTE_MANIFEST_REQUIRED'
Assert-Spec009Condition (Test-Spec009Uuid $EstablishmentId) 'EXPLICIT_HRA_REQUIRED'
Assert-Spec009Condition ($MigratorRole -cmatch '^[a-z][a-z0-9_]{1,62}$') 'EXPLICIT_MIGRATOR_ROLE_REQUIRED'
$run = [IO.File]::ReadAllText($Manifest) | ConvertFrom-Json
$context = [pscustomobject]@{runId=$env:SPEC009_RUN_ID;owner=$env:SPEC009_OWNER;repositoryRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))}
Assert-Spec009FrozenManifest -Manifest $run -Context $context
$events = @(Get-Spec009Events -Manifest $run -Context $context)
$created = @($events | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.kind -eq 'postgres' })
$databases = @($events | Where-Object { $_.type -eq 'DATABASE_CREATED' })
Assert-Spec009Condition ($created.Count -eq 1 -and $databases.Count -eq 1) 'EXACT_DATABASE_RECEIPT_REQUIRED'
$null = Get-Spec009Container -Manifest $run -Context $context -Identity $created[0].data
$prefix = @('exec',$created[0].data.id,'psql','-X','-U',$MigratorRole,'-d',$run.resources.postgres.database,'-Atc')
$actual = Invoke-Spec009Docker -DockerArguments ($prefix + @("SELECT current_database() || '|' || oid::text || '|' || current_user FROM pg_database WHERE datname=current_database()"))
$expected = $run.resources.postgres.database + '|' + $databases[0].data.databaseOid + '|' + $MigratorRole
Assert-Spec009Condition ($actual -ceq $expected) 'DATABASE_INCARNATION_OR_ROLE'
$null = Invoke-Spec009Docker -DockerArguments ($prefix + @("SELECT public.spec009_bootstrap_cache_generations('$EstablishmentId'::uuid)"))
$hasGuards = Invoke-Spec009Docker -DockerArguments ($prefix + @("SELECT to_regclass('public.report_admission_guard') IS NOT NULL"))
if ($hasGuards -ceq 't') {
    $null = Invoke-Spec009Docker -DockerArguments ($prefix + @("SELECT public.spec009_bootstrap_report_guards('$EstablishmentId'::uuid)"))
    $slots = Invoke-Spec009Docker -DockerArguments ($prefix + @("SELECT count(*) FROM public.report_admission_guard WHERE establishment_id='$EstablishmentId'::uuid"))
    Assert-Spec009Condition ($slots -ceq '4') 'GUARD_BOOTSTRAP_INCOMPLETE'
}
$count = Invoke-Spec009Docker -DockerArguments ($prefix + @("SELECT count(*) FROM public.cache_generations WHERE establishment_id='$EstablishmentId'::uuid"))
Assert-Spec009Condition ($count -ceq '67') 'GENERATION_BOOTSTRAP_INCOMPLETE'
Write-Spec009Event -Manifest $run -Context $context -Type 'GENERATION_BOOTSTRAP_VERIFIED' -Data @{establishmentId=$EstablishmentId;count=67}
if ($hasGuards -ceq 't') {
    Write-Spec009Event -Manifest $run -Context $context -Type 'GUARD_BOOTSTRAP_VERIFIED' -Data @{establishmentId=$EstablishmentId;count=4}
    'BOOTSTRAP_GENERATIONS_67_GUARDS_4_PASS'
} else { 'BOOTSTRAP_GENERATIONS_67_PASS' }
