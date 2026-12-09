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
  - **Readiness real con NGINX Open Source (sin NGINX Plus ni dependencias pagas) y soporte ante reinicios/cambios de IP**:
    - Docker `healthcheck` controla únicamente la señal de salud del contenedor (`docker ps`), **NO** controla automáticamente el `upstream` de NGINX Open Source, y un `upstream` estático solo resuelve DNS al arranque.
    - Para lograr exclusión y reincorporación real basada en `GET /ready` (`200` con `{"status":"ready"}`) incluyendo reinicios y cambios de IP:
      1. Se incorpora un **supervisor liviano de readiness en POSIX `sh`** dentro del contenedor `nginx` (`docker/nginx/readiness-watcher.sh`, ejecutado junto con NGINX mediante `entrypoint.sh` sin dependencias externas ni NGINX Plus).
      2. Cada `2 s`, el supervisor resuelve dinámicamente los nombres `api-1` y `api-2` contra el DNS interno de Docker (`127.0.0.11`, tolerando cambios de IP tras recreación/reinicio) y consulta `GET http://<ip>:4000/ready` con timeout de `1 s`.
      3. Si cambia el conjunto de réplicas listas (`IP + status=="ready"`), escribe atómicamente `/etc/nginx/conf.d/upstream-active.inc` (`mv` atómico tras validar con `nginx -t`) y ejecuta `nginx -s reload` (recarga elegante sin cortar conexiones activas). Una réplica reiniciada o con nueva IP solo reingresa tras superar `2` comprobaciones consecutivas `200 {"status":"ready"}`.
      4. Si ninguna réplica está lista, escribe un marcador seguro (`server 127.0.0.1:1 down;`) para mantener `nginx -t` válido y devolver `503` JSON sanitizado propio del borde sin exponer detalles internos.
      5. Como protección inmediata entre ciclos de `2 s`, cada entrada activa del upstream mantiene `max_fails=2 fail_timeout=5s` (exclusión determinista en `< 10 s`, satisfaciendo `SC-002`).
  - **Preservación de errores funcionales y prohibición estricta de reintentos inseguros de CUALQUIER escritura**:
    - `proxy_intercept_errors off;` en `/api/v1/` para **nunca** ocultar ni sobrescribir respuestas funcionales de Express (`409`, `413`, `429`, `503 RESOURCE_BUSY`, `503 REPORT_BUSY`, etc.), preservando `Retry-After`, `Idempotency-Replayed`, `X-Correlation-Id` y `Content-Digest`.
    - Los errores de transporte del borde (`502`, `504` y ausencia total de upstream) se responden en JSON sanitizado sin interceptar un `503` emitido por Express.
    - **Política estricta por método HTTP (`FR-005`)**:
      - Métodos de solo lectura (`GET`, `HEAD`, `OPTIONS`): `proxy_next_upstream error timeout http_502 http_504;` (**SIN `http_503`**, para no reintentar ni ocultar `RESOURCE_BUSY`/`REPORT_BUSY`) con `proxy_next_upstream_tries 2;` y `proxy_next_upstream_timeout 4s;`.
      - **Cualquier método de escritura (`POST`, `PUT`, `PATCH`, `DELETE`)**: `proxy_next_upstream off;` (cero reintentos automáticos en NGINX para escrituras, eliminando riesgo de duplicidad o efectos secundarios repetidos incluso en `PUT`/`DELETE`).
    - **Timeouts acotados**: `proxy_connect_timeout 2s`, `proxy_send_timeout 10s`, `proxy_read_timeout 15s`.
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
    - NGINX propaga `X-Correlation-Id` de forma segura y compatible con `correlationMiddleware` de Express: acepta únicamente un valor entrante que cumpla formato seguro (`^[A-Za-z0-9._-]{8,64}$`) y en caso contrario (ausente o malformado/inyección) asigna `$request_id`, reflejándolo en respuesta y logs JSON estructurados (sin cuerpos ni cookies).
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
    - **Flujo de restauración segura con destino aislado y rollback (`stage-verify-swap`)**:
      1. **Pre-validación**: verifica existencia del dump y manifiesto, recalcula `SHA-256`, valida estructura con `pg_restore --list` y exige `syntheticOnly: true` **antes** de tocar cualquier base.
      2. **Restauración en destino aislado (`staging`)**: crea base temporal aislada `hra_restore_staging_<id>` y ejecuta `pg_restore --single-transaction --exit-on-error` sobre ella (**la base activa no se toca aún**).
      3. **Verificación de esquema e integridad en `staging`**: comprueba coincidencia exacta de `_prisma_migrations` (`latestMigration` y `migrationCount`), integridad referencial (sin FKs violadas ni índices inválidos) y conteos exactos de tablas críticas contra el manifiesto. Ante cualquier fallo, elimina `hra_restore_staging_<id>` y aborta fail-closed preservando intacta la base activa.
      4. **Promoción controlada con respaldo de rollback**: en ventana controlada renombra la base activa a `hra_rollback_<id>` y promueve `hra_restore_staging_<id>` al nombre de la base activa (`ALTER DATABASE ... RENAME TO ...`).
      5. **Verificación operativa post-promoción y rollback automático**: comprueba `GET /ready` (`200`) en ambas réplicas y una consulta sintética de consistencia; si falla, ejecuta rollback automático (`hra_rollback_<id>` → base activa) y re-verifica `/ready`. Solo tras confirmación total elimina `hra_rollback_<id>`.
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

### Estrategia de Optimización Planificada (distinguiendo *wall time* de *minutos facturables*; sin declarar metas acreditadas antes de medir)

- **Decision**: Refactorizar `.github/workflows/ci.yml` y `apps/api/vitest.config.ts` en **3 niveles en paralelo** sobre runners estándar `ubuntu-latest` (sin runners pagos ni reducción de cobertura), preservando intactos los contratos de `spec009-ci-scope.unit.test.ts`:
  1. **Control de concurrencia y clasificación proporcional**:
     - `concurrency: { group: ci-${{ github.workflow }}-${{ github.ref }}, cancel-in-progress: ${{ github.ref != 'refs/heads/main' }} }`.
     - Mantener `detect-changes` y `docs-checks` (100% compatible con `spec009-ci-scope.unit.test.ts`).
  2. **Cero duplicación de pruebas unitarias (`apps/api/vitest.config.ts`)**:
     - Separar 3 proyectos explícitos en Vitest:
       - `unit`: `tests/unit/**/*.test.ts` (corre **exclusivamente** en `fast-checks`, sin DB/Redis).
       - `api`: `tests/{contract,integration}/**/*.test.ts` excluyendo `isolated` (corre en `api-regression` con `--shard=1/2` y `--shard=2/2`, **sin** re-ejecutar `tests/unit/**`).
       - `spec009-isolated`: los 17 archivos `isolated` con `fileParallelism: false, maxWorkers: 1` (preserva `F-006`).
     - `npm test` local continúa ejecutando los 3 proyectos (`unit` + `api` + `spec009-isolated`) para paridad local completa.
  3. **Nivel 1 — Validación rápida (`fast-checks`)**:
     - `npm ci` (caché `npm`), `db:generate`, `lint`, `typecheck`, `build`, `docker compose config -q` (`docker-compose.yml` y `docker-compose.deploy.yml`) y `vitest run --project unit`. Falla rápido antes de disparar jobs pesados (`needs: [detect-changes, fast-checks]`).
  4. **Nivel 2 — Integración y regresión en paralelo (`needs: [detect-changes, fast-checks]`)**:
     - **`api-regression` (matrix `shard: [1, 2]`)**: cada shard con `postgres` + `redis` (digest fijado `redis:8.12.0@sha256:56a17377...`) + `mailpit` propios, `db:migrate` (`0001–0022`), `db:seed:synthetic × 2` (en shard 1) y `vitest run --project api --shard=${{ matrix.shard }}/2`.
     - **`spec009-isolated`**: `postgres` + `redis` fijado + `mailpit`, `db:migrate`, caché `actions/cache@v4` para `k6 v2.4.0` (con re-verificación obligatoria `sha256sum`), `DA-01` clock watch y `vitest run --project spec009-isolated` (`I4 4/4`, runners reales `10/10`, `F-006`).
     - **`web-e2e-wcag`**: `postgres` + `mailpit`, `db:migrate`, `db:seed:synthetic`, caché `actions/cache@v4` para `~/.cache/ms-playwright`, `npm run test:e2e` (47 pruebas Chromium E2E + WCAG 2.2 AA).
     - **`spec010-topology`**: levanta `docker-compose.deploy.yml`, ejecuta pruebas automatizadas de SPEC-010 (balanceo 2 réplicas, readiness `/ready` + failover `< 10 s`, 100 contendientes, preservación `RESOURCE_BUSY`/`REPORT_BUSY`, encabezados/aislamiento/anti-suplantación y `RF-062` *stage-verify-swap* + rollback) y garantiza `docker compose down -v` en `if: always()`.
  5. **Nivel 3 — Puerta agregadora (`ci-summary`, `if: always()`)**:
     - Consolida estado real de todos los jobs aplicables, verifica cobertura completa (unit + api shards + spec009-isolated + E2E + spec010-topology) y registra **por separado** *wall-clock time* y suma de *minutos facturables* por corrida.
  6. **Preservación de lane manual intensiva**: `intensive-campaign-manual` (`workflow_dispatch` con `confirm_dedicated_host`) permanece intacta y fail-closed.
- **Hipótesis y criterio de acreditación (NO acreditado hasta medir en CI real)**:
  - *Hipótesis de wall-clock time*: reducir el tiempo de espera total desde `~58 min` hacia una meta objetivo de `~18–22 min` (y `fast-checks` `~2–3 min`).
  - *Minutos facturables y costo*: paralelizar añade overhead de arranque (`checkout` + `npm ci`) en cada job paralelo; por tanto, los **minutos facturables** (suma de duración de todos los jobs) y el impacto real en cuota/costo (repositorio público vs privado) **NO se declaran acreditados** hasta medir una corrida completa real en GitHub Actions y comparar `wall_time_before vs after` y `billable_minutes_before vs after` con runners estándar `ubuntu-latest` sin habilitar gasto adicional.
- **Rationale**: Paralelizar jobs con servicios aislados en `ubuntu-latest` elimina la contención mutua y la serialización innecesaria, mientras mantiene intacto `F-006` (`spec009-isolated` en su propia VM dedicada con `maxWorkers: 1`) y todos los contratos de `spec009-ci-scope.unit.test.ts`.
- **Alternatives considered**:
  - *Saltarse `spec009-isolated` o `web-e2e` en PRs*: descartado porque viola la restricción expresa de **no eliminar cobertura**.
  - *Runners más grandes (`ubuntu-latest-8-cores`)*: descartado porque implica gasto adicional no autorizado.
  - *Aumentar `maxWorkers` dentro de `spec009-isolated`*: descartado porque rompería el invariante `F-006` de pruebas de contención y cuota finita.
