# Data & Operational Model: SPEC-010 (NGINX, Balanceo de Carga y Despliegue)

**Branch**: `010-nginx-balancing-deploy` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

## Política de Esquema Relacional (PostgreSQL)

- **Cero nuevas migraciones Prisma/SQL en SPEC-010**: El esquema relacional vigente (`0001` a `0022`) cubre íntegramente sesiones, MFA, RBAC, citas, referencias, auditoría, antiabuso, generaciones de caché (`0021`) y guard de admisión de reportes (`0022`). SPEC-010 **no modifica** `apps/api/prisma/schema.prisma` ni ninguna migración existente.
- Todas las entidades de SPEC-010 son entidades operativas de topología, configuración externalizada, respaldo verificable (`RF-062`) y evidencia de verificación.

---

## 1. Entidad: `DeploymentTopology` (Topología de Despliegue)

Representa el conjunto orquestado de servicios en `docker/docker-compose.deploy.yml`.

| Campo / Componente | Tipo / Rol | Red(es) | Puertos Host | Dependencias de Arranque |
| :--- | :--- | :--- | :--- | :--- |
| `nginx` | Proxy inverso, balanceador y servidor de estáticos `web` | `edge_net` (`172.28.10.10`) | `8080:8080` (HTTP) / `8443:8443` (TLS) | `api-1` (`service_healthy`), `api-2` (`service_healthy`) |
| `api-1` | Réplica sin estado #1 de `apps/api` (`NODE_ENV=production`) | `edge_net`, `data_net` | Ninguno (aislado) | `migrate` (`service_completed_successfully`), `postgres` (`service_healthy`), `redis` (`service_healthy`) |
| `api-2` | Réplica sin estado #2 de `apps/api` (`NODE_ENV=production`) | `edge_net`, `data_net` | Ninguno (aislado) | `migrate` (`service_completed_successfully`), `postgres` (`service_healthy`), `redis` (`service_healthy`) |
| `migrate` | Job efímero `prisma migrate deploy` | `data_net` | Ninguno | `postgres` (`service_healthy`) |
| `postgres` | PostgreSQL 16 (`max_connections=80`) | `data_net` (`internal: true`) | Ninguno (aislado) | Ninguna |
| `redis` | Redis `8.12.0` (digest fijado de SPEC-009) | `data_net` (`internal: true`) | Ninguno (aislado) | Ninguna |

**Reglas de validación e invariantes**:
- `postgres` y `redis` solo pertenecen a `data_net` (`internal: true`); nunca tienen publicación `ports:` hacia el host en la topología de despliegue.
- `api-1` y `api-2` nunca publican puertos hacia el host; solo aceptan tráfico desde `edge_net` y configuran `TRUST_PROXY=172.28.10.10`.
- `api-1` y `api-2` comparten exactamente el mismo `CSRF_SECRET`, `MFA_ENCRYPTION_KEY`, `REPORT_SEAL_KEY`, `DATABASE_URL`, `REDIS_URL` y `WEB_BASE_URL` para operar sin afinidad de sesión.

---

## 2. Entidad: `EnvironmentConfigProfile` (Perfil de Configuración Externalizada)

Representa las variables validadas antes de iniciar la topología (`docker/.env.deploy.example` + `scripts/deploy/validate-env.*`).

| Variable | Obligatoria | Regla de Validación (fail-closed) |
| :--- | :--- | :--- |
| `DEPLOY_PROFILE` | Sí | Enum estricto: `http` (validación local/CI) o `tls` (despliegue objetivo) |
| `NGINX_HTTP_PORT` | Sí | Entero `1..65535` (por defecto `8080`) |
| `NGINX_HTTPS_PORT` | Solo `tls` | Entero `1..65535` (por defecto `8443`) |
| `TLS_CERT_PATH` / `TLS_KEY_PATH` | Solo `tls` | Rutas legibles en host fuera del repo; prohibido versionar archivos `.pem`/`.key` |
| `WEB_BASE_URL` | Sí | URL válida; esquema `https://` obligatorio si `DEPLOY_PROFILE=tls` |
| `TRUST_PROXY` | Sí | IP/CIDR explícito (`172.28.10.10`); prohibido `true` o número de saltos |
| `COOKIE_SECURE` | Sí | Obligatoriamente `true` cuando `DEPLOY_PROFILE=tls` |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Sí | No vacíos; prohibidos marcadores (`change_me`, `placeholder`, `example`) |
| `CSRF_SECRET` | Sí | Mínimo 32 caracteres; sin marcadores |
| `MFA_ENCRYPTION_KEY` | Sí | Exactamente 32 bytes (64 hex o base64 estándar); sin marcadores |
| `REPORT_SEAL_KEY` | Sí | Exactamente 64 caracteres hexadecimales en minúscula |
| `SYNTHETIC_DATA_ONLY` | Sí | Debe ser `true` en entornos de prueba/validación/evaluación académica |

---

## 3. Entidad: `DatabaseBackupArtifact` (Artefacto de Respaldo Verificable `RF-062`)

Par inmutable generado por `scripts/deploy/backup-db.sh` y consumido por `scripts/deploy/restore-db.sh`:
- `<backup-id>.dump`: archivo binario `pg_dump --format=custom --no-owner --no-privileges`.
- `<backup-id>.manifest.json`: metadatos verificables de integridad.

```json
{
  "schemaVersion": "1.0",
  "backupId": "hra-synthetic-20261208T180000Z",
  "createdAtUtc": "2026-12-08T18:00:00Z",
  "syntheticOnly": true,
  "database": "hra_citas_v2",
  "dumpFile": "hra-synthetic-20261208T180000Z.dump",
  "dumpBytes": 123456,
  "dumpSha256": "<64-hex>",
  "latestMigration": "0022_report_admission_guard",
  "migrationCount": 22,
  "tableCounts": {
    "users": 12,
    "appointments": 5,
    "medical_schedules": 8,
    "referrals": 3,
    "audit_logs": 42
  }
}
```

### Transiciones de Estado del Ciclo `RF-062`

```text
[CREATED] --(sha256 + pg_restore --list + syntheticOnly OK)--> [VERIFIED]
[CREATED] --(hash/estructura inválida)-----------------------> [REJECTED_CORRUPT] (abort fail-closed, BD activa intacta)
[VERIFIED] --(restore en staging + esquema/FK/conteos OK)----> [STAGED_VERIFIED]
[VERIFIED] --(fallo esquema/FK/conteos en staging)-----------> [STAGING_FAILED] (drop staging, BD activa intacta)
[STAGED_VERIFIED] --(swap + /ready 200 + consulta OK)--------> [RESTORED_VERIFIED] (drop rollback)
[STAGED_VERIFIED] --(fallo post-swap)------------------------> [ROLLED_BACK] (restauración automática desde hra_rollback_<id>)
```

---

## 4. Entidad: `TopologyVerificationRecord` (Registro de Verificación de Topología)

Evidencia estructurada emitida por las pruebas automatizadas de `SPEC-010`:
- `environment`: `{ hostType, cpuCount, ramGiB, deployProfile, gitSha }`
- `checks`: `{ distributionTwoReplicas, failoverUnder10s, recoveryRequiresReady, contention100SingleWinner, securityHeadersAndAntiSpoof, networkIsolation, backupRestoreRf062, e2eAndWcagThroughEdge }`
- `spec009Boundary`: `{ spec009Status: "OPEN_103_OF_119", sc005Accredited: false, deferredInfraTasks: 16 }`
