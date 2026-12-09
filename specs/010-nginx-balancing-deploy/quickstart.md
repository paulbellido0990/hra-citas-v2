# Quickstart & Validation Guide: SPEC-010 (NGINX, Balanceo de Carga y Despliegue)

**Branch**: `010-nginx-balancing-deploy` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md) | **Validated SHA**: `0f0474f62eaa2e93efba703f16ce119b1fa4280b` | **CI Run**: `#48215212305` (`SUCCESS`)

> **Frontera explícita**: Esta guía valida la topología balanceada de `SPEC-010`, seguridad de borde, failover vía `/ready` y respaldo/restauración `RF-062` sobre **datos sintéticos exclusivamente**. No acredita `SPEC-009/SC-005` (`2000` usuarios concurrentes), el cual permanece **`NO ACREDITADO`** junto con `SPEC-009` **ABIERTA (`103/119`, 16 tareas diferidas de laboratorio dedicado)**.

---

## 1. Prerrequisitos

- Docker Engine + Docker Compose v2 (sin interferir con el stack personal `docker/docker-compose.yml`).
- Node.js 24 LTS y npm 10+.
- Archivo de entorno externalizado generado a partir de `docker/.env.deploy.example` (nunca versionado en Git ni con secretos reales).
- Al invocar `docker compose --env-file ...` desde entornos con variables globales predefinidas (por ejemplo CI), aislar las 18 variables de interpolación de Compose (`API_NODE_ENV`, `WEB_BASE_URL`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `TRUST_PROXY`, `COOKIE_SECURE`, `CSRF_SECRET`, `MFA_ENCRYPTION_KEY`, `REPORT_SEAL_KEY`, `DEPLOY_PROFILE`, `NGINX_HTTP_PORT`, `NGINX_HTTPS_PORT`, `NGINX_EDGE_IP`, `EDGE_SUBNET`, `TLS_CERT_PATH`, `TLS_KEY_PATH`, `SYNTHETIC_DATA_ONLY`) para que `--env-file` sea la única fuente efectiva.

---

## 2. Validación de Entorno (Fail-Closed) y Perfiles HTTP / TLS

### 2.1 Validación en Bash (Linux / WSL2 / Git Bash)

```bash
cp docker/.env.deploy.example .env.deploy.local
# Completar secretos sintéticos válidos conforme a contracts/edge-and-deploy.md §4.1
bash scripts/deploy/validate-env.sh --env-file .env.deploy.local
# Salida verificada: VALIDATE_ENV_PASS: profile=http syntheticOnly=true
```

### 2.2 Validación en PowerShell (Windows)

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/deploy/validate-env.ps1 -EnvFile .env.deploy.local
# Salida verificada: VALIDATE_ENV_PASS: profile=http syntheticOnly=true
```

### 2.3 Comprobación de Compose (Perfil HTTP y Perfil TLS)

```bash
# Perfil HTTP (sin TLS)
docker compose -f docker/docker-compose.deploy.yml --env-file .env.deploy.local config -q

# Perfil TLS (certificados externos montados en solo lectura, clave 0600 propiedad del usuario ejecutor)
docker compose -f docker/docker-compose.deploy.yml -f docker/docker-compose.tls.yml --env-file .env.deploy.tls config -q
```

---

## 3. Arranque Limpio y Verificación Automatizada de Topología

```bash
# 1. Arranque limpio del stack HTTP (postgres, redis, migrate, api-1, api-2, nginx)
docker compose -f docker/docker-compose.deploy.yml --env-file .env.deploy.local up -d --build --wait

# 2. Arranque del stack TLS (requiere DEPLOY_PROFILE=tls, COOKIE_SECURE=true, TLS_CERT_PATH y TLS_KEY_PATH)
docker compose -f docker/docker-compose.deploy.yml -f docker/docker-compose.tls.yml --env-file .env.deploy.tls up -d --build --wait

# 3. Suite automatizada completa SPEC-010 (HTTP + TLS + 1v2 + RF-062 + aislamiento + Stop/Clean)
DATABASE_URL=postgresql://hra_ci:hra_ci_synthetic_password@127.0.0.1:15432/hra_citas_v2_ci \
  npx --workspace apps/api vitest run --config vitest.topology.config.ts
```

**Resultados reales observados**:
- `migrate` ejecuta las migraciones `0001–0022` intactas y finaliza con código `0`.
- `api-1` y `api-2` alcanzan `healthy` (`/ready` = `200`).
- `nginx` responde `200 {"status":"ok"}` en `/edge-health` y bloquea `/health` y `/ready` (`404`).
- `docker inspect` confirma `HostConfig.PortBindings = []` y `NetworkSettings.Ports = []` publicados en `api-1`, `api-2`, `postgres` y `redis`.
- En `100` solicitudes concurrentes de cita sobre un único cupo a través de NGINX: `1 × HTTP 201` y `99 × HTTP 409`, `0` duplicaciones.
- En perfil TLS (`DEPLOY_PROFILE=tls`): redirección HTTP→HTTPS `301`, negociación `TLSv1.2`/`TLSv1.3`, cabecera `Strict-Transport-Security: max-age=31536000; includeSubDomains` única y cookies `__Host-hra_csrf` con atributo `Secure`.

---

## 4. Respaldo, Restauración Aislada y Rollback (`RF-062`)

```bash
# 1. Respaldo consistente con snapshot compartido REPEATABLE READ + manifiesto SHA-256
bash scripts/deploy/backup-db.sh \
  --compose-file docker/docker-compose.deploy.yml \
  --env-file .env.deploy.local \
  --project-name hra-citas-v2-deploy \
  --output-dir /tmp/hra-spec010-backups
# Salida verificada: BACKUP_PASS: backupId=... dump=... manifest=... sha256=...

# 2. Restauración stage-verify-swap (staging aislado -> esquema/índices/restricciones/conteos -> quiescencia -> swap -> FLUSHDB Redis -> /ready 200)
bash scripts/deploy/restore-db.sh \
  --compose-file docker/docker-compose.deploy.yml \
  --env-file .env.deploy.local \
  --project-name hra-citas-v2-deploy \
  --backup-file /tmp/hra-spec010-backups/<backupId>.dump \
  --manifest-file /tmp/hra-spec010-backups/<backupId>.manifest.json
# Salida verificada: RESTORE_VERIFIED_PASS: database=... migration=... appointments=... redisFlushed=true

# 3. Simulación controlada de fallo post-swap para probar rollback automático (exit 7)
bash scripts/deploy/restore-db.sh \
  --compose-file docker/docker-compose.deploy.yml \
  --env-file .env.deploy.local \
  --project-name hra-citas-v2-deploy \
  --backup-file /tmp/hra-spec010-backups/<backupId>.dump \
  --manifest-file /tmp/hra-spec010-backups/<backupId>.manifest.json \
  --simulate-post-swap-failure
# Salida verificada: RESTORE_ROLLED_BACK (exit 7, BD activa + Redis invalidado + APIs /ready 200 + NGINX recuperados)
```

En Windows, el wrapper `scripts/deploy/db-backup-restore.ps1` delega a estos mismos scripts verificados. Ante dumps alterados o corruptos, `restore-db.sh` aborta en pre-validación (`exit 3`/`4`) sin tocar la base activa.

---

## 5. Limpieza Garantizada (Stop/Clean)

```bash
docker compose -f docker/docker-compose.deploy.yml --env-file .env.deploy.local down -v --remove-orphans
```

Verificar cero contenedores, redes o volúmenes huérfanos de `hra-spec010*` y confirmar que los servicios locales personales (`hra-citas-v2-local-postgres-1` y `hra-citas-v2-local-mailpit-1`) siguen intactos y saludables.

---

## 6. Evidencia Real Registrada (CI `#48215212305`, SHA `0f0474f`)

| Métrica / Verificación | Resultado Real Observado | Entorno |
|---|---|---|
| CI integral (`#48215212305`) | **`SUCCESS` (`1040/1040`)**: `991/991` API, `47/47` E2E sin flaky, `2/2` Topología, `T038` `7/7`, `I4` `4/4`, runners `10/10` | GitHub `ubuntu-latest` (2 vCPU, 7.75 GiB) |
| Arranque limpio (`SPEC-010/SC-005`) | **`119290 ms`** (`~1m 59s`, < 5 min) en CI; `40914–48712 ms` en WSL2 `Ubuntu-24.04` | CI `ubuntu-latest` / WSL2 |
| Comparación reproducible `1` vs `2` réplicas tras NGINX | **`320 ms` (1 réplica) vs `668 ms` (2 réplicas)**, lote de `40` solicitudes (runner compartido 2 vCPU; no se afirma mejora de rendimiento ni se acredita `SPEC-009/SC-005`) | GitHub `ubuntu-latest` (2 vCPU, 7.75 GiB) |
| Respaldo/Restauración `RF-062` (`SC-006`) | **PASS** (snapshot compartido, rechazo corrupto exit `3`, rollback exit `7` + `FLUSHDB`, swap verificado exit `0`) | CI `ubuntu-latest` y WSL2 |
| Edge Playwright / WCAG 2.2 AA (`SC-007`) | **PASS** (`0` infracciones en `/` y `/login` detrás de NGINX) | CI `ubuntu-latest` y WSL2 |
| Tiempo de pared CI (`wall time`, `SC-008`) | **`29m 29s`** frente a `59m 07s` anterior (**`-50.13%`**); duración acumulada de jobs `60m 56s` (no equivale a minutos facturados ni a desglose USD por ejecución) | GitHub `ubuntu-latest` |
| CI proporcional solo documental (`#48219733155`) | **`SUCCESS` en `18 s`** (`detect-changes`, `docs-checks`, `ci-summary`; jobs pesados omitidos) | GitHub `ubuntu-latest` |
| Evidencia real de facturación y cuota (diciembre 2026, verificada directamente en *GitHub Billing & Licensing → Actions*) | Plan **GitHub Pro** (descuento 100%); cuota mensual incluida **`USD 18.00`**; consumo bruto mensual **`USD 16.44`** (`91.33%`); descuentos aplicados **`USD 16.44`**; uso facturable efectivo **`USD 0.00`**; saldo incluido restante **`USD 1.56`** (reinicio en 23 días); almacenamiento **`0 GB / 2 GB`**. Nota: no se inventa desglose de costo por corrida individual; `SC-008` acreditado en costo efectivo observado (`USD 0.00`), reducción de *wall time* (`-50.13%`) y cobertura `100%` preservada. | GitHub Billing & Licensing |
