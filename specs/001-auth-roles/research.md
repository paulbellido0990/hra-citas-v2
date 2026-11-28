# Investigación Técnica y Decisiones de Diseño: SPEC-001 — Acceso seguro y roles

**Feature**: `specs/001-auth-roles/spec.md` | **Fecha**: 2026-11-28 | **Rama**: `001-auth-roles-plan`

Este documento concentra las decisiones tecnológicas verificadas (compatibilidad y
mantenimiento), los parámetros canónicos de seguridad y las alternativas descartadas
para `SPEC-001`. Los demás artefactos de planificación referencian estas decisiones sin
duplicarlas.

## 1. Decisiones Tecnológicas y Verificación de Bibliotecas

### D-01. Runtime, empaquetado y estructura de monorepo

- **Decisión**: Node.js 24 LTS como línea base reproducible en Docker Compose y GitHub
  Actions (`engines: ">=24.0.0"`, compatible con entornos locales Node 24/26), TypeScript
  5.x en modo `strict` y `npm workspaces` con dos aplicaciones (`apps/api` y `apps/web`)
  más paquete compartido mínimo opcional solo si evita duplicación de esquemas de
  validación.
- **Justificación**: Node.js 24 LTS cuenta con soporte activo a largo plazo y
  compatibilidad directa con Prisma v7 y Express 5. `npm workspaces` es nativo de npm
  (cero dependencias adicionales de orquestación) y respeta el Principio V (simplicidad).
- **Alternativas descartadas**: Turborepo/Nx (complejidad innecesaria para un monolito
  modular de dos aplicaciones); Node.js 22 LTS (fin de ciclo en abril de 2027 y sin
  alineación a largo plazo con Prisma v7/entorno local Node 26).

### D-02. Backend modular y acceso a datos (Express 5 + Prisma 7 + PostgreSQL)

- **Decisión**: Express 5 con TypeScript como única autoridad de reglas de negocio,
  autorización, MFA y transacciones; PostgreSQL 16+ como fuente única de verdad; Prisma
  ORM v7 mediante adaptador oficial `@prisma/adapter-pg` + `pg` y configuración en
  `prisma.config.ts`.
- **Justificación**: Express 5 incorpora manejo nativo de errores asíncronos sin wrappers
  externos y mantiene máxima madurez. Prisma v7 reemplaza los binarios Rust heredados por
  cliente TypeScript nativo con soporte oficial para Node 24 LTS y Node 26 (Prisma v6
  finalizó parches de seguridad en noviembre de 2026). El `Pool` compartido de `pg`
  sirve además al limitador antiabuso en PostgreSQL sin abrir pools redundantes.
- **Alternativas descartadas**: Prisma v6 (obsoleto en ciclo de mantenimiento y sin
  soporte oficial para Node 26); FastAPI como segundo punto de escritura (prohibido por
  el Principio II constitucional).

### D-03. Hash robusto de credenciales y protección de tokens opacos

- **Decisión**: Biblioteca madura `argon2` (`node-argon2`, algoritmo **Argon2id**,
  formato PHC automático, `verify()` y `needsRehash()`) para contraseñas; `node:crypto`
  (`randomBytes(32)` + hash SHA-256 almacenado en PostgreSQL + `timingSafeEqual`) para
  tokens opacos de sesión, verificación de contacto y recuperación. Verificación con hash
  ficticio en cuentas inexistentes para mitigar enumeración por tiempos de respuesta.
- **Justificación**: Evita implementar criptografía propia o formateo manual de cadenas
  PHC (que requeriría `crypto.argon2Sync` de bajo nivel). Argon2id es el algoritmo
  recomendado por OWASP por resistencia a GPU/ASIC y ataques de canal lateral.
- **Alternativas descartadas**: `bcryptjs` (limitación de 72 bytes y menor resistencia a
  hardware especializado); implementación manual sobre `node:crypto.argon2` (requiere
  serialización y parseo manual de PHC, mayor riesgo de error).

### D-04. Sesiones revocables en PostgreSQL y cookies seguras

- **Decisión**: Sesiones opacas almacenadas en PostgreSQL (solo hash SHA-256 del
  identificador) entregadas mediante cookie `HttpOnly`, `SameSite=Lax`, `Path=/`,
  `Secure=true` y prefijo `__Host-hra_sid` en despliegues TLS. Exclusivamente en
  desarrollo local sobre `http://localhost` se permite `COOKIE_SECURE=false` con nombre
  `hra_sid` documentado por variable de entorno (bloqueado si `NODE_ENV=production`).
- **Justificación**: Permite revocación inmediata e individual o masiva (cierre de
  sesión, recuperación, cambio de credencial, suspensión o revocación de rol) y mantiene
  a las réplicas de Express completamente sin estado local en memoria.
- **Alternativas descartadas**: JWT stateless en `localStorage` o cookies (impide
  revocación inmediata sin listas negras adicionales y expone tokens si se usa
  almacenamiento del navegador); `express-session` en memoria (incompatible con futuras
  réplicas).

### D-05. Protección CSRF

- **Decisión**: `csrf-csrf` (patrón *Signed Double-Submit Cookie* con firma HMAC-SHA256
  mediante secreto `CSRF_SECRET` y cabecera `X-CSRF-Token`) vinculado estrictamente al
  contexto de sesión mediante `getSessionIdentifier(req)`, combinado con validación de
  cabeceras `Origin` / `Sec-Fetch-Site` en rutas mutadoras y `cookie-parser`:
  - **Preautenticación**: cuando no existe cookie de sesión activa, `GET /api/v1/auth/csrf-token`
    emite una cookie `HttpOnly` de contexto preautenticado (`__Host-hra_pre` en TLS o
    `hra_pre` solo en `http://localhost`, `SameSite=Lax`, `Path=/`) a la que se liga el
    token CSRF para proteger `register`, `verify-contact*`, `login` y `recovery/*`.
  - **Sesión autenticada**: con sesión vigente (`STANDARD`, `MFA_PENDING`,
    `MFA_VERIFIED`), `getSessionIdentifier(req)` deriva del identificador de la cookie de
    sesión activa.
  - **Renovación tras rotación de sesión**: cada cambio de frontera de sesión (`login`,
    `mfa/enroll/confirm`, `mfa/verify`, `logout`) invalida automáticamente cualquier token
    CSRF vinculado al contexto anterior (preautenticado o `MFA_PENDING`) y exige renovar
    el token CSRF vía `GET /api/v1/auth/csrf-token` para el nuevo contexto.
- **Justificación**: `csurf` está archivado y obsoleto. `csrf-csrf` vinculado al contexto
  de sesión previene fijación o reutilización cruzada de tokens CSRF entre sesiones, es
  mantenido activamente, compatible con Express 5, alineado con OWASP y completamente sin
  estado en memoria (preparado para múltiples réplicas tras NGINX).
- **Alternativas descartadas**: `csurf` (archivado con vulnerabilidades históricas);
  tokens CSRF desligados de la sesión; protocolo CSRF artesanal.

### D-06. MFA TOTP obligatorio para roles privilegiados

- **Decisión**: Biblioteca `otpauth` (TypeScript nativo, RFC 6238, `SHA1`, 6 dígitos,
  periodo 30 s, ventana de deriva `window: 1` = ±30 s) con soporte estándar de URI
  `otpauth://`. Secreto TOTP cifrado en reposo en PostgreSQL mediante cifrado autenticado
  AES-256-GCM usando `node:crypto` nativo (`MFA_ENCRYPTION_KEY` de 256 bits por entorno +
  IV aleatorio de 96 bits por registro). Control antirrepetición registrando
  `last_verified_step` de forma transaccional en PostgreSQL para impedir reusar un mismo
  código TOTP.
- **Justificación**: `otpauth` ofrece API estable, mantenimiento activo y cumplimiento
  estricto de RFC 6238 sin fricción de reescrituras mayores. El cifrado autenticado
  nativo protege el secreto en reposo sin criptografía propia.
- **Alternativas descartadas**: `otplib` (reescritura mayor v13 con cambios de ruptura y
  mayor superficie modular innecesaria); `speakeasy` (sin mantenimiento activo);
  almacenar secretos TOTP en texto plano.

### D-07. Protección antiabuso preparada para evolución progresiva a Redis

- **Decisión**: `rate-limiter-flexible` configurado con `RateLimiterPostgres` sobre el
  pool de PostgreSQL en esta etapa, encapsulado detrás de un adaptador mínimo
  `AbuseProtectionStore` que conserva la misma semántica para migrar posteriormente a
  `RateLimiterRedis` sin cambiar reglas de negocio ni contratos HTTP. Para la resolución
  de IP cliente, Express mantiene `trust proxy` deshabilitado por defecto
  (`TRUST_PROXY=false`) en acceso directo (evitando falsificación de `X-Forwarded-For`) y
  solo se habilita con lista/CIDR de proxies confiables detrás de NGINX.
- **Justificación**: Garantiza contadores atómicos y consistentes entre futuras réplicas
  sin estado desde el día uno, sin introducir Redis prematuramente (Principio II).
- **Alternativas descartadas**: `express-rate-limit` con almacén en memoria (rompe con
  múltiples réplicas); implementar contadores SQL manuales propensos a condiciones de
  carrera.

### D-08. Canal sintético controlado de correo electrónico

- **Decisión**: Interfaz mínima `ContactDeliveryPort` (envío de verificación de contacto
  y recuperación) con dos implementaciones concretas:
  1. **Desarrollo / Docker Compose**: SMTP local hacia **Mailpit** (contenedor ligero de
     captura con bandeja web/HTTP, cero correos salientes reales) usando `nodemailer`.
  2. **Pruebas automatizadas (`NODE_ENV=test`)**: Adaptador determinista en
     PostgreSQL/memoria controlada de prueba (`SyntheticOutbox`) que captura mensajes y
     permite aserciones reproducibles en Vitest, Supertest y Playwright.
- **Justificación**: Cumple estrictamente el uso exclusivo de datos sintéticos y pruebas
  deterministas sin proveedores externos de correo ni fugas de datos reales.
- **Alternativas descartadas**: Proveedores SMTP/transaccionales externos reales (riesgo
  de datos reales y pruebas no reproducibles).

### D-09. Autorización RBAC + por objeto y separación cuenta digital / registro hospitalario

- **Decisión**: Middleware declarativo en Express (`requireSession`, `requireMfa`,
  `requirePermission(resource, action)`) complementado con verificación de titularidad
  por objeto en la capa de dominio. Denegación por defecto si falta permiso explícito.
  Tablas independientes `digital_accounts` y `hospital_records` vinculables solo por
  acción autorizada explícita (`account_hospital_links`), prohibiendo autenticación,
  recuperación o vinculación automática por DNI.
- **Justificación**: Cumple `RF-004`, `RF-007` y Principio II (Express como autoridad
  única) sin introducir motores externos de políticas complejos.
- **Alternativas descartadas**: Motores de políticas externos tipo OPA/Casbin en esta
  etapa (sobreingeniería para el catálogo acotado de roles del HRA).

### D-10. Aprovisionamiento inicial seguro de administradores y recuperación MFA

- **Decisión**:
  - **Bootstrap administrativo**: Script CLI idempotente (`apps/api/src/cli/bootstrap-admin.ts`
    invocable por `npm` / PowerShell) alimentado exclusivamente por variables de entorno
    temporales (`BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, sintéticos). Crea la
    cuenta `ADMIN_SEGURIDAD` verificada con `mfa_status = REQUIRED_UNCONFIGURED`,
    obligando a enrolar TOTP en el primer inicio de sesión antes de habilitar acciones
    privilegiadas. Sin credenciales embebidas en código ni migraciones.
  - **Recuperación por pérdida de MFA**: Prohibida la auto-omisión y la recuperación por
    DNI. Un segundo administrador con rol `ADMIN_SEGURIDAD` y sesión `MFA_VERIFIED`
    ejecuta el restablecimiento controlado y auditado (motivo obligatorio, prohibición de
    auto-restablecimiento web, revocación inmediata de todas las sesiones del afectado,
    eliminación del secreto anterior y transición a `REQUIRED_UNCONFIGURED`). Como
    respaldo de contingencia si se pierde el último administrador en entorno controlado,
    un comando CLI local auditable (`reset-admin-mfa`) ejecuta la misma transición
    transaccional exigiendo motivo y generando evento de auditoría.
- **Justificación**: Satisface `FR-010`, cero secretos en repositorio y mínimo
  privilegio sin puertas traseras.

### D-11. Observabilidad, correlación y auditoría inmutable

- **Decisión**: `pino` + `pino-http` con redacción estricta de campos sensibles
  (`password`, `token`, `code`, `secret`, `cookie`, `authorization`) y propagación de
  `correlationId` (UUIDv4 aceptado desde cabecera `X-Correlation-Id` válida o generado en
  Express) mediante `AsyncLocalStorage` nativo de Node.js. Inmutabilidad de
  `security_audit_logs` reforzada por doble vía: repositorio *append-only* en Express y
  trigger de PostgreSQL que rechaza `UPDATE` y `DELETE` sobre la tabla de auditoría.
- **Justificación**: Garantiza `FR-014` y `FR-015` (incluyendo identificador de
  correlación D4) y facilita diagnóstico futuro detrás de NGINX con dos réplicas.

### D-12. Frontend, validación de contratos, pruebas y CI/CD proporcional

- **Decisión**:
  - **Frontend**: React 19 + Vite + TypeScript + Tailwind CSS v4 (`@tailwindcss/vite`),
    enrutamiento con `react-router`, validación con `zod`, semántica HTML y gestión de
    foco/anuncios accesibles para conformidad **WCAG 2.2 AA**.
  - **Validación y cabeceras API**: `zod` para validación en fronteras, `helmet` para
    cabeceras de seguridad HTTP y contrato **OpenAPI 3.1** validado en pruebas.
  - **Pruebas**: Vitest (unitarias/integración), Supertest (HTTP, contratos, seguridad,
    concurrencia y transacciones sobre PostgreSQL real) y Playwright + `@axe-core/playwright`
    (E2E y accesibilidad WCAG 2.2 AA).
  - **Operación y CI/CD**: Docker Compose (PostgreSQL + Mailpit), scripts PowerShell para
    entorno Windows y GitHub Actions con ejecución proporcional al tipo de cambio (solo
    checks documentales en PRs de documentación; suite completa de lint, tipado, build,
    migraciones y pruebas en PRs con código).

## 2. Parámetros Canónicos de Seguridad (Fuente Única)

Los valores siguientes definen la línea base verificable de `SPEC-001` y son
configurables por variables de entorno con estos valores por defecto seguros:

| Categoría | Parámetro | Valor por defecto | Referencia SPEC-001 |
| --- | --- | --- | --- |
| Credenciales | Política de contraseña | Mín. 12 caracteres, máx. 128, al menos 1 mayúscula, 1 minúscula y 1 dígito/símbolo; rechaza coincidencia con correo o DNI | FR-001, FR-004 |
| Credenciales | Argon2id (`memoryCost`, `timeCost`, `parallelism`) | `19456` KiB (19 MiB), `2` iteraciones, paralelismo `1` (OWASP) | FR-005 |
| Verificación de contacto | Formato y vigencia de confirmación | Token opaco 32 bytes (hash SHA-256 en BD), un solo uso, vigencia **30 minutos** | FR-001, FR-002 |
| Recuperación de acceso | Formato y vigencia de confirmación | Token opaco 32 bytes (hash SHA-256 en BD), un solo uso, vigencia **15 minutos** | FR-013 |
| Sesiones estándar | Expiración por inactividad / máxima absoluta | **30 minutos** inactividad / **8 horas** absoluta | FR-007, FR-008 |
| Sesiones privilegiadas (`MFA_VERIFIED`) | Expiración por inactividad / máxima absoluta | **15 minutos** inactividad / **4 horas** absoluta | FR-008, FR-009 |
| Pre-sesión MFA (`MFA_PENDING`) | Vigencia máxima | **5 minutos** (solo permite enrolamiento/verificación MFA y logout) | FR-009, FR-010 |
| MFA TOTP | Algoritmo, dígitos, periodo y tolerancia | RFC 6238, SHA-1, **6 dígitos**, **30 segundos**, ventana `±1` paso (antirrepetición estricta) | FR-009, FR-010 |
| Antiabuso: inicio de sesión | Umbral y bloqueo temporal (por cuenta/IP) | Al alcanzar **5** fallos en **15 min** → bloqueo **15 min** | FR-006, SC-007 |
| Antiabuso: registro / verificación | Umbral y bloqueo temporal | Al alcanzar **5** intentos fallidos o reenvíos en **15 min** → bloqueo **15 min** | FR-006, SC-007 |
| Antiabuso: verificación MFA | Umbral y bloqueo temporal | Al alcanzar **5** fallos en **10 min** → bloqueo **15 min** e invalidación de pre-sesión | FR-006, FR-009, SC-007 |
| Antiabuso: recuperación | Umbral y bloqueo temporal | Al alcanzar **3** solicitudes o **5** confirmaciones fallidas en **15 min** → bloqueo **15 min** (respuesta no enumeradora preservada) | FR-006, FR-013, SC-006, SC-007 |
| Auditoría | Correlación y retención mínima en evaluación | `X-Correlation-Id` UUIDv4 obligatorio; tabla append-only sin `UPDATE`/`DELETE` | FR-014, FR-015, SC-008 |
| Datos sintéticos | Restricción de entorno | Dominio de prueba sintético (`*.synthetic.hra.local`) y prefijo de DNI sintético validados en semillas y pruebas | FR-016 |
