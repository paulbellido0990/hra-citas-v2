#!/usr/bin/env bash
set -euo pipefail

COMPOSE_FILE=""
ENV_FILE=""
BACKUP_FILE=""
MANIFEST_FILE=""
PROJECT_NAME=""
SIMULATE_POST_SWAP_FAILURE="false"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --compose-file) COMPOSE_FILE="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    --backup-file) BACKUP_FILE="${2:-}"; shift 2 ;;
    --manifest-file) MANIFEST_FILE="${2:-}"; shift 2 ;;
    --project-name) PROJECT_NAME="${2:-}"; shift 2 ;;
    --simulate-post-swap-failure) SIMULATE_POST_SWAP_FAILURE="true"; shift 1 ;;
    *) echo "RESTORE_ERROR: unknown argument '$1'" >&2; exit 2 ;;
  esac
done

[ -n "$COMPOSE_FILE" ] && [ -r "$COMPOSE_FILE" ] || { echo "RESTORE_ERROR: readable --compose-file required" >&2; exit 2; }
[ -n "$ENV_FILE" ] && [ -r "$ENV_FILE" ] || { echo "RESTORE_ERROR: readable --env-file required" >&2; exit 2; }
[ -n "$BACKUP_FILE" ] && [ -r "$BACKUP_FILE" ] || { echo "RESTORE_ERROR: readable --backup-file required" >&2; exit 2; }
[ -n "$MANIFEST_FILE" ] && [ -r "$MANIFEST_FILE" ] || { echo "RESTORE_ERROR: readable --manifest-file required" >&2; exit 2; }

get_env_var() {
  grep -E "^${1}=" "$ENV_FILE" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' | sed 's/^["'\'']//;s/["'\'']$//'
}

PG_USER="$(get_env_var POSTGRES_USER)"
PG_DB="$(get_env_var POSTGRES_DB)"

COMPOSE_ARGS=()
if [ -n "$PROJECT_NAME" ]; then
  COMPOSE_ARGS+=(-p "$PROJECT_NAME")
fi
COMPOSE_ARGS+=(-f "$COMPOSE_FILE" --env-file "$ENV_FILE")

json_str() {
  grep -E "\"${1}\":" "$MANIFEST_FILE" | head -n 1 | sed -E 's/.*"'"${1}"'"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/' | tr -d '\r'
}

json_val() {
  grep -E "\"${1}\":" "$MANIFEST_FILE" | head -n 1 | sed -E 's/.*"'"${1}"'"[[:space:]]*:[[:space:]]*([^,}[:space:]]+).*/\1/' | tr -d '\r'
}

MAN_SYNTHETIC="$(json_val syntheticOnly)"
MAN_SHA256="$(json_str dumpSha256)"
MAN_LATEST_MIG="$(json_str latestMigration)"
MAN_MIG_COUNT="$(json_val migrationCount)"
EXP_ACCOUNTS="$(json_val digital_accounts)"
EXP_APPT="$(json_val appointments)"
EXP_SCHED="$(json_val schedules)"
EXP_REF="$(json_val referrals)"
EXP_AUDIT="$(json_val security_audit_logs)"

# 1. Fail-closed pre-validation BEFORE touching any database
if [ "$MAN_SYNTHETIC" != "true" ]; then
  echo "RESTORE_BLOCKED: manifest syntheticOnly must be true" >&2
  exit 5
fi

ACTUAL_SHA256="$(sha256sum "$BACKUP_FILE" | awk '{print $1}')"
if [ "$ACTUAL_SHA256" != "$MAN_SHA256" ]; then
  echo "RESTORE_REJECTED_CORRUPT: SHA-256 mismatch (expected $MAN_SHA256, got $ACTUAL_SHA256)" >&2
  exit 3
fi

if ! docker compose "${COMPOSE_ARGS[@]}" exec -T postgres pg_restore --list < "$BACKUP_FILE" >/dev/null 2>&1; then
  echo "RESTORE_REJECTED_CORRUPT: pg_restore --list failed" >&2
  exit 4
fi

RUN_SUFFIX="$(date -u +%Y%m%d%H%M%S)_$$"
STAGING_DB="hra_restore_staging_${RUN_SUFFIX}"
ROLLBACK_DB="hra_rollback_${RUN_SUFFIX}"
FAILED_DB="hra_failed_restore_${RUN_SUFFIX}"

psql_admin() {
  docker compose "${COMPOSE_ARGS[@]}" exec -T postgres psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 -tA -c "$1"
}

psql_db() {
  docker compose "${COMPOSE_ARGS[@]}" exec -T postgres psql -U "$PG_USER" -d "$1" -v ON_ERROR_STOP=1 -tA -c "$2"
}

# 2. Restore into isolated staging database (active DB completely untouched)
psql_admin "CREATE DATABASE \"${STAGING_DB}\" OWNER \"${PG_USER}\";" >/dev/null

if ! docker compose "${COMPOSE_ARGS[@]}" exec -T postgres \
  pg_restore -U "$PG_USER" -d "$STAGING_DB" --single-transaction --exit-on-error --no-owner --no-privileges \
  < "$BACKUP_FILE" >/dev/null 2>&1; then
  psql_admin "DROP DATABASE IF EXISTS \"${STAGING_DB}\";" >/dev/null 2>&1 || true
  echo "RESTORE_STAGING_FAILED: pg_restore failed in isolated staging DB; active DB untouched" >&2
  exit 6
fi

# 3. Verify migrations, constraints/indexes integrity, and exact row counts in staging
STAGING_CHECK="$(psql_db "$STAGING_DB" "
  SELECT
    (SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, migration_name DESC LIMIT 1)
    || '|' || (SELECT count(*)::int FROM _prisma_migrations WHERE finished_at IS NOT NULL)
    || '|' || (SELECT count(*)::int FROM pg_index WHERE NOT indisvalid)
    || '|' || (SELECT count(*)::int FROM pg_constraint WHERE NOT convalidated)
    || '|' || (SELECT count(*)::int FROM digital_accounts)
    || '|' || (SELECT count(*)::int FROM appointments)
    || '|' || (SELECT count(*)::int FROM schedules)
    || '|' || (SELECT count(*)::int FROM referrals)
    || '|' || (SELECT count(*)::int FROM security_audit_logs);
" | tr -d '\r')"

IFS='|' read -r STG_LATEST_MIG STG_MIG_COUNT STG_BAD_IDX STG_BAD_CON STG_ACCOUNTS STG_APPT STG_SCHED STG_REF STG_AUDIT <<< "$STAGING_CHECK"

if [ "$STG_LATEST_MIG" != "$MAN_LATEST_MIG" ] \
  || [ "$STG_MIG_COUNT" != "$MAN_MIG_COUNT" ] \
  || [ "$STG_BAD_IDX" != "0" ] \
  || [ "$STG_BAD_CON" != "0" ] \
  || [ "$STG_ACCOUNTS" != "$EXP_ACCOUNTS" ] \
  || [ "$STG_APPT" != "$EXP_APPT" ] \
  || [ "$STG_SCHED" != "$EXP_SCHED" ] \
  || [ "$STG_REF" != "$EXP_REF" ] \
  || [ "$STG_AUDIT" != "$EXP_AUDIT" ]; then
  psql_admin "DROP DATABASE IF EXISTS \"${STAGING_DB}\";" >/dev/null 2>&1 || true
  echo "RESTORE_STAGING_VERIFY_FAILED: schema/integrity/count mismatch in staging; active DB untouched" >&2
  exit 6
fi

# 4. Write quiescence + controlled atomic swap preserving active DB in ROLLBACK_DB
docker compose "${COMPOSE_ARGS[@]}" stop api-1 api-2 >/dev/null

psql_admin "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('${PG_DB}', '${STAGING_DB}') AND pid <> pg_backend_pid();" >/dev/null
psql_admin "ALTER DATABASE \"${PG_DB}\" RENAME TO \"${ROLLBACK_DB}\";" >/dev/null
psql_admin "ALTER DATABASE \"${STAGING_DB}\" RENAME TO \"${PG_DB}\";" >/dev/null

docker compose "${COMPOSE_ARGS[@]}" start api-1 api-2 >/dev/null

wait_apis_ready() {
  for attempt in $(seq 1 20); do
    ok1=0
    ok2=0
    if docker compose "${COMPOSE_ARGS[@]}" exec -T api-1 node -e "fetch('http://127.0.0.1:4000/ready').then(r=>r.ok?r.text():'').then(t=>process.exit(t.includes('\"ready\"')?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
      ok1=1
    fi
    if docker compose "${COMPOSE_ARGS[@]}" exec -T api-2 node -e "fetch('http://127.0.0.1:4000/ready').then(r=>r.ok?r.text():'').then(t=>process.exit(t.includes('\"ready\"')?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
      ok2=1
    fi
    if [ "$ok1" -eq 1 ] && [ "$ok2" -eq 1 ]; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# 5. Post-swap verification + automatic rollback on failure
POST_OK=0
if [ "$SIMULATE_POST_SWAP_FAILURE" != "true" ] && wait_apis_ready; then
  POST_OK=1
fi

if [ "$POST_OK" -ne 1 ]; then
  echo "RESTORE_POST_SWAP_FAILED: initiating automatic rollback from ${ROLLBACK_DB}" >&2
  docker compose "${COMPOSE_ARGS[@]}" stop api-1 api-2 >/dev/null
  psql_admin "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('${PG_DB}', '${ROLLBACK_DB}') AND pid <> pg_backend_pid();" >/dev/null
  psql_admin "ALTER DATABASE \"${PG_DB}\" RENAME TO \"${FAILED_DB}\";" >/dev/null
  psql_admin "ALTER DATABASE \"${ROLLBACK_DB}\" RENAME TO \"${PG_DB}\";" >/dev/null
  docker compose "${COMPOSE_ARGS[@]}" start api-1 api-2 >/dev/null
  wait_apis_ready || true
  psql_admin "DROP DATABASE IF EXISTS \"${FAILED_DB}\";" >/dev/null 2>&1 || true
  echo "RESTORE_ROLLED_BACK: active database restored to pre-swap state" >&2
  exit 7
fi

psql_admin "DROP DATABASE IF EXISTS \"${ROLLBACK_DB}\";" >/dev/null 2>&1 || true
echo "RESTORE_VERIFIED_PASS: database=${PG_DB} migration=${STG_LATEST_MIG} appointments=${STG_APPT}"
