<#
.SYNOPSIS
  Securely stores Brevo SMTP, Google Gemini API, and apiperu.pe credentials in AWS SSM
  Parameter Store (SecureString), updates /etc/hra-citas/.env.deploy on the EC2 host via
  AWS SSM, and redeploys HRA Citas V2 with the unified egress-proxy overlay.

.DESCRIPTION
  Any credential omitted as a parameter is prompted securely without echoing to screen
  (press Enter to skip an integration and keep it in stub/synthetic mode).
  Cloudflare Turnstile secret is read automatically from /hra-citas-v2/prod/turnstile_secret_key.
#>
[CmdletBinding()]
param(
  [string]$InstanceId = 'i-00fbc368ad7df6440',
  [string]$AwsRegion = 'us-east-1',
  [string]$TurnstileSiteKey = '0x4AAAAAAGuFGPCnOA9VCIVP',
  [string]$MailFrom = 'no-reply@hracitas.app',
  [string]$GeminiModel = 'gemini-2.5-flash-lite',
  [string]$ApiPeruBaseUrl = 'https://api.apiperu.pe',
  [string]$ApiPeruDniPath = '/api/dni'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Read-PlainSecret([string]$Prompt) {
  $sec = Read-Host -Prompt $Prompt -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr).Trim()
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

Write-Host '=== Configuración segura de integraciones en vivo (AWS SSM -> EC2) ===' -ForegroundColor Cyan
Write-Host 'Presiona Enter en blanco para omitir cualquier integración por ahora.' -ForegroundColor DarkGray

$brevoUser = (Read-Host -Prompt '1/4 Brevo SMTP Login (ej. 8a12b3001@smtp-brevo.com)').Trim()
$brevoPass = if ($brevoUser) { Read-PlainSecret '2/4 Brevo SMTP Key (xsmtpsib-...)' } else { '' }
$geminiKey = Read-PlainSecret '3/4 Google AI Studio GEMINI_API_KEY (AIza...)'
$apiPeruToken = Read-PlainSecret '4/4 apiperu.pe / apiperu.dev API Token'

function Put-SsmSecret([string]$Name, [string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value)) { return }
  aws ssm put-parameter --region $AwsRegion --name $Name --type SecureString --value $Value --overwrite --output json | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Failed storing SSM parameter $Name" }
  Write-Host "  [OK] Guardado cifrado en SSM: $Name" -ForegroundColor Green
}

Put-SsmSecret '/hra-citas-v2/prod/brevo_smtp_user' $brevoUser
Put-SsmSecret '/hra-citas-v2/prod/brevo_smtp_pass' $brevoPass
Put-SsmSecret '/hra-citas-v2/prod/gemini_api_key' $geminiKey
Put-SsmSecret '/hra-citas-v2/prod/apiperu_api_token' $apiPeruToken

$remoteScript = @"
#!/usr/bin/env bash
set -euo pipefail
ENV_FILE="/etc/hra-citas/.env.deploy"
APP_DIR="/opt/hra-citas-v2"

set_kv() {
  local key="\$1"
  local val="\$2"
  if grep -q "^\${key}=" "\$ENV_FILE"; then
    python3 -c 'import pathlib,sys; p=pathlib.Path(sys.argv[1]); k,v=sys.argv[2],sys.argv[3]; lines=p.read_text().splitlines(); p.write_text("\n".join((f"{k}={v}" if l.startswith(k+"=") else l) for l in lines)+"\n")' "\$ENV_FILE" "\$key" "\$val"
  else
    printf '%s=%s\n' "\$key" "\$val" >> "\$ENV_FILE"
  fi
}

get_ssm() {
  aws ssm get-parameter --region "$AwsRegion" --name "\$1" --with-decryption --query 'Parameter.Value' --output text 2>/dev/null || true
}

BREVO_USER="\$(get_ssm /hra-citas-v2/prod/brevo_smtp_user)"
BREVO_PASS="\$(get_ssm /hra-citas-v2/prod/brevo_smtp_pass)"
GEMINI_KEY="\$(get_ssm /hra-citas-v2/prod/gemini_api_key)"
APIPERU_TOKEN="\$(get_ssm /hra-citas-v2/prod/apiperu_api_token)"
TURNSTILE_SECRET="\$(get_ssm /hra-citas-v2/prod/turnstile_secret_key)"

if [ -n "\$BREVO_USER" ] && [ -n "\$BREVO_PASS" ]; then
  set_kv MAIL_DELIVERY_MODE smtp
  set_kv SMTP_HOST smtp-relay.brevo.com
  set_kv SMTP_PORT 587
  set_kv SMTP_SECURE false
  set_kv SMTP_USER "\$BREVO_USER"
  set_kv SMTP_PASS "\$BREVO_PASS"
  set_kv MAIL_FROM "$MailFrom"
fi

if [ -n "\$GEMINI_KEY" ]; then
  set_kv AI_ASSISTANT_MODE gemini
  set_kv AI_ASSISTANT_GEMINI_AUTHORIZED true
  set_kv AI_ASSISTANT_GEMINI_MODEL "$GeminiModel"
  set_kv GEMINI_API_KEY "\$GEMINI_KEY"
fi

if [ -n "\$APIPERU_TOKEN" ]; then
  set_kv DNI_ADAPTER_MODE live
  set_kv DNI_ADAPTER_LIVE_AUTHORIZED true
  set_kv APIPERU_BASE_URL "$ApiPeruBaseUrl"
  set_kv APIPERU_DNI_PATH "$ApiPeruDniPath"
  set_kv APIPERU_API_TOKEN "\$APIPERU_TOKEN"
fi

if [ -n "\$TURNSTILE_SECRET" ]; then
  set_kv TURNSTILE_SITE_KEY "$TurnstileSiteKey"
  set_kv TURNSTILE_SECRET_KEY "\$TURNSTILE_SECRET"
fi

chmod 600 "\$ENV_FILE"
cd "\$APP_DIR"
git fetch origin deploy/cloudflare-aws-prep
git checkout deploy/cloudflare-aws-prep
git reset --hard origin/deploy/cloudflare-aws-prep

COMPOSE_FILES="-f docker/docker-compose.deploy.yml -f docker/docker-compose.tls.yml -f docker/docker-compose.cloudflare.yml"
if [ -n "\$GEMINI_KEY" ] || [ -n "\$APIPERU_TOKEN" ]; then
  COMPOSE_FILES="\$COMPOSE_FILES -f docker/docker-compose.external-apis.yml"
fi

COMPOSE_PARALLEL_LIMIT=1 docker compose -p hra-citas-v2 \$COMPOSE_FILES --env-file "\$ENV_FILE" up -d --build --wait
docker ps --format '{{.Names}} | {{.Status}}'
"@

$payloadFile = Join-Path $env:TEMP 'hra-ssm-live-integrations.json'
$payloadJson = @{ commands = @($remoteScript) } | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($payloadFile, $payloadJson, [System.Text.UTF8Encoding]::new($false))

Write-Host 'Aplicando configuración y redesplegando en EC2 vía AWS SSM...' -ForegroundColor Cyan
$cmdId = aws ssm send-command --region $AwsRegion --instance-ids $InstanceId --document-name AWS-RunShellScript --parameters "file://$payloadFile" --query 'Command.CommandId' --output text
if ($LASTEXITCODE -ne 0) { throw 'Failed to invoke SSM send-command.' }
Write-Host "CommandId: $cmdId (esperando compilación y arranque saludable...)"
aws ssm wait command-executed --region $AwsRegion --command-id $cmdId --instance-id $InstanceId
aws ssm get-command-invocation --region $AwsRegion --command-id $cmdId --instance-id $InstanceId --query '[Status,StandardOutputContent,StandardErrorContent]' --output text
Remove-Item $payloadFile -ErrorAction SilentlyContinue
