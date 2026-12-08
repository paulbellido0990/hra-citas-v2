#!/bin/sh
set -eu

UPSTREAM_FILE="/etc/nginx/conf.d/upstream-active.inc"
TMP_FILE="/etc/nginx/conf.d/upstream-active.inc.tmp"
HOSTS="${HRA_API_HOSTS:-api-1 api-2}"
PORT="${HRA_API_PORT:-4000}"
INTERVAL="${HRA_READY_INTERVAL_SEC:-2}"
ONCE="${1:-}"

# Track previous state per host: "<ip>:<consecutive_ready>:<active>"
STATE_DIR="/tmp/hra-ready-state"
mkdir -p "$STATE_DIR"

resolve_ip() {
  timeout 1 getent hosts "$1" 2>/dev/null | awk '{print $1; exit}'
}

probe_ready() {
  ip="$1"
  hdr_file="/tmp/hra-ready-hdr.$$"
  body=$(wget -S -T 1 -O - "http://${ip}:${PORT}/ready" 2>"$hdr_file" || true)
  status_ok=0
  if grep -Eq '^  HTTP/1\.[01] 200 ' "$hdr_file" 2>/dev/null; then
    status_ok=1
  fi
  rm -f "$hdr_file"
  [ "$status_ok" -eq 1 ] && printf '%s' "$body" | grep -Fq '"status":"ready"'
}

reconcile() {
  bootstrap="$1"
  : > "$TMP_FILE"
  active_count=0

  for host in $HOSTS; do
    state_file="${STATE_DIR}/${host}"
    prev_ip=""
    prev_streak=0
    prev_active=0
    if [ -f "$state_file" ]; then
      IFS=':' read -r prev_ip prev_streak prev_active < "$state_file" || true
    fi

    ip=$(resolve_ip "$host" || true)
    if [ -n "$ip" ] && probe_ready "$ip"; then
      if [ "$bootstrap" = "1" ]; then
        streak=2
        active=1
      elif [ "$prev_active" = "1" ] && [ "$ip" = "$prev_ip" ]; then
        streak=2
        active=1
      elif [ "$ip" != "$prev_ip" ]; then
        # IP changed (e.g., container recreated): require 2 consecutive /ready checks
        streak=1
        active=0
      else
        streak=$((prev_streak + 1))
        if [ "$streak" -ge 2 ]; then
          active=1
        else
          active=0
        fi
      fi
    else
      streak=0
      active=0
    fi

    cur_ip="${ip:-none}"
    if [ "$cur_ip" != "$prev_ip" ] || [ "$streak" != "$prev_streak" ] || [ "$active" != "$prev_active" ]; then
      printf '{"event":"READINESS_TRANSITION","host":"%s","ip":"%s","streak":%s,"active":%s}\n' \
        "$host" "$cur_ip" "$streak" "$active" >&2
    fi

    printf '%s:%s:%s\n' "$cur_ip" "$streak" "$active" > "$state_file"
    if [ "$active" = "1" ] && [ -n "$ip" ]; then
      printf 'server %s:%s max_fails=2 fail_timeout=5s;\n' "$ip" "$PORT" >> "$TMP_FILE"
      active_count=$((active_count + 1))
    fi
  done

  if [ "$active_count" -eq 0 ]; then
    printf 'server 127.0.0.1:1 down;\n' > "$TMP_FILE"
  fi

  if [ ! -f "$UPSTREAM_FILE" ] || ! cmp -s "$TMP_FILE" "$UPSTREAM_FILE"; then
    mv -f "$TMP_FILE" "$UPSTREAM_FILE"
    if [ "$bootstrap" = "0" ]; then
      if ! nginx -t >/dev/null 2>&1 || ! nginx -s reload >/dev/null 2>&1; then
        printf '{"event":"READINESS_RELOAD_FAILED","file":"%s"}\n' "$UPSTREAM_FILE" >&2
        exit 1
      fi
    fi
  else
    rm -f "$TMP_FILE"
  fi
}

if [ "$ONCE" = "--once" ]; then
  reconcile 1
  exit 0
fi

while true; do
  sleep "$INTERVAL"
  reconcile 0
done
