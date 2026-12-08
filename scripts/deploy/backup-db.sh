#!/usr/bin/env bash
set -euo pipefail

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

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_ID="hra-synthetic-${STAMP}-$$"
DUMP_FILE="${BACKUP_ID}.dump"
DUMP_PATH="${OUTPUT_DIR}/${DUMP_FILE}"
MANIFEST_PATH="${OUTPUT_DIR}/${BACKUP_ID}.manifest.json"
CREATED_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Create consistent snapshot dump using PostgreSQL REPEATABLE READ transaction (pg_dump custom format)
docker compose "${COMPOSE_ARGS[@]}" exec -T postgres \
  pg_dump -U "$PG_USER" -d "$PG_DB" --format=custom --no-owner --no-privileges --lock-wait-timeout=15000 \
  > "$DUMP_PATH"

# Verify archive readability immediately via pg_restore --list inside postgres container
docker compose "${COMPOSE_ARGS[@]}" exec -T postgres pg_restore --list < "$DUMP_PATH" >/dev/null

# Collect consistent migration and critical table counts inside one REPEATABLE READ read-only transaction
META_LINE="$(docker compose "${COMPOSE_ARGS[@]}" exec -T postgres psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 -tA <<'SQL'
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT
  (SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, migration_name DESC LIMIT 1)
  || '|' || (SELECT count(*)::int FROM _prisma_migrations WHERE finished_at IS NOT NULL)
  || '|' || (SELECT count(*)::int FROM digital_accounts)
  || '|' || (SELECT count(*)::int FROM appointments)
  || '|' || (SELECT count(*)::int FROM schedules)
  || '|' || (SELECT count(*)::int FROM referrals)
  || '|' || (SELECT count(*)::int FROM security_audit_logs);
COMMIT;
SQL
)"
META_LINE="$(echo "$META_LINE" | grep '|' | tail -n 1 | tr -d '\r')"

IFS='|' read -r LATEST_MIGRATION MIGRATION_COUNT CNT_ACCOUNTS CNT_APPOINTMENTS CNT_SCHEDULES CNT_REFERRALS CNT_AUDIT <<< "$META_LINE"

DUMP_SHA256="$(sha256sum "$DUMP_PATH" | awk '{print $1}')"
DUMP_BYTES="$(wc -c < "$DUMP_PATH" | tr -d ' ')"

cat > "$MANIFEST_PATH" <<JSON
{
  "schemaVersion": "1.0",
  "backupId": "${BACKUP_ID}",
  "createdAtUtc": "${CREATED_UTC}",
  "syntheticOnly": true,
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
