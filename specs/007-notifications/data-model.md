# Data Model: SPEC-007 — captura DEMO transaccional

**Estado**: diseño de Phase 1; entidades, restricciones e interfaces proyectadas, no esquema/migración ejecutados. Las decisiones D1–D5 y sus pruebas de seguridad están en [research.md](research.md). Autoridad Express, PostgreSQL 16, datos sintéticos HRA.

## 1. Fuentes existentes y límites

Reutilizar DigitalAccount, AccountHospitalLink, HospitalRecord, PatientNotificationConsent/PatientNotificationConsentEvent, AppointmentEvent, AppointmentAssignment, Appointment/Impact y ReferralSchedulingAttempt sin autoridad paralela. Eventos de notificación no modifican cita, referencia, ticket ni consentimiento. Migraciones 0001–0017 inmutables. No usar SyntheticOutbox, TokenPurpose o tokens de autenticación para el correo administrativo.

Todas las entidades siguientes son nuevas propuestas con UUID v4 e instantes timestamptz(6), salvo xid8 de PostgreSQL que se representa como cadena decimal interna, no número JavaScript. Valores temporales UTC; reglas/visualización America/Lima. No hay borrado de evidencia. Los identificadores históricos de destinatario se tratan como datos privados internos, no como parámetros de titularidad aportados por clientes.

## 2. NotificationSourceSnapshot / notification_source_snapshots

| Campo                                                                 | Restricción y significado                                                                                                                                                  |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id, source_event_id                                                   | PK UUID; source_event_id único, FK al AppointmentEvent fuente recién creado. Cada evento tiene una decisión de captura.                                                    |
| establishment_id, appointment_id, assignment_id                       | HRA y referencias históricas validadas en origen; no FK a otras filas que adquiera locks nuevos tras HRA.                                                                  |
| kind                                                                  | CONFIRMATION, RESCHEDULED, IMPACT, CANCELLED; REMINDER se deriva de la asignación elegible, no un nuevo cambio de cita.                                                    |
| event_at E, starts_at T, assignment_recorded_at                       | Copias inmutables de los instantes de la fuente, no de su consumidor. T cancelado para CANCELLED.                                                                          |
| impact_effective_at                                                   | Nullable; para sweep conserva inicio efectivo del impacto distinto de E del evento consolidado.                                                                            |
| account_id, link_id, verified_email                                   | Snapshot privado del destinatario exacto, o nulos si no hay destinatario elegible; **sin FK a cuentas/vínculos**, para no tomar KEY SHARE de destinatarios después de HRA. |
| consent_event_id, consent_sequence, consent_version, consent_revision | Evidencia histórica de otorgamiento vigente; sin FK tardío al consentimiento. Ausencia hace ineligible.                                                                    |
| decision, reason_code                                                 | ELIGIBLE / INELIGIBLE y causa normalizada; no correo completo en auditoría operativa.                                                                                      |
| referral_id, scheduling_attempt_id                                    | Nullable y privados; origen referido requiere coherencia del dominio antes de habilitar aceptación final.                                                                  |
| captured_at, correlation_id, payload_digest                           | Evidencia de captura; digest SHA-256 de representación canónica estable definida por versión.                                                                              |

El puerto fuente recibe tx/contexto con barrera D2 ya tomada y captura junto al evento. Replay retorna la misma identidad fuente. Snapshot immutable append-only; prohibir UPDATE/DELETE y eliminación de fuente referenciada. Las copias históricas sin FK son deliberadas: su integridad se acredita por captura en transacción validada, IDs de fuente y revalidación posterior; no se agrega una dependencia SQL que invierta locks.

Índices: unique(source_event_id); (decision, captured_at, id) para consumo por keyset; (appointment_id, assignment_id) para invalidación; (account_id, captured_at) privado. Nada de índice público de correo o DNI. Un consumidor no puede convertir INELIGIBLE en ELIGIBLE tras nuevo opt-in.

## 3. AdministrativeNotification / administrative_notifications

| Campo                                               | Restricción y significado                                                                                                                                                     |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id, source_snapshot_id                              | PK, FK al snapshot; un snapshot elegible puede dar aviso inmediato y un recordatorio.                                                                                         |
| source_event_id, account_id, assignment_id, type    | Identidad lógica unique(source_event_id,account_id,type,assignment_id). type incluye los cinco tipos aprobados.                                                               |
| establishment_id, link_id                           | Revalidados bajo cuentas→HRA; relaciones a entidades existentes solo adquiridas en este orden.                                                                                |
| recipient_email, consent_event_id, consent_revision | Destinatario y época de consentimiento históricos exactos, no editables ni redirigibles.                                                                                      |
| eligible_at, expires_at, E, T                       | Inicio elegible/expiración inmutables. REMINDER: eligible_at=T−24 h, expires_at=T−2 h y asignación consolidada <=T−24 h. Inmediatos: eligible_at=E, expires_at=min(E+24 h,T). |
| state, version                                      | Estado normalizado y contador optimista monotónico; versión inicial 1.                                                                                                        |
| budget_used                                         | Entero 0..3 irreversible, incrementado solo en P al insertar slot. No equivale a envíos iniciados.                                                                            |
| next_attempt_at, active_attempt_id                  | Nullable; un solo slot activo por intención.                                                                                                                                  |
| reason_code, correlation_id, created_at, updated_at | Causa segura y trazabilidad; sin JSON arbitrario de cuerpos o errores SQL.                                                                                                    |

Índices: identidad lógica única; parcial (state,next_attempt_at,eligible_at,id) para trabajo vencido elegible; (establishment_id,state,created_at,id) paginado; (account_id,assignment_id) invalidación. No scans indiscriminados por destinatario expuestos al producto.

### Estados de intención

| Desde                                   | Hacia        | Condición                                                                                                              |
| --------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| PENDING                                 | PROCESSING   | P confirmó un slot; no acredita inicio.                                                                                |
| PROCESSING                              | ACCEPTED     | Objeto completo y evidencia confirmados por commit del recurso. Terminal.                                              |
| PROCESSING                              | UNCERTAIN    | No se conoce resultado autoritativo o inicio; no crear otro slot mientras aceptación sea desconocida.                  |
| PROCESSING/UNCERTAIN                    | RETRY_WAIT   | R terminal, ausencia de aceptación acreditada y fallo transitorio permitido; presupuesto restante.                     |
| RETRY_WAIT                              | PROCESSING   | Nueva reserva después de espera 1/5 min y revalidación.                                                                |
| PENDING/PROCESSING/RETRY_WAIT/UNCERTAIN | SUPPRESSED   | Consentimiento/cuenta/contacto/vínculo/pertinencia invalidados; nunca borrar historia de un inicio/aceptación posible. |
| PENDING/RETRY_WAIT/UNCERTAIN            | EXPIRED      | Ventana cerrada, sin nuevos inicios. Incertidumbre histórica permanece en sus campos de resultado.                     |
| PROCESSING/RETRY_WAIT                   | FAILED_FINAL | Rechazo permanente o presupuesto 3 agotado, preservando certeza de inicio/aceptación.                                  |

Si aparece evidencia de aceptación previa después de una proyección de supresión/expiración, se registra reconciliación positiva y se refleja ACCEPTED con flags históricos de supresión/expiración, sin afirmar que se inició después. No se reenvía. El worker siempre comprueba el objeto material antes de transicionar o crear otro slot. Revocar/reotorgar no reactiva SUPPRESSED.

## 4. NotificationAttempt / notification_attempts

| Campo                                           | Restricción y significado                                                                                                                                                                                                                                             |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id, notification_id, ordinal                    | PK, FK intención, unique(notification_id,ordinal), CHECK ordinal in 1..3.                                                                                                                                                                                             |
| resource_xid, resource_lock_key, nonce          | xid8 top-level de R, advisory reservado por recurso y nonce UUID; immutable. unique(resource_xid) evita asignar dos intenciones a R. PID no es identidad durable.                                                                                                     |
| prepared_at, prepared_correlation_id            | Evidencia durable de P, anterior a cualquier inicio; nunca se renombra a started_at.                                                                                                                                                                                  |
| status, start_certainty                         | PREPARED/ACCEPTED/REJECTED_TRANSIENT/REJECTED_PERMANENT/ABORTED/UNKNOWN; CONFIRMED/NOT_STARTED/UNKNOWN por separado.                                                                                                                                                  |
| resource_started_at                             | Nullable, solo proviene del comando materializador efectivamente ejecutado cuya evidencia se pudo conservar. UNKNOWN exige null.                                                                                                                                      |
| acceptance_certainty                            | ACCEPTED/NOT_COMMITTED/UNKNOWN; distinto de certeza de inicio.                                                                                                                                                                                                        |
| observed_failure_at, ack_observed_at, closed_at | Momentos de observación, nunca timestamp inventado del fallo o commit físico.                                                                                                                                                                                         |
| reason_code, consent_revision_checked           | Causa normalizada y revisión de consentimiento realmente revalidada; consent_revision_checked es null si no existe evidencia durable de esa comprobación. No son autoridad alternativa.                                                                               |
| account_digest_checked                          | Texto ASCII hexadecimal minúsculo de 64 caracteres, nullable; HMAC-SHA-256 de la cuenta revalidada: account_id, status y predicado booleano de rol PACIENTE vigente. Acredita esos atributos comprobados, no sesiones ni permisos ajenos.                             |
| link_digest_checked                             | Texto ASCII hexadecimal minúsculo de 64 caracteres, nullable; HMAC-SHA-256 del vínculo realmente leído: id, account_id y hospital_record_id. Acredita la relación exacta comprobada; no inventa un campo de vigencia inexistente.                                     |
| contact_digest_checked                          | Texto ASCII hexadecimal minúsculo de 64 caracteres, nullable; HMAC-SHA-256 del contacto revalidado: account_id, correo normalizado conforme al normalizador existente y contactVerifiedAt. Acredita el contacto sintético exacto verificado; no añade copia en claro. |

Índice único parcial de slot activo por notification_id. P serializa intención, consume presupuesto y escribe preparación+auditoría atómicamente. P no toma barrera, cuenta, HRA, ni fence de R: excepción de contabilidad que evita readquisición SHARED y deadlock. P nunca modifica elegibilidad o el recurso final. Actor de auditoría P es sistema/null; ni FK ni trigger puede adquirir cuenta/HRA después de intención. Correlación del solicitante no implica dereferenciar su cuenta en P. Los campos históricos no se sobrescriben; cambios de estado exigen evento append-only relacionado.

R READ COMMITTED dedicada: toma barrera SHARED y fence antes de P, asigna xid8, no toma filas que P necesita; después de P toma filas en orden global y verifica xid/nonce. Sin savepoints ni retry automático, el error termina R superior. Segunda llamada dentro de R retorna el objeto ya escrito, sin ejecutar otra materialización. Reconexión con xid distinto no consume el mismo slot. Si P confirma tras muerte de R, slot queda gastado y recuperación registra honestamente inicio desconocido.

### Evidencia canónica de revalidación (C1)

Los tres campos anteriores tienen definiciones independientes, sin alias compuesto. Cada digest usa JSON UTF-8 de un array de orden fijo: `["spec007/revalidation/v1", nombre_del_campo, attempt_id, ...atributos_en_el_orden_de_su_fila]`. UUID en minúsculas, booleano JSON y timestamp UTC ISO 8601 de precisión fija conservando los microsegundos de PostgreSQL; no redondear mediante Date de JavaScript. Datos ausentes no se sustituyen por cadenas vacías ni por valores del snapshot. El correo usa exactamente la misma normalización que la comparación de elegibilidad, sin una segunda regla de equivalencia.

Reutilizar `node:crypto` HMAC-SHA-256 y el secreto servidor CSRF_SECRET ya validado (mínimo 32 caracteres), como los cursores existentes, con separación de propósito: derivar K = HMAC-SHA-256(CSRF_SECRET, `spec007/revalidation/key/v1`) en bytes y usar K para esos arrays. No añadir dependencias, secreto literal, fallback público ni reutilizar firmas de cursor como evidencia. El attempt_id separa comprobaciones y reduce correlación. HMAC dificulta enumerar correos/UUID predecibles sin la clave; no anonimiza los datos ni protege frente al compromiso de esa clave. Nunca usar un SHA-256 simple de correo como sustituto. Registrar solo versión de formato y referencia no secreta a la generación de clave en safe_metadata permitido de NotificationEvidence; no registrar clave ni entradas canónicas. La rotación no recalcula evidencia histórica; si no está disponible la generación original, su verificabilidad criptográfica se declara no comprobable.

Para cada campo: en P es null. Se calcula en R, después de los locks y de leer/comparar su fuente autoritativa actual, antes del comando materializador; se persiste con la evidencia de R únicamente si esa transacción confirma. En una aceptación durable los tres son no nulos y corresponden al mismo attempt_id/xid y a la revalidación real, junto con consent_revision_checked. Si R no comprobó un atributo o rollback eliminó su evidencia, queda null en la preparación durable; no reconstruirlo consultando el estado actual ni copiando el snapshot. Una respuesta de commit perdida no prueba rollback ni ausencia de digest: conservar lo ya persistido y resolver R antes de afirmar su resultado. Sin lectura autoritativa no afirmar valores de revalidación. Una recuperación puede leer evidencia ya confirmada, nunca atribuir una comprobación nueva al intento pasado. Las nuevas comprobaciones tienen su propia evidencia identificada.

Los digests prueban atributos revalidados cuando existe evidencia durable, no el comienzo del comando: por sí solos nunca cambian start_certainty a CONFIRMED/NOT_STARTED ni acceptance_certainty a ACCEPTED. Esa certeza depende de las pruebas de inicio/commit del protocolo D3. No autorizan envíos, no son tokens y no reemplazan locks ni revalidación de consentimiento/cuenta/contacto/vínculo/pertinencia. Aplicar inmutabilidad histórica, acceso interno restringido y exclusión de NotificationView, UI, logs y errores; no duplicar identificadores privados/contactos en auditoría operativa.

### Proyección contractual NotificationView (A1)

Autoridad: [NotificationView](contracts/notifications-openapi.json), no NotificationAttempt.status. Esta tabla fija combinaciones por evidencia observable; cada fila supone que no existe otro intento previo con certeza que deba conservarse. Con varios intentos, conservar los contadores y la incertidumbre histórica; una reserva posterior no borra un comienzo posible anterior. PREPARED es reasonCode/estado de intento; UNKNOWN es certeza/estado de intento, nunca NotificationView.state.

| Escenario y prueba requerida                                                                                 | state      | reasonCode         | startCertainty | acceptanceCertainty |
| ------------------------------------------------------------------------------------------------------------ | ---------- | ------------------ | -------------- | ------------------- |
| P durable; sin prueba autoritativa sobre inicio ni resultado de R                                            | PROCESSING | PREPARED           | UNKNOWN        | UNKNOWN             |
| Preparación y R cerrado con prueba positiva de rechazo antes del comando; fallo transitorio y retry elegible | RETRY_WAIT | TRANSIENT_FAILURE  | NOT_STARTED    | NOT_COMMITTED       |
| R terminado y ausencia de captura acreditada; posible comando cuyo inicio se perdió; retry elegible          | RETRY_WAIT | TRANSIENT_FAILURE  | UNKNOWN        | NOT_COMMITTED       |
| Resultado de R todavía irresuelto, sin evidencia positiva de inicio                                          | UNCERTAIN  | OUTCOME_UNKNOWN    | UNKNOWN        | UNKNOWN             |
| Resultado de R irresuelto, pero inicio positivamente acreditado                                              | UNCERTAIN  | OUTCOME_UNKNOWN    | CONFIRMED      | UNKNOWN             |
| Objeto íntegro y evidencia visibles tras commit, también por recuperación positiva                           | ACCEPTED   | CAPTURE_ACCEPTED   | CONFIRMED      | ACCEPTED            |
| Revocación antes de cualquier inicio, con prueba autoritativa negativa de inicio/aceptación                  | SUPPRESSED | CONSENT_INELIGIBLE | NOT_STARTED    | NOT_COMMITTED       |
| Revocación con inicio/aceptación históricos sin resolver; no volver a intentar                               | SUPPRESSED | CONSENT_INELIGIBLE | UNKNOWN        | UNKNOWN             |
| Ventana cerrada y prueba autoritativa negativa de inicio/aceptación                                          | EXPIRED    | WINDOW_CLOSED      | NOT_STARTED    | NOT_COMMITTED       |
| Ventana cerrada con inicio/aceptación históricos sin resolver                                                | EXPIRED    | WINDOW_CLOSED      | UNKNOWN        | UNKNOWN             |

Supresión por otra causa usa ACCOUNT_INELIGIBLE, CONTACT_CHANGED, LINK_CHANGED, EVENT_OBSOLETE o REFERRAL_UNVERIFIED según el hecho, con las mismas reglas de certeza. Si se acredita inicio pero no resultado en supresión/expiración, conservar CONFIRMED/UNKNOWN; si R termina sin aceptación, conservar CONFIRMED/NOT_COMMITTED o UNKNOWN/NOT_COMMITTED según la prueba de inicio. resourceStartedAt es null para UNKNOWN/NOT_STARTED y solo contiene el instante real acreditado para CONFIRMED. Preparación sola nunca prueba NOT_STARTED, ni una consulta negativa con R vivo prueba NOT_COMMITTED. Ninguna fila autoriza retry mientras aceptación sea UNKNOWN.

La recuperación 202 usa RecoveryView.state=EVALUATION_QUEUED; no añade ese estado a NotificationView. Una solicitud admisible deja el state y las certezas existentes, con reasonCode=RECOVERY_REQUESTED hasta que se evalúe. Si sigue irresuelta y no hay supresión/expiración posterior: UNCERTAIN/OUTCOME_UNKNOWN; si estas existen se conservan, con sus certezas históricas. Resultado positivo usa ACCEPTED/CAPTURE_ACCEPTED/CONFIRMED/ACCEPTED; negativo autoritativo con fallo transitorio, ventana y presupuesto disponibles usa RETRY_WAIT/TRANSIENT_FAILURE y las certezas probadas. Si la ventana terminó o la elegibilidad fue revocada, usar EXPIRED/SUPPRESSED preservando esas certezas; rechazo permanente usa FAILED_FINAL/PERMANENT_FAILURE y presupuesto agotado FAILED_FINAL/BUDGET_EXHAUSTED. Aplicar conflictos 409 y replay según el contrato, conservando evidencia previa. No forzar reenviar ni inventar comienzo o recepción/lectura.

## 5. DemoMailCapture / demo_mail_captures

| Campo                                                         | Restricción y significado                                                                                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| id, notification_id, attempt_id                               | PK y unique en notification_id y attempt_id: máximo un objeto final aceptado por intención. FKs bajo orden correcto.                        |
| envelope_from, envelope_to                                    | Solo dominio sintético autorizado; envelope_to exactamente el correo histórico/currente verificado del titular, sin CC/BCC.                 |
| rfc822_bytes, mime_sha256, octet_length                       | Mensaje completo, no un flag. Límite 16 KiB, SHA-256 y largo consistentes; MIME texto UTF-8 accesible y alternativa textual si existe HTML. |
| message_id                                                    | Opaco aleatorio, no UUID de cita/referencia ni token.                                                                                       |
| resource_started_at, written_at, resource_xid, correlation_id | Evidencia positiva de inicio real y escritura del recurso; no se llama written_at «hora exacta de commit».                                  |
| template_version                                              | Plantilla fija genérica por tipo, sin payload clínico ni detalles de cita.                                                                  |

El comando protegido comprueba clock_timestamp dentro de la ejecución real post-lock, escribe sobre/MIME + evidencia de aceptación en una sola transacción R. El guard de xid8, estado, nonce y ausencia de captura precede un nuevo comienzo. No contiene I/O externo. El mensaje no sale a SMTP, Mailpit, relay ni filesystem como paso posterior de envío. Inmutabilidad/no DELETE; rol de aplicación no ofrece endpoints de cuerpo. Inspección exclusiva por fixtures/herramientas autorizadas de validación, fuera de la UI operativa.

Una fila visible desde otra transacción autoritativa acredita commit de aceptación; no recepción/lectura. Si commit perdió respuesta, resolver R antes de consulta negativa. pg_xact_status es auxiliar: `in progress` o desconocido sin prueba suficiente mantiene UNCERTAIN; no consumir otro slot. El fence es no esperante para recuperar; nunca liberar por lease un emisor con capacidad final.

## 6. NotificationEvidence / notification_evidence y ámbitos

Evidencia append-only: id, notification_id/attempt_id nullable, action, actor_account_id nullable, occurred_at, correlation_id, normalized_reason, previous_state/new_state, certainty, safe_metadata de allowlist. PREPARED durable en P; aceptación+inicio verificable en R; fallo/recuperación por transacción independiente una vez acreditado el resultado. Sin sobres, bytes, DNI, nombres, IDs clínicos o stack traces en auditoría operacional.

Proyectar valores AuditAction nuevos de preparación, captura, supresión, resultado incierto y recuperación; reutilizar recordSuccessInTransaction/recordNonSuccessIndependent. La lista exacta y contratos se documentan en [contracts/notifications-openapi.json](contracts/notifications-openapi.json). Nuevas entradas no modifican el contrato cerrado de SPEC-001 durante Plan.

NotificationScope: account_id, establishment_id, action read_work/recover, revoked_at; PK(account_id,establishment_id,action), FKs e índice de concesiones activas. Solo ADMISION_HRA con MFA. ADMIN_SEGURIDAD no hereda operación por ver bitácora. No API de concesiones ni siembra global de cuentas/ámbitos. Siembra de permisos conserva concesiones revocadas.

## 7. Capacidad y migraciones proyectadas

NotificationMechanismState: singleton por HRA con enabled=false por defecto, activated_from y code_contract_version. No almacena consentimiento ni tiene endpoint de gestión. Construir worker/mecanismo (T040/T041) no activa el singleton operativo ni fija activated_from definitivo; mientras no esté habilitado, deliveryActive=false. Solo fixtures TEST aisladas de bases DEMO personales pueden activar un singleton/watermark de prueba, que no acredita habilitación operativa. Fixtures heredadas mantienen capacidad inactiva; no se altera el contrato cerrado de SPEC-006.

Gate posterior T068/T069: comprobar preparación completa tras inventario/coordinación de escritores, confirmaciones propias/asistidas/referidas, reprogramaciones/cancelaciones, afectaciones directas/sweep, recordatorios, integración de los cinco eventos y validación técnica. Su comprobación no cambia enabled/activated_from. La ruta interna de habilitación se prueba únicamente en TEST, bajo barrera EXCLUSIVE y procedimiento verificable sin escritores incompatibles; una marca local no demuestra ausencia de otros procesos. Su ejecución operativa requiere autorización y coordinación del entorno posteriores, sin despliegue ni activación personal en esta etapa ni automáticamente al arrancar. Solo entonces se fija el watermark transaccional y enabled=true. Lectura booleana nunca afirma captura individual ni salud SMTP.

- 0018_notification_audit_actions: adición de acciones a enum, transacción separada antes de usarlas, sin cambiar 0001–0017.
- 0019_notification_demo_transport: tablas/índices/checks/triggers inmutables, permiso/ámbito y estado de activación; sin backfill que otorgue consentimiento o fabrique elegibilidad.
- Cortes clean 0001–0019 y upgrade poblado 0017→0019 preservan checksums y datos. Despliegue de escritores coordinado antes de activar watermark; no mezclar escritor sin barrera con mecanismo habilitado.
- Cutover y capacidad se activan solo con esquema y servicios compatibles. Una reversión deshabilita capacidad y consumidores, preserva evidencia; no rollback destructivo de mensajes/consentimiento.

No se crearon migraciones ni se aplicó ninguna tabla en esta ejecución. Pruebas futuras de integridad, concurrencia, FKs y transición están en [quickstart.md](quickstart.md).
