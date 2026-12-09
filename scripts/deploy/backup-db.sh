#!/usr/bin/env bash
set -euo pipefail
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL="*"

COMPOSE_FILE=""
ENV_FILE=""
OUTPUT_DIR=""
PROJECT_NAME=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --compose-file) COMPOSE_FILE="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    --output-dir) OUTPUT_DIR="${2:-}"; shift 2 ;;
    --project-name) PROJECT_NAME="${2:-}"; shift 2 ;;
    *) echo "BACKUP_ERROR: unknown argument '$1'" >&2; exit 2 ;;
  esac
done

[ -n "$COMPOSE_FILE" ] && [ -r "$COMPOSE_FILE" ] || { echo "BACKUP_ERROR: readable --compose-file required" >&2; exit 2; }
[ -n "$ENV_FILE" ] && [ -r "$ENV_FILE" ] || { echo "BACKUP_ERROR: readable --env-file required" >&2; exit 2; }
[ -n "$OUTPUT_DIR" ] || { echo "BACKUP_ERROR: --output-dir required" >&2; exit 2; }

mkdir -p "$OUTPUT_DIR"

get_env_var() {
  grep -E "^${1}=" "$ENV_FILE" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' | sed 's/^["'\'']//;s/["'\'']$//'
}

PG_USER="$(get_env_var POSTGRES_USER)"
PG_DB="$(get_env_var POSTGRES_DB)"
SYNTHETIC_ONLY="$(get_env_var SYNTHETIC_DATA_ONLY)"

if [ "$SYNTHETIC_ONLY" != "true" ]; then
  echo "BACKUP_BLOCKED: SYNTHETIC_DATA_ONLY must be 'true' for RF-062 test database backups" >&2
  exit 5
fi

COMPOSE_ARGS=()
if [ -n "$PROJECT_NAME" ]; then
  COMPOSE_ARGS+=(-p "$PROJECT_NAME")
fi
COMPOSE_ARGS+=(-f "$COMPOSE_FILE" --env-file "$ENV_FILE")

compose_isolated() {
  env \
    -u API_NODE_ENV -u WEB_BASE_URL -u POSTGRES_USER -u POSTGRES_PASSWORD -u POSTGRES_DB \
    -u TRUST_PROXY -u COOKIE_SECURE -u CSRF_SECRET -u MFA_ENCRYPTION_KEY -u REPORT_SEAL_KEY \
    -u DEPLOY_PROFILE -u NGINX_HTTP_PORT -u NGINX_HTTPS_PORT -u NGINX_EDGE_IP -u EDGE_SUBNET \
    -u TLS_CERT_PATH -u TLS_KEY_PATH -u SYNTHETIC_DATA_ONLY \
    docker compose "${COMPOSE_ARGS[@]}" "$@"
}

# Verify target database contains exclusively synthetic accounts
NON_SYNTHETIC="$(compose_isolated exec -T postgres psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 -tA -c "SELECT count(*)::int FROM digital_accounts WHERE email NOT LIKE '%@synthetic.hra.local';" | tr -d '\r')"
if [ "${NON_SYNTHETIC:-1}" != "0" ]; then
  echo "BACKUP_BLOCKED: non-synthetic accounts detected (${NON_SYNTHETIC}); aborting RF-062 backup" >&2
  exit 5
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_ID="hra-synthetic-${STAMP}-$$"
DUMP_FILE="${BACKUP_ID}.dump"
DUMP_PATH="${OUTPUT_DIR}/${DUMP_FILE}"
MANIFEST_PATH="${OUTPUT_DIR}/${BACKUP_ID}.manifest.json"
CREATED_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Shared PostgreSQL REPEATABLE READ snapshot between pg_dump (--snapshot) and manifest metadata/counts
# Uses single psql session: \g exports snapshot ID to file, \! runs pg_dump synchronously on that exact snapshot,
# then the same open transaction reads _prisma_migrations and table counts before COMMIT.
IN_CONTAINER_TMP="/tmp/${BACKUP_ID}"
META_LINE="$(compose_isolated exec -T postgres sh -eu -c "
  rm -rf '${IN_CONTAINER_TMP}' && mkdir -p '${IN_CONTAINER_TMP}'
  psql -U '${PG_USER}' -d '${PG_DB}' -v ON_ERROR_STOP=1 -tA <<'SQL'
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() \\g ${IN_CONTAINER_TMP}/snap.id
\\! test -s '${IN_CONTAINER_TMP}/snap.id' && pg_dump -U '${PG_USER}' -d '${PG_DB}' --snapshot=\"\$(tr -d ' \r\n' < ${IN_CONTAINER_TMP}/snap.id)\" --format=custom --no-owner --no-privileges --lock-wait-timeout=15000 -f '${IN_CONTAINER_TMP}/snapshot.dump'
SELECT 'META:' ||
  (SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, migration_name DESC LIMIT 1)
  || '|' || (SELECT count(*)::int FROM _prisma_migrations WHERE finished_at IS NOT NULL)
  || '|' || (SELECT count(*)::int FROM digital_accounts)
  || '|' || (SELECT count(*)::int FROM appointments)
  || '|' || (SELECT count(*)::int FROM schedules)
  || '|' || (SELECT count(*)::int FROM referrals)
  || '|' || (SELECT count(*)::int FROM security_audit_logs);
COMMIT;
SQL
  pg_restore --list '${IN_CONTAINER_TMP}/snapshot.dump' >/dev/null
" | grep '^META:' | tail -n 1 | sed 's/^META://' | tr -d '\r')"

compose_isolated exec -T postgres cat "${IN_CONTAINER_TMP}/snapshot.dump" > "$DUMP_PATH"
compose_isolated exec -T postgres rm -rf "${IN_CONTAINER_TMP}" >/dev/null 2>&1 || true

# Verify archive readability on host-side copy via pg_restore --list
compose_isolated exec -T postgres pg_restore --list < "$DUMP_PATH" >/dev/null

IFS='|' read -r LATEST_MIGRATION MIGRATION_COUNT CNT_ACCOUNTS CNT_APPOINTMENTS CNT_SCHEDULES CNT_REFERRALS CNT_AUDIT <<< "$META_LINE"

DUMP_SHA256="$(sha256sum < "$DUMP_PATH" | awk '{print $1}')"
DUMP_BYTES="$(wc -c < "$DUMP_PATH" | tr -d ' ')"

cat > "$MANIFEST_PATH" <<JSON
{
  "schemaVersion": "1.0",
  "backupId": "${BACKUP_ID}",
  "createdAtUtc": "${CREATED_UTC}",
  "syntheticOnly": true,
  "sharedSnapshot": true,
  "database": "${PG_DB}",
  "dumpFile": "${DUMP_FILE}",
  "dumpBytes": ${DUMP_BYTES},
  "dumpSha256": "${DUMP_SHA256}",
  "latestMigration": "${LATEST_MIGRATION}",
  "migrationCount": ${MIGRATION_COUNT},
  "tableCounts": {
    "digital_accounts": ${CNT_ACCOUNTS},
    "appointments": ${CNT_APPOINTMENTS},
    "schedules": ${CNT_SCHEDULES},
    "referrals": ${CNT_REFERRALS},
    "security_audit_logs": ${CNT_AUDIT}
  }
}
JSON

echo "BACKUP_PASS: backupId=${BACKUP_ID} dump=${DUMP_PATH} manifest=${MANIFEST_PATH} sha256=${DUMP_SHA256}"
