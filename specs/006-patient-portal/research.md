# Research — SPEC-006 (Portal integral del paciente del HRA y acceso asistido)

**Branch**: `006-patient-portal` · **Date**: 2026-11-30 (America/Lima) · **Spec**: [SPEC-006](spec.md)

## R01. Arquitectura del portal unificado y lectura agregada mínima

**Decisión.** Incorporar la vista unificada `/mi-portal` en React y un único endpoint agregado de solo lectura `GET /api/v1/patient-portal/summary` dentro del monolito modular Express/PostgreSQL. Todos los flujos transaccionales de catálogos, disponibilidad, citas, tickets, conformidades y referencias continúan invocando sin duplicación las rutas y servicios ya integrados de `SPEC-001`–`SPEC-005`.

**Justificación.** En la línea base (`4f0b9f4`), el paciente autenticado tiene vistas dispersas (`/login`, `/my-hospital-record`, `/catalogos`, `/disponibilidad`, `/reservar`, `/mis-citas`, `/mis-referencias`) y `/my-hospital-record` obliga a introducir manualmente un UUID para consultar `GET /api/v1/hospital-records/{recordId}`. Una operación agregada de solo lectura autorizada por sesión propia (`digital_account:read_own`) elimina cualquier entrada manual de UUID en recorridos del titular, resuelve en una única transacción de lectura coherente el vínculo vigente, la derivación SIS, la procedencia/momento, el estado de consentimiento opt-in y un resumen compacto de citas/afectaciones/referencias, y respalda directamente `SC-001` (< 15 s) sin duplicar lógica de negocio.

**Alternativas descartadas.**
- *Orquestar 6–7 llamadas paralelas desde el navegador y exigir el UUID del registro*: incrementa latencia, rompe `FR-002` y obliga a exponer o memorizar identificadores internos.
- *Duplicar rutas de citas o referencias bajo `/patient-portal/*`*: violaría Constitución V (simplicidad) y el mandato de reutilización estricta de `SPEC-004`/`SPEC-005`.
- *Modificar `/auth/me` con agregados de citas y referencias*: sobrecargaría la verificación de sesión ejecutada en cada cambio de ruta y acoplaría autenticación con consultas de negocio.

## R02. Autoridad única de elegibilidad SIS (`OBS-006-02`)

**Decisión.** Derivar siempre el estado de cobertura administrativa simulada mostrado al paciente y a Admisión (`SIS_SIMULATED_ELIGIBLE`, `SIS_UNVERIFIED`, `SIS_SIMULATED_INELIGIBLE`) directamente desde la tabla existente `appointment_demo_eligibility` (`0007_appointment_demo_eligibility`) filtrada por `(patient_id, modality = 'SIS', valid_from <= now AND (valid_until IS NULL OR now < valid_until))` —exactamente el mismo predicado usado por `demo-eligibility.ts` al confirmar citas en `SPEC-004`.

**Reglas de transición sobre `appointment_demo_eligibility` (solo `modality = 'SIS'`).**
1. Toda escritura se ejecuta bajo bloqueo `hospital_records FOR UPDATE` dentro de la misma transacción que el alta manual o la corrección controlada, usando el reloj autoritativo `now`.
2. Cualquier fila vigente de `modality = 'SIS'` (`valid_from <= now AND (valid_until IS NULL OR now < valid_until)`) se cierra fijando `valid_until = now` cuando `valid_from < now` (respetando la restricción `CHECK (valid_until IS NULL OR valid_until > valid_from)` y la exclusión GiST `tstzrange(valid_from, valid_until, '[)') WITH &&`). Si en pruebas deterministas con reloj fijo existiera una fila con `valid_from = now`, se actualiza in-place o se rechaza un solapamiento futuro (`valid_from > now`) mediante validación explícita antes de insertar, sin violar jamás el índice GiST.
3. Según el estado destino solicitado:
   - `SIS_SIMULATED_ELIGIBLE`: inserta nueva fila `modality = 'SIS'`, `decision = 'ELIGIBLE'`, `valid_from = now`, `valid_until = NULL`, `fixture_ref = 'manual_hra_intake'` o `'manual_hra_correction'`.
   - `SIS_SIMULATED_INELIGIBLE`: inserta nueva fila `modality = 'SIS'`, `decision = 'INELIGIBLE'`, `valid_from = now`, `valid_until = NULL`, `fixture_ref = 'manual_hra_intake'` o `'manual_hra_correction'`.
   - `SIS_UNVERIFIED`: cierra la fila `SIS` vigente sin insertar una nueva (ausencia de evidencia SIS vigente → el portal muestra «Estado SIS no verificado» y `demo-eligibility.ts` deniega nuevas reservas SIS).
4. **Invariantes de aislamiento**: nunca se consulta para mutar, ni se modifica, ni se elimina ninguna fila con `modality = 'PARTICULAR'` o `'REFERRED'`; nunca se alteran retrospectivamente citas, tickets ni referencias ya consolidadas.

**Justificación.** Garantiza una única fuente de verdad entre lo que el paciente visualiza en el portal y lo que el motor de reservas de `SPEC-004` exige al reservar bajo modalidad SIS, sin crear columnas duplicadas ni estados divergentes.

**Alternativas descartadas.**
- *Añadir una columna `sis_status` en `hospital_records`*: crearía una segunda fuente de verdad susceptible de desincronizarse respecto de `appointment_demo_eligibility` y `demo-eligibility.ts`.
- *Eliminar filas históricas de `appointment_demo_eligibility`*: destruiría evidencia temporal de vigencia histórica.

## R03. Registro manual, procedencia honesta e inmutabilidad (`RF-009`, `RF-011`, `RF-013`)

**Decisión.** Reutilizar `HospitalRecord` (`hospital_records`) como entidad administrativa canónica y extenderla de forma aditiva en migración `0017` con `data_source`, `data_recorded_at`, `updated_at`, `version` y `created_by_account_id`, acompañada de la tabla inmutable `hospital_record_corrections`.

**Clasificación honesta de procedencia en migración compatible de datos preexistentes.**
- No se presupone que las filas creadas antes de `SPEC-006` procedan de un alta manual.
- Durante la migración `0017`, solo las filas cuyos identificadores coinciden con la semilla sintética determinista documentada (`HRA-SYN-0001`..`0003` con DNI `90000001`..`90000003`) se clasifican como `DEMO_SEED`.
- Cualquier otra fila preexistente anterior a `SPEC-006` (por ejemplo, creada por fixtures de pruebas de `SPEC-001`–`005`) se clasifica como `LEGACY_PRE_SPEC006`, conservando `data_recorded_at = created_at` y `updated_at = created_at`.
- Toda alta nueva vía `POST /api/v1/admin/hospital-records` registra explícitamente `data_source = 'MANUAL_HRA'` y `created_by_account_id = actor.session.accountId`.
- El enum queda preparado para extensión aditiva futura en `SPEC-011` (sin adelantar valores ni lógica de API Perú/FastAPI).

**Inmutabilidad física y corrección controlada (Opción A en `FR-007`).**
- Un trigger PostgreSQL `BEFORE UPDATE` sobre `hospital_records` bloquea a nivel físico cualquier cambio de `id`, `synthetic_dni`, `hra_history_code`, `is_synthetic` o `created_at`.
- La operación `PATCH /api/v1/admin/hospital-records/{recordId}` acepta únicamente `fullName` y/o `sisCoverageStatus`, exige `expectedVersion` (control optimista anti-lost-update) y `reasonCode` de un catálogo controlado sintético, exige que exista al menos un cambio efectivo, incrementa `version`, inserta una fila inmutable en `hospital_record_corrections` y audita `HOSPITAL_RECORD_CORRECTED` en la misma transacción.
- El alta manual nunca crea `DigitalAccount` ni `AccountHospitalLink`; la vinculación permanece exclusivamente en `POST /api/v1/admin/hospital-record-links` (`SPEC-001`, Opción A en `FR-003`).

**Alternativas descartadas.**
- *Etiquetar todas las filas previas como `MANUAL_HRA`*: falsificaría la procedencia de registros sembrados o creados en `SPEC-001`–`005`.
- *Permitir mutar `synthetic_dni` o `hra_history_code`*: contradice la aclaración ratificada (`FR-007`, Opción A) e incrementa el riesgo de confusión de identidad en expedientes con citas y referencias.

## R04. Seguridad, concesiones individuales HRA y protección anti-abuso compartida (`RF-012`)

**Decisión.** Aplicar el mismo patrón de mínimo privilegio por acción + MFA + concesión individual HRA validado en `SPEC-005` (`referral_scopes`):
1. Tres permisos RBAC independientes para `ADMISION_HRA`:
   - `hospital_record:create_manual`
   - `hospital_record:lookup`
   - `hospital_record:correct`
   Ninguno de los permisos previos (`hospital_record:link_account`, `referral:*`, `appointment:*`) concede automáticamente alta manual, búsqueda o corrección.
2. Concesión individual vigente en `hospital_record_scopes (account_id, establishment_id, action, revoked_at)` verificada bajo `FOR SHARE` dentro de la transacción (sin UI ni API de administración de concesiones, igual que `SPEC-005`).
3. **Consulta puntual sin DNI en URL y cuota compartida**: exponer `POST /api/v1/admin/hospital-records/lookup` con `{ kind: 'SYNTHETIC_DNI' | 'HRA_HISTORY_CODE', value: '...' }` en cuerpo JSON (con validación de formato exacto y sin comodines ni prefijos). Usar una **única política compartida** `hospital_record_lookup` en `AbuseProtectionStore` (`rate_limits` en PostgreSQL) con clave opaca `HMAC(hospital_record_lookup:<accountId>)` consumida tanto para búsquedas por DNI como por código HRA, impidiendo evadir el umbral alternando criterios.
4. **Privacidad en logs y auditoría**: ampliar `SENSITIVE_FIELD_NAMES` / `CONFIDENTIAL_KEY_PATTERN` en `logger.ts` con `fullName`/`full_name` (además de `dni`/`syntheticDni` ya redactados); `AuditRepository` mantiene su lista blanca estricta agregando `scope: 'patient_portal'` y metadatos enumerados mínimos (sin almacenar DNI completo, nombre completo ni texto libre de usuario).
5. **Orden de bloqueos transaccional** (libre de deadlocks y compatible con `SPEC-001`–`005`):
   `pg_advisory_xact_lock` (idempotencia) → `digital_accounts` (UUID ascendente) → `sessions` / RBAC → `hospital_record_scopes` → `hra_establishment` (singleton) → `hospital_records FOR UPDATE` → `appointment_demo_eligibility` / `hospital_record_corrections` / `patient_notification_consents`.
   La autorización vigente (cuenta, sesión, MFA, permiso RBAC y concesión individual) se verifica siempre **antes** de consolidar o devolver un replay idempotente.

**Alternativas descartadas.**
- *Exponer `GET /admin/hospital-records?dni=...`*: filtraría DNI en URLs, historiales y registros de proxy/acceso.
- *Cuotas separadas para búsqueda por DNI y por código HRA*: permitiría duplicar el presupuesto de consultas alternando ambos criterios.
- *Exponer `GET /admin/hospital-records` con paginación abierta*: violaría la prohibición absoluta de directorios abiertos y listados masivos (`RF-012`).

## R05. Consentimiento opt-in de notificaciones (`RF-015`) y frontera con `SPEC-007`

**Decisión.** Implementar `patient_notification_consents` (estado vigente 1:1 con `digital_accounts`, por defecto `granted = false` / ausencia de fila interpretada como `granted = false`) y `patient_notification_consent_events` (historial inmutable de otorgamientos y revocaciones). El consentimiento aplica **exclusivamente** al `digital_accounts.email` ya verificado (`SPEC-001`, Opción A en `FR-009`), requiere `notification_consent:read_own` / `notification_consent:manage_own` (solo `PACIENTE`), control optimista `expectedVersion`, `Idempotency-Key` y auditoría atómica `NOTIFICATION_CONSENT_UPDATED`.

**Frontera limpia para `SPEC-007`.**
- `SPEC-006` entrega la fuente autoritativa de consentimiento (`patient_notification_consents` + `patient_notification_consent_events`) y un puerto/consulta interna de lectura (`isNotificationOptInActive(accountId)`) sin colas, plantillas, SMTP ni envíos administrativos.
- La respuesta HTTP de consentimiento incluye siempre `deliveryActive: false` y aviso informativo explícito para que el titular no espere correos automáticos antes de `SPEC-007`.
- Ninguna mutación en `patient_notification_consents` lee ni modifica `sessions`, `appointments`, `referrals` ni `appointment_assistance_grants`.

**Alternativas descartadas.**
- *Reutilizar `appointment_assistance_grants` para opt-in de notificaciones*: mezclaría autorizaciones puntuales de 15 minutos con consentimiento revocable de avisos (`FR-010`).
- *Permitir a `ADMISION_HRA` modificar el consentimiento del paciente*: violaría `FR-009` y `AC-018`.

## R06. Estrategia de evaluación de `SC-001`, accesibilidad y riesgos residuales

**Método reproducible para `SC-001` (< 15 segundos).**
Se distinguen explícitamente dos mediciones no intercambiables:
1. **Latencia técnica y renderizado (automatizada en Playwright + API sobre PostgreSQL TEST)**:
   - `T_http_summary`: tiempo de respuesta de `GET /api/v1/patient-portal/summary` (meta de laboratorio p95 < 500 ms).
   - `T_portal_ready`: tiempo desde navegación autenticada a `/mi-portal` hasta visibilidad confirmada del encabezado, perfil administrativo, estado SIS, procedencia/momento y resumen de trámites (meta automatizada < 2 000 ms).
2. **Tiempo de interacción humana (`T_humano_SC001 < 15 s`)**:
   - Medido en la **única revisión humana compacta** al cierre de Implement (escritorio y 360 CSS px, con teclado y Narrador de Windows), cronometrando desde la sesión ya iniciada hasta que el evaluador navega a `/mi-portal` y confirma visual/auditivamente su perfil, estado SIS, procedencia y resumen de trámites sin introducir ningún identificador técnico.

**Riesgos residuales preservados de la línea base (`SPEC-001`–`SPEC-005`).**
- **Prisma–Effect (`GHSA-7589-6fvf-x4pw`)**: se conserva la evaluación transitiva (`prisma → @prisma/config → effect 3.20.0`, 3 avisos altos en `npm audit`) sin alterar el `package-lock.json` ni considerar cerrado el aviso.
- **Contienda extrema de `SPEC-005`**: antecedente de p95 de 12 301,73 ms bajo barrera artificial de 100 solicitudes concurrentes preservado para optimización en `SPEC-009` (mientras el perfil normal D4 conserva p95 360,76 ms < 1 500 ms).
- **Mejoras de usabilidad pendientes de `SPEC-005`**: `OBS-005-12` a `OBS-005-15` permanecen registradas fuera del alcance de `SPEC-006` para no dilatar ni mezclar cambios no solicitados.
- **Advertencia de Node.js 20 en GitHub Actions**: las acciones `actions/checkout@v4` y `actions/setup-node@v4` emiten advertencia de ciclo de vida de runtime Node.js 20 en GitHub Actions; se preserva registrada para mantenimiento de CI sin alterar workflows no solicitados en `SPEC-006`.
