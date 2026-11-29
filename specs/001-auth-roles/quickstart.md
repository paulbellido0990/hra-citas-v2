# Guía de Validación Rápida (Quickstart): SPEC-001 — Acceso seguro y roles

**Feature**: [spec.md](spec.md) | **Plan**: [plan.md](plan.md) | **Contrato**: [auth-openapi.yaml](contracts/auth-openapi.yaml) | **Modelo**: [data-model.md](data-model.md)

Esta guía define los pasos y escenarios reproducibles que permitirán validar `SPEC-001`
de extremo a extremo una vez implementados los módulos planificados. No duplica el
contrato OpenAPI ni el modelo de datos; los referencia directamente.

## 1. Prerrequisitos del Entorno

- **Node.js**: `>=24.0.0` (Node 24 LTS en Docker/CI) y `npm`.
- **Docker Compose**: PostgreSQL 16+ y Mailpit (canal sintético controlado de correo).
- **PowerShell**: Windows PowerShell 5.1+ o PowerShell 7+ para scripts locales.
- **Variables de entorno locales** (nunca versionar valores secretos reales):
  - `DATABASE_URL`, `CSRF_SECRET`, `MFA_ENCRYPTION_KEY` (32 bytes en hex/base64),
    `COOKIE_SECURE=false` *(solo en `http://localhost`)*, `TRUST_PROXY=false` *(acceso
    directo; habilitar solo detrás de proxies confiables)*, `SMTP_HOST=localhost`,
    `SMTP_PORT=1025`.

## 2. Arranque Local y Aprovisionamiento Inicial Seguro

```powershell
# 1. Levantar PostgreSQL y Mailpit (canal sintético de correo)
docker compose -f docker/docker-compose.yml up -d postgres mailpit

# 2. Instalar dependencias, aplicar migraciones Prisma y semillas sintéticas de roles/registros HRA
npm ci
npm --workspace apps/api run db:migrate
npm --workspace apps/api run db:seed:synthetic

# 3. Aprovisionar administrador inicial sin secretos embebidos (idempotente)
$env:BOOTSTRAP_ADMIN_EMAIL = "admin.seguridad@synthetic.hra.local"
$env:BOOTSTRAP_ADMIN_PASSWORD = "<clave-sintetica-temporal->=12-chars>"
npm --workspace apps/api run bootstrap:admin

# 4. Iniciar backend Express y frontend Vite en paralelo
npm --workspace apps/api run dev
npm --workspace apps/web run dev
```

## 3. Escenarios de Validación Extremo a Extremo

Cada escenario verifica criterios de [spec.md](spec.md) usando las rutas definidas en
[auth-openapi.yaml](contracts/auth-openapi.yaml) y los parámetros de [research.md](research.md#2-parámetros-canónicos-de-seguridad-fuente-única).

### Escenario A — Registro, verificación sintética, DNI insuficiente y cuenta ya activada (US1, SC-001, SC-002)

1. Obtener token CSRF (`GET /auth/csrf-token`) y registrar cuenta sintética
   (`paciente1@synthetic.hra.local`) vía `POST /auth/register`.
2. Confirmar que `POST /auth/login` rechaza acceso mientras `status = PENDING_VERIFICATION`.
3. Recuperar el token de un solo uso desde Mailpit (`http://localhost:8025`) o
   `synthetic_outbox` y confirmar vía `POST /auth/verify-contact`.
4. Verificar que reintentar `POST /auth/verify-contact` con el mismo token devuelve `400`
   y **no altera** el estado `ACTIVE` de la cuenta previamente activada.
5. Confirmar que intentar registro, login o consulta enviando solo un DNI sintético es
   rechazado (`400`/`401`/`403`) y no vincula automáticamente ningún `hospital_record`.

### Escenario B — Autenticación segura, CSRF, cierre y expiración de sesiones (US2, SC-005)

1. Iniciar sesión con `paciente1@synthetic.hra.local`, verificar cookie `HttpOnly` y
   acceso a `GET /auth/me`.
2. Comprobar rechazo `403` ante mutación sin cabecera `X-CSRF-Token` válida y también al
   reutilizar un token CSRF emitido antes de `POST /auth/login` (o antes de la rotación
   MFA) sin haberlo renovado vía `GET /auth/csrf-token`.
3. Ejecutar `POST /auth/logout` y verificar que `GET /auth/me` con la cookie anterior
   devuelve `401` inmediatamente.
4. En prueba de integración con reloj controlado, comprobar expiración por inactividad y
   duración máxima absoluta exigiendo nueva autenticación.

### Escenario C — MFA TOTP obligatorio, denegación inmediata y reset controlado (US3, SC-003)

1. Iniciar sesión con la cuenta `ADMIN_SEGURIDAD` aprovisionada: validar pre-sesión
   `MFA_PENDING` y rechazo `401` con código `MFA_REQUIRED` en
   `GET /admin/audit-logs` antes de completar MFA.
2. Completar `POST /auth/mfa/enroll/start` y `POST /auth/mfa/enroll/confirm` con código
   TOTP válido y confirmar rotación de sesión a `MFA_VERIFIED`.
3. En un nuevo inicio de sesión privilegiado, enviar **un solo** código TOTP inválido o
   expirado a `POST /auth/mfa/verify`: confirmar denegación inmediata (`401`) y evento
   `MFA_VERIFICATION_FAILED` en auditoría; repetir hasta **alcanzar** el umbral definido
   (`5`) y confirmar `429` + invalidación de pre-sesión + evento `ABUSE_LIMIT_TRIGGERED`.
4. Confirmar que otro `ADMIN_SEGURIDAD` (`MFA_VERIFIED`) ejecuta
   `POST /admin/accounts/{accountId}/mfa-reset` con motivo obligatorio (auto-reset web denegado
   con `403`), revocando sesiones del afectado y devolviéndolo a `REQUIRED_UNCONFIGURED`.

### Escenario D — RBAC, autorización por objeto y alcance HRA (US4, SC-004)

1. Con `PACIENTE` autenticado, intentar `GET /hospital-records/{recordId}` de un registro no
   vinculado o de un tercero → verificar denegación por defecto (`403`) y auditoría
   `AUTHORIZATION_DENIED`.
2. Con `ADMISION_HRA` (`MFA_VERIFIED`), crear vínculo autorizado vía
   `POST /admin/hospital-record-links` y confirmar que el paciente solo accede a su
   propio registro vinculado.
3. Intentar autoescalación de rol o acciones administrativas sin `ADMIN_SEGURIDAD` + MFA
   → verificar `403`. Revocar rol de una cuenta con sesión activa y comprobar bloqueo
   inmediato en su siguiente petición.

### Escenario E — Recuperación no enumeradora y cierre de sesiones previas (US5, SC-006, SC-007)

1. Enviar `POST /auth/recovery/request` con correo sintético registrado y con correo
   inexistente: confirmar mismo código `202` y cuerpo idéntico.
2. Mantener dos sesiones activas de la cuenta, completar `POST /auth/recovery/confirm`
   con el token sintético y nueva contraseña válida, y confirmar que ambas sesiones
   previas quedan revocadas (`401`) y que reutilizar el token falla con `400`.
3. Alcanzar el umbral definido en login, registro/verificación, MFA y recuperación y
   confirmar `429` con cabecera `Retry-After` y registro `ABUSE_LIMIT_TRIGGERED`.

### Escenario F — Auditoría inmutable, correlación y accesibilidad (US6, SC-008, SC-009)

1. Consultar `GET /admin/audit-logs?correlationId=<uuid>` como `ADMIN_SEGURIDAD` con MFA
   y confirmar correlación de eventos, ausencia total de contraseñas/tokens/secretos y
   generación del evento `AUDIT_LOG_QUERIED`.
2. Verificar en prueba de integración sobre PostgreSQL que `UPDATE` y `DELETE` directos
   sobre `security_audit_logs` fallan por trigger de inmutabilidad y que una operación
   rechazada con rollback de negocio (p. ej., token de verificación reutilizado o mutación
   administrativa denegada) persiste su registro `FAILED`/`DENIED` con el mismo
   `correlation_id` sin alterar el estado de negocio.
3. Ejecutar flujos E2E y auditoría WCAG 2.2 AA con Playwright y `@axe-core/playwright`.

## 4. Comandos de Verificación Reproducibles (Etapa de Implementación)

```powershell
# Lint, tipado estático y compilación
npm run lint
npm run typecheck
npm run build

# Pruebas unitarias, de integración, contrato OpenAPI y concurrencia (Vitest + Supertest)
npm --workspace apps/api run test

# Pruebas E2E y accesibilidad WCAG 2.2 AA (Playwright)
npm --workspace apps/web run test:e2e
```
