param(
  [Parameter(Mandatory = $true)]
  [string]$EnvFile
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
  Write-Error "VALIDATE_ENV_ERROR: readable EnvFile is required"
  exit 2
}

$cfg = @{}
foreach ($rawLine in (Get-Content -LiteralPath $EnvFile -Encoding UTF8)) {
  $line = $rawLine.Trim()
  if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith('#')) { continue }
  $idx = $line.IndexOf('=')
  if ($idx -le 0) { continue }
  $key = $line.Substring(0, $idx).Trim()
  $val = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
  $cfg[$key] = $val
}

$failures = [System.Collections.Generic.List[string]]::new()
function Add-Failure([string]$msg) {
  $failures.Add($msg)
}

function Test-Placeholder([string]$val) {
  return $val -match '(?i)(replace_with|change_me|example|placeholder)'
}

function Get-Cfg([string]$key) {
  if ($cfg.ContainsKey($key)) { return [string]$cfg[$key] }
  return ''
}

$deployProfile = Get-Cfg 'DEPLOY_PROFILE'
$httpPort = Get-Cfg 'NGINX_HTTP_PORT'
$httpsPort = Get-Cfg 'NGINX_HTTPS_PORT'
$tlsCert = Get-Cfg 'TLS_CERT_PATH'
$tlsKey = Get-Cfg 'TLS_KEY_PATH'
$webBaseUrl = Get-Cfg 'WEB_BASE_URL'
$trustProxy = Get-Cfg 'TRUST_PROXY'
$cookieSecure = Get-Cfg 'COOKIE_SECURE'
$csrfSecret = Get-Cfg 'CSRF_SECRET'
$mfaKey = Get-Cfg 'MFA_ENCRYPTION_KEY'
$reportSealKey = Get-Cfg 'REPORT_SEAL_KEY'
$syntheticOnly = Get-Cfg 'SYNTHETIC_DATA_ONLY'
$dniMode = Get-Cfg 'DNI_ADAPTER_MODE'
$dniBaseUrl = Get-Cfg 'DNI_ADAPTER_BASE_URL'
$dniInternalSecret = Get-Cfg 'DNI_ADAPTER_INTERNAL_SECRET'
$dniProvenanceKey = Get-Cfg 'DNI_PROVENANCE_SEAL_KEY'
$dniDailyQuota = Get-Cfg 'DNI_ADAPTER_DAILY_QUOTA'
$dniAbuseThreshold = Get-Cfg 'DNI_ADAPTER_ABUSE_THRESHOLD'
$dniMaxConcurrency = Get-Cfg 'DNI_ADAPTER_MAX_CONCURRENCY'
$dniTimeoutMs = Get-Cfg 'DNI_ADAPTER_TIMEOUT_MS'
$aiMode = Get-Cfg 'AI_ASSISTANT_MODE'
$aiBaseUrl = Get-Cfg 'AI_ASSISTANT_BASE_URL'
$aiInternalSecret = Get-Cfg 'AI_ASSISTANT_INTERNAL_SECRET'
$aiDailyQuota = Get-Cfg 'AI_ASSISTANT_DAILY_QUOTA'
$aiMaxConcurrency = Get-Cfg 'AI_ASSISTANT_MAX_CONCURRENCY'
$aiTurnTimeoutMs = Get-Cfg 'AI_ASSISTANT_TURN_TIMEOUT_MS'
$aiHttpTimeoutMs = Get-Cfg 'AI_ASSISTANT_HTTP_TIMEOUT_MS'

if ($deployProfile -notin @('http', 'tls')) {
  Add-Failure "DEPLOY_PROFILE must be 'http' or 'tls'"
}

$parsedHttp = 0
if (-not [int]::TryParse($httpPort, [ref]$parsedHttp) -or $parsedHttp -lt 1 -or $parsedHttp -gt 65535) {
  Add-Failure 'NGINX_HTTP_PORT must be an integer between 1 and 65535'
}

if ($deployProfile -eq 'tls') {
  $parsedHttps = 0
  if (-not [int]::TryParse($httpsPort, [ref]$parsedHttps) -or $parsedHttps -lt 1 -or $parsedHttps -gt 65535) {
    Add-Failure 'NGINX_HTTPS_PORT must be an integer between 1 and 65535 for tls profile'
  }
  if ([string]::IsNullOrWhiteSpace($tlsCert) -or -not (Test-Path -LiteralPath $tlsCert -PathType Leaf)) {
    Add-Failure 'TLS_CERT_PATH must point to a readable file for tls profile'
  }
  if ([string]::IsNullOrWhiteSpace($tlsKey) -or -not (Test-Path -LiteralPath $tlsKey -PathType Leaf)) {
    Add-Failure 'TLS_KEY_PATH must point to a readable file for tls profile'
  }
  if ($webBaseUrl -notmatch '^https://') {
    Add-Failure 'WEB_BASE_URL must use https:// when DEPLOY_PROFILE=tls'
  }
  if ($cookieSecure -ne 'true') {
    Add-Failure "COOKIE_SECURE must be 'true' when DEPLOY_PROFILE=tls"
  }
} else {
  if ($webBaseUrl -notmatch '^https?://') {
    Add-Failure 'WEB_BASE_URL must be a valid http(s):// URL'
  }
  if ($cookieSecure -notin @('true', 'false')) {
    Add-Failure "COOKIE_SECURE must be 'true' or 'false'"
  }
}

if ([string]::IsNullOrWhiteSpace($trustProxy) -or $trustProxy -match '^(?i:true|\d+)$') {
  Add-Failure "TRUST_PROXY must be explicit IP/CIDR list (never 'true' or hop count)"
} elseif ($trustProxy -notmatch '^[0-9a-fA-F.:/,]+$') {
  Add-Failure 'TRUST_PROXY contains invalid IP/CIDR characters'
}

foreach ($k in @('POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_DB')) {
  $v = Get-Cfg $k
  if ([string]::IsNullOrWhiteSpace($v) -or (Test-Placeholder $v)) {
    Add-Failure "$k is missing or uses a forbidden placeholder"
  }
}

if ($csrfSecret.Length -lt 32 -or (Test-Placeholder $csrfSecret)) {
  Add-Failure 'CSRF_SECRET must be at least 32 characters and non-placeholder'
}

if ((Test-Placeholder $mfaKey) -or ($mfaKey -notmatch '^([0-9a-fA-F]{64}|[A-Za-z0-9+/]{43}=)$')) {
  Add-Failure 'MFA_ENCRYPTION_KEY must be 32 bytes (64 hex or standard 44-char base64) and non-placeholder'
}

if ((Test-Placeholder $reportSealKey) -or ($reportSealKey -cnotmatch '^[a-f0-9]{64}$')) {
  Add-Failure 'REPORT_SEAL_KEY must be 64 lowercase hexadecimal characters and non-placeholder'
}

if ($syntheticOnly -ne 'true') {
  Add-Failure "SYNTHETIC_DATA_ONLY must be 'true' in validation/test/academic environments"
}

if (-not [string]::IsNullOrWhiteSpace($dniMode) -and $dniMode -ne 'stub') {
  Add-Failure "DNI_ADAPTER_MODE must be 'stub' (sandbox/live are prohibited in SPEC-011 deliverable)"
}

if (-not [string]::IsNullOrWhiteSpace($dniBaseUrl) -and $dniBaseUrl -notmatch '^https?://(dni-adapter|127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?/?$') {
  Add-Failure 'DNI_ADAPTER_BASE_URL must target internal dni-adapter or explicit loopback without credentials/query/fragment'
}

if ([string]::IsNullOrWhiteSpace($dniInternalSecret) -or $dniInternalSecret.Length -lt 32 -or (Test-Placeholder $dniInternalSecret)) {
  Add-Failure 'DNI_ADAPTER_INTERNAL_SECRET is required, must be at least 32 characters and non-placeholder'
} elseif ($dniInternalSecret -eq $csrfSecret) {
  Add-Failure 'DNI_ADAPTER_INTERNAL_SECRET must differ from CSRF_SECRET'
}

if ([string]::IsNullOrWhiteSpace($dniProvenanceKey) -or (Test-Placeholder $dniProvenanceKey) -or ($dniProvenanceKey -cnotmatch '^[a-f0-9]{64}$')) {
  Add-Failure 'DNI_PROVENANCE_SEAL_KEY is required, must be 64 lowercase hexadecimal characters and non-placeholder'
} elseif ($dniProvenanceKey -eq $reportSealKey -or $dniProvenanceKey -eq $dniInternalSecret) {
  Add-Failure 'DNI_PROVENANCE_SEAL_KEY must differ from REPORT_SEAL_KEY and DNI_ADAPTER_INTERNAL_SECRET'
}

if (-not [string]::IsNullOrWhiteSpace($dniDailyQuota)) {
  $parsedQuota = 0
  if (-not [int]::TryParse($dniDailyQuota, [ref]$parsedQuota) -or $parsedQuota -lt 1 -or $parsedQuota -gt 10000) {
    Add-Failure 'DNI_ADAPTER_DAILY_QUOTA must be an integer between 1 and 10000'
  }
}

if (-not [string]::IsNullOrWhiteSpace($dniAbuseThreshold) -and $dniAbuseThreshold -ne '11') {
  Add-Failure 'DNI_ADAPTER_ABUSE_THRESHOLD must be 11'
}

if (-not [string]::IsNullOrWhiteSpace($dniMaxConcurrency)) {
  $parsedConc = 0
  if (-not [int]::TryParse($dniMaxConcurrency, [ref]$parsedConc) -or $parsedConc -lt 1 -or $parsedConc -gt 8) {
    Add-Failure 'DNI_ADAPTER_MAX_CONCURRENCY must be an integer between 1 and 8'
  }
}

if (-not [string]::IsNullOrWhiteSpace($dniTimeoutMs)) {
  $parsedTimeout = 0
  if (-not [int]::TryParse($dniTimeoutMs, [ref]$parsedTimeout) -or $parsedTimeout -lt 500 -or $parsedTimeout -gt 3500) {
    Add-Failure 'DNI_ADAPTER_TIMEOUT_MS must be an integer between 500 and 3500'
  }
}

if (-not [string]::IsNullOrWhiteSpace($aiMode) -and $aiMode -notin @('stub', 'faq_fallback')) {
  Add-Failure "AI_ASSISTANT_MODE must be 'stub' or 'faq_fallback' (gemini is disabled in deliverable environments until Gate B1 T050)"
}

if (-not [string]::IsNullOrWhiteSpace($aiBaseUrl) -and $aiBaseUrl -notmatch '^https?://(ai-assistant|127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?/?$') {
  Add-Failure 'AI_ASSISTANT_BASE_URL must target internal ai-assistant or explicit loopback without credentials/query/fragment'
}

if (-not [string]::IsNullOrWhiteSpace($aiInternalSecret)) {
  if ($aiInternalSecret.Length -lt 32 -or (Test-Placeholder $aiInternalSecret)) {
    Add-Failure 'AI_ASSISTANT_INTERNAL_SECRET must be at least 32 characters and non-placeholder'
  } elseif ($aiInternalSecret -eq $csrfSecret -or $aiInternalSecret -eq $dniInternalSecret -or $aiInternalSecret -eq $dniProvenanceKey -or $aiInternalSecret -eq $reportSealKey) {
    Add-Failure 'AI_ASSISTANT_INTERNAL_SECRET must differ from CSRF_SECRET, DNI_ADAPTER_INTERNAL_SECRET, DNI_PROVENANCE_SEAL_KEY, and REPORT_SEAL_KEY'
  }
} elseif (($aiMode -eq 'stub' -or [string]::IsNullOrWhiteSpace($aiMode)) -and ($cfg.ContainsKey('AI_ASSISTANT_MODE') -or $cfg.ContainsKey('AI_ASSISTANT_BASE_URL'))) {
  Add-Failure 'AI_ASSISTANT_INTERNAL_SECRET is required when AI_ASSISTANT_MODE=stub'
}

if (-not [string]::IsNullOrWhiteSpace($aiDailyQuota)) {
  $parsedAiQuota = 0
  if (-not [int]::TryParse($aiDailyQuota, [ref]$parsedAiQuota) -or $parsedAiQuota -lt 1 -or $parsedAiQuota -gt 20) {
    Add-Failure 'AI_ASSISTANT_DAILY_QUOTA must be an integer between 1 and 20'
  }
}

if (-not [string]::IsNullOrWhiteSpace($aiMaxConcurrency)) {
  $parsedAiConc = 0
  if (-not [int]::TryParse($aiMaxConcurrency, [ref]$parsedAiConc) -or $parsedAiConc -lt 1 -or $parsedAiConc -gt 2) {
    Add-Failure 'AI_ASSISTANT_MAX_CONCURRENCY must be an integer between 1 and 2'
  }
}

if (-not [string]::IsNullOrWhiteSpace($aiTurnTimeoutMs)) {
  $parsedAiTurn = 0
  if (-not [int]::TryParse($aiTurnTimeoutMs, [ref]$parsedAiTurn) -or $parsedAiTurn -lt 2500 -or $parsedAiTurn -gt 12000) {
    Add-Failure 'AI_ASSISTANT_TURN_TIMEOUT_MS must be an integer between 2500 and 12000'
  }
}

if (-not [string]::IsNullOrWhiteSpace($aiHttpTimeoutMs)) {
  $parsedAiHttp = 0
  if (-not [int]::TryParse($aiHttpTimeoutMs, [ref]$parsedAiHttp) -or $parsedAiHttp -lt 1500 -or $parsedAiHttp -gt 10000) {
    Add-Failure 'AI_ASSISTANT_HTTP_TIMEOUT_MS must be an integer between 1500 and 10000'
  }
}

if ($failures.Count -gt 0) {
  foreach ($f in $failures) {
    [Console]::Error.WriteLine("VALIDATE_ENV_FAIL: $f")
  }
  [Console]::Error.WriteLine("VALIDATE_ENV_BLOCKED: $($failures.Count) validation error(s) detected (secret values omitted).")
  exit 2
}

Write-Output "VALIDATE_ENV_PASS: profile=$deployProfile syntheticOnly=$syntheticOnly"
exit 0
