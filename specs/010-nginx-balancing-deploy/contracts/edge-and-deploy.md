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

## 2. Contrato de Balanceo, Readiness Real (`/ready`), Failover y Prohibición de Reintentos Inseguros

- **Readiness real con NGINX Open Source (sin NGINX Plus)**:
  - `docker/nginx/readiness-watcher.sh` (POSIX `sh` sin dependencias externas) resuelve DNS interno de Docker (`127.0.0.11`) para `api-1` y `api-2` cada `2 s` (tolerando reinicios y cambios de IP) y consulta `GET http://<ip>:4000/ready` (timeout `1 s`).
  - Solo las réplicas que respondan `200` con `{"status":"ready"}` (2 comprobaciones consecutivas al reingresar tras caída/reinicio/cambio de IP) se incluyen en `/etc/nginx/conf.d/upstream-active.inc` mediante escritura atómica + `nginx -t` + `nginx -s reload`.
  - Si ninguna réplica está lista, se mantiene `server 127.0.0.1:1 down;` y el borde responde `503` JSON sanitizado sin exponer detalles internos.
- **Upstream**:
  - Algoritmo: `least_conn;`
  - Entradas activas: `server <resolved_ip>:4000 max_fails=2 fail_timeout=5s;` (protección pasiva inmediata entre ciclos de `2 s` del watcher).
  - Pool: `keepalive 32;` con `proxy_http_version 1.1;` y `proxy_set_header Connection "";`.
- **Timeouts acotados**:
  - `proxy_connect_timeout 2s;`
  - `proxy_send_timeout 10s;`
  - `proxy_read_timeout 15s;`
- **Preservación de errores funcionales y prohibición estricta de reintentos de escrituras (`FR-005`)**:
  - `proxy_intercept_errors off;` en `/api/v1/` — **PROHIBIDO** ocultar o sobrescribir `4xx`/`5xx` generados por Express, incluyendo `503 RESOURCE_BUSY`, `503 REPORT_BUSY`, `409`, `413`, `429` y sus cabeceras (`Retry-After`, `Idempotency-Replayed`, `X-Correlation-Id`, `Content-Digest`).
  - Solo lectura (`GET`, `HEAD`, `OPTIONS`): `proxy_next_upstream error timeout http_502 http_504;` (**SIN `http_503`**), `proxy_next_upstream_tries 2;`, `proxy_next_upstream_timeout 4s;`.
  - **Cualquier método de escritura (`POST`, `PUT`, `PATCH`, `DELETE`)**: `proxy_next_upstream off;` (cero reintentos automáticos en el balanceador).
- **Trazabilidad de réplica en pruebas (sin filtrar secretos)**:
  - En modo normal no se exponen versiones ni rutas internas; la verificación de distribución entre réplicas utiliza un identificador lógico neutro habilitable solo en perfil de validación (`X-Hra-Replica`) o correlación por logs estructurados de `api-1`/`api-2` + NGINX.

---

## 3. Contrato de Seguridad de Borde, Encabezados y Errores Controlados

- **Supresión de identidad de servidor**: `server_tokens off;`
- **Encabezados inyectados hacia upstream (`FR-008`)**:
  - `Host $http_host`
  - `X-Real-IP $remote_addr`
  - `X-Forwarded-For $remote_addr` (sobrescribe y descarta cualquier `X-Forwarded-For` enviado por cliente externo)
  - `X-Forwarded-Proto $scheme`
  - `X-Forwarded-Host $http_host`
  - `X-Correlation-Id` propagado si cumple formato seguro (`^[A-Za-z0-9._-]{8,64}$`), o generado con `$request_id` si falta o es inválido; reflejado en respuesta y logs JSON sin alterar el contrato de `correlationMiddleware`.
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
- **Errores de transporte / ausencia de upstream (`502`, `504` o upstream vacío) en `/api/`**:
  - Respuesta JSON sanitizada del borde: `{"error":{"code":"SERVICE_UNAVAILABLE","message":"El servicio no está disponible temporalmente. Intente nuevamente."}}`, sin stack traces, IPs internas ni versión de NGINX. Nunca intercepta ni reemplaza un `503` funcional emitido por Express (`RESOURCE_BUSY`, `REPORT_BUSY`).

---

## 4. Contrato CLI de Validación de Entorno y Respaldo/Restauración (`RF-062`)

### 4.1 Validación de entorno (`validate-env.sh` / `validate-env.ps1`)
- **Entrada**: ruta al archivo `.env` de despliegue (`--env-file <path>`).
- **Salida**: código `0` si válido; código `2` si falta alguna variable obligatoria, contiene marcadores prohibidos, viola `TRUST_PROXY`, o viola coherencia `DEPLOY_PROFILE=tls` ↔ `COOKIE_SECURE=true` / `https://`. Nunca imprime valores secretos.

### 4.2 Respaldo (`backup-db.sh`)
- **Entrada**: `--compose-file docker/docker-compose.deploy.yml --env-file <env> --output-dir <dir>`
- **Salida**: genera `<backupId>.dump` y `<backupId>.manifest.json`; código `0` solo si `pg_dump`, cálculo `SHA-256`, `pg_restore --list` y conteos de tablas críticas concluyen sin error.

### 4.3 Restauración validada en destino aislado con rollback seguro (`restore-db.sh`)
- **Entrada**: `--compose-file docker/docker-compose.deploy.yml --env-file <env> --backup-file <path.dump> --manifest-file <path.manifest.json>`
- **Precondiciones fail-closed (sin tocar la base activa)**:
  - Verifica `SHA-256` del dump contra el manifiesto (código `3` si difiere).
  - Verifica estructura con `pg_restore --list` (código `4` si corrupto/truncado).
  - Verifica `syntheticOnly === true` en entornos de prueba (código `5` si incumple).
- **Validación en destino aislado (`staging`) antes de sustituir datos**:
  - Crea base temporal `hra_restore_staging_<id>`, restaura el dump con `--single-transaction --exit-on-error`, verifica coincidencia de `_prisma_migrations` (`latestMigration`, `migrationCount`), integridad referencial (FKs/índices válidos) y conteos exactos contra el manifiesto (código `6` + limpieza de `staging` sin tocar la base activa si falla).
- **Promoción controlada y rollback automático**:
  - Renombra la base activa a `hra_rollback_<id>` y promueve `hra_restore_staging_<id>` al nombre activo (`ALTER DATABASE ... RENAME TO`).
  - Verifica `GET /ready` (`200`) en ambas réplicas y consulta sintética operativa; si falla, ejecuta rollback automático (`hra_rollback_<id>` → base activa) y retorna código `7`. Solo tras verificación completa elimina `hra_rollback_<id>`.

---

## 5. Contrato de Optimización CI/CD (`.github/workflows/ci.yml` y `apps/api/vitest.config.ts`)

- **Invariantes preservados de SPEC-009 (`spec009-ci-scope.unit.test.ts`)**:
  - Se mantienen exactamente `detect-changes` (`code_changed`, `docs_changed`), `docs-checks`, imagen fijada `redis:8.12.0@sha256:56a1737794e36c3ebe8a4544a8ab421af3ab1a6488fb2238aec228c404933fed`, `workflow_dispatch` e `intensive-campaign-manual` fail-closed.
- **Sin duplicación de unit tests (`apps/api/vitest.config.ts`)**:
  - Proyecto `unit`: `tests/unit/**/*.test.ts` (exclusivo en `fast-checks`).
  - Proyecto `api`: `tests/{contract,integration}/**/*.test.ts` excluyendo `isolated` (exclusivo en `api-regression --shard=N/2`).
  - Proyecto `spec009-isolated`: 17 archivos `isolated` con `fileParallelism: false, maxWorkers: 1` (exclusivo en `spec009-isolated`, preserva `F-006`).
- **Jobs paralelos sobre `ubuntu-latest` (medir *wall time* y *minutos facturables* antes de acreditar)**:
  1. `fast-checks`: `npm ci` + `db:generate` + `lint` + `typecheck` + `build` + `docker compose config -q` + `vitest run --project unit`.
  2. `api-regression` (`matrix.shard: [1, 2]`): `db:migrate`, `db:seed:synthetic × 2` (shard 1), `vitest run --project api --shard=${{ matrix.shard }}/2` con PostgreSQL + Redis fijado + Mailpit aislados.
  3. `spec009-isolated`: `db:migrate`, `k6 v2.4.0` cacheado (re-verificado por `sha256sum`), `DA-01` y `vitest run --project spec009-isolated` (`I4 4/4`, runners reales `10/10`).
  4. `web-e2e-wcag`: `db:migrate`, `db:seed:synthetic`, Playwright Chromium cacheado + `npm run test:e2e` (47 pruebas Chromium E2E y WCAG 2.2 AA).
  5. `spec010-topology`: levanta `docker-compose.deploy.yml`, ejecuta pruebas automatizadas de SPEC-010 (distribución, readiness `/ready` + failover `< 10 s`, 100 contendientes, preservación `RESOURCE_BUSY`/`REPORT_BUSY`, borde seguro, `RF-062` *stage-verify-swap* + rollback) y limpia `down -v` en `always()`.
  6. `ci-summary`: agrega estado real de todos los jobs aplicables; ni la meta de wall-time (`~18–22 min`) ni el impacto de minutos facturables/costo se declaran acreditados hasta medirlos en CI real.
