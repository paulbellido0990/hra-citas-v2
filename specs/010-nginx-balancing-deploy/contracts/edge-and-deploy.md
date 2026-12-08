# Contracts: Edge Proxy, Load Balancing, Deployment & RF-062 Backup/Restore (SPEC-010)

**Branch**: `010-nginx-balancing-deploy` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

## 1. Contrato de Enrutamiento HTTP/HTTPS en el Borde (NGINX)

| Ruta externa | Destino | Comportamiento normativo |
| :--- | :--- | :--- |
| `/api/v1/*` | `upstream hra_api_upstream` (`api-1:4000`, `api-2:4000`) | Proxy HTTP/1.1 con `keepalive`, `least_conn`, sin afinidad. Nunca servir `index.html` ante `404`/`5xx` de API. |
| `/edge-health` | Respuesta local NGINX | `200 OK` `application/json` `{"status":"ok"}` solo para liveness del proxy; no expone estado interno ni versiones. |
| `/health`, `/ready` | Bloqueado en borde externo (`404`) | Uso exclusivo en red interna `edge_net` para Docker healthchecks y diagnóstico controlado. |
| `/assets/*` | Estáticos compilados de `apps/web` | `Cache-Control: public, max-age=31536000, immutable`, `try_files $uri =404`. |
| `/*` (rutas SPA) | Estáticos compilados de `apps/web` | `try_files $uri $uri/ /index.html` con `Cache-Control: no-cache` para `index.html`. |

---

## 2. Contrato de Balanceo, Failover y Prohibición de Reintentos Inseguros

- **Upstream**:
  - Algoritmo: `least_conn;`
  - Servidores: `api-1:4000 max_fails=2 fail_timeout=5s;` y `api-2:4000 max_fails=2 fail_timeout=5s;`
  - Pool: `keepalive 32;` con `proxy_http_version 1.1;` y `proxy_set_header Connection "";`.
- **Timeouts acotados**:
  - `proxy_connect_timeout 2s;`
  - `proxy_send_timeout 10s;`
  - `proxy_read_timeout 15s;`
- **Política de reintentos (`FR-005`)**:
  - `proxy_next_upstream error timeout http_502 http_503 http_504;`
  - **PROHIBIDO** incluir `non_idempotent`.
  - `proxy_next_upstream_tries 2;`
  - `proxy_next_upstream_timeout 4s;`
- **Trazabilidad de réplica en pruebas (sin filtrar secretos)**:
  - En modo normal, no se exponen versiones ni rutas internas. Para pruebas deterministas de distribución entre réplicas, cada réplica puede emitir únicamente un identificador lógico neutro de instancia (`X-Hra-Replica` habilitable por variable explícita de validación o verificable mediante logs estructurados de `api-1`/`api-2` + NGINX, sin revelar hostnames/IPs internas al público en producción).

---

## 3. Contrato de Seguridad de Borde, Encabezados y Errores Controlados

- **Supresión de identidad de servidor**: `server_tokens off;`
- **Encabezados inyectados hacia upstream (`FR-008`)**:
  - `Host $http_host`
  - `X-Real-IP $remote_addr`
  - `X-Forwarded-For $remote_addr` (sobrescribe y descarta cualquier `X-Forwarded-For` enviado por cliente externo)
  - `X-Forwarded-Proto $scheme`
  - `X-Forwarded-Host $http_host`
  - `X-Correlation-Id $request_id` (sobrescribe para garantizar correlación confiable; reflejado en respuesta)
- **Encabezados de seguridad en respuestas web (`FR-007`)**:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: no-referrer`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
  - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
  - En perfil `tls`: `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- **Límites de carga (`FR-006`)**:
  - En `/api/`: `client_max_body_size 64k;`
  - Respuesta `413` en `/api/`: `{"error":{"code":"PAYLOAD_TOO_LARGE","message":"La solicitud excede el tamaño máximo permitido."}}` (`application/json`).
- **Errores de indisponibilidad (`502`, `503`, `504`) en `/api/`**:
  - Respuesta JSON sanitizada: `{"error":{"code":"SERVICE_UNAVAILABLE","message":"El servicio no está disponible temporalmente. Intente nuevamente."}}`, sin stack traces, IPs internas ni versión de NGINX.

---

## 4. Contrato CLI de Validación de Entorno y Respaldo/Restauración (`RF-062`)

### 4.1 Validación de entorno (`validate-env.sh` / `validate-env.ps1`)
- **Entrada**: ruta al archivo `.env` de despliegue (`--env-file <path>`).
- **Salida**: código `0` si válido; código `2` si falta alguna variable obligatoria, contiene marcadores prohibidos, viola `TRUST_PROXY`, o viola coherencia `DEPLOY_PROFILE=tls` ↔ `COOKIE_SECURE=true` / `https://`. Nunca imprime valores secretos.

### 4.2 Respaldo (`backup-db.sh`)
- **Entrada**: `--compose-file docker/docker-compose.deploy.yml --env-file <env> --output-dir <dir>`
- **Salida**: genera `<backupId>.dump` y `<backupId>.manifest.json`; código `0` solo si `pg_dump`, cálculo `SHA-256`, `pg_restore --list` y conteos de tablas críticas concluyen sin error.

### 4.3 Restauración (`restore-db.sh`)
- **Entrada**: `--compose-file docker/docker-compose.deploy.yml --env-file <env> --backup-file <path.dump> --manifest-file <path.manifest.json>`
- **Precondiciones fail-closed**:
  - Verifica `SHA-256` del dump contra el manifiesto (código `3` si difiere).
  - Verifica estructura con `pg_restore --list` (código `4` si corrupto/truncado).
  - Verifica `syntheticOnly === true` en entornos de prueba (código `5` si incumple).
- **Postcondiciones**:
  - Restaura con `--clean --if-exists --single-transaction --exit-on-error`.
  - Comprueba conteo exacto de filas críticas e integridad referencial + verificación `/ready` de ambas réplicas (código `6` ante discordancia).

---

## 5. Contrato de Optimización CI/CD (`.github/workflows/ci.yml`)

- **Invariantes preservados de SPEC-009 (`spec009-ci-scope.unit.test.ts`)**:
  - Se mantienen exactamente los jobs/salidas `detect-changes` (`code_changed`, `docs_changed`), `docs-checks`, imagen fijada `redis:8.12.0@sha256:56a1737794e36c3ebe8a4544a8ab421af3ab1a6488fb2238aec228c404933fed`, `workflow_dispatch` e `intensive-campaign-manual` fail-closed.
- **Jobs paralelos sobre `ubuntu-latest` ($0 costo adicional, 100% cobertura)**:
  1. `fast-checks`: `npm ci` + `db:generate` + `lint` + `typecheck` + `build` + `docker compose config -q` + `apps/api/tests/unit/**`.
  2. `api-regression` (`matrix.shard: [1, 2]`): `vitest run --project api --shard=${{ matrix.shard }}/2` con PostgreSQL + Redis + Mailpit aislados.
  3. `spec009-isolated`: `k6 v2.4.0` cacheado (con verificación `sha256sum`) + `DA-01` + `vitest run --project spec009-isolated` (`fileParallelism: false, maxWorkers: 1`).
  4. `web-e2e-wcag`: Playwright Chromium cacheado + `npm run test:e2e` (47 pruebas Chromium E2E y WCAG 2.2 AA).
  5. `spec010-topology`: levanta `docker-compose.deploy.yml`, ejecuta pruebas automatizadas de SPEC-010 (distribución, failover, 100 contendientes, borde seguro, `RF-062`) y limpia contenedores/volúmenes en `always()`.
  6. `ci-summary`: agrega resultados de todos los jobs aplicables en un único estado verificable.
