#!/bin/sh
set -eu

/usr/local/bin/readiness-watcher.sh --once
nginx -t

/usr/local/bin/readiness-watcher.sh &
WATCHER_PID=$!

cleanup() {
  kill "$WATCHER_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

exec nginx -g 'daemon off;'
