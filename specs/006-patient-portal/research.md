# Research — SPEC-006 (Portal integral del paciente del HRA y acceso asistido)

**Branch**: `006-patient-portal` · **Date**: 2026-11-30 (America/Lima) · **Spec**: [SPEC-006](spec.md)

## R01. Arquitectura del portal unificado, autorización y lectura coherente (`OBS-006-04`)

**Decisión.** Incorporar la vista unificada `/mi-portal` en React y un único endpoint agregado de solo lectura `GET /api/v1/patient-portal/summary` dentro del monolito modular Express/PostgreSQL. Todos los flujos transaccionales de catálogos, disponibilidad, citas, tickets, conformidades y referencias continúan invocando sin duplicación las rutas y servicios ya integrados de `SPEC-001`–`SPEC-005`.

**Autorización estricta sin ampliación de permisos (`OBS-006-04`).**
1. Dado que `digital_account:read_own` también está asignado a `ADMISION_HRA` y `ADMIN_SEGURIDAD`, `GET /api/v1/patient-portal/summary` exige **explícitamente** el rol `PACIENTE` activo en `account_roles`, sesión `STANDARD` vigente, cuenta `ACTIVE` y `contact_verified_at IS NOT NULL`. Toda cuenta laboral (`ADMISION_HRA`, `ADMIN_SEGURIDAD`) recibe `403 FORBIDDEN`.
2. El endpoint comprueba los permisos específicos de cada recurso proyectado dentro de la transacción (`authorizeInTransaction`):
   - Siempre: `digital_account:read_own` y `notification_consent:read_own`.
   - Cuando existe vínculo vigente (`account_hospital_links` + `hospitalRecord.isSynthetic = true` + establecimiento singleton HRA): exige adicionalmente `hospital_record:read_own_linked`, `appointment:read_own` y `referral:read_own`. Si cualquiera de estos permisos ha sido revocado, la operación falla cerrado con `403 FORBIDDEN`; nunca amplía permisos respecto de los servicios originales de `SPEC-001`, `SPEC-004` y `SPEC-005`.
3. **Reutilización de proyecciones y conciliación de `SPEC-004`/`SPEC-005`**:
   - Para citas propias reutiliza la lógica y proyección de `SPEC-004` (excluyendo datos laborales y reflejando `impactPending` desde `appointment_impacts`).
   - Para referencias propias reutiliza exactamente `inspectReferralScheduling(tx, referralId)` y las reglas de `projectOwn` (`referral-own.service.ts`): cuando `state.pending || state.inconsistent`, la referencia se proyecta con `programming = 'PENDING_VERIFICATION'`, `appointmentId = null` y `ticketId = null`.
   - La misma semántica gobierna los contadores del resumen: `acceptedWithoutAppointmentCount` cuenta únicamente referencias `ACCEPTED` con `!state.pending && !state.inconsistent` y sin cita no cancelada; las referencias con evidencia pendiente o incompatible se contabilizan aparte en `pendingVerificationReferralsCount` y nunca se presentan como confirmadas ni como sin cita.
4. **Lectura coherente por instantánea (`REPEATABLE READ`)**:
   - No se asume que `READ COMMITTED` ofrezca una instantánea estable entre múltiples consultas.
   - `GET /api/v1/patient-portal/summary` ejecuta la lectura en una transacción PostgreSQL con nivel de aislamiento **`REPEATABLE READ`** (`Prisma.TransactionIsolationLevel.RepeatableRead`), tomando la instantánea única tras la verificación inicial de autorización y reintentando de forma acotada (máximo 1 reintento) únicamente ante error de serialización `40001`/`P2034` si la cuenta se actualizó concurrentemente. Así el perfil, el estado SIS, el consentimiento, las citas, las referencias y todos los contadores reflejan exactamente un mismo punto en el tiempo.

**Alternativas descartadas.**
- *Autorizar solo por `digital_account:read_own`*: abriría el portal del paciente a cuentas laborales.
- *Lecturas independientes en `READ COMMITTED`*: podría mostrar contadores incongruentes con las listas previas ante concurrencia.
- *Duplicar rutas de citas/referencias bajo `/patient-portal/*` o sobrecargar `/auth/me`*: violaría Constitución V y acoplaría sesión con negocio.

## R02. Autoridad única de elegibilidad SIS, transiciones deterministas y concurrencia (`OBS-006-02`, `OBS-006-06`, `F-07`)

**Decisión.** Conservar el modelo Prisma `DemoEligibility` (tabla física `appointment_demo_eligibility`, migración `0007_appointment_demo_eligibility`) como única fuente de verdad de elegibilidad SIS, consultada con el mismo predicado de `demo-eligibility.ts` (`patient_id = $id AND modality = 'SIS' AND valid_from <= $now AND (valid_until IS NULL OR $now < valid_until)`):
- Decisión `ELIGIBLE` vigente → `SIS_SIMULATED_ELIGIBLE` («SIS simulado elegible»).
- Ausencia de evidencia `SIS` vigente → `SIS_UNVERIFIED` («Estado SIS no verificado»).
- Decisión `INELIGIBLE` vigente → `SIS_SIMULATED_INELIGIBLE` («No elegible en entorno sintético»).

**Reglas deterministas de transición (cero actualización in-place, cero borrado físico).**
1. **Sin cambios efectivos / transición equivalente**: si el estado destino coincide con el estado derivado vigente en `now`, no se toca `appointment_demo_eligibility`. Si tampoco cambia `fullName`, la corrección se rechaza con `400 NO_EFFECTIVE_CHANGE`.
2. **Períodos futuros incompatibles**: si existe cualquier fila `modality = 'SIS'` con `valid_from > now`, se rechaza con `409 COVERAGE_PERIOD_CONFLICT` sin modificar ninguna fila (evitando solapamientos con `[now, NULL)`).
3. **Reloj coincidente (`valid_from = now`)**: si existe una fila `SIS` vigente con `valid_from = now` y se solicita cambiar la cobertura SIS, se rechaza determinísticamente con `409 COVERAGE_PERIOD_CONFLICT` (no se actualiza `decision` in-place ni se elimina la fila histórica, respetando estrictamente `CHECK (valid_until > valid_from)` y la inmutabilidad histórica).
4. **Transición válida (`valid_from < now` o ausencia de fila vigente, sin filas futuras)**:
   - Si existe una fila `SIS` vigente con `valid_from < now`, se cierra únicamente su extremo superior mediante `UPDATE appointment_demo_eligibility SET valid_until = $now WHERE id = $activeId`, conservando intactos `decision`, `valid_from` y `fixture_ref`.
   - Si el estado destino es `SIS_SIMULATED_ELIGIBLE` o `SIS_SIMULATED_INELIGIBLE`, se inserta una nueva fila con `modality = 'SIS'`, `decision = 'ELIGIBLE' | 'INELIGIBLE'`, `valid_from = $now`, `valid_until = NULL`, `fixture_ref = 'manual_hra_intake'` (alta) o `'manual_hra_correction'` (corrección).
   - Si el estado destino es `SIS_UNVERIFIED`, únicamente se cierra la fila vigente sin insertar una nueva.
5. **Aislamiento garantizado**: nunca se lee para mutar ni se modifica ninguna fila `PARTICULAR` ni `REFERRED`, ni se alteran retrospectivamente citas, tickets o referencias consolidadas.

**Orden de bloqueos compatible con `appointment-transaction.ts` y reloj autoritativo (`OBS-006-06`).**
- `runAppointmentTransaction` (`appointment-transaction.ts`) adquiere: `pg_advisory_xact_lock` → `authorizeInTransaction` (`digital_accounts` → `sessions`/RBAC) → `lockSchedulingEstablishment(tx)` (`hra_establishment WHERE singleton_key = 1 FOR UPDATE`) → evalúa `now = clock_timestamp()` tras la espera → segunda `authorizeInTransaction(..., () => now)` → `assertDemoEligibility` (`FOR SHARE`).
- `POST /admin/hospital-records` y `PATCH /admin/hospital-records/{recordId}` adoptan exactamente ese mismo orden: `pg_advisory_xact_lock` → `authorizeInTransaction` + `hospital_record_scopes FOR SHARE` → **`lockSchedulingEstablishment(tx)` (`hra_establishment WHERE singleton_key = 1 FOR UPDATE`)** → evalúa reloj autoritativo `now = clock?.() ?? clock_timestamp()` tras la espera → revalida `authorizeInTransaction(..., () => now)` + scope → `hospital_records FOR UPDATE` → `appointment_demo_eligibility (modality='SIS') ORDER BY valid_from ASC, id ASC FOR UPDATE`.
- Esto elimina cualquier posibilidad de deadlock entre reserva SIS y cambio de cobertura SIS, y garantiza determinismo en las dos intercalaciones posibles (reserva primero vs cambio de cobertura primero).

## R03. Registro manual, procedencia original vs corrección y siembra no destructiva (`OBS-006-05`)

**Decisión.** Reutilizar `HospitalRecord` (`hospital_records`) y extenderlo aditivamente en migración `0017` separando explícitamente:
- **Procedencia original inmutable**: `data_source` (`MANUAL_HRA`, `DEMO_SEED`, `LEGACY_PRE_SPEC006`), `data_recorded_at` (instante original) y `created_by_account_id` (`NULL` en registros sembrados o heredados; nunca se inventa un creador histórico).
- **Procedencia de la última corrección**: `last_correction_source` (`NULL` hasta la primera corrección; `'MANUAL_HRA'` tras corrección controlada) y `last_corrected_at` (`NULL` hasta la primera corrección), además de `updated_at` y `version`.

**Backfill por pares exactos y compatibilidad con fixtures heredadas (`OBS-006-05`).**
- En la migración `0017`, la clasificación `DEMO_SEED` aplica exclusivamente a los **pares exactos** `(synthetic_dni, hra_history_code)` de la semilla oficial: `('90000001', 'HRA-SYN-0001')`, `('90000002', 'HRA-SYN-0002')` y `('90000003', 'HRA-SYN-0003')` (nunca combinaciones cruzadas de dos listas `IN`). Todas las demás filas preexistentes se clasifican como `LEGACY_PRE_SPEC006` con `created_by_account_id = NULL`.
- Las restricciones estrictas de formato sintético (`is_synthetic = true`, `synthetic_dni ~ '^9[0-9]{7}$'`, `hra_history_code ~ '^HRA-SYN-[0-9]{4,}$'`, `created_by_account_id IS NOT NULL`) se imponen en PostgreSQL condicionadas a `data_source = 'MANUAL_HRA'` (y en validación Zod de los endpoints de `SPEC-006`). Esto preserva 100 % de compatibilidad con las fixtures heredadas de `SPEC-001`–`005` (`HRA-SYN-PAGE-*`, `HRA-SYN-K6-*`, `HRA-SYN-REFLOAD-*`, `HRA-SYN-999` con `is_synthetic = false` en `referrals-foundation.test.ts`).
- **Siembra no destructiva y compatibilidad con cortes históricos (`synthetic.seed.ts`, `F-01`, `F-03`)**:
  - `synthetic.seed.ts` detecta las capacidades del esquema (`information_schema.columns` sobre `hospital_records.data_source`) para operar sin errores sobre cortes históricos (`0001`–`0002`, `0001`–`0004`, `0001`–`0010`), base integrada (`0001`–`0015`) y base completa (`0001`–`0017`) usando Prisma Client compilado desde `schema.prisma` actualizado.
  - En cortes pre-`0017`, inserta `SYNTHETIC_HOSPITAL_RECORDS` con SQL parametrizado no destructivo sobre columnas legadas (`id`, `synthetic_dni`, `hra_history_code`, `full_name`, `is_synthetic`, `ON CONFLICT (synthetic_dni) DO NOTHING`); desde `0017`, inserta con `data_source = 'DEMO_SEED'` y `ON CONFLICT (synthetic_dni) DO NOTHING`, sin sobrescribir jamás ediciones administrativas ni cobertura SIS.
  - Excluye los 5 permisos nuevos de `SPEC-006` cuando `options.historicalCatalogsOnly === true` o el esquema es anterior a `0017`, conservando los permisos `hospital_record:read_own_linked` y `hospital_record:link_account` de `SPEC-001`.
  - Mantiene estrictamente **0 `digital_accounts`** y **0 `hospital_record_scopes`** en la semilla global (las concesiones individuales se aprovisionan únicamente en fixtures/laboratorios TEST tras existir `0017`, con `createMany({ skipDuplicates: true })` que nunca reactiva `revoked_at IS NOT NULL`).
  - Ajuste quirúrgico en `apps/api/tests/integration/referrals-foundation.test.ts` (`L77`): usar `select: { id: true }` en la consulta previa a `0017` donde solo se consumen identificadores, preservando intactos todos los checksums de `0001`–`0015` y todas las aserciones.

## R04. Seguridad, cuota anti-abuso compartida, prevención de enumeración y privacidad (`OBS-006-07`, `F-05`, `F-06`, `F-09`, `F-10`)

**Decisión.**
1. **Permisos separados, concesiones individuales y frontera estrictamente sintética (`F-03`, `F-06`)**: `ADMISION_HRA` requiere MFA, permiso específico (`hospital_record:create_manual`, `hospital_record:lookup`, `hospital_record:correct`) y concesión individual vigente en `hospital_record_scopes (account_id, establishment_id, action, revoked_at)` (aprovisionada solo en fixtures/laboratorios TEST sin nuevas APIs/UI ni siembra global). Todas las operaciones nuevas de consulta, corrección, historial, resumen y replay filtran explícitamente `is_synthetic = true`: tras validar autorización, cualquier registro heredado con `is_synthetic = false` (fixture negativa) devuelve `404 NOT_FOUND` sin exponerse ni modificarse.
2. **Cuota anti-abuso compartida y resistente a rollback (`F-09`)**:
   - Añadir `'patient_portal'` a `AbuseAuditScope` (`abuse-protection.ts`) coordinado con `ALLOWED_AUDIT_METADATA_SCHEMA.shape.scope` (`audit.repository.ts`), y registrar la política `hospital_record_lookup` reutilizando las variables existentes `ABUSE_REGISTER_THRESHOLD` (por defecto 10 intentos), `ABUSE_REGISTER_WINDOW_MINUTES` (15 min) y `ABUSE_REGISTER_BLOCK_MINUTES` (15 min), sin crear variables nuevas en `.env` (mismo patrón que `referral`).
   - Clave opaca única por actor: `deriveOpaqueLimiterKey('hospital_record_lookup', 'actor:' + accountId, secret)` compartida entre:
     - `POST /api/v1/admin/hospital-records/lookup` (tanto `SYNTHETIC_DNI` como `HRA_HISTORY_CODE`),
     - `GET /api/v1/admin/hospital-records/{recordId}`, y
     - `GET /api/v1/admin/hospital-records/{recordId}/corrections`.
   - El consumo de cuota se ejecuta sobre el pool principal (`db.pool`, fuera de la transacción de negocio) **después** de validar sesión, MFA, permiso y concesión individual, pero **antes** de consultar el registro. Así, una búsqueda sin coincidencia (`404`) o un bloqueo (`429` con cabecera `Retry-After`) jamás revierten el consumo de cuota por rollback, y cada bloqueo emite un único evento `ABUSE_LIMIT_TRIGGERED` sin duplicaciones.
3. **Cursores ligados en historial de correcciones**: `GET /api/v1/admin/hospital-records/{recordId}/corrections` utiliza un cursor opaco firmado con HMAC (mismo patrón de `makeReferralCursor` en `SPEC-005`) ligado a `['hospital-record-corrections', actorAccountId, recordId, establishmentId]`, bajo la cuota compartida `hospital_record_lookup`, impidiendo enumeración o reutilización cruzada de cursores.
4. **Semántica de auditoría de consultas**:
   - Autorizada con coincidencia sintética (`200`): `HOSPITAL_RECORD_LOOKUP` (`outcome: 'SUCCESS'`, `targetId: record.id`, `reasonCode: 'LOOKUP_MATCHED'`, `metadata: { scope: 'patient_portal', lookupKind }`).
   - Autorizada sin coincidencia o sobre fila `is_synthetic = false` (`404`): `HOSPITAL_RECORD_LOOKUP` (`outcome: 'DENIED'`, `targetId: null`, `reasonCode: 'LOOKUP_NOT_FOUND'`, `metadata: { scope: 'patient_portal', lookupKind }`) vía `recordNonSuccessIndependent`.
   - No autorizada (`401`/`403`): `AUTHORIZATION_DENIED` (`outcome: 'DENIED'`, `targetId: null`, `metadata: { scope: 'patient_portal' }`) sin consumir cuota ni filtrar existencia.
   - Bloqueada (`429`): único evento `ABUSE_LIMIT_TRIGGERED` (`outcome: 'BLOCKED'`, `metadata: { scope: 'patient_portal', attempt, threshold, windowMinutes, blockMinutes }`).
5. **Privacidad en logs HTTP, URLs y errores (`F-05`, `F-10`)**:
   - `POST .../lookup` evita DNI en URLs. En `createHttpLogger` (`logger.ts:209`), ampliar la normalización de `req.path` (patrón probado de `referrals`) para truncar `/api/v1/(?:admin/)?hospital-records(?=\/|$)`, evitando que DNI sintéticos, UUIDs malformados o valores sensibles en segmentos de ruta aparezcan en Pino. En rutas con `:recordId`, si el segmento no es UUID válido se rechaza sin copiarlo en `targetId`, logs ni mensajes de error.
   - Ampliar `SENSITIVE_FIELD_NAMES` y `CONFIDENTIAL_KEY_PATTERN` (coincidencia exacta) en `logger.ts` para redactar `fullName`, `full_name`, `previousFullName`, `previous_full_name`, `newFullName`, `new_full_name` y `value` (acotando `value` a coincidencia exacta `^value$` sin agregarla a `SECRET_SUBSTRING_KEY_PATTERN`), preservando las reglas de `dni`/`syntheticDni` existentes.
   - `security_audit_logs` nunca almacena DNI, nombres completos, valores anteriores/nuevos ni texto libre. Se reutiliza el patrón de regresión de privacidad de `SPEC-005` (`referrals-privacy.test.ts` + `observability.unit.test.ts`).

## R05. Idempotencia transaccional obligatoria, consentimiento opt-in y frontera `SPEC-007` (`OBS-006-08`, `F-09`)

**Decisión.**
1. **`Idempotency-Key` obligatoria (`required: true`) mediante primitivas transaccionales (`F-09`)**: las 3 escrituras de `SPEC-006` (`POST /admin/hospital-records`, `PATCH /admin/hospital-records/{recordId}` y `PUT /patient-portal/notification-consent`) reutilizan directamente las primitivas transaccionales existentes (`parseRequiredIdempotencyKey`, `deriveAdvisoryLockKey`, `computeIdempotencyRequestHash`, `assertNoSecretsInIdempotentResponse`, mismo patrón de `appointment-transaction.ts`) dentro de la transacción de servicio, **sin** depender de `idempotencyMiddleware` genérico para no alterar el orden de bloqueos ni omitir la revalidación post-espera antes del replay.
   - Ausencia o formato inválido de `Idempotency-Key` → `400 INVALID_IDEMPOTENCY_KEY` (código real de `parseRequiredIdempotencyKey`, conservando intactos `MISSING_IDEMPOTENCY_KEY`/`INVALID_IDEMPOTENCY_KEY` de `idempotencyMiddleware` en `SPEC-001`–`003`).
   - Replay equivalente tras revalidación de autorización, MFA, ámbito/concesión y `is_synthetic = true` (cuando aplica) → `201`/`200` + `Idempotency-Replayed: true`.
   - Misma clave con payload distinto → `409 IDEMPOTENCY_CONFLICT`.
2. **Validación estricta de `consentVersion` controlada por el servidor**: constante autoritativa `CURRENT_NOTIFICATION_CONSENT_VERSION = 'optin-v1'` (en OpenAPI `const: optin-v1` y en Zod `z.literal('optin-v1')`). Cualquier otro valor que cumpla un patrón genérico se rechaza con `400 VALIDATION_ERROR`.
3. **Semántica de otorgamiento repetido y revocación repetida**:
   - Con misma `Idempotency-Key` y mismo payload → replay idempotente (`200`, `Idempotency-Replayed: true`).
   - Con nueva `Idempotency-Key`, `expectedVersion` coincidente y mismo estado `granted` vigente (no-op) → `200` devolviendo la proyección actual intacta, **sin incrementar `version`**, **sin insertar fila duplicada en `patient_notification_consent_events`** y **sin emitir un nuevo evento `NOTIFICATION_CONSENT_UPDATED` de éxito** (registrando en el recibo idempotente el estado sin cambios para responder congruentemente ante reintentos de esa clave).
   - Con `expectedVersion` obsoleta → `409 VERSION_CONFLICT`.
4. **Frontera con `SPEC-007`**: `deliveryActive` es siempre `false` en `SPEC-006` con cero envíos administrativos. Antes de despachar cualquier aviso futuro, `SPEC-007` deberá revalidar en PostgreSQL que `patient_notification_consents.granted = true`, `digital_accounts.status = 'ACTIVE'` y `digital_accounts.contact_verified_at IS NOT NULL`.

## R06. Evaluación de `SC-001` y riesgos residuales preservados

- **Método reproducible para `SC-001` (< 15 s)**: distingue por separado `T_http_summary` (p95 < 500 ms en laboratorio) y `T_portal_ready` (< 2 000 ms en Playwright) de `T_humano_SC001` (< 15 s medido con cronómetro en la única revisión humana compacta al cierre de Implement en escritorio y 360 CSS px con teclado y Narrador, sin ingresar UUID).
- **Riesgos residuales preservados**:
  - **Prisma–Effect (`GHSA-7589-6fvf-x4pw`)**: 3 avisos altos transitivos en `prisma → @prisma/config → effect 3.20.0` (sin modificar `package-lock.json` ni considerarlo cerrado).
  - **Contienda extrema de `SPEC-005`**: p95 de 12 301,73 ms bajo barrera de 100 solicitudes concurrentes diferido a `SPEC-009` (perfil normal D4 conservado en 360,76 ms < 1 500 ms).
  - **Mejoras de usabilidad de `SPEC-005`**: `OBS-005-12` a `OBS-005-15` fuera del alcance de `SPEC-006`.
  - **Advertencia Node.js 20 en GitHub Actions**: presente en `actions/checkout@v4` y `actions/setup-node@v4`.
  - **Fuentes históricas externas (`OBS-006-03`)**: DOCX originales de D1–D5 no residentes en el árbol local.
