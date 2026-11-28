# Modelo de Datos: SPEC-001 — Acceso seguro y roles

**Feature**: [spec.md](spec.md) | **Plan**: [plan.md](plan.md) | **Decisiones y parámetros**: [research.md](research.md)

Este documento define las entidades relacionales en PostgreSQL (gestionadas con Prisma 7
y `@prisma/adapter-pg`), sus restricciones de integridad, transiciones de estado y
fronteras transaccionales/idempotentes. Los valores numéricos de vigencias y umbrales se
mantienen únicamente en [research.md](research.md#2-parámetros-canónicos-de-seguridad-fuente-única).

## 1. Principios Estructurales del Esquema

- **Autoridad única**: Solo el backend Express accede y escribe en estas tablas.
- **Separación de identidad**: `digital_accounts` y `hospital_records` son entidades
  independientes; ninguna clave foránea obligatoria ni regla automática las enlaza por
  coincidencia de DNI (`FR-003`, `FR-004`).
- **Cero secretos en texto plano**: Contraseñas en Argon2id (PHC), tokens opacos en hash
  SHA-256 y secretos TOTP cifrados con AES-256-GCM.
- **Inmutabilidad de auditoría**: `security_audit_logs` es *append-only* mediante
  trigger PostgreSQL que rechaza `UPDATE` y `DELETE`.
- **Preparación para réplicas sin estado**: Sesiones, desafíos MFA, claves de
  idempotencia y contadores antiabuso residen en PostgreSQL (nunca en memoria local).

## 2. Entidades, Campos y Restricciones

### 2.1 `digital_accounts` (Cuenta Digital)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador único de cuenta digital |
| `email` | VARCHAR(254) | NOT NULL, UNIQUE (insensible a mayúsculas, índice `LOWER(email)`) | Canal de contacto único normalizado (sintético en evaluación) |
| `password_hash` | TEXT | NOT NULL | Hash Argon2id PHC (`research.md` D-03) |
| `status` | `AccountStatus` | NOT NULL, DEFAULT `PENDING_VERIFICATION` | `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED` |
| `contact_verified_at` | TIMESTAMPTZ | NULL | Instante de verificación exitosa de contacto |
| `mfa_status` | `MfaStatus` | NOT NULL, DEFAULT `NOT_REQUIRED` | `NOT_REQUIRED`, `REQUIRED_UNCONFIGURED`, `ENROLLMENT_PENDING`, `ENABLED` |
| `created_at` | TIMESTAMPTZ | NOT NULL | Fecha de creación |
| `updated_at` | TIMESTAMPTZ | NOT NULL | Última modificación |

### 2.2 `hospital_records` (Registro Hospitalario del HRA)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador del registro hospitalario HRA |
| `synthetic_dni` | VARCHAR(16) | NOT NULL, UNIQUE | DNI sintético administrativo (nunca credencial de acceso, `FR-004`) |
| `hra_history_code` | VARCHAR(32) | NOT NULL, UNIQUE | Código administrativo sintético del HRA |
| `full_name` | VARCHAR(160) | NOT NULL | Nombre sintético de la persona registrada en el HRA |
| `is_synthetic` | BOOLEAN | NOT NULL, DEFAULT `true` | Marca de resguardo para datos sintéticos (`FR-016`) |
| `created_at` | TIMESTAMPTZ | NOT NULL | Fecha de registro |

### 2.3 `account_hospital_links` (Vinculación Explícita Autorizada)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador de vínculo |
| `account_id` | UUID | NOT NULL, UNIQUE, FK → `digital_accounts.id` | Cuenta digital verificada |
| `hospital_record_id` | UUID | NOT NULL, UNIQUE, FK → `hospital_records.id` | Registro hospitalario del HRA |
| `linked_by_account_id` | UUID | NOT NULL, FK → `digital_accounts.id` | Personal `ADMISION_HRA` o `ADMIN_SEGURIDAD` que autorizó el vínculo |
| `reason` | VARCHAR(255) | NOT NULL | Sustento administrativo de verificación |
| `linked_at` | TIMESTAMPTZ | NOT NULL | Fecha de vinculación |

### 2.4 `roles`, `permissions`, `role_permissions` y `account_roles` (RBAC HRA)

- **`roles`**: `id` (UUID PK), `code` (UNIQUE: `PACIENTE`, `ADMISION_HRA`,
  `ADMIN_SEGURIDAD`), `description` (TEXT), `is_privileged` (BOOLEAN NOT NULL).
- **`permissions`**: `id` (UUID PK), `resource` (VARCHAR(64) NOT NULL), `action`
  (VARCHAR(64) NOT NULL), restricción `UNIQUE(resource, action)`.
  - Catálogo inicial exclusivo del HRA (cero permisos sobre hospitales remitentes):
    - `digital_account`: `read_own`, `manage_status`
    - `session`: `manage_own`
    - `role_assignment`: `manage`
    - `mfa`: `reset_other`
    - `security_audit`: `read`
    - `hospital_record`: `read_own_linked`, `link_account`
- **`role_permissions`**: `role_id` (FK → `roles.id`), `permission_id` (FK →
  `permissions.id`), PK compuesta `(role_id, permission_id)`.
- **`account_roles`**: `account_id` (FK → `digital_accounts.id`), `role_id` (FK →
  `roles.id`), `assigned_by_account_id` (UUID NULL, FK → `digital_accounts.id`),
  `assigned_at` (TIMESTAMPTZ NOT NULL), PK compuesta `(account_id, role_id)`.
- **Regla de privilegio**: Si una cuenta posee al menos un rol con `is_privileged = true`,
  `mfa_status` NO PUEDE permanecer en `NOT_REQUIRED` (transiciona automáticamente a
  `REQUIRED_UNCONFIGURED` si no estaba `ENABLED`).

### 2.5 `mfa_factors` (Factor TOTP Cifrado)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador del factor MFA |
| `account_id` | UUID | NOT NULL, UNIQUE, FK → `digital_accounts.id` | Cuenta propietaria |
| `secret_ciphertext` | BYTEA | NOT NULL | Secreto TOTP cifrado con AES-256-GCM |
| `secret_iv` | BYTEA | NOT NULL | IV aleatorio de 96 bits |
| `secret_auth_tag` | BYTEA | NOT NULL | Etiqueta de autenticación GCM |
| `key_version` | SMALLINT | NOT NULL, DEFAULT `1` | Versión de clave para rotación futura |
| `last_verified_step` | BIGINT | NULL | Último paso de 30 s aceptado (antirrepetición RFC 6238) |
| `enrolled_at` | TIMESTAMPTZ | NULL | Instante de confirmación inicial |
| `updated_at` | TIMESTAMPTZ | NOT NULL | Última actualización |

### 2.6 `sessions` (Sesiones Revocables)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador interno de sesión |
| `account_id` | UUID | NOT NULL, FK → `digital_accounts.id`, INDEX | Cuenta autenticada |
| `token_hash` | CHAR(64) | NOT NULL, UNIQUE | SHA-256 hexadecimal del token opaco de cookie |
| `auth_level` | `AuthLevel` | NOT NULL | `STANDARD`, `MFA_PENDING`, `MFA_VERIFIED` |
| `status` | `SessionStatus` | NOT NULL, DEFAULT `ACTIVE` | `ACTIVE`, `LOGGED_OUT`, `EXPIRED`, `REVOKED` |
| `created_at` | TIMESTAMPTZ | NOT NULL | Inicio de sesión |
| `last_activity_at` | TIMESTAMPTZ | NOT NULL | Última petición válida |
| `idle_expires_at` | TIMESTAMPTZ | NOT NULL | Vencimiento por inactividad |
| `absolute_expires_at` | TIMESTAMPTZ | NOT NULL | Vencimiento máximo absoluto |
| `revoked_at` | TIMESTAMPTZ | NULL | Instante de cierre o revocación |
| `revoked_reason` | VARCHAR(64) | NULL | `USER_LOGOUT`, `PASSWORD_RECOVERY`, `ROLE_CHANGED`, `ACCOUNT_SUSPENDED`, `ACCOUNT_DEACTIVATED`, `MFA_RESET`, `MFA_UPGRADE_ROTATION`, `ABUSE_LOCKOUT` |
| `ip_address` | INET | NULL | IP del cliente (socket directo con `trust proxy` deshabilitado; cabecera reenviada solo detrás de proxies confiables) |
| `user_agent` | VARCHAR(255) | NULL | Agente resumido |

- **Índice compuesto**: `(account_id, status)` para revocación masiva atómica.

### 2.7 `one_time_tokens` (Verificación de Contacto y Recuperación)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador del token |
| `account_id` | UUID | NOT NULL, FK → `digital_accounts.id`, INDEX | Cuenta destinataria |
| `purpose` | `TokenPurpose` | NOT NULL | `CONTACT_VERIFICATION`, `PASSWORD_RECOVERY` |
| `token_hash` | CHAR(64) | NOT NULL, UNIQUE | Hash SHA-256 del token opaco de un solo uso |
| `expires_at` | TIMESTAMPTZ | NOT NULL | Fecha límite de vigencia (`research.md` §2) |
| `consumed_at` | TIMESTAMPTZ | NULL | Marca de consumo único |
| `invalidated_at` | TIMESTAMPTZ | NULL | Invalidado al emitir uno más reciente o completar otro flujo |
| `created_at` | TIMESTAMPTZ | NOT NULL | Fecha de emisión |

### 2.8 `security_audit_logs` (Auditoría Inmutable)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador único del evento |
| `occurred_at` | TIMESTAMPTZ | NOT NULL, DEFAULT `NOW()`, INDEX | Fecha y hora UTC del evento |
| `correlation_id` | UUID | NOT NULL, INDEX | Identificador de correlación de la petición (`FR-015`, D4) |
| `actor_account_id` | UUID | NULL, FK → `digital_accounts.id`, INDEX | Cuenta actora (`NULL` si intento no autenticado) |
| `action` | `AuditAction` | NOT NULL, INDEX | Código tipado de acción sensible (`FR-014`) |
| `target_resource` | VARCHAR(64) | NOT NULL | Tipo de recurso afectado (`digital_account`, `session`, `mfa`, `role_assignment`, `hospital_record`, `security_audit`) |
| `target_id` | VARCHAR(64) | NULL | Identificador del recurso afectado (nunca secretos ni credenciales) |
| `outcome` | `AuditOutcome` | NOT NULL, INDEX | `SUCCESS`, `DENIED`, `FAILED`, `BLOCKED` |
| `reason_code` | VARCHAR(64) | NULL | Motivo estructurado seguro (p. ej. `INVALID_CREDENTIALS`, `DNI_ONLY_REJECTED`, `MFA_REQUIRED`, `ABUSE_THRESHOLD_REACHED`) |
| `ip_address` | INET | NULL | Origen de red |
| `metadata` | JSONB | NOT NULL, DEFAULT `'{}'` | Metadatos no sensibles sanitizados |

- **Valores de `AuditAction`**: `ACCOUNT_REGISTERED`, `CONTACT_VERIFICATION_SENT`,
  `CONTACT_VERIFIED`, `CONTACT_VERIFICATION_FAILED`, `LOGIN_SUCCEEDED`, `LOGIN_FAILED`,
  `ABUSE_LIMIT_TRIGGERED`, `MFA_ENROLLMENT_STARTED`, `MFA_ENROLLED`,
  `MFA_VERIFICATION_SUCCEEDED`, `MFA_VERIFICATION_FAILED`, `MFA_RESET_BY_ADMIN`,
  `SESSION_LOGGED_OUT`, `SESSION_EXPIRED`, `SESSIONS_REVOKED`, `RECOVERY_REQUESTED`,
  `RECOVERY_COMPLETED`, `RECOVERY_FAILED`, `AUTHORIZATION_DENIED`,
  `ROLE_ASSIGNMENT_UPDATED`, `ACCOUNT_STATUS_UPDATED`, `HOSPITAL_RECORD_LINKED`,
  `AUDIT_LOG_QUERIED`, `BOOTSTRAP_ADMIN_CREATED`.
- **Trigger PostgreSQL**: `BEFORE UPDATE OR DELETE ON security_audit_logs FOR EACH ROW`
  lanza excepción `RAISE EXCEPTION 'security_audit_logs is append-only'`.

### 2.9 Tablas Operativas de Soporte (Sin Estado Local en Réplicas)

- **`rate_limits`**: Tabla administrada por `RateLimiterPostgres` (`key` VARCHAR(255) PK,
  `points` INTEGER NOT NULL, `expire` BIGINT NULL) para protección antiabuso atómica en
  PostgreSQL.
- **`idempotency_records`**: `idempotency_key` (VARCHAR(128) NOT NULL), `actor_account_id`
  (UUID NOT NULL), `operation` (VARCHAR(64) NOT NULL), `request_hash` (CHAR(64) NOT NULL),
  `response_status` (SMALLINT NOT NULL), `response_body` (JSONB NOT NULL), `expires_at`
  (TIMESTAMPTZ NOT NULL), PK `(actor_account_id, operation, idempotency_key)`. Garantiza
  idempotencia en mutaciones administrativas ante reintentos o balanceo futuro.
- **`synthetic_outbox`** *(solo entornos `development`/`test`)*: `id` (UUID PK),
  `recipient_email` (VARCHAR(254)), `purpose` (`TokenPurpose`), `subject` (VARCHAR(160)),
  `payload` (JSONB), `correlation_id` (UUID), `created_at` (TIMESTAMPTZ) para pruebas
  reproducibles del canal sintético.

## 3. Transiciones de Estado Clave

```text
Cuenta Digital (status):
  PENDING_VERIFICATION --[verify-contact válido]--> ACTIVE
  ACTIVE               --[admin suspend]-->         SUSPENDED   (revoca sesiones)
  ACTIVE / SUSPENDED   --[admin deactivate]-->      DEACTIVATED (revoca sesiones)
  SUSPENDED            --[admin reactivate]-->      ACTIVE

MFA (mfa_status en cuentas con rol privilegiado):
  REQUIRED_UNCONFIGURED --[mfa/enroll/start]-->   ENROLLMENT_PENDING
  ENROLLMENT_PENDING    --[mfa/enroll/confirm]--> ENABLED
  ENABLED / ENROLLMENT_PENDING --[admin mfa-reset]--> REQUIRED_UNCONFIGURED (revoca sesiones)

Sesión (auth_level / status):
  login estándar     -> ACTIVE (STANDARD)
  login privilegiado -> ACTIVE (MFA_PENDING) --[mfa/verify o enroll/confirm]-->
                        REVOKED (MFA_UPGRADE_ROTATION) + nueva ACTIVE (MFA_VERIFIED)
  logout / expiry / revocación -> LOGGED_OUT | EXPIRED | REVOKED (irreversible)
```

## 4. Transacciones ACID, Auditoría ante Rollback e Idempotencia

**Persistencia garantizada de auditoría**:

- **Operaciones exitosas (`SUCCESS`)**: El registro en `security_audit_logs` se inserta
  **dentro** de la misma transacción ACID de negocio (`prisma.$transaction`) para asegurar
  atomicidad (ningún cambio de estado persiste sin auditoría).
- **Operaciones rechazadas, fallidas o revertidas (`FAILED`, `DENIED`, `BLOCKED`)**: La
  inserción en `security_audit_logs` DEBE ejecutarse en una **operación/transacción
  independiente fuera de la transacción de negocio revertida** (tras capturar el error o
  rechazo y antes de responder al cliente, conservando el mismo `correlation_id`). Así, un
  `ROLLBACK` de negocio nunca descarta ni pierde la evidencia de auditoría (`FR-014`,
  `FR-015`, `SC-008`).

Todas las mutaciones críticas se ejecutan dentro de `prisma.$transaction`:

1. **Verificación de contacto (`FR-002`, US1 esc. 3)**: Actualización condicional atómica
   del token (`consumed_at IS NULL AND invalidated_at IS NULL AND expires_at > NOW()`).
   Solo si la cuenta está en `PENDING_VERIFICATION` se actualiza a `ACTIVE`, se asigna el
   rol `PACIENTE` y se inserta `CONTACT_VERIFIED` dentro de la transacción; si el token ya
   fue consumido, expiró o la cuenta ya estaba `ACTIVE`, la transacción de negocio se
   revierte sin alterar la cuenta activada y `CONTACT_VERIFICATION_FAILED` se persiste en
   la escritura independiente de auditoría.
2. **Confirmación de recuperación (`FR-013`, `FR-008`)**: Consume el token de forma
   atómica, actualiza `password_hash`, invalida cualquier otro token de recuperación
   pendiente, revoca todas las sesiones `ACTIVE` de la cuenta (`PASSWORD_RECOVERY`) y
   registra `RECOVERY_COMPLETED` + `SESSIONS_REVOKED` en la misma transacción.
3. **Verificación y enrolamiento MFA (`FR-009`, `FR-010`)**: Verifica paso TOTP con
   bloqueo de fila (`SELECT ... FOR UPDATE` sobre `mfa_factors`), exige
   `last_verified_step IS NULL OR currentStep > last_verified_step`, actualiza el paso,
   rota la pre-sesión `MFA_PENDING` a una nueva sesión `MFA_VERIFIED` y audita el evento.
4. **Cambios de roles, estado de cuenta, reset MFA y vínculo hospitalario (`FR-004`,
   `FR-010`, `FR-011`)**: Ejecutan verificación de `Idempotency-Key` (si se provee,
   devolviendo el mismo resultado ante reintentos con idéntico `request_hash` o conflicto
   `409` si el payload difiere), verifican prohibición de autoescalación/auto-reset,
   aplican el cambio, revocan sesiones afectadas y registran la auditoría dentro de una
   única transacción ACID.
