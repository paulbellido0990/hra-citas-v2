[CmdletBinding()]
param(
    [switch]$SkipDocker,
    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $repoRoot

$nodeVersionRaw = (& node -v).Trim().TrimStart('v')
$nodeMajor = [int]($nodeVersionRaw.Split('.')[0])
if ($nodeMajor -lt 24) {
    throw "Se requiere Node.js >= 24.0.0 (detectado: v$nodeVersionRaw)."
}

if (-not (Test-Path -LiteralPath (Join-Path $repoRoot '.env'))) {
    Copy-Item -LiteralPath (Join-Path $repoRoot '.env.example') -Destination (Join-Path $repoRoot '.env')
    Write-Output 'Archivo .env creado desde .env.example. Reemplace los marcadores locales antes de usar secretos.'
}

$composeFile = Join-Path $repoRoot 'docker\docker-compose.yml'

if (-not $SkipDocker) {
    Write-Output 'Validando configuracion de Docker Compose (PostgreSQL y Mailpit locales)...'
    & docker compose -f $composeFile config -q
    if ($LASTEXITCODE -ne 0) {
        throw 'Fallo la validacion de docker/docker-compose.yml.'
    }

    if (-not $VerifyOnly) {
        Write-Output 'Levantando PostgreSQL y Mailpit en 127.0.0.1...'
        & docker compose -f $composeFile up -d postgres mailpit
        if ($LASTEXITCODE -ne 0) {
            throw 'Fallo el arranque de PostgreSQL/Mailpit con Docker Compose.'
        }
    }
}

if ($VerifyOnly) {
    Write-Output 'Ejecutando verificaciones de workspace (lint, typecheck, build, test)...'
    & npm run lint
    if ($LASTEXITCODE -ne 0) { throw 'Fallo npm run lint.' }

    & npm run typecheck
    if ($LASTEXITCODE -ne 0) { throw 'Fallo npm run typecheck.' }

    & npm run build
    if ($LASTEXITCODE -ne 0) { throw 'Fallo npm run build.' }

    & npm test
    if ($LASTEXITCODE -ne 0) { throw 'Fallo npm test.' }

    Write-Output 'Verificacion local completada correctamente.'
    exit 0
}

Write-Output 'Entorno local listo. Inicie los servidores en terminales separadas:'
Write-Output '  npm --workspace apps/api run dev'
Write-Output '  npm --workspace apps/web run dev'
