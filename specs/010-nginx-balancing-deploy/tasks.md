---
description: 'Actionable, dependency-ordered implementation tasks for SPEC-010 (NGINX, load balancing, reproducible deployment, RF-062, and CI/CD optimization)'
---

# Tasks: Proxy Inverso, Balanceo de Carga y Despliegue Reproducible (SPEC-010)

**Input**: Design documents from `/specs/010-nginx-balancing-deploy/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/edge-and-deploy.md](./contracts/edge-and-deploy.md), [quickstart.md](./quickstart.md)

**Frontera vigente**: `SPEC-009` permanece formalmente abierta (`103/119`), con `16` tareas diferidas por infraestructura externa (`T096–T108`, `T110`, `T118–T119`) y `SPEC-009/SC-005` explícitamente `NO ACREDITADO`. Cero nuevas migraciones SQL (`0001–0022` intactas) y `docker/docker-compose.yml` personal intacto.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Ejecutable en paralelo (archivos distintos, sin dependencia de tareas incompletas).
- **[Story]**: Historia de usuario asociada (`[US1]`–`[US5]`). Fases Setup, Foundational y Polish no llevan etiqueta de historia.
- **TDD**: `RED` (prueba que falla antes de implementar) → `GREEN` (implementación mínima que la aprueba) → `CHECK` (verificación determinista y evidencia).

---

## Phase 1: Setup (Estructura de Despliegue y Validación Estática Base)

**Purpose**: Preparar los directorios de artefactos de despliegue (`docker/api`, `docker/nginx`, `scripts/deploy`) y la plantilla de entorno externalizada sin secretos.

- [x] T001 Create deployment directory layout (`docker/api/`, `docker/nginx/templates/`, `scripts/deploy/`) and externalized non-secret template in `docker/.env.deploy.example` citing `data-model.md` canonical fields `EnvironmentConfigProfile.DEPLOY_PROFILE`, `EnvironmentConfigProfile.NGINX_HTTP_PORT`, `EnvironmentConfigProfile.NGINX_HTTPS_PORT`, `EnvironmentConfigProfile.TLS_CERT_PATH`, `EnvironmentConfigProfile.TLS_KEY_PATH`, `EnvironmentConfigProfile.WEB_BASE_URL`, `EnvironmentConfigProfile.TRUST_PROXY`, `EnvironmentConfigProfile.COOKIE_SECURE`, `EnvironmentConfigProfile.POSTGRES_USER`, `EnvironmentConfigProfile.POSTGRES_PASSWORD`, `EnvironmentConfigProfile.POSTGRES_DB`, `EnvironmentConfigProfile.CSRF_SECRET`, `EnvironmentConfigProfile.MFA_ENCRYPTION_KEY`, `EnvironmentConfigProfile.REPORT_SEAL_KEY`, and `EnvironmentConfigProfile.SYNTHETIC_DATA_ONLY`. (Traza: FR-011)
- [x] T002 [P] RED — Add unit tests verifying non-secret template hygiene and Vitest project separation (zero unit test duplication between `unit` and `api` projects, `spec009-isolated` preserving `fileParallelism: false` and `maxWorkers: 1` per `F-006`) in `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`. (Depends on T001; Traza: FR-011, FR-016)

---

## Phase 2: Foundational — Optimización Prioritaria de CI/CD (Blocking Prerequisite)

**Purpose**: Optimizar primero la arquitectura de CI/CD y la separación de proyectos Vitest para que todos los incrementos posteriores de `SPEC-010` cuenten con retroalimentación rápida (`fast-checks`), regresión paralela sin duplicación de unit tests y cobertura íntegra demostrable sin habilitar gastos no autorizados.

**⚠️ CRITICAL**: Completar esta fase antes de iniciar las historias de usuario para acelerar todo el ciclo de verificación de `SPEC-010`.

- [x] T003 RED — Extend `apps/api/tests/unit/spec010-deploy-config.unit.test.ts` with assertions for `.github/workflows/ci.yml` enforcing: `concurrency.cancel-in-progress` on non-`main`, parallel jobs (`fast-checks`, `api-regression` sharded `1/2`–`2/2`, `spec009-isolated`, `web-e2e-wcag`, `ci-summary`), zero unit test duplication (`--project unit` only in `fast-checks`, `--project api` only in `api-regression`), `k6 v2.4.0` cache + mandatory `sha256sum`, Playwright Chromium cache, `db:migrate` + `db:seed:synthetic` idempotency, and full compatibility with `apps/api/tests/unit/spec009-ci-scope.unit.test.ts`. (Depends on T002; Traza: FR-016, SC-008)
- [x] T004 GREEN — Split `apps/api/vitest.config.ts` into three non-overlapping projects (`unit`: `tests/unit/**/*.test.ts`, `api`: `tests/{contract,integration}/**/*.test.ts` excluding `isolated`, `spec009-isolated`: 17 `isolated` files with `fileParallelism: false` and `maxWorkers: 1`) while keeping `npm test` executing all three projects locally. (Depends on T002, T003; Traza: FR-016, SC-008)
- [x] T005 GREEN — Refactor `.github/workflows/ci.yml` into parallel `ubuntu-latest` jobs (`detect-changes`, `docs-checks`, `fast-checks`, `api-regression` shards `1/2`–`2/2`, `spec009-isolated` with cached `k6 v2.4.0` + `sha256sum` + `DA-01`, `web-e2e-wcag` with cached Playwright Chromium, `ci-summary`, and preserved `intensive-campaign-manual`) per `contracts/edge-and-deploy.md §5`. (Depends on T003, T004; Traza: FR-016, SC-008)
- [x] T006 CHECK — Verify `apps/api/tests/unit/spec009-ci-scope.unit.test.ts`, `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`, and local `vitest run --project unit` pass, and record baseline vs post-optimization *wall time* and *billable minutes* measurement template (without declaring `18–22 min` or `$0` accredited until measured in real CI) in `specs/010-nginx-balancing-deploy/tasks.md`. (Depends on T004, T005; Traza: FR-016, SC-008)

**Checkpoint Foundation**: CI/CD optimizada en paralelo, cero duplicación de unit tests y `F-006`/`spec009-ci-scope` preservados.

---

## Phase 3: User Story 1 — Acceso Unificado y Distribución sin Afinidad entre Réplicas (Priority: P1) 🎯 MVP

**Goal**: Servir el portal web y enrutar `/api/v1/*` mediante un único punto de entrada NGINX balanceando sin afinidad entre `api-1` y `api-2`, preservando sesiones, MFA, RBAC, CSRF e integridad transaccional ante 100 contendientes concurrentes.

**Independent Test**: Levantar `docker/docker-compose.deploy.yml` con datos sintéticos, autenticar paciente y administrador con MFA a través de NGINX, verificar tráfico distribuido en `api-1` y `api-2` sin pérdida de sesión, comprobar resolución SPA vs `404` de API y ejecutar 100 reservas concurrentes sobre 1 cupo (`1 × 201 + 99 × 409`, `0` duplicaciones).

### Tests for User Story 1 (RED)

- [x] T007 [P] [US1] RED — Add static deployment & NGINX routing/balancing assertions (`least_conn`, `keepalive 32`, no `ip_hash`, `/api/v1/*` vs SPA `try_files`, `edge_net` + `data_net` `internal: true`, zero host ports on internal services) in `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`. (Depends on T006; Traza: FR-001, FR-002, FR-003, FR-009)
- [x] T008 [P] [US1] RED — Create topology integration test scaffold (outside `tests/integration/` so `--project api` never executes Docker topology tests) for unified edge access, stateless two-replica session/RBAC/MFA distribution, SPA vs API `404` separation, and 100-contender booking integrity (`1 × 201 + 99 × 409`) in `apps/api/tests/topology/spec010-topology.test.ts`. (Depends on T006; Traza: FR-001, FR-002, FR-003, FR-013, FR-014, SC-001, SC-003)

### Implementation for User Story 1 (GREEN)

- [x] T009 [P] [US1] GREEN — Create multi-stage Node 24 LTS image for stateless API replicas (non-root user, Prisma client generated, no devDependencies or embedded `.env`) in `docker/api/Dockerfile`. (Depends on T007; Traza: FR-002, FR-010, FR-011)
- [x] T010 [P] [US1] GREEN — Create base NGINX configuration (`server_tokens off`, structured JSON access logs, `upstream hra_api_upstream` with `least_conn` and `keepalive 32`) in `docker/nginx/nginx.conf`, HTTP routing template (`/api/v1/*`, `/edge-health`, `/assets/*`, SPA `try_files`, blocking `/health` and `/ready`) in `docker/nginx/templates/http.conf.template`, and multi-stage image compiling `apps/web` with `VITE_API_BASE_URL=/api/v1` in `docker/nginx/Dockerfile`. (Depends on T007; Traza: FR-001, FR-002, FR-003, FR-007)
- [x] T011 [US1] GREEN — Create isolated deployment topology in `docker/docker-compose.deploy.yml` citing `data-model.md` canonical fields `DeploymentTopology.nginx`, `DeploymentTopology.api-1`, `DeploymentTopology.api-2`, `DeploymentTopology.migrate`, `DeploymentTopology.postgres`, and `DeploymentTopology.redis` (with `edge_net` `172.28.10.0/24`, static `nginx` IP `172.28.10.10`, `data_net` `internal: true`, `max_connections=80`, pinned Redis digest, and `TRUST_PROXY=172.28.10.10`). (Depends on T009, T010; Traza: FR-001, FR-002, FR-009, FR-010, FR-013)
- [x] T012 [US1] CHECK — Validate `docker compose -f docker/docker-compose.deploy.yml config -q` and run US1 tests in `apps/api/tests/topology/spec010-topology.test.ts` proving two-replica stateless distribution, SPA vs API `404`, and `1 × 201 + 99 × 409` concurrency integrity through NGINX, with `down -v` cleanup. (Depends on T008, T011; Traza: SC-001, SC-003)

**Checkpoint US1 (MVP)**: Punto de entrada NGINX operativo, balanceando entre 2 réplicas aisladas sin afinidad y preservando integridad transaccional.

---

## Phase 4: User Story 2 — Readiness Real (`/ready`), Failover, Recuperación y Preservación de Contratos (Priority: P1)

**Goal**: Garantizar exclusión y reincorporación real mediante `GET /ready` en NGINX Open Source (soportando reinicios y cambios de IP sin NGINX Plus), prohibir reintentos automáticos de cualquier escritura (`POST`/`PUT`/`PATCH`/`DELETE`) y preservar íntegros los errores funcionales de Express (`RESOURCE_BUSY`, `REPORT_BUSY`, `409`, `429`).

**Independent Test**: Detener/recrear `api-1` (incluyendo cambio de IP) bajo tráfico activo verificando exclusión en `< 10 s` y reincorporación solo tras `2` respuestas `200 {"status":"ready"}`; comprobar `proxy_next_upstream off` en escrituras y preservación exacta de `503 RESOURCE_BUSY`/`REPORT_BUSY` y `Retry-After`.

### Tests for User Story 2 (RED)

- [x] T013 [P] [US2] RED — Add static assertions in `apps/api/tests/unit/spec010-deploy-config.unit.test.ts` verifying: `readiness-watcher.sh` queries `/ready` with dynamic DNS resolution, `proxy_intercept_errors off` on `/api/v1/`, `proxy_next_upstream off` for `POST`/`PUT`/`PATCH`/`DELETE`, no `http_503` and no `non_idempotent` in read-only `proxy_next_upstream`, and bounded timeouts (`2s`/`10s`/`15s`). (Depends on T010; Traza: FR-004, FR-005, FR-006)
- [x] T014 [P] [US2] RED — Add failover, restart/IP-change readiness recovery, both-replicas-down sanitized `503`, write non-retry, and `RESOURCE_BUSY`/`REPORT_BUSY` pass-through tests in `apps/api/tests/topology/spec010-topology.test.ts`. (Depends on T012; Traza: FR-004, FR-005, FR-013, FR-014, SC-002)

### Implementation for User Story 2 (GREEN)

- [x] T015 [US2] GREEN — Implement POSIX readiness supervisor `docker/nginx/readiness-watcher.sh` (resolving `api-1`/`api-2` via Docker DNS `127.0.0.11` every `2 s`, checking `GET /ready` `200 {"status":"ready"}`, requiring 2 consecutive ready checks on re-entry, atomic `upstream-active.inc` swap + `nginx -t && nginx -s reload`, and `server 127.0.0.1:1 down;` fallback when zero replicas are ready) and coordinated `docker/nginx/entrypoint.sh`. (Depends on T013; Traza: FR-004, SC-002)
- [x] T016 [US2] GREEN — Update `docker/nginx/nginx.conf`, `docker/nginx/templates/http.conf.template`, and `docker/nginx/Dockerfile` to include `upstream-active.inc`, enforce `proxy_intercept_errors off`, separate write methods (`proxy_next_upstream off`) from safe read methods (`proxy_next_upstream error timeout http_502 http_504` without `http_503`), set bounded timeouts (`2s`/`10s`/`15s`), and return sanitized JSON only on edge transport/no-upstream errors (`502`, `504`, empty upstream). (Depends on T013, T015; Traza: FR-004, FR-005, FR-006, FR-007)
- [x] T017 [US2] CHECK — Run US2 tests in `apps/api/tests/topology/spec010-topology.test.ts` verifying `< 10 s` failover, IP-change/restart re-entry only after `/ready`, zero write retries, preservation of Express `503 RESOURCE_BUSY`/`REPORT_BUSY` + headers, and Redis degradation resilience behind NGINX. (Depends on T014, T016; Traza: SC-002, FR-013)

**Checkpoint US2**: Failover real basado en `/ready` en NGINX Open Source y contratos funcionales/transaccionales preservados sin ocultamiento.

---

## Phase 5: User Story 3 — Seguridad de Borde, TLS, Encabezados Confiables y Aislamiento (Priority: P2)

**Goal**: Endurecer el borde NGINX con perfil TLS 1.2/1.3 + HSTS, sobrescritura confiable de `X-Forwarded-For: $remote_addr`, correlación segura `X-Correlation-Id`, límites `64k` con `413` JSON sanitizado, cabeceras de seguridad web y aislamiento comprobado de servicios internos.

**Independent Test**: Verificar en pruebas automatizadas encabezados de seguridad, supresión de versión NGINX, rechazo temprano `413` ante payload `> 64 KB`, anti-suplantación de `X-Forwarded-For` en auditoría/antiabuso, perfil TLS válido con `nginx -t`, y 0 puertos publicados en `api-1`, `api-2`, `postgres` y `redis`.

### Tests for User Story 3 (RED)

- [x] T018 [P] [US3] RED — Add edge security static tests (TLS 1.2/1.3, HSTS, `server_tokens off`, `client_max_body_size 64k`, `X-Forwarded-For $remote_addr`, safe `X-Correlation-Id` handling, CSP/XFO/nosniff/Referrer-Policy/Permissions-Policy) in `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`. (Depends on T016; Traza: FR-006, FR-007, FR-008)
- [x] T019 [P] [US3] RED — Add edge security integration tests (forged `X-Forwarded-For` ignored by Express audit/abuse protection, `> 64 KB` early `413` JSON, web security headers, `/health` & `/ready` blocked externally `404`, and zero published host ports on internal services) in `apps/api/tests/topology/spec010-topology.test.ts`. (Depends on T017; Traza: FR-006, FR-007, FR-008, FR-009, FR-014, SC-004)

### Implementation for User Story 3 (GREEN)

- [x] T020 [P] [US3] GREEN — Create TLS profile template (`TLSv1.2 TLSv1.3`, `HSTS`, HTTP→HTTPS `301` redirect, externally mounted cert/key paths, identical API/security directives) in `docker/nginx/templates/tls.conf.template` and profile selector in `docker/nginx/entrypoint.sh`. (Depends on T018; Traza: FR-007, FR-011)
- [x] T021 [US3] GREEN — Enforce edge security headers, `client_max_body_size 64k` + sanitized `413` JSON on `/api/`, `X-Forwarded-For $remote_addr`, regex-validated `X-Correlation-Id` fallback to `$request_id`, and preserved Express `helmet`/`Cache-Control: no-store` across `docker/nginx/nginx.conf`, `docker/nginx/templates/http.conf.template`, and `docker/nginx/templates/tls.conf.template`. (Depends on T018, T020; Traza: FR-006, FR-007, FR-008)
- [x] T022 [US3] CHECK — Run US3 unit + integration tests in `apps/api/tests/unit/spec010-deploy-config.unit.test.ts` and `apps/api/tests/topology/spec010-topology.test.ts` (including `nginx -t` validation for both `http` and `tls` templates with ephemeral synthetic test cert). (Depends on T019, T021; Traza: SC-004)

**Checkpoint US3**: Borde endurecido en perfiles `http` y `tls`, anti-suplantación verificada y servicios internos completamente aislados.

---

## Phase 6: User Story 4 — Despliegue Reproducible, Validación de Entorno y Respaldo/Restauración `RF-062` (Priority: P2)

**Goal**: Validar fail-closed toda la configuración externalizada antes de arrancar y proveer respaldo consistente + restauración `RF-062` validada en destino aislado (`staging`) con verificación de esquema/integridad y rollback seguro automático.

**Independent Test**: Probar rechazo fail-closed de `.env` incompleto/inseguro (sin filtrar secretos), levantar el stack limpio `< 5 min`, generar respaldo sintético con manifiesto `SHA-256`, comprobar rechazo de respaldo corrupto sin alterar la BD activa, y validar ciclo completo *stage-verify-swap* + prueba de rollback seguro.

### Tests for User Story 4 (RED)

- [x] T023 [P] [US4] RED — Add unit tests for fail-closed environment validation (missing vars, placeholder tokens, `TRUST_PROXY=true`, `DEPLOY_PROFILE=tls` with `COOKIE_SECURE=false` or `http://`, invalid key lengths, zero secret echo) in `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`. (Depends on T001; Traza: FR-011)
- [x] T024 [P] [US4] RED — Add `RF-062` integration tests (consistent snapshot + manifest `SHA-256`, fail-closed rejection of tampered/corrupt dump leaving active DB untouched, isolated staging validation of `_prisma_migrations`/FKs/counts before swap, successful swap + `/ready` `200`, and automatic rollback test on post-swap failure) in `apps/api/tests/topology/spec010-topology.test.ts`. (Depends on T022; Traza: FR-012, FR-014, SC-005, SC-006)

### Implementation for User Story 4 (GREEN)

- [x] T025 [P] [US4] GREEN — Implement fail-closed pre-start validators in `scripts/deploy/validate-env.sh` and `scripts/deploy/validate-env.ps1` enforcing all `data-model.md` canonical rules for `EnvironmentConfigProfile.DEPLOY_PROFILE`, `EnvironmentConfigProfile.NGINX_HTTP_PORT`, `EnvironmentConfigProfile.NGINX_HTTPS_PORT`, `EnvironmentConfigProfile.TLS_CERT_PATH`, `EnvironmentConfigProfile.TLS_KEY_PATH`, `EnvironmentConfigProfile.WEB_BASE_URL`, `EnvironmentConfigProfile.TRUST_PROXY`, `EnvironmentConfigProfile.COOKIE_SECURE`, `EnvironmentConfigProfile.POSTGRES_USER`, `EnvironmentConfigProfile.POSTGRES_PASSWORD`, `EnvironmentConfigProfile.POSTGRES_DB`, `EnvironmentConfigProfile.CSRF_SECRET`, `EnvironmentConfigProfile.MFA_ENCRYPTION_KEY`, `EnvironmentConfigProfile.REPORT_SEAL_KEY`, and `EnvironmentConfigProfile.SYNTHETIC_DATA_ONLY`. (Depends on T023; Traza: FR-010, FR-011)
- [x] T026 [US4] GREEN — Implement consistent synthetic backup script in `scripts/deploy/backup-db.sh` (`pg_dump --format=custom --no-owner --no-privileges`, `pg_restore --list`, `SHA-256`, `_prisma_migrations` + critical table counts) generating `data-model.md` canonical fields `DatabaseBackupArtifact.schemaVersion`, `DatabaseBackupArtifact.backupId`, `DatabaseBackupArtifact.createdAtUtc`, `DatabaseBackupArtifact.syntheticOnly`, `DatabaseBackupArtifact.database`, `DatabaseBackupArtifact.dumpFile`, `DatabaseBackupArtifact.dumpBytes`, `DatabaseBackupArtifact.dumpSha256`, `DatabaseBackupArtifact.latestMigration`, `DatabaseBackupArtifact.migrationCount`, and `DatabaseBackupArtifact.tableCounts`. (Depends on T024, T025; Traza: FR-012, SC-006)
- [x] T027 [US4] GREEN — Implement isolated-staging restore with automatic rollback (`stage-verify-swap`: pre-validate `SHA-256`/`pg_restore --list`/`syntheticOnly` → restore in `hra_restore_staging_<id>` → verify `_prisma_migrations`, FKs/indexes, and table counts → swap via `hra_rollback_<id>` → verify `/ready` `200` and synthetic query → auto-rollback on failure) in `scripts/deploy/restore-db.sh` and Windows operator wrapper in `scripts/deploy/db-backup-restore.ps1`. (Depends on T026; Traza: FR-012, SC-006)
- [x] T028 [US4] CHECK — Run US4 unit + `RF-062` integration tests (including tampered dump rejection, staging failure leaving active DB untouched, successful swap, and rollback verification) and measure clean cold-start time (`< 5 min`). (Depends on T025, T027; Traza: SC-005, SC-006)

**Checkpoint US4**: Despliegue externalizado fail-closed y respaldo/restauración `RF-062` con destino aislado y rollback seguro verificados.

---

## Phase 7: User Story 5 — Integración `spec010-topology` en CI/CD, E2E/WCAG tras NGINX y Medición Real (Priority: P3)

**Goal**: Integrar la suite de topología `SPEC-010` y validación E2E/WCAG 2.2 AA a través del borde NGINX en `.github/workflows/ci.yml`, emitir `TopologyVerificationRecord` con frontera `SPEC-009` explícita y medir *wall time* y *minutos facturables* reales de CI.

**Independent Test**: Ejecutar el flujo completo de CI en `ubuntu-latest` verificando `fast-checks`, `api-regression` (`1/2` y `2/2`), `spec009-isolated`, `web-e2e-wcag` (47 pruebas + accesibilidad tras NGINX) y `spec010-topology` (con `down -v` en `always()`), registrando *wall time* y *minutos facturables* reales.

### Tests for User Story 5 (RED)

- [x] T029 [P] [US5] RED — Add CI workflow assertion requiring the `spec010-topology` job with `if: always()` `docker compose down -v` cleanup and `ci-summary` aggregation in `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`. (Depends on T005, T028; Traza: FR-014, FR-016, SC-007, SC-008)
- [x] T030 [P] [US5] RED — Add Playwright E2E/WCAG 2.2 AA edge smoke check, reproducible 1-vs-2-replica comparison profile behind NGINX under equivalent synthetic conditions (recording hardware/environment without accrediting 2000-user `SPEC-009/SC-005`), and structured verification record assertions against the NGINX edge URL in `apps/api/tests/topology/spec010-topology.test.ts`. (Depends on T028; Traza: FR-013, FR-014, FR-015, SC-007)

### Implementation for User Story 5 (GREEN)

- [x] T031 [US5] GREEN — Add `spec010-topology` job in `.github/workflows/ci.yml` (running `validate-env.sh`, `docker-compose.deploy.yml` build/up, `apps/api/tests/topology/spec010-topology.test.ts` including reproducible 1-vs-2-replica comparison behind NGINX, edge E2E/WCAG check, emitting `data-model.md` canonical fields `TopologyVerificationRecord.environment`, `TopologyVerificationRecord.checks`, and `TopologyVerificationRecord.spec009Boundary` with `OPEN_103_OF_119` / `sc005Accredited: false` / `deferredInfraTasks: 16`, and `if: always()` `down -v`) and wire it into `ci-summary`. (Depends on T029, T030; Traza: FR-014, FR-015, FR-016, SC-007, SC-008)
- [x] T032 [US5] CHECK — Execute real integral CI run on `010-nginx-balancing-deploy`, verify 100% coverage (`unit` + `api` shards `1/2` & `2/2` + `spec009-isolated` `I4`/`k6`/`DA-01` + `47` E2E/WCAG + `spec010-topology` + `RF-062`), and record measured *wall time*, measured *billable minutes* per job, and cost/quota verification (before declaring `SC-008` accredited). (Depends on T031; Traza: FR-015, FR-016, SC-007, SC-008)

**Checkpoint US5**: CI/CD optimizada medida en ejecución real con cobertura completa y topología `SPEC-010` validada en verde.

---

## Phase 8: Polish & Cross-Cutting Verification

**Purpose**: Consolidar documentación operativa verificada, comprobar integridad de servicios locales y frontera `SPEC-009`, y preparar cierre auditable de `SPEC-010`.

- [x] T033 [P] Update `specs/010-nginx-balancing-deploy/quickstart.md` strictly with verified commands and observed outputs (preserving `SPEC-009` `103/119` open and `SC-005 NO ACREDITADO` notice). (Depends on T032; Traza: FR-015)
- [x] T034 CHECK — Final audit on integrated `HEAD`: confirm `lint`, `typecheck`, `build`, migrations `0001–0022` untouched, `docker/docker-compose.yml` personal services intact, zero secrets in repo, zero orphan containers/volumes, all `SC-001`–`SC-008` evidenced with real measurements, and update `specs/010-nginx-balancing-deploy/tasks.md`. (Depends on T032, T033; Traza: FR-001–FR-016, SC-001–SC-008)

---

## Dependencies & Execution Order

```mermaid
flowchart LR
  P1["Phase 1: Setup (T001-T002)"] --> P2["Phase 2: CI/CD Optimization (T003-T006)"]
  P2 --> US1["Phase 3: US1 Edge & Balancing MVP (T007-T012)"]
  US1 --> US2["Phase 4: US2 /ready Failover & No-Write-Retry (T013-T017)"]
  US2 --> US3["Phase 5: US3 Edge Security & TLS (T018-T022)"]
  US3 --> US4["Phase 6: US4 Env Validation & RF-062 Stage-Swap-Rollback (T023-T028)"]
  US4 --> US5["Phase 7: US5 CI Topology & Real Metrics (T029-T032)"]
  US5 --> P8["Phase 8: Polish & Final Audit (T033-T034)"]
```

### Parallel Opportunities
- **Phase 3 (US1)**: `T007` ∥ `T008` (RED), luego `T009` (`docker/api/Dockerfile`) ∥ `T010` (`docker/nginx/*`).
- **Phase 4 (US2)**: `T013` ∥ `T014` (RED).
- **Phase 5 (US3)**: `T018` ∥ `T019` (RED).
- **Phase 6 (US4)**: `T023` ∥ `T024` (RED); `T025` (`validate-env.*`) puede ejecutarse en paralelo a la preparación de `T024`.
- **Phase 7 (US5)**: `T029` ∥ `T030` (RED).

### Implementation Strategy (MVP First + Early CI Payoff)
1. **Phase 1 + Phase 2 (`T001–T006`)**: Optimizar CI/CD y separar proyectos Vitest sin duplicación desde el inicio.
2. **Phase 3 (`T007–T012`, MVP)**: Topología NGINX + 2 réplicas aisladas + distribución sin afinidad + 100 contendientes.
3. **Phase 4–6 (`T013–T028`)**: Readiness real `/ready` + preservación de contratos → Seguridad de borde/TLS → `validate-env` + `RF-062` *stage-verify-swap* + rollback.
4. **Phase 7–8 (`T029–T034`)**: Integrar `spec010-topology` en CI, medir *wall time* y *minutos facturables* reales y cerrar auditoría final.

---

### Evidencia Phase 1 + Phase 2 (`T001–T006`, `6/34` tareas completadas)

- **Inventario por identidad de archivos de prueba (`apps/api/tests/**/*.test.ts`)**:
  - **Base anterior (`d1363b9`)**: `166` archivos (`27` unit + `29` contract + `93` integration regulares + `17` `spec009-isolated`).
  - **Actual (`T001–T006`)**: `167` archivos (`+1` `tests/unit/spec010-deploy-config.unit.test.ts`) repartidos exactamente como `unit=28`, `api=122` (`29` contract + `93` integration), `spec009-isolated=17` (`sum=167`, `unique=167`, `disk=167`; **0 duplicaciones**, **0 omisiones**).
- **Validación local previa al push**: `vitest run --project unit` **28/28 archivos, 265/265 tests PASS** (`29.15s`, incluyendo `spec009-ci-scope.unit.test.ts` `3/3` y `spec010-deploy-config.unit.test.ts` `3/3`), `npm run lint` PASS, `npm run typecheck` PASS.
- **Tabla de medición CI/CD (repositorio `private`; `SC-008` NO acreditado hasta medición real)**:

| Métrica | Línea base (`#48114089386`, monolítico) | Pipeline optimizado validado (`#48143036694`, `8e89ead`) | Estado |
| :--- | :--- | :--- | :--- |
| Wall-clock time integral | `59m 07s` (`npm test` ~`52 min`) | **`23m 03s`** (**`-61.01%`**; `SUCCESS`, `CI Summary PASS`) | MEDIDO EN VERDE |
| Cobertura verificada | `977/977` API, `47/47` E2E | **`980/980` API** (`167/167` archivos), `I4` `4/4`, runners `10/10`, `47/47` E2E (`1` flaky recurrente en `spec008-real-api-fixture.spec.ts` por timeout `30000ms`, recuperado en retry; **no** ocultado ni aumentados retries) | VERIFICADO |
| Suma minutos facturables / costo efectivo | `59m 07s` (1 job `ubuntu-latest`) | *Pendiente verificación de costo efectivo / cuota en repositorio `private`* | NO ACREDITADO |

### Evidencia Phase 3 — US1 MVP (`T007–T012`, `12/34` tareas completadas)

- **Artefactos creados**: `docker/api/Dockerfile`, `docker/nginx/Dockerfile`, `docker/nginx/nginx.conf`, `docker/nginx/templates/http.conf.template`, `docker/docker-compose.deploy.yml`, `apps/api/vitest.topology.config.ts`, `apps/api/tests/topology/spec010-topology.test.ts` y extensión de `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`.
- **Validación focalizada real (`T012`)**:
  - `spec010-deploy-config.unit.test.ts`: **6/6 PASS** (`120ms`).
  - `vitest run --config vitest.topology.config.ts`: **1/1 PASS** (`39.86s`): aislamiento de puertos (`api-1`, `api-2`, `postgres`, `redis` sin puertos publicados), `/edge-health` `200`, `/health` y `/ready` bloqueados (`404`), SPA `/` y `/login` `200 text/html` vs API `404 application/json`, sesiones/RBAC/MFA/CSRF sin afinidad distribuidas entre `api-1` y `api-2`, **100 contendientes → `1 × HTTP 201 + 99 × HTTP 409`** (`1` cita en PostgreSQL), y Stop/Clean `down -v` con servicios personales locales intactos.

### Evidencia `T051` + Phase 4 — US2 (`T013–T017`, `17/34` tareas completadas)

- **Estabilización focalizada `T051` (`cache-overload.test.ts:137`)**: un único `socket.write` de ~`76 KB` (`400` solicitudes) se partía en el límite de `64 KB` de loopback (`~343 = 256 active + 87 waiting`), haciendo expirar los `87` waiters tras `HTTP_WAIT_MS = 100ms` antes del segundo chunk. Se reemplazó por `8` sockets pre-conectados con barrera síncrona (`50` reqs / ~`9.5 KB` cada uno), manteniendo `400` solicitudes/API, límites `256+128` y deadline `100ms` intactos. Validado **2/2 corridas consecutivas PASS** (`httpActive=256`, `httpWaiting=128` en ambas APIs).
- **Phase 4 (`T013–T017`)**:
  - `docker/nginx/readiness-watcher.sh` (`timeout 1 getent hosts` + `GET /ready` cada `2 s` + 2 checks consecutivos al reingresar + `nginx -t && nginx -s reload` + `server 127.0.0.1:1 down;`) + `docker/nginx/entrypoint.sh`.
  - `http.conf.template`: `proxy_intercept_errors off`, `@api_write` (`proxy_next_upstream off`), lecturas `proxy_next_upstream error timeout http_502 http_504` (sin `http_503` ni `non_idempotent`) y `@api_unavailable` `503` JSON sanitizado.
  - `spec010-deploy-config.unit.test.ts`: **8/8 PASS** (`131ms`).
  - `vitest run --config vitest.topology.config.ts`: **1/1 PASS** (`56.33s`) verificando login + MFA TOTP real tras NGINX, pass-through de `409`, failover vía `/ready < 10 s`, caída total `503` JSON sanitizado, `--force-recreate api-1` con re-resolución DNS + reingreso tras `/ready` y Stop/Clean con servicios personales intactos.

### Evidencia CI `#48160276231` + Phase 5 — US3 (`T018–T022`, `22/34` tareas completadas)

- **CI integral `#48160276231` sobre `c78a199`**: **SUCCESS** (`985/985` API, `I4` `4/4`, runners `10/10`, wall time **`22m 53s`**; E2E flaky de `spec008-real-api-fixture.spec.ts` mantenido registrado sin ocultarlo).
- **Garantías adicionales Phase 4 + Phase 5 (`T018–T022`)**:
  - Supervisión fail-closed en `docker/nginx/entrypoint.sh` (`NGINX_PID` + `WATCHER_PID`) y fallo cerrado ante `nginx -t` / `nginx -s reload` fallido (`READINESS_RELOAD_FAILED`, `exit 1`) en `docker/nginx/readiness-watcher.sh`.
  - Perfil TLS (`docker/nginx/templates/tls.conf.template`): `TLSv1.2 TLSv1.3`, `Strict-Transport-Security: max-age=31536000; includeSubDomains` (con `proxy_hide_header` para evitar duplicación), redirect `301` HTTP→HTTPS, `client_max_body_size 64k` + `413` JSON (`PAYLOAD_TOO_LARGE`), `map $http_x_correlation_id $hra_correlation_id`, cabeceras de seguridad web y anti-suplantación `X-Forwarded-For $remote_addr`.
  - **Validación focalizada real (`T022`)**:
    - `T018` RED previo confirmado (`T018_RED_EXIT_CODE=1`); `spec010-deploy-config.unit.test.ts` **10/10 PASS** (`131ms`).
    - `vitest run --config vitest.topology.config.ts`: **2/2 PASS** (`90.51s`):
      - Perfil `HTTP`: cambio efectivo de IP (`10.210.10.25`) + transición `streak:1,active:0 → streak:2,active:1` (2 checks `/ready`), degradación controlada de Redis, `413` JSON (`PAYLOAD_TOO_LARGE`), correlación UUID preservada vs malformada saneada, anti-suplantación `X-Forwarded-For` (`0` registros con `203.0.113.99` en `security_audit_logs` + `429` real pass-through), prueba dinámica de no reintento de escrituras (`upstream_addr` único en `POST /api/v1/appointments`).
      - Perfil `TLS` con certificado sintético efímero: redirect HTTP→HTTPS `301`, `TLSv1.2`/`TLSv1.3`, `HSTS`, cabeceras de seguridad y cookie `Secure` (`__Host-hra_csrf`).
      - Stop/Clean verificado (`docker ps`: solo `hra-citas-v2-local-postgres-1` y `hra-citas-v2-local-mailpit-1`).

### Evidencia CI `#48168511197` + Phase 6 — US4 (`T023–T028`, `28/34` tareas completadas)

- **CI integral `#48168511197` sobre `9066100`**: **SUCCESS** (`987/987` API, `47/47` E2E sin flaky, `I4` `4/4`, runners `10/10`, wall time **`29m 04s`**).
- **Precisiones cerradas + Phase 6 (`T023–T028`)**:
  - `docker/docker-compose.tls.yml`: montaje reproducible read-only de `TLS_CERT_PATH` y `TLS_KEY_PATH` en `nginx`.
  - `docker/nginx/readiness-watcher.sh`: verificación estricta de código HTTP `200` (`wget -S`) además de contenido `"status":"ready"`.
  - `scripts/deploy/validate-env.{sh,ps1}`: validación fail-closed de los 15 campos de `EnvironmentConfigProfile` sin imprimir secretos.
  - `scripts/deploy/backup-db.sh`, `restore-db.sh` y `db-backup-restore.ps1`: respaldo consistente `pg_dump --format=custom` + manifiesto `SHA-256` (`REPEATABLE READ`), restauración aislada *stage-verify-swap* (`hra_restore_staging_*`), verificación de `_prisma_migrations`, índices/restricciones y conteos, quiescencia de escrituras (`stop api-1 api-2`), swap atómico con `hra_rollback_*` y rollback automático ante fallo post-swap.
- **Validación focalizada real (`T028`)**:
  - `T023` RED previo confirmado (`T023_RED_EXIT_CODE=1`); `spec010-deploy-config.unit.test.ts` **13/13 PASS** (`854ms`, ejecutando `validate-env.ps1` real).
  - `vitest run --config vitest.topology.config.ts`: **2/2 PASS (`126.36s`)**:
    - Arranque limpio `SPEC-010/SC-005`: **`31.98 s`** (`31979 ms` << `5 min`).
    - `RF-062`: respaldo válido (`exit 0`), rechazo fail-closed de dump alterado (`exit 3`, BD activa intacta), rollback automático ante fallo post-swap (`exit 7`, centinela preservado y `/ready` `200`), restauración *stage-verify-swap* íntegra (`exit 0`, centinela revertido, `appointments=1`).
    - No reintento de escritura tras `kill api-1` (`upstream_addr` único) + `docker-compose.tls.yml` validado con `validate-env` + Stop/Clean (`docker ps`: solo contenedores personales).

### Evidencia `T050` + Consolidación `RF-062` + Phase 7 (`T029–T031`, `31/34` tareas completadas; `T032–T034` abiertas hasta CI integral)

- **Corrección causal `T050` (`cache-aside.ts` / `cache-resilience.test.ts:59`)**: el presupuesto foreground de `CacheReadAttempt` se acotó por el tiempo ya consumido en la consulta SQL inicial (`Math.max(1, Math.min(600, 750 - elapsedBeforeGet))`), preservando `REDIS_COMMAND_DEADLINE_MS <= 750ms`, `REDIS_REQUEST_BUDGET_MS <= 850ms` y el límite `1000ms` intacto. Validado **2/2 corridas consecutivas PASS** (`fallbackMs = 722ms` y `724ms`).
- **Consolidación `RF-062`**:
  - `backup-db.sh`: snapshot compartido real (`pg_export_snapshot()` + `\! pg_dump --snapshot=...` en una sola transacción `REPEATABLE READ READ ONLY`), verificación estricta de destino sintético (`email NOT LIKE '%@synthetic.hra.local'` = `0`).
  - `restore-db.sh`: validación estricta de manifiesto (`schemaVersion`, `syntheticOnly`, `database`, `migrationCount >= 22`, `dumpSha256`), quiescencia de escrituras manteniendo `nginx` detenido hasta finalizar verificación post-swap, invalidación `redis-cli FLUSHDB` tras restauración y tras rollback, y fallo cerrado `RESTORE_ROLLBACK_UNPROVEN` (`exit 8`) si falla el rollback o `/ready`.
- **Integración CI `T029–T031`**: job `spec010-topology` añadido a `.github/workflows/ci.yml` (validación `validate-env.sh`, `vitest.topology.config.ts`, chequeo Playwright WCAG 2.2 AA tras NGINX y limpieza `if: always()`) conectado fail-closed a `ci-summary`.
- **Validación focalizada real previa al push**: `spec009-ci-scope` (`3/3`) + `spec010-deploy-config` (`14/14`) **17/17 PASS**; `vitest.topology.config.ts` **2/2 PASS (`143.77s`)**, incluyendo `coldStartMs = 32372ms`, `comparison1v2 = { oneReplicaMs: 170, twoReplicaMs: 161, batchRequests: 40 }`, `TopologyVerificationRecord` (`sc005Accredited: false`, `deferredInfraTasks: 16`), invalidación Redis verificada en rollback y restore, y Stop/Clean limpio.

### Evidencia CI Integral `#48215212305`, CI Documental `#48219733155` y Cierre Formal `SPEC-010` (`34/34` tareas completadas)

- **CI integral `#48215212305` sobre SHA `0f0474f62eaa2e93efba703f16ce119b1fa4280b`**: **`SUCCESS` (`1040/1040`)**:
  - `API`: `991/991` (`T038`: `7/7`, `SPEC-009 Isolated`: `80/80`, `I4`: `4/4`, runners reales: `10/10`).
  - `E2E/WCAG`: `47/47` sin flaky reportados.
  - `SPEC-010 Topology`: `2/2` (`RF-062` PASS, `Edge WCAG`: `0` infracciones en `/` y `/login`, `coldStartMs`: `119290 ms`, `comparison1v2`: `320 ms` vs `668 ms` sobre `40` solicitudes en `ubuntu-latest` 2 vCPU / 7.75 GiB; no se afirma mejora de rendimiento ni se acredita `SPEC-009/SC-005`).
  - `Wall time`: **`29m 29s`** frente a `59m 07s` anterior (**`-50.13%`**). Duración acumulada de jobs: `60m 56s` (distinta de minutos facturados y del consumo bruto mensual; no se inventa desglose por ejecución individual).
- **CI proporcional solo documental `#48219733155` sobre SHA `e687d01`**: **`SUCCESS` en `18 s`** (`detect-changes`, `docs-checks`, `ci-summary`; todos los jobs pesados de código omitidos).
- **Evidencia real de facturación y cuota (diciembre 2026, verificada directamente por el propietario en *GitHub Billing & Licensing → Actions*)**:
  - Plan **GitHub Pro** con descuento del `100%`.
  - Cuota mensual de cómputo incluida: **`USD 18.00`**; consumo bruto mensual: **`USD 16.44`** (`91.33%`); descuentos aplicados: **`USD 16.44`**; uso facturable efectivo: **`USD 0.00`**; saldo incluido restante: **`USD 1.56`** (reinicio de cuota en 23 días); almacenamiento: **`0 GB / 2 GB`**.
  - **Limitación residual documentada**: GitHub Billing reporta el consumo bruto mensual agregado (`USD 16.44`) y `/actions/runs/48215212305/timing` reporta `billable.UBUNTU.total_ms: 0`, por lo que no existe desglose exacto de costo USD por corrida individual; asimismo, el saldo incluido restante es reducido (`USD 1.56`), por lo que abrir un PR hacia `main` (que dispara `code_changed=true` en `on: pull_request`) requerirá una única corrida integral (~`61 min` acumulados en `ubuntu-latest`).
- **Auditoría técnica y trazabilidad (`FR-001–FR-016`, `SC-001–SC-008`)**:
  - `SC-001`–`SC-007`: **ACREDITADOS** sobre SHA `0f0474f` / CI `#48215212305`.
  - `SC-008`: **ACREDITADO** en reducción de *wall time* (`-50.13%`), `100%` cobertura preservada (`1040/1040`), CI proporcional documental (`18 s`) y costo efectivo observado **`USD 0.00`** (con saldo restante `USD 1.56` y sin infraestructura paga en `.github/workflows/ci.yml`).
  - Integridad verificada: migraciones `0001–0022` intactas (`git diff main -- apps/api/prisma/migrations` vacío), `docker/docker-compose.yml` intacto, contenedores personales `hra-citas-v2-local-postgres-1` y `hra-citas-v2-local-mailpit-1` saludables, `0` secretos/claves privadas en el repositorio, `0` contenedores/redes/volúmenes huérfanos.
  - Frontera `SPEC-009`: preservada **ABIERTA** (`103/119`, `16` tareas diferidas, `SPEC-009/SC-005 NO ACREDITADO`).
