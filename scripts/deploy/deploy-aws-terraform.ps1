<#
.SYNOPSIS
  Deploys HRA Citas V2 on AWS (EC2 + S3 + SSM + Budgets) via Terraform and links it
  automatically to the pre-configured Cloudflare Tunnel for hracitas.app.

.DESCRIPTION
  Fetches the Cloudflare Tunnel connector token in-memory via the authenticated `cf` CLI
  (never written to Git or plaintext tfvars), validates AWS CLI credentials, and executes
  `terraform init` + `terraform apply` inside infra/terraform.
#>
[CmdletBinding()]
param(
  [string]$TunnelId = '4562da47-779b-400b-b222-3f788c312e3e',
  [string]$AwsRegion = 'us-east-1',
  [string]$InstanceType = 't4g.medium',
  [string]$GitBranch = 'deploy/cloudflare-aws-prep',
  [string]$AlertEmail = '',
  [switch]$PlanOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$tfDir = Join-Path $repoRoot 'infra\terraform'

foreach ($bin in @('cf', 'aws', 'terraform')) {
  if (-not (Get-Command $bin -ErrorAction SilentlyContinue)) {
    throw "Required CLI '$bin' was not found in PATH. Install it first and reopen your terminal."
  }
}

Write-Host '[1/4] Verifying AWS credentials...' -ForegroundColor Cyan
$awsIdentity = aws sts get-caller-identity --output json | ConvertFrom-Json
Write-Host "      AWS Account: $($awsIdentity.Account) | ARN: $($awsIdentity.Arn)"

Write-Host '[2/4] Fetching Cloudflare Tunnel token securely in memory...' -ForegroundColor Cyan
$tokenRaw = cf tunnels token get $TunnelId
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($tokenRaw)) {
  throw "Could not retrieve Cloudflare Tunnel token for TunnelId '$TunnelId'. Run 'cf auth login' if expired."
}

$tokenTrimmed = $tokenRaw.Trim()
if ($tokenTrimmed.StartsWith('{')) {
  $parsed = $tokenTrimmed | ConvertFrom-Json
  $tunnelToken = $parsed.token
} else {
  $tunnelToken = $tokenTrimmed.Trim('"')
}

if ([string]::IsNullOrWhiteSpace($tunnelToken)) {
  throw 'Cloudflare Tunnel token returned empty.'
}

$env:TF_VAR_cloudflare_tunnel_token = $tunnelToken
$env:TF_VAR_aws_region = $AwsRegion
$env:TF_VAR_instance_type = $InstanceType
$env:TF_VAR_git_branch = $GitBranch
if (-not [string]::IsNullOrWhiteSpace($AlertEmail)) {
  $env:TF_VAR_alert_email = $AlertEmail
}

try {
  Push-Location $tfDir
  Write-Host '[3/4] Running terraform init...' -ForegroundColor Cyan
  terraform init -upgrade
  if ($LASTEXITCODE -ne 0) { throw 'terraform init failed.' }

  if ($PlanOnly) {
    Write-Host '[4/4] Running terraform plan (dry-run)...' -ForegroundColor Cyan
    terraform plan
  } else {
    Write-Host '[4/4] Running terraform apply...' -ForegroundColor Cyan
    terraform apply
  }
  if ($LASTEXITCODE -ne 0) { throw 'terraform command failed.' }
} finally {
  Pop-Location
  Remove-Item Env:TF_VAR_cloudflare_tunnel_token -ErrorAction SilentlyContinue
}
