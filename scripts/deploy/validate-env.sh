#!/usr/bin/env bash
set -euo pipefail

ENV_FILE=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --env-file)
      ENV_FILE="${2:-}"
      shift 2
      ;;
    *)
      echo "VALIDATE_ENV_ERROR: unknown argument '$1'" >&2
      exit 2
      ;;
  esac
done

if [ -z "$ENV_FILE" ] || [ ! -r "$ENV_FILE" ]; then
  echo "VALIDATE_ENV_ERROR: readable --env-file is required" >&2
  exit 2
fi

declare -A CFG=()
while IFS= read -r raw_line || [ -n "$raw_line" ]; do
  line="${raw_line%$'\r'}"
  [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
  if [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
    key="${BASH_REMATCH[1]}"
    val="${BASH_REMATCH[2]}"
    val="${val%\"}"
    val="${val#\"}"
    val="${val%\'}"
    val="${val#\'}"
    CFG["$key"]="$val"
  fi
done < "$ENV_FILE"

FAILURES=0
fail() {
  echo "VALIDATE_ENV_FAIL: $1" >&2
  FAILURES=$((FAILURES + 1))
}

has_placeholder() {
  echo "$1" | grep -Eiq '(replace_with|change_me|example|placeholder)'
}

get_val() {
  printf '%s' "${CFG[$1]:-}"
}

DEPLOY_PROFILE="$(get_val DEPLOY_PROFILE)"
NGINX_HTTP_PORT="$(get_val NGINX_HTTP_PORT)"
NGINX_HTTPS_PORT="$(get_val NGINX_HTTPS_PORT)"
TLS_CERT_PATH="$(get_val TLS_CERT_PATH)"
TLS_KEY_PATH="$(get_val TLS_KEY_PATH)"
WEB_BASE_URL="$(get_val WEB_BASE_URL)"
TRUST_PROXY="$(get_val TRUST_PROXY)"
COOKIE_SECURE="$(get_val COOKIE_SECURE)"
POSTGRES_USER="$(get_val POSTGRES_USER)"
POSTGRES_PASSWORD="$(get_val POSTGRES_PASSWORD)"
POSTGRES_DB="$(get_val POSTGRES_DB)"
CSRF_SECRET="$(get_val CSRF_SECRET)"
MFA_ENCRYPTION_KEY="$(get_val MFA_ENCRYPTION_KEY)"
REPORT_SEAL_KEY="$(get_val REPORT_SEAL_KEY)"
SYNTHETIC_DATA_ONLY="$(get_val SYNTHETIC_DATA_ONLY)"
DNI_ADAPTER_MODE="$(get_val DNI_ADAPTER_MODE)"
DNI_ADAPTER_BASE_URL="$(get_val DNI_ADAPTER_BASE_URL)"
DNI_ADAPTER_INTERNAL_SECRET="$(get_val DNI_ADAPTER_INTERNAL_SECRET)"
DNI_PROVENANCE_SEAL_KEY="$(get_val DNI_PROVENANCE_SEAL_KEY)"
DNI_ADAPTER_DAILY_QUOTA="$(get_val DNI_ADAPTER_DAILY_QUOTA)"
DNI_ADAPTER_ABUSE_THRESHOLD="$(get_val DNI_ADAPTER_ABUSE_THRESHOLD)"
DNI_ADAPTER_MAX_CONCURRENCY="$(get_val DNI_ADAPTER_MAX_CONCURRENCY)"
DNI_ADAPTER_TIMEOUT_MS="$(get_val DNI_ADAPTER_TIMEOUT_MS)"
AI_ASSISTANT_MODE="$(get_val AI_ASSISTANT_MODE)"
AI_ASSISTANT_BASE_URL="$(get_val AI_ASSISTANT_BASE_URL)"
AI_ASSISTANT_INTERNAL_SECRET="$(get_val AI_ASSISTANT_INTERNAL_SECRET)"
AI_ASSISTANT_DAILY_QUOTA="$(get_val AI_ASSISTANT_DAILY_QUOTA)"
AI_ASSISTANT_MAX_CONCURRENCY="$(get_val AI_ASSISTANT_MAX_CONCURRENCY)"
AI_ASSISTANT_TURN_TIMEOUT_MS="$(get_val AI_ASSISTANT_TURN_TIMEOUT_MS)"
AI_ASSISTANT_HTTP_TIMEOUT_MS="$(get_val AI_ASSISTANT_HTTP_TIMEOUT_MS)"

[[ "$DEPLOY_PROFILE" == "http" || "$DEPLOY_PROFILE" == "tls" ]] || fail "DEPLOY_PROFILE must be 'http' or 'tls'"

if ! [[ "$NGINX_HTTP_PORT" =~ ^[0-9]+$ ]] || [ "$NGINX_HTTP_PORT" -lt 1 ] || [ "$NGINX_HTTP_PORT" -gt 65535 ]; then
  fail "NGINX_HTTP_PORT must be an integer between 1 and 65535"
fi

if [ "$DEPLOY_PROFILE" = "tls" ]; then
  if ! [[ "$NGINX_HTTPS_PORT" =~ ^[0-9]+$ ]] || [ "$NGINX_HTTPS_PORT" -lt 1 ] || [ "$NGINX_HTTPS_PORT" -gt 65535 ]; then
    fail "NGINX_HTTPS_PORT must be an integer between 1 and 65535 for tls profile"
  fi
  [ -n "$TLS_CERT_PATH" ] && [ -r "$TLS_CERT_PATH" ] || fail "TLS_CERT_PATH must point to a readable file for tls profile"
  [ -n "$TLS_KEY_PATH" ] && [ -r "$TLS_KEY_PATH" ] || fail "TLS_KEY_PATH must point to a readable file for tls profile"
  [[ "$WEB_BASE_URL" =~ ^https:// ]] || fail "WEB_BASE_URL must use https:// when DEPLOY_PROFILE=tls"
  [ "$COOKIE_SECURE" = "true" ] || fail "COOKIE_SECURE must be 'true' when DEPLOY_PROFILE=tls"
else
  [[ "$WEB_BASE_URL" =~ ^https?:// ]] || fail "WEB_BASE_URL must be a valid http(s):// URL"
  [[ "$COOKIE_SECURE" == "true" || "$COOKIE_SECURE" == "false" ]] || fail "COOKIE_SECURE must be 'true' or 'false'"
fi

if [ -z "$TRUST_PROXY" ] || [[ "$TRUST_PROXY" =~ ^(true|TRUE|[0-9]+)$ ]]; then
  fail "TRUST_PROXY must be explicit IP/CIDR list (never 'true' or hop count)"
elif ! [[ "$TRUST_PROXY" =~ ^[0-9a-fA-F.:/,]+$ ]]; then
  fail "TRUST_PROXY contains invalid IP/CIDR characters"
fi

for key in POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB; do
  val="$(get_val "$key")"
  if [ -z "$val" ] || has_placeholder "$val"; then
    fail "$key is missing or uses a forbidden placeholder"
  fi
done

if [ "${#CSRF_SECRET}" -lt 32 ] || has_placeholder "$CSRF_SECRET"; then
  fail "CSRF_SECRET must be at least 32 characters and non-placeholder"
fi

if has_placeholder "$MFA_ENCRYPTION_KEY" || ! [[ "$MFA_ENCRYPTION_KEY" =~ ^([0-9a-fA-F]{64}|[A-Za-z0-9+/]{43}=)$ ]]; then
  fail "MFA_ENCRYPTION_KEY must be 32 bytes (64 hex or standard 44-char base64) and non-placeholder"
fi

if has_placeholder "$REPORT_SEAL_KEY" || ! [[ "$REPORT_SEAL_KEY" =~ ^[a-f0-9]{64}$ ]]; then
  fail "REPORT_SEAL_KEY must be 64 lowercase hexadecimal characters and non-placeholder"
fi

if [ "$SYNTHETIC_DATA_ONLY" != "true" ]; then
  fail "SYNTHETIC_DATA_ONLY must be 'true' in validation/test/academic environments"
fi

if [ -n "$DNI_ADAPTER_MODE" ] && [ "$DNI_ADAPTER_MODE" != "stub" ]; then
  fail "DNI_ADAPTER_MODE must be 'stub' (sandbox/live are prohibited in SPEC-011 deliverable)"
fi

if [ -n "$DNI_ADAPTER_BASE_URL" ] && ! [[ "$DNI_ADAPTER_BASE_URL" =~ ^https?://(dni-adapter|127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?/?$ ]]; then
  fail "DNI_ADAPTER_BASE_URL must target internal dni-adapter or explicit loopback without credentials/query/fragment"
fi

if [ -z "$DNI_ADAPTER_INTERNAL_SECRET" ] || [ "${#DNI_ADAPTER_INTERNAL_SECRET}" -lt 32 ] || has_placeholder "$DNI_ADAPTER_INTERNAL_SECRET"; then
  fail "DNI_ADAPTER_INTERNAL_SECRET is required, must be at least 32 characters and non-placeholder"
elif [ "$DNI_ADAPTER_INTERNAL_SECRET" = "$CSRF_SECRET" ]; then
  fail "DNI_ADAPTER_INTERNAL_SECRET must differ from CSRF_SECRET"
fi

if [ -z "$DNI_PROVENANCE_SEAL_KEY" ] || has_placeholder "$DNI_PROVENANCE_SEAL_KEY" || ! [[ "$DNI_PROVENANCE_SEAL_KEY" =~ ^[a-f0-9]{64}$ ]]; then
  fail "DNI_PROVENANCE_SEAL_KEY is required, must be 64 lowercase hexadecimal characters and non-placeholder"
elif [ "$DNI_PROVENANCE_SEAL_KEY" = "$REPORT_SEAL_KEY" ] || [ "$DNI_PROVENANCE_SEAL_KEY" = "$DNI_ADAPTER_INTERNAL_SECRET" ]; then
  fail "DNI_PROVENANCE_SEAL_KEY must differ from REPORT_SEAL_KEY and DNI_ADAPTER_INTERNAL_SECRET"
fi

if [ -n "$DNI_ADAPTER_DAILY_QUOTA" ]; then
  if ! [[ "$DNI_ADAPTER_DAILY_QUOTA" =~ ^[0-9]+$ ]] || [ "$DNI_ADAPTER_DAILY_QUOTA" -lt 1 ] || [ "$DNI_ADAPTER_DAILY_QUOTA" -gt 10000 ]; then
    fail "DNI_ADAPTER_DAILY_QUOTA must be an integer between 1 and 10000"
  fi
fi

if [ -n "$DNI_ADAPTER_ABUSE_THRESHOLD" ] && [ "$DNI_ADAPTER_ABUSE_THRESHOLD" != "11" ]; then
  fail "DNI_ADAPTER_ABUSE_THRESHOLD must be 11"
fi

if [ -n "$DNI_ADAPTER_MAX_CONCURRENCY" ]; then
  if ! [[ "$DNI_ADAPTER_MAX_CONCURRENCY" =~ ^[0-9]+$ ]] || [ "$DNI_ADAPTER_MAX_CONCURRENCY" -lt 1 ] || [ "$DNI_ADAPTER_MAX_CONCURRENCY" -gt 8 ]; then
    fail "DNI_ADAPTER_MAX_CONCURRENCY must be an integer between 1 and 8"
  fi
fi

if [ -n "$DNI_ADAPTER_TIMEOUT_MS" ]; then
  if ! [[ "$DNI_ADAPTER_TIMEOUT_MS" =~ ^[0-9]+$ ]] || [ "$DNI_ADAPTER_TIMEOUT_MS" -lt 500 ] || [ "$DNI_ADAPTER_TIMEOUT_MS" -gt 3500 ]; then
    fail "DNI_ADAPTER_TIMEOUT_MS must be an integer between 500 and 3500"
  fi
fi

if [ -n "$AI_ASSISTANT_MODE" ] && [ "$AI_ASSISTANT_MODE" != "stub" ] && [ "$AI_ASSISTANT_MODE" != "faq_fallback" ]; then
  fail "AI_ASSISTANT_MODE must be 'stub' or 'faq_fallback' (gemini is disabled in deliverable environments until Gate B1 T050)"
fi

if [ -n "$AI_ASSISTANT_BASE_URL" ] && ! [[ "$AI_ASSISTANT_BASE_URL" =~ ^https?://(ai-assistant|127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?/?$ ]]; then
  fail "AI_ASSISTANT_BASE_URL must target internal ai-assistant or explicit loopback without credentials/query/fragment"
fi

if [ -n "$AI_ASSISTANT_INTERNAL_SECRET" ]; then
  if [ "${#AI_ASSISTANT_INTERNAL_SECRET}" -lt 32 ] || has_placeholder "$AI_ASSISTANT_INTERNAL_SECRET"; then
    fail "AI_ASSISTANT_INTERNAL_SECRET must be at least 32 characters and non-placeholder"
  elif [ "$AI_ASSISTANT_INTERNAL_SECRET" = "$CSRF_SECRET" ] || [ "$AI_ASSISTANT_INTERNAL_SECRET" = "$DNI_ADAPTER_INTERNAL_SECRET" ] || [ "$AI_ASSISTANT_INTERNAL_SECRET" = "$DNI_PROVENANCE_SEAL_KEY" ] || [ "$AI_ASSISTANT_INTERNAL_SECRET" = "$REPORT_SEAL_KEY" ]; then
    fail "AI_ASSISTANT_INTERNAL_SECRET must differ from CSRF_SECRET, DNI_ADAPTER_INTERNAL_SECRET, DNI_PROVENANCE_SEAL_KEY, and REPORT_SEAL_KEY"
  fi
elif [ "${AI_ASSISTANT_MODE:-stub}" = "stub" ]; then
  if [ -n "${CFG[AI_ASSISTANT_MODE]:-}" ] || [ -n "${CFG[AI_ASSISTANT_BASE_URL]:-}" ]; then
    fail "AI_ASSISTANT_INTERNAL_SECRET is required when AI_ASSISTANT_MODE=stub"
  fi
fi

if [ -n "$AI_ASSISTANT_DAILY_QUOTA" ]; then
  if ! [[ "$AI_ASSISTANT_DAILY_QUOTA" =~ ^[0-9]+$ ]] || [ "$AI_ASSISTANT_DAILY_QUOTA" -lt 1 ] || [ "$AI_ASSISTANT_DAILY_QUOTA" -gt 20 ]; then
    fail "AI_ASSISTANT_DAILY_QUOTA must be an integer between 1 and 20"
  fi
fi

if [ -n "$AI_ASSISTANT_MAX_CONCURRENCY" ]; then
  if ! [[ "$AI_ASSISTANT_MAX_CONCURRENCY" =~ ^[0-9]+$ ]] || [ "$AI_ASSISTANT_MAX_CONCURRENCY" -lt 1 ] || [ "$AI_ASSISTANT_MAX_CONCURRENCY" -gt 2 ]; then
    fail "AI_ASSISTANT_MAX_CONCURRENCY must be an integer between 1 and 2"
  fi
fi

if [ -n "$AI_ASSISTANT_TURN_TIMEOUT_MS" ]; then
  if ! [[ "$AI_ASSISTANT_TURN_TIMEOUT_MS" =~ ^[0-9]+$ ]] || [ "$AI_ASSISTANT_TURN_TIMEOUT_MS" -lt 2500 ] || [ "$AI_ASSISTANT_TURN_TIMEOUT_MS" -gt 12000 ]; then
    fail "AI_ASSISTANT_TURN_TIMEOUT_MS must be an integer between 2500 and 12000"
  fi
fi

if [ -n "$AI_ASSISTANT_HTTP_TIMEOUT_MS" ]; then
  if ! [[ "$AI_ASSISTANT_HTTP_TIMEOUT_MS" =~ ^[0-9]+$ ]] || [ "$AI_ASSISTANT_HTTP_TIMEOUT_MS" -lt 1500 ] || [ "$AI_ASSISTANT_HTTP_TIMEOUT_MS" -gt 10000 ]; then
    fail "AI_ASSISTANT_HTTP_TIMEOUT_MS must be an integer between 1500 and 10000"
  fi
fi

if [ "$FAILURES" -gt 0 ]; then
  echo "VALIDATE_ENV_BLOCKED: $FAILURES validation error(s) detected (secret values omitted)." >&2
  exit 2
fi

echo "VALIDATE_ENV_PASS: profile=$DEPLOY_PROFILE syntheticOnly=$SYNTHETIC_DATA_ONLY"
