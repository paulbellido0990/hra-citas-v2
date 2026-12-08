#!/bin/sh
set -eu

DEPLOY_PROFILE="${DEPLOY_PROFILE:-http}"
NGINX_HTTPS_PORT="${NGINX_HTTPS_PORT:-8443}"

case "$DEPLOY_PROFILE" in
  http)
    cp /etc/nginx/templates/http.conf.template /etc/nginx/conf.d/default.conf
    ;;
  tls)
    if [ ! -r /etc/nginx/certs/tls.crt ] || [ ! -r /etc/nginx/certs/tls.key ]; then
      echo "TLS_CERTS_MISSING: /etc/nginx/certs/tls.crt and tls.key are required for DEPLOY_PROFILE=tls" >&2
      exit 1
    fi
    sed "s/\${NGINX_HTTPS_PORT}/${NGINX_HTTPS_PORT}/g" \
      /etc/nginx/templates/tls.conf.template > /etc/nginx/conf.d/default.conf
    ;;
  *)
    echo "INVALID_DEPLOY_PROFILE: expected 'http' or 'tls', got '${DEPLOY_PROFILE}'" >&2
    exit 1
    ;;
esac

/usr/local/bin/readiness-watcher.sh --once
nginx -t

nginx -g 'daemon off;' &
NGINX_PID=$!

/usr/local/bin/readiness-watcher.sh &
WATCHER_PID=$!

cleanup() {
  kill "$WATCHER_PID" 2>/dev/null || true
  kill "$NGINX_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

# Fail-closed supervision: if either readiness-watcher or nginx exits, stop the other and exit non-zero.
while true; do
  if ! kill -0 "$NGINX_PID" 2>/dev/null; then
    echo "SUPERVISOR_NGINX_EXITED: failing closed" >&2
    cleanup
    exit 1
  fi
  if ! kill -0 "$WATCHER_PID" 2>/dev/null; then
    echo "SUPERVISOR_WATCHER_EXITED: failing closed" >&2
    cleanup
    exit 1
  fi
  sleep 1
done
