# Quickstart & Validation Guide: SPEC-010 (NGINX, Balanceo de Carga y Despliegue)

**Branch**: `010-nginx-balancing-deploy` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

> **Frontera explícita**: Esta guía valida la topología balanceada de `SPEC-010`, seguridad de borde, failover y respaldo/restauración `RF-062` sobre **datos sintéticos exclusivamente**. No acredita `SPEC-009/SC-005` (`2000` usuarios concurrentes), el cual permanece **`NO ACREDITADO`** y diferido junto con las 16 tareas de laboratorio dedicado (`specs/009-cache-and-scaling/quickstart.md §8`).

---

## 1. Prerrequisitos

- Docker Engine + Docker Compose v2 (sin interferir con el stack local `docker/docker-compose.yml`).
- Node.js 24 LTS y npm 10+.
- Archivo de entorno externalizado generado a partir de `docker/.env.deploy.example` (nunca versionado en Git ni con secretos reales de producción).

---

## 2. Validación de Entorno y Arranque de la Topología Balanceada

```bash
# 1. Preparar archivo de entorno sintético local (fuera de Git)
cp docker/.env.deploy.example .env.deploy.local
# (Completar secretos sintéticos válidos conforme a contracts/edge-and-deploy.md §4.1)

# 2. Validar configuración fail-closed antes de levantar contenedores
bash scripts/deploy/validate-env.sh --env-file .env.deploy.local

# 3. Validar sintaxis de Compose (HTTP y TLS)
docker compose -f docker/docker-compose.deploy.yml --env-file .env.deploy.local config -q
# Para perfil TLS con certificados externos:
# docker compose -f docker/docker-compose.deploy.yml -f docker/docker-compose.tls.yml --env-file .env.deploy.tls config -q

# 4. Construir y levantar la topología completa (postgres, redis, migrate, api-1, api-2, nginx)
docker compose -f docker/docker-compose.deploy.yml --env-file .env.deploy.local up -d --build --wait

# 5. Ejecutar suite automatizada integral de topología SPEC-010 (HTTP + TLS + 1v2 + RF-062 + Stop/Clean)
npx --workspace apps/api vitest run --config vitest.topology.config.ts
```

**Resultado esperado**:
- `migrate` concluye con código `0` (`0001–0022`).
- `api-1` y `api-2` alcanzan estado `healthy` (`/ready` = `200`).
- `nginx` responde `200 {"status":"ok"}` en `http://127.0.0.1:8080/edge-health`.
- Ni `api-1`, ni `api-2`, ni `postgres`, ni `redis` exponen puertos al host (`docker compose ... ps`).

---

## 3. Escenarios de Validación End-to-End (SPEC-010)

### 3.1 Distribución sin afinidad, sesión compartida y concurrencia (SC-001, SC-003)
- Ejecutar la suite de integración de topología (definida en implementación de SPEC-010) contra `http://127.0.0.1:8080`:
  - Autenticación de paciente y administrador con MFA a través de NGINX.
  - Verificación de solicitudes atendidas por ambas réplicas (`api-1` y `api-2`) manteniendo sesión, RBAC y CSRF.
  - Prueba de `100` solicitudes concurrentes por `1` cupo de cita a través de NGINX → exactamente `1 × HTTP 201` y `99 × HTTP 409`, `0` duplicaciones.

### 3.2 Failover real vía `/ready`, reinicio/cambio de IP y no reintentos de escrituras (SC-002)
- Detener o recrear `api-1` (`docker compose ... stop api-1` o forzar cambio de IP) durante tráfico sintético continuo hacia NGINX.
- Verificar que `readiness-watcher.sh` excluye `api-1` en `< 10 s` mediante `GET /ready` + `nginx -s reload` sin cortar conexiones activas ni ocultar errores funcionales `503 RESOURCE_BUSY`/`REPORT_BUSY` de Express.
- Verificar que las escrituras (`POST`/`PUT`/`PATCH`/`DELETE`) nunca se reintentan automáticamente en NGINX (`proxy_next_upstream off`).
- Reiniciar `api-1` y verificar que solo reingresa al upstream tras superar `2` comprobaciones consecutivas `200 {"status":"ready"}` en su IP resuelta dinámicamente.

### 3.3 Seguridad de borde y aislamiento de red (SC-004)
- Verificar cabeceras de seguridad (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `CSP`, ausencia de `Server` con versión).
- Enviar `X-Forwarded-For: 203.0.113.99` falsificado y comprobar que la auditoría/antiabuso registra la IP real del cliente y no la falsificada.
- Enviar payload `> 64 KB` a `/api/v1/...` y comprobar rechazo temprano `413` en JSON sanitizado.
- Verificar que `/health` y `/ready` no están expuestos en el borde público (`404`).

### 3.4 Respaldo y restauración verificable `RF-062` en destino aislado con rollback (SC-006)
```bash
# Crear respaldo sintético consistente con manifiesto SHA-256
bash scripts/deploy/backup-db.sh \
  --compose-file docker/docker-compose.deploy.yml \
  --env-file .env.deploy.local \
  --output-dir /tmp/hra-spec010-backups

# Probar rechazo fail-closed de respaldo alterado/corrupto (debe abortar en pre-validación o staging sin tocar la BD activa)
# Probar restauración stage-verify-swap (staging aislado -> esquema/FK/conteos -> swap con hra_rollback_<id> -> /ready 200)
bash scripts/deploy/restore-db.sh \
  --compose-file docker/docker-compose.deploy.yml \
  --env-file .env.deploy.local \
  --backup-file /tmp/hra-spec010-backups/<backupId>.dump \
  --manifest-file /tmp/hra-spec010-backups/<backupId>.manifest.json
```

### 3.5 Limpieza garantizada (Stop/Clean)
```bash
docker compose -f docker/docker-compose.deploy.yml --env-file .env.deploy.local down -v
```
- Confirmar que los servicios locales personales (`hra-citas-v2-local-postgres-1` y `hra-citas-v2-local-mailpit-1`) permanecen intactos.
