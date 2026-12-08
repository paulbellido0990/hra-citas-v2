# Research & Architectural Decisions: SPEC-010 (NGINX, Balanceo de Carga y Despliegue)

**Branch**: `010-nginx-balancing-deploy` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

Este documento resuelve todas las decisiones técnicas de Phase 0 para `SPEC-010`, alineadas con la Constitución v1.0.0, los contratos de `SPEC-001` a `SPEC-009` y la frontera vigente (`SPEC-009` abierta en `103/119`, `16` tareas diferidas, `SC-005 NO ACREDITADO`).

---

## 1. Topología NGINX, Frontend, Dos APIs sin Estado, PostgreSQL y Redis con Aislamiento de Red

- **Decision**: Desplegar una topología reproducible en `docker/docker-compose.deploy.yml` (separada de `docker/docker-compose.yml` de desarrollo local para no perturbar servicios personales) con 6 servicios principales + 1 job efímero de migración:
  - `nginx` (imagen oficial `nginx:1.27-alpine` fijada por digest/versión, único servicio con puertos publicados al host: HTTP `:8080` en perfil validación local/CI y HTTPS `:8443` + redirección HTTP→HTTPS en perfil TLS).
  - `web` (activos estáticos compilados de `apps/web` con `VITE_API_BASE_URL=/api/v1` montados o empaquetados en imagen multi-stage servida directamente por `nginx`, evitando un segundo servidor HTTP redundante para estáticos).
  - `api-1` y `api-2` (imagen multi-stage Node 24 LTS de `apps/api`, sin estado local compartido, conectados a `postgres` y `redis`, sin puertos publicados al host).
  - `postgres` (`postgres:16-alpine`, presupuesto de conexiones `max_connections=80` conforme a SPEC-009: `2 × (24 + 3) + 4 + 2 + 20`, sin puertos publicados al host).
  - `redis` (`redis:8.12.0@sha256:56a1737794e36c3ebe8a4544a8ab421af3ab1a6488fb2238aec228c404933fed`, mismo digest fijado en SPEC-009, sin puertos publicados al host).
  - `migrate` (servicio *one-shot* `profiles` o `service_completed_successfully` que ejecuta `prisma migrate deploy` antes de habilitar `api-1` y `api-2`).
  - **Segmentación de redes Docker**:
    - `edge_net` (subred fija privada, p. ej. `172.28.10.0/24`, con IP estática para `nginx` `172.28.10.10`): conecta exclusivamente `nginx` ↔ `api-1`, `api-2`.
    - `data_net` (`internal: true`, sin salida a internet): conecta exclusivamente `api-1`, `api-2`, `migrate` ↔ `postgres`, `redis` (y `backup` on-demand). `nginx` no tiene acceso directo a `postgres` ni a `redis`.
- **Rationale**:
  - Servir los estáticos compilados de React/Vite directamente desde `nginx` (vía volumen de build o imagen `nginx` multi-stage) elimina un contenedor intermedio innecesario (YAGNI) y garantiza mismo origen (`/api/v1`) para cookies y CSRF.
  - La IP fija de `nginx` en `edge_net` (`172.28.10.10`) satisface la validación estricta existente en `apps/api/src/config/env.ts` (`TRUST_PROXY` solo acepta `false` o IP/CIDR explícitos, nunca `true`).
  - `data_net` con `internal: true` impide que `nginx` o cualquier acceso externo alcance PostgreSQL o Redis.
- **Alternatives considered**:
  - *Contenedor Node separado para `web` (`vite preview`)*: descartado por mayor consumo de RAM, superficie extra y falta de idoneidad para producción.
  - *Modificar `docker/docker-compose.yml` existente*: descartado para preservar intactos los servicios locales de desarrollo (`hra-citas-v2-local-postgres-1` y `mailpit`).

---

## 2. Balanceo sin Afinidad, Readiness Real, Failover, Recuperación Segura y Prohibición de Reintentos Inseguros

- **Decision**:
  - **Algoritmo de balanceo**: `least_conn` en `upstream hra_api_upstream` con `keepalive 32` y `proxy_http_version 1.1` + `proxy_set_header Connection ""`.
  - **Sin afinidad (`ip_hash` / sticky cookies prohibidos)**: las sesiones viven en PostgreSQL (`sessions`), los tokens CSRF se vinculan a la sesión validada en PostgreSQL y la caché compartida vive en Redis.
  - **Readiness real y recuperación segura**:
    - Cada réplica (`api-1`, `api-2`) declara `healthcheck` de Docker contra `GET http://127.0.0.1:4000/ready` (que verifica conectividad/disponibilidad real de PostgreSQL, distinto de `/health` que es solo *liveness* conforme a `RNF-014`).
    - `nginx` depende de `api-1`/`api-2` en `condition: service_healthy` para el arranque inicial, y configura `max_fails=2 fail_timeout=5s` (exclusión determinista en `< 10 s`, satisfaciendo `SC-002`).
    - Además, en el endpoint interno o verificación de reincorporación, un contenedor que reinicia no acepta tráfico en el balanceador hasta superar `GET /ready` (`200 { status: "ready" }`) y completar la ventana `fail_timeout`.
  - **Prohibición estricta de reintentos inseguros de escrituras**:
    - En NGINX open-source, `proxy_next_upstream` por defecto no reintenta métodos no idempotentes (`POST`, `LOCK`, `PATCH`) salvo que se agregue `non_idempotent`. Se configurará explícitamente:
      - `proxy_next_upstream error timeout http_502 http_503 http_504;` **SIN** `non_idempotent` y con `proxy_next_upstream_tries 2;` y `proxy_next_upstream_timeout 4s;`.
      - Para rutas mutantes (`POST`, `PUT`, `PATCH`, `DELETE`), el balanceador nunca duplicará una solicitud ya transmitida; `PUT`/`DELETE` siguen protegidos además por idempotencia transaccional en PostgreSQL (`SPEC-004`/`SPEC-009`).
    - **Timeouts acotados**: `proxy_connect_timeout 2s`, `proxy_send_timeout 10s`, `proxy_read_timeout 15s` (ajustable para exportación de reportes si aplica, sin abrir ventanas indefinidas).
- **Rationale**: `least_conn` distribuye mejor cargas mixtas (consultas rápidas de catálogos vs transacciones de reserva o reportes) que `round_robin` puro, mientras evita cualquier afinidad de sesión. Mantener `proxy_next_upstream` sin `non_idempotent` garantiza `FR-005` y `SC-003` (0 duplicaciones en 100+ solicitudes concurrentes).
- **Alternatives considered**:
  - *NGINX Plus (active health checks nativos)*: descartado por requerir licencia comercial (costo no autorizado y fuera de soluciones estándar abiertas).
  - *`proxy_next_upstream ... non_idempotent`*: descartado explícitamente por riesgo de duplicar escrituras si la réplica falla tras confirmar commit en PostgreSQL.

---

## 3. Seguridad de Borde, TLS, Encabezados Confiables, Límites, Cookies, CSRF y Preservación del Antiabuso

- **Decision**:
  - **Perfiles HTTP y TLS**:
    - Perfil validación/CI (`http`): NGINX escucha en `:8080`, `WEB_BASE_URL=http://localhost:8080`, `COOKIE_SECURE=false` (únicamente en validación local/CI no productiva).
    - Perfil despliegue objetivo (`tls`): NGINX escucha en `:8443` (o `:443`) con TLS 1.2/1.3 (`ssl_protocols TLSv1.2 TLSv1.3`, `ssl_prefer_server_ciphers off`, `HSTS` con `max-age=31536000; includeSubDomains`), redirección `301` desde HTTP a HTTPS, certificados montados externamente (nunca versionados en Git), `WEB_BASE_URL=https://<host>`, `COOKIE_SECURE=true`.
  - **Encabezados confiables y anti-suplantación (`FR-008`)**:
    - NGINX sobrescribe (no concatena) `X-Forwarded-For` con `$remote_addr` (`proxy_set_header X-Forwarded-For $remote_addr;`), `X-Real-IP $remote_addr`, `X-Forwarded-Proto $scheme`, `X-Forwarded-Host $http_host`.
    - NGINX genera siempre un identificador de correlación confiable `X-Correlation-Id $request_id` (descartando cabeceras malformadas o forjadas desde el cliente externo) y lo refleja en respuesta y logs de acceso JSON estructurados (sin cuerpos ni cookies).
    - Express recibe `TRUST_PROXY=172.28.10.10` (IP fija de `nginx`), de modo que `req.ip` y `AbuseProtectionStore` (PostgreSQL) usan la IP real del cliente y bloquean suplantación vía `X-Forwarded-For`.
  - **Cookies, CORS y CSRF**:
    - Al servirse frontend y API bajo el mismo origen a través de NGINX (`/api/v1`), las cookies de sesión y CSRF (`SameSite=Lax`, `HttpOnly` para sesión, `Secure` en perfil TLS) viajan sin fricción cross-origin; `WEB_BASE_URL` en ambas réplicas coincide exactamente con el origen público de NGINX para que `createCsrfProtection` y `cors` validen `Origin`/`Referer` sin debilitamiento.
  - **Endurecimiento y límites (`FR-006`, `FR-007`)**:
    - `server_tokens off;`
    - Encabezados en borde para estáticos/web (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Content-Security-Policy` restrictiva compatible con React/Vite compilado sin `unsafe-eval`); para `/api/` se preservan las cabeceras de `helmet` y `Cache-Control: no-store` de Express sin duplicar cabeceras conflictivas.
    - `client_max_body_size 64k;` en `/api/` (alineado exactamente con `express.json({ limit: '64kb' })`) y `128k` por defecto en el servidor; respuestas de error controladas (`413`, `502`, `503`, `504`) en formato JSON sanitizado bajo `/api/` y página mínima sanitizada en web, sin trazas ni versiones.
    - Rutas internas `/health` y `/ready` de Express no se exponen públicamente por NGINX (o se expone únicamente `/edge-health` mínimo para chequeo del balanceador sin filtrar topología interna); las rutas `/api/v1/admin/observability/*` siguen protegidas por autenticación + MFA + RBAC de Express.
- **Rationale**: Mantiene defensa en profundidad sin contradecir `helmet`, `cors`, `csrf` ni `abuse-protection` ya verificados en SPEC-001 a SPEC-009.
- **Alternatives considered**:
  - *`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`*: descartado en borde único porque permite a un cliente externo anteponer IPs falsas si no se filtra estrictamente; con un único proxy NGINX frente al cliente, `$remote_addr` es inmune a suplantación.

---

## 4. Despliegue Reproducible, Configuración Externalizada y Respaldo/Restauración Verificable (`RF-062`)

- **Decision**:
  - **Plantilla de entorno externalizada**: `docker/.env.deploy.example` con valores marcador no secretos y script de validación pre-arranque (`scripts/deploy/validate-env.ps1` y equivalente POSIX `scripts/deploy/validate-env.sh` para Linux/CI) que falla cerrado ante variables faltantes, marcadores prohibidos (`change_me`, `placeholder`), `TRUST_PROXY=true`, `COOKIE_SECURE=false` en perfil `tls`, o llaves `MFA_ENCRYPTION_KEY`/`CSRF_SECRET`/`REPORT_SEAL_KEY` inválidas, sin imprimir secretos en stdout/stderr.
  - **Respaldo y restauración verificable (`RF-062`)**:
    - Scripts reproducibles `scripts/deploy/backup-db.sh` y `scripts/deploy/restore-db.sh` (con envoltorio PowerShell `scripts/deploy/db-backup-restore.ps1` para Windows/operadores) que operan sobre el contenedor `postgres` de la topología de prueba/despliegue usando `pg_dump --format=custom --no-owner --no-privileges` (formato binario comprimido con verificación nativa de estructura) + archivo adjunto de manifiesto JSON (`.manifest.json`) con:
      - `sha256` del dump, `timestampUtc`, `database`, `latestMigration` (consultado en `_prisma_migrations`), `tableRowCounts` de tablas críticas (`users`, `appointments`, `medical_schedules`, `referrals`, `audit_logs`), y bandera `syntheticOnly: true`.
    - **Flujo de restauración segura**:
      1. Verifica existencia del dump y manifiesto, recalcula `SHA-256` y valida integridad con `pg_restore --list` **antes** de tocar la base destino (si está corrupto, truncado o alterado, aborta con código de salida no cero sin modificar la base).
      2. Verifica compatibilidad de esquema/migración (`_prisma_migrations`).
      3. Restaura en transacción/base limpia (`--clean --if-exists --single-transaction --exit-on-error`), ejecuta consulta de verificación post-restauración (integridad referencial, conteo exacto contra manifiesto y prueba de lectura operativa a través de `/ready` y consulta sintética).
- **Rationale**: `pg_dump --format=custom` + manifiesto `SHA-256` + `--single-transaction --exit-on-error` garantiza atomicidad: un respaldo corrupto nunca deja la base a medias y `RF-062` queda completamente verificable y auditable.
- **Alternatives considered**:
  - *`pg_dump` SQL plano sin manifiesto ni `--single-transaction`*: descartado porque puede aplicar sentencias parciales antes de fallar y dificulta validar corrupción previa.

---

## 5. Optimización Prioritaria de CI/CD (Duraciones Históricas, Paralelización, Cachés y Cero Costo Adicional)

### Diagnóstico histórico real (CI `#48101143708` y `#48114089386`)
- **Problema observado**: En `.github/workflows/ci.yml`, `workspace-checks` ejecuta **todo secuencialmente en 1 solo job** (`ubuntu-latest`):
  - Setup + `npm ci` + `db:generate` + `db:migrate` + `seed × 2` + `lint` + `typecheck` + `build`: ~2.5 min
  - Descarga `k6 v2.4.0` sin caché + `DA-01` clock watch: ~0.5 min
  - `npm test` (Vitest proyecto `api` 149 archivos + proyecto `spec009-isolated` 17 archivos pesados secuenciales): **~52 min (`3117s`)**
  - Descarga Playwright Chromium sin caché + `npm run test:e2e` (47 tests): ~3.5 min
  - **Tiempo total de muro (*wall-clock*) actual**: **~58 minutos por push/PR**.
- **Causas raíz**:
  1. Falta de separación de jobs en paralelo: `lint`/`typecheck`/`build`, `api` (149 archivos), `spec009-isolated` (17 archivos pesados), `web-e2e` (47 tests) y `spec010-topology` corren en serie en una sola VM.
  2. `api` corre con `maxWorkers: Math.min(2, availableParallelism())` en 1 solo shard, mezclando pruebas unitarias rápidas (<15s) con 149 archivos de integración/contratos sobre un único PostgreSQL.
  3. Playwright Chromium (`~150 MB`) y `k6 v2.4.0` se descargan desde cero en cada ejecución sin `actions/cache@v4`.
  4. Sin `concurrency.cancel-in-progress` en ramas de trabajo, pushes sucesivos acumulan corridas completas obsoletas.

### Estrategia de Optimización Planificada (100% cobertura, $0 costo adicional)

- **Decision**: Refactorizar `.github/workflows/ci.yml` en una arquitectura de **3 niveles en paralelo** sobre runners estándar `ubuntu-latest` (sin runners pagos ni reducción de pruebas), preservando intactos los contratos de `spec009-ci-scope.unit.test.ts`:
  1. **Control de concurrencia y clasificación proporcional**:
     - `concurrency: { group: ci-${{ github.workflow }}-${{ github.ref }}, cancel-in-progress: ${{ github.ref != 'refs/heads/main' }} }`.
     - Mantener `detect-changes` y `docs-checks` (~15s para cambios solo documentales, 100% compatible con `spec009-ci-scope.unit.test.ts`).
     - Extender `detect-changes` con salidas granulares adicionales (`api_changed`, `web_changed`, `deploy_changed`, `ci_changed`) conservando `code_changed` y `docs_changed` intactas para compatibilidad estricta.
  2. **Nivel 1 — Validación rápida (`fast-checks`, ~2–3 min)**:
     - `npm ci` (con caché `npm`), `db:generate`, `lint`, `typecheck`, `build`, `docker compose config -q` (tanto `docker-compose.yml` como `docker-compose.deploy.yml`), y pruebas unitarias puras (`apps/api/tests/unit/**`, incluyendo `spec009-ci-scope.unit.test.ts`).
     - Si falla `lint`, `typecheck`, `build` o unitarias, falla rápido en < 3 min sin desperdiciar minutos en suites pesadas (`needs: [detect-changes, fast-checks]` en los jobs pesados).
  3. **Nivel 2 — Integración y regresión en paralelo (`needs: [detect-changes, fast-checks]`)**:
     - **`api-regression` (matrix `shard: [1, 2]` sobre Vitest `--project api --shard=${{ matrix.shard }}/2`)**: cada shard tiene sus propios contenedores de servicio `postgres` + `redis` (mismo digest fijado `redis:8.12.0@sha256:56a17377...`) + `mailpit`, reduciendo el tiempo de muro del bloque `api` prácticamente a la mitad (~12–15 min).
     - **`spec009-isolated` (job dedicado, `fileParallelism: false`, `maxWorkers: 1`)**: ejecuta exclusivamente `--project spec009-isolated` (los 17 archivos de carga/contención/I4/runners reales) con caché `actions/cache@v4` para `k6 v2.4.0` (siempre re-verificando `sha256sum`) y calificación temporal `DA-01`. Preserva `F-006` sin interferencia de otros shards (~15–18 min).
     - **`web-e2e-wcag` (job dedicado)**: caché `actions/cache@v4` para `~/.cache/ms-playwright` (clave por `hashFiles('package-lock.json')`), `postgres` + `mailpit`, ejecuta `npm run test:e2e` (47 pruebas Chromium E2E + WCAG 2.2 AA, ~3–4 min).
     - **`spec010-topology` (job dedicado)**: levanta la topología `docker-compose.deploy.yml` (NGINX + Web + API-1 + API-2 + PostgreSQL + Redis), ejecuta suite focalizada de SPEC-010 (balanceo entre 2 réplicas, failover < 10 s, 100 contendientes por NGINX, encabezados/aislamiento/anti-suplantación y respaldo/restauración `RF-062`) y garantiza `docker compose down -v` en `if: always()` (~4–6 min).
  4. **Nivel 3 — Puerta agregadora (`ci-summary`, `if: always()`)**:
     - Job liviano que consolida el estado de todos los jobs aplicables (`docs-checks`, `fast-checks`, `api-regression`, `spec009-isolated`, `web-e2e-wcag`, `spec010-topology`) para que cualquier protección de rama futura pueda exigir un único check estable.
  5. **Preservación de lane manual intensiva**: `intensive-campaign-manual` (`workflow_dispatch` con `confirm_dedicated_host`) permanece intacta y fail-closed.
- **Impacto estimado**:
  - **Retroalimentación rápida (`fast-checks`)**: **~2–3 min** (antes ~58 min para ver resultado integral).
  - **Regresión integral completa (todos los 977+ API + 47 E2E + SPEC-010 topology)**: **~18–22 min de tiempo de muro** (reducción de ~60–65% vs ~58 min actuales), **0% pérdida de cobertura**, **$0 costo adicional**.
- **Rationale**: Paralelizar jobs con servicios aislados en `ubuntu-latest` elimina la contención mutua y la serialización innecesaria, mientras mantiene intacto `F-006` (`spec009-isolated` en su propia VM dedicada con `maxWorkers: 1`) y todos los contratos de `spec009-ci-scope.unit.test.ts`.
- **Alternatives considered**:
  - *Saltarse `spec009-isolated` o `web-e2e` en PRs*: descartado porque viola la restricción expresa de **no eliminar cobertura**.
  - *Runners más grandes (`ubuntu-latest-8-cores`)*: descartado porque implica gasto adicional no autorizado.
  - *Aumentar `maxWorkers` dentro de `spec009-isolated`*: descartado porque rompería el invariante `F-006` de pruebas de contención y cuota finita.
