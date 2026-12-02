---
description: 'Tareas atómicas de implementación de notificaciones DEMO transaccionales SPEC-007'
---

# Tasks: Notificaciones administrativas consentidas del HRA

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md), [contrato OpenAPI](contracts/notifications-openapi.json) y [quickstart.md](quickstart.md).

**Baseline**: rama `007-notifications`, Plan aprobado `6ea99bc01c9e9fcaf784ce5607c240f528809252`; baseline de esta remediación `8189099429e8997048a2ba5d4bc2dafd1165ff87`, main `2d101515df3eee79c36db44aa2cdc672d70cfe73`. Constitución v1.0.0 y AGENTS.md intactos.

**Estado**: Implement autorizado hasta T069; avance efectivo en checkboxes y evidencia por incremento. T070/T071/T072 permanecen pendientes y fuera de esta ejecución. B-007-01 está resuelto arquitectónicamente; sus pruebas funcionales siguen pendientes. RF-031 sigue pendiente global fuera de SPEC-007, sin etapa futura asignada.

**Tests**: TDD obligatorio por instrucción expresa. [RED] exige ejecutar el caso reproducible antes del GREEN enlazado. [CHECK] es verificación/regresión, [HUMAN] requiere personas reales y [SETUP] solo prepara soporte. Ninguna tarea está marcada realizada por haberla descrito.

## Format: `[ID] [P?] [Story] Description`

Cada tarea usa checkbox pendiente, ID secuencial, [P] solo con archivos separados y prerrequisitos completados, [USn] únicamente en fases de historia y una categoría descriptiva. La frase «Depende de» define aristas del DAG. Un marcador [P] nunca permite saltar su RED o el gate Foundational.

## Path Conventions

Rutas relativas a la raíz del repositorio. Los archivos nuevos de `apps/api/src/modules/notifications/`, soporte shared, pruebas y UI son destinos proyectados, no componentes ya implementados. No crear documentación paralela; evidencia/estado de ejecución en este `tasks.md` y outputs de pruebas ya previstos. Referencias a `data-model.md §n` en tareas GREEN aplican a **cada** Entity.field listado, sin copiar sus restricciones. En NotificationAttempt, account_digest_checked, link_digest_checked y contact_digest_checked se resuelven en sus tres filas canónicas independientes de §4 y sus reglas comunes de evidencia; no se admiten abreviaturas compuestas para contabilizar cobertura. E/T de AdministrativeNotification conservan los nombres/alias de §3.

## Disciplina de ejecución y commits

Los incrementos son las unidades GREEN y sus RED previos: registrar evidencia RED en el incremento de prueba; implementar y comprobar GREEN antes de confirmar el incremento de producción. Cada tarea/unidad lógica se registra en commit individual Conventional Commits con SPEC-007/Tnnn y requisitos aplicables. Si se registra un commit de pruebas RED, dejar explícito que falla por comportamiento aún ausente y verificarlo; no confundirlo con un incremento entregable ni ocultarlo en CI. No publicar una capacidad como completa hasta que su GREEN y regresión pasen. No se fija cantidad arbitraria de commits ni se copian los COM históricos como calendario.

Si un caso nuevo ya pasa correctamente, registrar ese resultado como regresión y comprobar un caso de comportamiento ausente pertinente antes del GREEN; nunca quitar una garantía ni fabricar un fallo para simular RED. Refactorización segura solo cuando sea necesaria, con GREEN previo y regresión posterior en los mismos archivos afectados, sin tarea de refactor oportunista. Fallos reales se corrigen dentro del incremento y se repiten las comprobaciones afectadas, sin relajar criterios/timeouts.

La separación captura fuente/intención/preparación/inicio/aceptación/visualización, SQL real para carreras, autoridad Express/PostgreSQL y cero SMTP administrativo aplican a todos los incrementos. No modificar 0001–0017, dependencias, infraestructura, constitución o especificaciones cerradas. No añadir buzón paciente, reportes/exportaciones o capacidades SPEC-008–012. El transporte de autenticación permanece intacto.

## Phase 1: Setup (infraestructura compartida)

**Goal**: Reusar proyecto, entorno sintético y herramientas existentes; no inicializar otro workspace.

**Independent Test / checkpoint**: Baseline verificable, fixtures aisladas y arnés contractual disponibles sin modificar funcionalidades.

### Tests e implementación incremental

- [x] T001 [CHECK] Verificar baseline aprobado, constitución, SC-001 literal y árbol limpio; registrar en `specs/007-notifications/tasks.md` la evidencia inicial y comandos reales del workspace, sin reinitializar ni alterar artefactos aprobados. (FR-011; SC-001) **Depende de**: ninguna.
- [x] T002 [SETUP] Preparar fixtures sintéticas aisladas, dos pacientes y operadores con/sin ámbitos, conexiones PostgreSQL reales, barreras deterministas de ejecución y reloj de recurso exclusivo TEST en `apps/api/tests/integration/notification-fixture.ts` y `apps/api/tests/integration/notification-worker-process.ts`; usar `apps/api/tests/support/spec001.ts` sin sleeps, permisos productivos de terminación ni cambios globales de timeout. **Depende de**: T001.
- [x] T003 [P] [SETUP] Crear arnés Ajv 2020 reutilizable para el contrato aprobado en `apps/api/tests/contract/notifications-openapi-contract.ts`, resolviendo referencias/formatos y ejemplos positivos/negativos, no solo existencia de rutas. No modificar contratos cerrados. **Depende de**: T001.

---

## Phase 2: Foundational (prerrequisitos bloqueantes)

**Goal**: Persistencia aditiva, permisos, barrera, inventario completo, evidencia y políticas comunes. Bloquea toda implementación de historias.

**Independent Test / checkpoint**: Migraciones/upgrade/semilla válidos, writers coordinados antes de filas y evidencia/políticas reproducibles; no habilitar mecanismo todavía.

### Tests e implementación incremental

- [x] T004 [RED] Agregar en `apps/api/tests/integration/notification-persistence.test.ts` casos que fallen por ausencia de las acciones AuditAction proyectadas, upgrade desde 0017 y checksums históricos conservados; comprobar RED antes de la nueva migración. (FR-007/010; AC-015/016; SC-005/006) **Depende de**: T002, T003.
- [x] T005 [GREEN] Crear `apps/api/prisma/migrations/0018_notification_audit_actions/migration.sql` y actualizar `apps/api/prisma/schema.prisma` con las acciones de `contracts/notifications-openapi.json`; generar cliente y pasar los casos de TDD del enum, manteniendo 0001–0017 intactas. **Depende de**: T004.
- [x] T006 [RED] Extender `apps/api/tests/integration/notification-persistence.test.ts` para clean 0001–0019/upgrade poblado 0017→0019, tipos/nullabilidad, claves/FKs explícitas y ausentes, índices, unicidad lógica/slot activo, inmutabilidad/no DELETE, capturas completas y errores de evidencia; verificar RED. Usar definiciones de [data-model.md](data-model.md), sin fijar reglas nuevas. (FR-003/006/007; AC-012/015; SC-002/004/005) **Depende de**: T005.
- [x] T007 [GREEN] Crear `apps/api/prisma/migrations/0019_notification_demo_transport/migration.sql` y mapear las entidades aprobadas en `apps/api/prisma/schema.prisma`, incluyendo constraints, índices, triggers de evidencia e integridad, xid8 sin coerción numérica JavaScript, snapshots sin FK tardía de cuenta y capacidad inactiva. Pasar la prueba RED de esquema. Las citas Entity.field se asignan a los escritores GREEN respectivos de esta lista; no modificar migraciones históricas. **Depende de**: T006.
- [x] T008 [RED] Probar en `apps/api/tests/integration/notification-seed.test.ts` siembra doble, permisos read_work/recover, concesiones revocadas preservadas, cero cuentas/ámbitos globales nuevos, singleton disabled y cero backfill que invente consentimiento/eligibilidad. Verificar RED. (FR-002/010/011; AC-009/016/017; SC-001/006/007) **Depende de**: T007.
- [x] T009 [GREEN] Extender `apps/api/prisma/seeds/synthetic.seed.ts` con permisos y estado inicial no destructivo; conservar ámbitos vacíos salvo fixtures autorizadas y no activar captura por migrar. Según [data-model.md §6](data-model.md): `NotificationScope.account_id`, `NotificationScope.establishment_id`, `NotificationScope.action`, `NotificationScope.revoked_at`. Según [data-model.md §7](data-model.md): `NotificationMechanismState.enabled`, `NotificationMechanismState.activated_from`, `NotificationMechanismState.code_contract_version`. **Depende de**: T008.
- [x] T010 [RED] Crear pruebas PostgreSQL de barrera SHARED/EXCLUSIVE, adquisición única antes de filas/advisory de operación y ausencia de upgrade/reentrada en `apps/api/tests/integration/notification-eligibility-barrier.test.ts`; sincronizar pg_locks y señales de fixture. Verificar RED. (D2; FR-004; AC-010; SC-001) **Depende de**: T007.
- [x] T011 [GREEN] Implementar el puerto/contexto y la barrera reservada en `apps/api/src/shared/notifications/eligibility-barrier.ts` y `apps/api/src/shared/notifications/source-capture.port.ts`; agregar preámbulo opcional beforeTransactionLocks en `apps/api/src/shared/http/idempotency.middleware.ts` antes de su advisory, sin cambiar semántica de operaciones no participantes. Pasar RED y regresión de idempotencia. **Depende de**: T010.
- [x] T012 [RED] Inventariar y probar entradas reales en `apps/api/tests/integration/notification-writer-inventory.test.ts`: runAppointmentTransaction (booking/lifecycle/resultados administrativos sin nuevos tipos de aviso); createCatalogsRouter.adminMutation; schedulingRouter.mutate; sweep; updateOwn; activación de contacto; createAdminAccountsRouter.handlers para roles/estado/link. Registrar matriz de caller→modo→entrada en esta misma prueba y verificar RED al faltar coordinación. Incluir escrituras elegibles indirectas y rechazar captura con contexto sin barrera. (D1/D2; ARQ-007-01/02/05; OBS-007-06) **Depende de**: T011.
- [x] T013 [GREEN] Conectar barrera en entradas exteriores de `apps/api/src/modules/appointments/appointment-transaction.ts`, `apps/api/src/modules/appointments/appointment-impact-sweep.ts`, `apps/api/src/modules/catalogs/catalogs.routes.ts`, `apps/api/src/modules/medical-schedules/scheduling.routes.ts`, `apps/api/src/modules/patient-portal/notification-consent.service.ts`, `apps/api/src/modules/auth/registration.service.ts` y `apps/api/src/modules/access-control/admin-accounts.routes.ts`; SHARED/EXCLUSIVE según inventario/D2 antes de locks, no dentro de link/setStatus/setRoles tardíos. Mantener intacto transporte de autenticación y límites de trámites; pasar RED del inventario y regresión afectada. **Depende de**: T012.
- [x] T014 [RED] Probar inmutabilidad, minimización, fail-closed y actor sistema/null de preparación en `apps/api/tests/integration/notification-evidence.test.ts`; verificar que FKs/triggers no tomen cuenta/HRA tras intención. Pruebas fuente/sweep detectan KEY SHARE tardío y prueban rollback sin evidencia obligatoria. Verificar RED. (FR-005/007/010; AC-004/015/016; SC-002/005/006; OBS-007-05/06) **Depende de**: T013.
- [x] T015 [GREEN] Implementar repositorio de evidencia en `apps/api/src/modules/notifications/notification-evidence.repository.ts` y su integración con `apps/api/src/modules/audit/audit.repository.ts`; P usa actor null, auditoría HTTP humana separada, allowlist y transición append-only. Pasar RED y regresión de auditoría. Según [data-model.md §6](data-model.md): `NotificationEvidence.id`, `NotificationEvidence.notification_id`, `NotificationEvidence.attempt_id`, `NotificationEvidence.action`, `NotificationEvidence.actor_account_id`, `NotificationEvidence.occurred_at`, `NotificationEvidence.correlation_id`, `NotificationEvidence.normalized_reason`, `NotificationEvidence.previous_state`, `NotificationEvidence.new_state`, `NotificationEvidence.certainty`, `NotificationEvidence.safe_metadata`. **Depende de**: T014.
- [x] T016 [P] [RED] Crear casos de ventanas, estados/certidumbre y composición MIME genérica en `apps/api/tests/unit/notification-policy.unit.test.ts`, incluidos límites exactos, digest, cero clínica/IDs/horarios y destinatario real rechazado; verificar RED. (D4/D5; FR-001/005/008/009/014/015; AC-004/005/008/013/020; SC-002/003/005/008) **Depende de**: T007.
- [x] T017 [GREEN] Implementar políticas puras y compositor sin SMTP en `apps/api/src/modules/notifications/notification-policy.ts` y `apps/api/src/modules/notifications/notification-message.ts`, reutilizando Nodemailer solo como compositor y validadores sintéticos. Pasar RED; no reinterpretar preparación/bytes como inicio o aceptación. **Depende de**: T016.

---

## Phase 3: US1 — Confirmación privada y consentida (P1)

**Goal**: Confirmación DEMO de cita consolidada para su titular, incluida modalidad referida coherente, con efecto final material en PostgreSQL.

**Independent Test / checkpoint**: Con fixtures consentidas/no consentidas y reserva propia/asistida/referida, comprobar snapshot→intención→P→inicio R→aceptación; cero datos prohibidos, SMTP administrativo o aceptación falsa. AC-001–004.

### Tests e implementación incremental

- [x] T018 [US1] [RED] Probar confirmación propia/asistida, snapshot consentido/no consentido, rollback, evento revertido y recuperación tras commit sin consumidor en `apps/api/tests/integration/notification-source.test.ts`; verificar RED con decisiones históricas y sin notificar al empleado. (D1; FR-001–004/007/011/014; AC-001–004/009/015; SC-001–005) **Depende de**: T009, T015, T017, T003.
- [x] T019 [US1] [GREEN] Implementar snapshot fuente en `apps/api/src/modules/notifications/notification-source.repository.ts`, inyectar puerto en `apps/api/src/modules/appointments/booking.service.ts` y componerlo en `apps/api/src/app.ts`; conservar transacción/UUID/E originales, barrera exterior y ausencia de FKs tardías. Pasar RED y regresión de reserva. Según [data-model.md §2](data-model.md): `NotificationSourceSnapshot.id`, `NotificationSourceSnapshot.source_event_id`, `NotificationSourceSnapshot.establishment_id`, `NotificationSourceSnapshot.appointment_id`, `NotificationSourceSnapshot.assignment_id`, `NotificationSourceSnapshot.kind`, `NotificationSourceSnapshot.event_at`, `NotificationSourceSnapshot.starts_at`, `NotificationSourceSnapshot.assignment_recorded_at`, `NotificationSourceSnapshot.impact_effective_at`, `NotificationSourceSnapshot.account_id`, `NotificationSourceSnapshot.link_id`, `NotificationSourceSnapshot.verified_email`, `NotificationSourceSnapshot.consent_event_id`, `NotificationSourceSnapshot.consent_sequence`, `NotificationSourceSnapshot.consent_version`, `NotificationSourceSnapshot.consent_revision`, `NotificationSourceSnapshot.decision`, `NotificationSourceSnapshot.reason_code`, `NotificationSourceSnapshot.referral_id`, `NotificationSourceSnapshot.scheduling_attempt_id`, `NotificationSourceSnapshot.captured_at`, `NotificationSourceSnapshot.correlation_id`, `NotificationSourceSnapshot.payload_digest`. **Depende de**: T018.
- [x] T020 [US1] [RED] Probar consumo/replay de snapshots, una intención entre 100 evaluaciones concurrentes equivalentes, evento nuevo distinto, ineligible inmutable y E/T sin rejuvenecimiento en `apps/api/tests/integration/notification-intents.test.ts`; verificar RED y decisiones de epoch, email y asignación. (FR-003/006/007/015; AC-001/005/008/011/012/015; SC-001–005) **Depende de**: T019.
- [x] T021 [US1] [GREEN] Implementar consumidor/repositorio de intenciones en `apps/api/src/modules/notifications/notification-intent.service.ts`, sin retener locks de selección al entrar al orden cuenta/HRA, identidad lógica e índices conforme al modelo. Pasar RED sin reejecutar cita/ticket. Según [data-model.md §3](data-model.md): `AdministrativeNotification.id`, `AdministrativeNotification.source_snapshot_id`, `AdministrativeNotification.source_event_id`, `AdministrativeNotification.account_id`, `AdministrativeNotification.assignment_id`, `AdministrativeNotification.type`, `AdministrativeNotification.establishment_id`, `AdministrativeNotification.link_id`, `AdministrativeNotification.recipient_email`, `AdministrativeNotification.consent_event_id`, `AdministrativeNotification.consent_revision`, `AdministrativeNotification.eligible_at`, `AdministrativeNotification.expires_at`, `AdministrativeNotification.E`, `AdministrativeNotification.T`, `AdministrativeNotification.state`, `AdministrativeNotification.version`, `AdministrativeNotification.budget_used`, `AdministrativeNotification.next_attempt_at`, `AdministrativeNotification.active_attempt_id`, `AdministrativeNotification.reason_code`, `AdministrativeNotification.correlation_id`, `AdministrativeNotification.created_at`, `AdministrativeNotification.updated_at`. **Depende de**: T020.
- [x] T022 [US1] [RED] Crear pruebas P/R en `apps/api/tests/integration/notification-preparation.test.ts`: dos P concurrentes, P con respuesta perdida, R terminado antes/después de preparación, P confirma tras muerte de R, ordinal irreversible y writer EXCLUSIVE en cola mientras R depende de P. Comprobar los tres digests de §4 nulos en P, entradas canónicas mínimas y separación por intento/propósito; no sustituir datos ausentes ni filtrar contactos/IDs/digests. Verificar RED con PostgreSQL real, sin guardar STARTED ficticio. (D3; FR-006–009; AC-012–015; SC-002/004/005; OBS-007-05) **Depende de**: T021.
- [x] T023 [US1] [GREEN] Implementar P contable y sesiones R dedicadas en `apps/api/src/modules/notifications/notification-attempt.service.ts` y `apps/api/src/modules/notifications/notification-resource-session.ts`, con slot ligado a xid8, guard de reserva, actor null, orden y límites locales aprobados; no savepoints ni retry de R. Pasar RED y conservar presupuesto ante aborto. Según [data-model.md §4](data-model.md): `NotificationAttempt.id`, `NotificationAttempt.notification_id`, `NotificationAttempt.ordinal`, `NotificationAttempt.resource_xid`, `NotificationAttempt.resource_lock_key`, `NotificationAttempt.nonce`, `NotificationAttempt.prepared_at`, `NotificationAttempt.prepared_correlation_id`, `NotificationAttempt.status`, `NotificationAttempt.start_certainty`, `NotificationAttempt.resource_started_at`, `NotificationAttempt.acceptance_certainty`, `NotificationAttempt.observed_failure_at`, `NotificationAttempt.ack_observed_at`, `NotificationAttempt.closed_at`, `NotificationAttempt.reason_code`, `NotificationAttempt.consent_revision_checked`, `NotificationAttempt.account_digest_checked`, `NotificationAttempt.link_digest_checked`, `NotificationAttempt.contact_digest_checked`; aplicar las definiciones individuales, HMAC separado por propósito, nullabilidad y persistencia honesta de §4. **Depende de**: T022.
- [x] T024 [US1] [RED] Probar en `apps/api/tests/integration/notification-resource.test.ts` comando real post-lock con sobre/MIME/digest, exactitud temporal, permiso de versión/cuenta/contacto/vínculo/pertinencia, ambos órdenes revocación-inicio, cliente suspendido y backend terminado, xid/nonce viejo, segunda llamada sin nuevo comienzo y error antes/después de escritura con rollback. Barreras antes del comando y después de escritura antes de commit distinguen inicio de aceptación. Verificar también digests de revalidación confirmados en R, null tras rollback/pérdida no recuperada, recuperación positiva sin reconstruir el pasado y no equivalencia digest→inicio. Verificar RED. (B-007-01; D2–D4; FR-001/004–009; AC-002/004/010/012–015/020; SC-001–005) **Depende de**: T023.
- [x] T025 [US1] [GREEN] Implementar materializador PostgreSQL final en `apps/api/src/modules/notifications/demo-mail-capture.repository.ts` y `apps/api/src/modules/notifications/notification-eligibility.ts` e integrarlo con `apps/api/src/modules/notifications/notification-attempt.service.ts`; guard temporal dentro del comando de recurso, aceptación al commit y ninguna salida SMTP. Pasar RED, conservando null/UNKNOWN cuando rollback elimina evidencia de inicio. Según [data-model.md §5](data-model.md): `DemoMailCapture.id`, `DemoMailCapture.notification_id`, `DemoMailCapture.attempt_id`, `DemoMailCapture.envelope_from`, `DemoMailCapture.envelope_to`, `DemoMailCapture.rfc822_bytes`, `DemoMailCapture.mime_sha256`, `DemoMailCapture.octet_length`, `DemoMailCapture.message_id`, `DemoMailCapture.resource_started_at`, `DemoMailCapture.written_at`, `DemoMailCapture.resource_xid`, `DemoMailCapture.correlation_id`, `DemoMailCapture.template_version`. **Depende de**: T024.
- [x] T026 [P] [US1] [RED] Probar en `apps/api/tests/integration/notification-referred-confirmation.test.ts` programación PENDING/incierta/negativa/coherente/tardía y replay con asociación/ticket, sin reserva duplicada ni E reiniciado; comprobar también MIME sin información prohibida y cero SMTP administrativo con autenticación intacta. Verificar RED de integración referida. (FR-001/003/005/011/014/015; AC-003/004/008/015; SC-002–005/008) **Depende de**: T021.
- [x] T027 [US1] [GREEN] Integrar proveedor de pertinencia y programación referida en `apps/api/src/modules/notifications/notification-eligibility.ts`, `apps/api/src/modules/referrals/referral-scheduling.service.ts` y `apps/api/src/app.ts`; respetar inspectReferralScheduling/reconcileAttempt reales y recuperar intención sin repetir origen. Pasar RED de referido y regresión SPEC-004/005. **Depende de**: T026, T025.
- [x] T028 [US1] [CHECK] Validar confirmación de extremo a extremo mediante artefacto de fixture autorizado en `apps/api/tests/integration/notification-source.test.ts` y `apps/api/tests/integration/notification-resource.test.ts`, reconstruyendo intención/preparación/inicio/aceptación; sin buzón del paciente ni considerar bytes compuestos como entrega. Registrar resultados reales en `specs/007-notifications/tasks.md`. **Depende de**: T027.

---

## Phase 4: US3 — Revocar y comprender el consentimiento (P1)

**Goal**: Conservar control exclusivo del titular y mostrar capacidad DEMO con épocas/versiones y sin efectos en otros trámites.

**Independent Test / checkpoint**: GET/PUT propios validados por contrato; revoke/grant y respuestas tardías no restauran época anterior, y no alteran sesiones/citas/asistencia. AC-009–011. Puede comenzar por su RED contractual tras Foundation.

### Tests e implementación incremental

- [ ] T029 [P] [US3] [RED] Probar getOwnNotificationConsent/updateOwnNotificationConsent en `apps/api/tests/contract/notification-consent-demo.contract.test.ts`: validar schemas de respuestas/capacidad, optin-v1, expectedVersion, history, nulls, idempotencia/CSRF, error seguro/INVALID_JSON y prohibición de terceros. Verificar RED de semántica DEMO, preservando fixtures heredadas inactivas. (FR-002/009/010; AC-009–011/016/020; SC-001/005/006/008) **Depende de**: T009, T015, T017, T003.
- [ ] T030 [US3] [GREEN] Evolucionar DTO/capacidad de consentimiento en `apps/api/src/modules/patient-portal/notification-consent.service.ts`, `apps/api/src/modules/patient-portal/patient-portal-summary.service.ts` y `apps/web/src/features/patient-portal/patient-portal.api.ts`; conservar autoridad, canal y rutas existentes. Pasar los dos operationId del RED sin modificar SPEC-001/006 ni declarar entrega SMTP. **Depende de**: T029.
- [ ] T031 [US3] [RED] Probar revocar/reotorgar frente a pendientes, cambio de contacto/vínculo/estado/rol y respuestas antiguas sin restaurar preferencias en `apps/api/tests/integration/notification-consent-epochs.test.ts`; verificar RED de supresión por época y ausencia de efectos en sesión/citas/referencias/conformidades. Las carreras del recurso ya tienen RED anterior, se amplía este caso observable sin fabricar fallos. (FR-002/004/011; AC-002/009–011; SC-001) **Depende de**: T030, T025.
- [ ] T032 [US3] [GREEN] Implementar comparación de época y supresión sin reactivación en `apps/api/src/modules/notifications/notification-eligibility.ts` y `apps/api/src/modules/notifications/notification-intent.service.ts`; pasar RED de epochs y regresión del consentimiento SPEC-006, sin añadir una autoridad de consentimiento. **Depende de**: T031, T027.
- [ ] T033 [US3] [CHECK] Agregar y ejecutar regresión de recorridos propios de otorgamiento/revocación con capacidad DEMO en `apps/web/tests/e2e/spec007-consent.spec.ts`, usando fixtures actuales y protecciones contra GET/PUT tardíos; comprobar independencia de autenticación y asistencia, y registrar el resultado real en `specs/007-notifications/tasks.md`. **Depende de**: T032.

---

## Phase 5: US4 — Recuperación y resultados verificables (P1)

**Goal**: Recuperar resultados autoritativos, programar reintentos seguros y ofrecer operación mínima autorizada.

**Independent Test / checkpoint**: Provocar commit perdido/aborto y demostrar recibo único o UNKNOWN honesto; operador scoped/MFA consulta y solicita evaluación, nunca fuerza captura ni ve cuerpo/email. AC-012–016.

### Tests e implementación incremental

- [ ] T034 [US4] [RED] Probar recuperación autoritativa en `apps/api/tests/integration/notification-recovery.test.ts`: commit con respuesta perdida, R vivo y consulta negativa, pg_xact_status in progress/desconocido, try-lock fallido antes de filas con liberación inmediata, aceptación tardía tras proyección suprimida/expirada y xid/nonce cerrado. Verificar RED sin retransmitir por ausencia temporal. (D3; FR-006–009; AC-012–015/020; SC-002/004/005/008; B-007-01/OBS-007-05) **Depende de**: T025.
- [ ] T035 [US4] [GREEN] Implementar `apps/api/src/modules/notifications/notification-recovery.service.ts` con prueba de terminación/resultado, cierre de nonce, certeza separada y recuperación del objeto aceptado sin nuevo comienzo; pasar RED y conservar evidencia UNKNOWN sin inventar tiempos. **Depende de**: T034, T032.
- [ ] T036 [US4] [RED] Probar en `apps/api/tests/integration/notification-retries.test.ts` tres slots abortados sin cuarto, dos P, rechazo permanente, fallo transitorio acreditado con esperas exactas, observed_failure_at conservador y prohibición de intento con aceptación/evidencia desconocida; verificar RED. (FR-006–009/015; AC-008/012–015; SC-002–005) **Depende de**: T035.
- [ ] T037 [US4] [GREEN] Implementar estados y programación de reintentos en `apps/api/src/modules/notifications/notification-dispatch.service.ts` con coordinación P/R y recuperación, usando definiciones canónicas [data-model.md §3–5](data-model.md); pasar RED sin devolver slots consumidos ni reiniciar E/ventanas. **Depende de**: T036.
- [ ] T038 [P] [US4] [RED] Crear `apps/api/tests/contract/notifications-operations.contract.test.ts` para listAdministrativeNotifications/getAdministrativeNotification/requestAdministrativeNotificationRecovery; comprobar schemas reales de cuerpo/respuesta, enums, nulls, presupuesto, paginación y cursor, 400 INVALID_JSON, CSRF, idempotencia, versión y errores 401/403/404/409/429/503. Negar campo force/recipient/MIME adicional, MFA/ámbito insuficiente y autorización revocada antes de replay. Validar las combinaciones state/reasonCode/startCertainty/acceptanceCertainty de data-model.md §4, incluidos nulls, supresión/expiración y RecoveryView separado; verificar RED de las tres operaciones. (FR-005/009/010; AC-016/020; SC-005/006/008) **Depende de**: T003, T035.
- [ ] T039 [US4] [GREEN] Implementar `apps/api/src/modules/notifications/notifications.routes.ts`, `apps/api/src/modules/notifications/notification-operations.service.ts` y `apps/api/src/modules/notifications/notification-permissions.ts`; conectar en `apps/api/src/app.ts` scopes/acción/objeto/MFA y auditoría mínima, consulta sin sobres/cuerpos/IDs de cita y recuperación 202 que solo agenda evaluación. Pasar RED y registrar permisos en el catálogo existente sin concederlos por auditoría. **Depende de**: T038, T037.
- [ ] T040 [P] [US4] [RED] Probar construcción y lifecycle disabled en `apps/api/tests/integration/notification-worker.test.ts`: startup no habilita singleton operativo ni fija watermark definitivo, y deliveryActive=false sin habilitación. Probar activación exclusivamente en fixtures TEST aisladas, con guard de destino que rechace bases DEMO personales, watermark transaccional TEST, rechazo de entradas incompatibles, exclusión de legacy sin snapshot y selección que libera locks antes de cuenta/HRA; dos procesos y 100 evaluaciones equivalentes con aceptación única; shutdown/reinicio no pierde intención. Verificar RED sin acreditar preparación operativa por una fixture parcial. Gate completo posterior T068/T069. (D1/D2/D5; FR-003/007/011; AC-011/012/015; SC-001/002/004) **Depende de**: T037.
- [ ] T041 [US4] [GREEN] Construir `apps/api/src/modules/notifications/notification-worker.ts` y `apps/api/src/modules/notifications/notification-mechanism.service.ts`, integrando startup/drain en `apps/api/src/server.ts` y `apps/api/src/app.ts`; pasar RED con enabled=false y deliveryActive=false por defecto operativo, sin activar singleton ni fijar watermark definitivo al construir/arrancar. La activación para pruebas solo modifica fixtures TEST aisladas, nunca bases DEMO personales, y no acredita preparación operativa. Preparar el mecanismo interno para el gate posterior T068/T069; respetar límites locales de pool/operación del Plan, sin API de activación ni nuevos servicios. **Depende de**: T040, T039.
- [ ] T042 [US4] [RED] Crear E2E de consulta/recuperación autorizadas y rechazo de terceros en `apps/web/tests/e2e/spec007-notification-operations.spec.ts`; comprobar todas las combinaciones de NotificationView.state, reasonCode, startCertainty y acceptanceCertainty documentadas en data-model.md §4: P durable sin prueba de inicio, prueba negativa autoritativa, inicio desconocido, aceptación desconocida, aceptación durable y supresión/expiración/recuperación. PREPARED/UNKNOWN son estado de intento, razón o certeza según el campo, nunca NotificationView.state; P solo no prueba NOT_STARTED. Verificar RED de UI y coherencia con T038, presupuesto separado de comienzos y resourceStartedAt nullable, sin cuerpos/contactos/digests ni promesas de lectura. (FR-005/009/010; AC-016/020; SC-005/006/008) **Depende de**: T039.
- [ ] T043 [US4] [GREEN] Implementar `apps/web/src/features/notifications/AdministrativeNotificationsPage.tsx` y `apps/web/src/features/notifications/notifications.api.ts`, integrando ruta `/admin/notificaciones` en `apps/web/src/app/App.tsx` y enlace autorizado en `apps/web/src/app/Layout.tsx`; pasar E2E RED con proyección contractual, certeza/presupuesto y foco útil. No crear buzón paciente, exportación o control de ámbitos. **Depende de**: T042, T041.
- [ ] T044 [US4] [CHECK] Verificar recorrido solicitud→evaluación→resultado en `apps/api/tests/integration/notification-recovery.test.ts` y `apps/web/tests/e2e/spec007-notification-operations.spec.ts`, incluida aceptación recuperada sin duplicar y 404 seguro; registrar evidencia real en `specs/007-notifications/tasks.md`. Un estado UNKNOWN no autoriza cerrar tareas de aceptación funcional. **Depende de**: T043.

---

## Phase 6: US6 — Controles y estados accesibles (P1)

**Goal**: Consentimiento y operación comprensibles y accesibles, distinguiendo capacidad, inicio, aceptación y observación.

**Independent Test / checkpoint**: Recorrer por teclado y tecnologías de asistencia en escritorio y 320 CSS px, verificar estados/avisos sin color y cero entrega/lectura inferidas. AC-019–020. Aceptación humana definitiva depende de T070–T071; estas no se consideran completadas aquí.

### Tests e implementación incremental

- [ ] T045 [US6] [RED] Crear `apps/web/tests/e2e/spec007-accessibility.spec.ts` con controles de consentimiento y vista operativa, teclado, lector/árbol accesible, anuncios, foco visible/no oculto y reflujo 320 CSS px; verificar RED de estados/textos DEMO nuevos con axe y aserciones de interacción. (FR-012; AC-019/020; SC-009) **Depende de**: T033, T044.
- [ ] T046 [P] [US6] [RED] Crear `apps/web/tests/e2e/spec007-demo-capability.spec.ts` para deliveryActive=false/true, contraste entre capacidad y aceptación, correos genéricos y ausencia de «entregado/leído»; verificar RED de aviso honesto, sin inventar aprobación docente/HRA. (D5; FR-009/012; AC-011/019/020; SC-008/009; OBS-007-08) **Depende de**: T033, T044.
- [ ] T047 [US6] [GREEN] Actualizar `apps/web/src/features/patient-portal/NotificationConsentPanel.tsx`, `apps/web/src/features/patient-portal/PatientPortalPage.tsx` y `apps/web/src/features/notifications/AdministrativeNotificationsPage.tsx` para textos DEMO, estados accesibles y navegación; pasar ambos RED sin exponer MIME en producto ni alterar consentimiento o asistencia. **Depende de**: T045, T046.
- [ ] T048 [US6] [CHECK] Ejecutar regresión automatizada de UI nueva y existente pertinente con `apps/web/tests/e2e/spec007-accessibility.spec.ts`; conservar resultados y capturas sintéticas mínimas en la evidencia de `specs/007-notifications/tasks.md`, dejando las evaluaciones humanas finales pendientes hasta su ejecución. **Depende de**: T047.

---

## Phase 7: US2 — Recordatorios y cambios pertinentes (P2)

**Goal**: Completar reprogramación, cancelación, afectación directa/sweep y recordatorio con identidad/tiempo/obsolescencia aprobados.

**Independent Test / checkpoint**: Usar reloj/locks controlados y cinco tipos de evento; comparar antes/en/después de límites, cambios fallidos, estado vigente, T cancelado y asignaciones sucesivas sin rejuvenecer E. AC-005–008.

### Tests e implementación incremental

- [ ] T049 [US2] [RED] Probar en `apps/api/tests/integration/notification-reschedule.test.ts` reprogramación consolidada/fallida, nueva asignación, E/T originales e invalidación de recordatorios/reintentos anteriores; cambios a menos de/exactamente/más de 24 h reevaluados independientemente. Verificar RED del nuevo evento. (FR-003/004/011/014/015; AC-005/006/008; SC-003/004) **Depende de**: T028, T037.
- [ ] T050 [US2] [GREEN] Integrar captura de reprogramación y obsolescencia en `apps/api/src/modules/appointments/lifecycle.service.ts` y `apps/api/src/modules/notifications/notification-eligibility.ts`, sin mutar asignación/cita por el aviso; pasar RED y regresión de reprogramación propia/asistida. Reutilizar campos canónicos de [data-model.md §2–3](data-model.md) sin snapshots con locks nuevos después de HRA. **Depende de**: T049, T032.
- [ ] T051 [P] [US2] [RED] Probar cancelación confirmada y fallida, uso del T cancelado, supresión de recordatorios y vencimiento min(E+24 h,T) en `apps/api/tests/integration/notification-cancel.test.ts`; verificar RED del aviso genérico sin afirmar cupo disponible. (FR-003/004/011/014/015; AC-007/008; SC-003/004/008) **Depende de**: T028, T037.
- [ ] T052 [US2] [GREEN] Integrar evento CANCELLED en `apps/api/src/modules/appointments/lifecycle.service.ts` y pertinencia en `apps/api/src/modules/notifications/notification-eligibility.ts`, conservando origen/cupo/ticket existentes y barrera exterior; pasar RED de cancelación sin tocar reglas transaccionales de disponibilidad. **Depende de**: T051, T050.
- [ ] T053 [P] [US2] [RED] Probar afectación directa y sweep en `apps/api/tests/integration/notification-impacts.test.ts`: contexto SHARED antes de HRA, FKs implícitas, effective_at distinto de E de evento consolidado, historial no rejuvenecido, afectación resuelta/obsoleta y reactivación sin nuevo recordatorio. Verificar RED de ambas fuentes. (D1/D2; FR-003/004/011/014/015; AC-007/008; SC-003/004; OBS-007-04/06) **Depende de**: T028, T037.
- [ ] T054 [US2] [GREEN] Conectar captura en `apps/api/src/modules/appointments/appointment-impact.service.ts` y `apps/api/src/modules/appointments/appointment-impact-sweep.ts`, con proveedores/puerto de `apps/api/src/app.ts`; pasar RED sin cuenta/FK tardía tras HRA ni nueva hora E al recuperar. Mantener distinción impacto/cancelación y revisar todos los llamadores inventariados. **Depende de**: T053, T052.
- [ ] T055 [P] [US2] [RED] Probar recordatorio único por asignación en `apps/api/tests/integration/notification-reminders.test.ts`, reloj dentro del recurso post-lock y límites antes/en/después de T−24 h/T−2 h, reservas tardías, nuevos horarios, cola/retry vencidos y commit posterior a inicio válido; verificar RED de generación/selección del recordatorio. (D4; FR-004/008/014/015; AC-001/005–008/013–015; SC-003–005; OBS-007-07) **Depende de**: T028, T041.
- [ ] T056 [US2] [GREEN] Integrar generación/selección de REMINDER en `apps/api/src/modules/notifications/notification-intent.service.ts` y `apps/api/src/modules/notifications/notification-worker.ts`, usando `apps/api/src/modules/notifications/notification-policy.ts` y recurso real para tiempo; pasar RED sin aviso nuevo por antelación insuficiente, cambio de correo o época revocada. **Depende de**: T055, T054.
- [ ] T057 [US2] [CHECK] Agregar y ejecutar recorrido de cinco eventos y obsolescencia desde portal/citas con `apps/web/tests/e2e/spec007-appointment-notices.spec.ts` y `apps/api/tests/integration/notification-reminders.test.ts`; comprobar artefactos solo por fixture autorizada y trazabilidad COM-086 reprogramaciones/COM-092 reintentos. Registrar resultados reales en `specs/007-notifications/tasks.md`. **Depende de**: T056, T048.

---

## Phase 8: US5 — Límites del aviso de cupo (P2)

**Goal**: Explicar que un aviso no inscribe ni adjudica y preservar RF-031 pendiente, sin construir espera.

**Independent Test / checkpoint**: Recorrer portal, liberar cupo y otorgar opt-in; no aparecen inscripción/oferta/retención/reserva por aviso y la explicación del límite resulta visible. AC-017–018.

### Tests e implementación incremental

- [ ] T058 [US5] [RED] Crear `apps/web/tests/e2e/spec007-no-waitlist.spec.ts` y `apps/api/tests/integration/notification-scope.test.ts`: opt-in, liberación o aviso no inscriben/retienen/adjudican cupo; falta explicación clara del diferimiento en el portal constituye el caso RED. Las aserciones de ausencia ya satisfechas se conservan como regresión sin fabricar RED. (FR-011/013; AC-017/018/020; SC-007/008) **Depende de**: T048.
- [ ] T059 [US5] [GREEN] Mostrar límites de avisos/cupo en `apps/web/src/features/patient-portal/NotificationConsentPanel.tsx` y pasar RED/regresión de ausencia; preservar RF-031 como pendiente global sin etapa futura asignada en `specs/007-notifications/tasks.md`. No crear endpoints/modelos de espera ni declarar RF-031 satisfecho. **Depende de**: T058.

---

## Phase 9: Polish & controles transversales

**Goal**: Regresión completa proporcional, mediciones, accesibilidad y evaluación humana reales, cierre trazable.

**Independent Test / checkpoint**: Cada gate técnico y humano conserva resultado real. Un fallo o revisión humana no ejecutada impide declarar aceptación final; no se heredan excepciones de otras especificaciones.

### Tests e implementación incremental

- [ ] T060 [CHECK] Ejecutar validación final clean/upgrade poblado/siembra doble desde `apps/api/tests/integration/notification-persistence.test.ts` y `apps/api/tests/integration/notification-seed.test.ts` con todos los escritores integrados; revisar checksum 0001–0017, invariantes de 0018/0019 y estado disabled/cutover. Registrar resultados reales sin migrar base personal o autorizar backfill de elegibilidad. **Depende de**: T057, T059.
- [ ] T061 [CHECK] Medir contención y regresión de citas con dos procesos, 100 evaluaciones equivalentes, writer EXCLUSIVE en cola, impactos/sweep y FKs en `apps/api/tests/integration/notification-contention.test.ts`; usar señales/pg_locks y baseline de T001, sin sleeps, ampliar timeouts globales ni optimizaciones fuera del Plan. Cualquier fallo exige corrección mínima y repetir escenario/regresión afectada. (ARQ-007-02/03/08; B-007-01; SC-001–005) **Depende de**: T060.
- [ ] T062 [CHECK] Ejecutar `npm.cmd run lint` definido en `package.json`, incluyendo los archivos nuevos; corregir solo defectos del incremento y registrar salida real en `specs/007-notifications/tasks.md`, sin nuevas dependencias o relajación de reglas. **Depende de**: T061.
- [ ] T063 [CHECK] Ejecutar `npm.cmd run typecheck` desde `package.json` para `apps/api/package.json` y `apps/web/package.json`, verificando cliente Prisma y DTO deliveryActive; registrar resultado real sin cambiar contratos cerrados para acomodar fallos. **Depende de**: T062.
- [ ] T064 [CHECK] Ejecutar `npm.cmd run build` desde `package.json` y comprobar outputs de `apps/api/package.json`/`apps/web/package.json`; preservar ausencia de credenciales/direcciones/cuerpos en artefactos publicados y no desplegar infraestructura. **Depende de**: T063.
- [ ] T065 [CHECK] Ejecutar regresión backend completa pertinente SPEC-001–006 y SPEC-007 con `npm.cmd test` desde `package.json`; verificar unitarias/integración PostgreSQL, autenticación con Mailpit y cero SMTP administrativo, sin ampliar timeouts para ocultar fallos. Registrar resultados reales en `specs/007-notifications/tasks.md`. **Depende de**: T064.
- [ ] T066 [CHECK] Revisar resultados de la suite contractual de esa misma ejecución backend en `apps/api/tests/contract/notifications-operations.contract.test.ts` y `apps/api/tests/contract/notification-consent-demo.contract.test.ts`: cinco operationId, nueve schemas, combinaciones de NotificationView de data-model.md §4 y RecoveryView separado, restricciones del contrato y negativos; ejecutar selectivamente solo si faltó cobertura o hubo correcciones, no duplicar suites por rutina. **Depende de**: T065.
- [ ] T067 [CHECK] Ejecutar `npm.cmd run test:e2e` de `package.json`/`apps/web/package.json` con datos sintéticos y capturas de pruebas controladas; validar recorridos nuevos y regresión UI SPEC-001–006, minimización y ausencia de bandeja/reportes/espera. Registrar fallos/saltos reales en `specs/007-notifications/tasks.md`. **Depende de**: T066.
- [ ] T068 [RED] Probar el gate de preparación para habilitación completa en `apps/api/tests/integration/notification-worker.test.ts`: rechazar habilitación prematura con cualquier fuente/escritor/validación pendiente, escritor incompatible aún activo o procedimiento coordinado no acreditado; no aceptar un flag local como prueba de ausencia de procesos. Verificar cobertura de confirmaciones propias/asistidas/referidas, reprogramaciones, cancelaciones, afectaciones directas/sweep, recordatorios e integración de cinco eventos. La consulta de preparación no cambia enabled/activated_from; habilitar en fixture TEST no cambia ni acredita singleton operativo. Verificar RED y rechazo de bases DEMO personales, sin despliegue real. (I1; D1/D2/D5; FR-001–004/011/014/015; AC-001–015; SC-001–007) **Depende de**: T013, T027, T041, T050, T052, T054, T056, T057, T067.
- [ ] T069 [GREEN] Completar el gate interno en `apps/api/src/modules/notifications/notification-mechanism.service.ts`, pasando T068: comprobar preparación sin mutar capacidad/watermark, validar esquema y todos los escritores/fuentes y exigir evidencia del procedimiento coordinado sin procesos incompatibles. Probar la ruta de habilitación bajo EXCLUSIVE exclusivamente en fixtures TEST verificadas, con watermark transaccional; no exponer API, activar al startup ni tocar bases personales. Ejecutar regresión afectada y controles técnicos pertinentes tras este GREEN antes de gates humanos. La habilitación operativa real queda sujeta a autorización y coordinación posteriores del entorno; completar esta tarea demuestra preparación, no constituye despliegue ni enabled=true operativo. **Depende de**: T068.
- [ ] T070 [HUMAN] Realizar revisión humana WCAG 2.2 AA de consentimiento y operación, con teclado, lector de pantalla, foco, anuncios, contraste y reflujo 320 CSS px según `specs/007-notifications/quickstart.md` G; registrar evidencia real en `specs/007-notifications/tasks.md`. Mantener pendiente si no se ejecuta; no heredar excepciones de SPEC-006. (FR-012; AC-019/020; SC-009) **Depende de**: T069.
- [ ] T071 [HUMAN] Ejecutar evaluación SC-008 con cinco participantes reales usando identidades sintéticas, protocolo de `specs/007-notifications/quickstart.md` G y artefactos DEMO autorizados; registrar respuestas agregadas reales en `specs/007-notifications/tasks.md`, sin datos personales ni respuestas inventadas por Codex. Comprobar captura/aceptación/visualización frente a entrega SMTP/recepción/lectura y aviso que no reserva; dejar pendiente hasta ejecutarse. (OBS-007-08; AC-020; SC-008) **Depende de**: T069.
- [ ] T072 [CHECK] Consolidar evidencia y estado real de tareas en `specs/007-notifications/tasks.md`, verificar SC-001 literal, cobertura FR/AC/SC/D1–D5/ARQ/OBS-007-01–08, alcance y ausencia de cambios heredados no autorizados; revalidar quickstart y gates humanos sin inventar aprobaciones, registrar commits individuales, publicar rama autorizada y verificar HEAD/CI. No integrar main ni abrir PR sin autorización. (SC-001–009) **Depende de**: T070, T071.

---

## Resumen de unidades planificadas

| Fase | Historia     | Total | RED | GREEN | Otras |
| ---- | ------------ | ----- | --- | ----- | ----- |
| 1    | Setup        | 3     | 0   | 0     | 3     |
| 2    | Foundational | 14    | 7   | 7     | 0     |
| 3    | US1          | 11    | 5   | 5     | 1     |
| 4    | US3          | 5     | 2   | 2     | 1     |
| 5    | US4          | 11    | 5   | 5     | 1     |
| 6    | US6          | 4     | 2   | 1     | 1     |
| 7    | US2          | 9     | 4   | 4     | 1     |
| 8    | US5          | 2     | 1   | 1     | 0     |
| 9    | Polish       | 13    | 1   | 1     | 11    |

Total: 72 tareas; 27 RED, 26 GREEN, 15 CHECK, 2 SETUP y 2 HUMAN. Dos RED de accesibilidad/avisos confluyen en el mismo GREEN, sin reducir su cobertura.

## Dependencies & Execution Order

### Dependencias de fase e historia

Setup completo (T001–T003) precede al gate Foundational (T004–T017). Todos los trabajos US requieren Foundation completo, aunque sus aristas individuales destaquen el subconjunto que consumen. El orden por defecto es US1 → US3 → US4 → US6 → US2 → US5; las pruebas marcadas [P] pueden adelantarse con todos sus prerrequisitos cumplidos y bases TEST separadas. El orden numérico es topológico, no autorización para ejecutar una tarea con su «Depende de» pendiente.

| Historia    | Entrada y dependencias adicionales                                                                          | Gate técnico local | Gate de aceptación                                   |
| ----------- | ----------------------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------- |
| US1 P1      | Foundation; T026 puede probarse tras T021 sin esperar T025                                                  | T028               | Casos AC-001–004 y regresión más gates transversales |
| US3 P1      | Foundation; contrato T029 independiente; epoch T031 requiere recurso T025 y T032 espera integración T027    | T033               | AC-009–011 y carreras strict SC-001                  |
| US4 P1      | Recurso T025, epoch T032; recuperación antes de retry/API                                                   | T044               | AC-012–016, evidencia y contratos                    |
| US6 P1      | T033/T044; pruebas T045/T046 independientes                                                                 | T048               | T070/T071 humanas, además del gate automatizado      |
| US2 P2      | T028/T037 y recurso/worker; GREEN de lifecycle serializado T050→T052; impacto T054 antes de generación T056 | T057               | AC-005–008 y límites de recurso                      |
| US5 P2      | T048; no depende de construir espera ni de terminar US2                                                     | T059               | AC-017–018, RF-031 aún pendiente                     |
| Transversal | T057 y T059                                                                                                 | T060–T069          | T070/T071 antes de T072                              |

Gate I1: T068 depende directamente de T013/T027/T041/T050/T052/T054/T056/T057/T067; T069 depende de su RED T068. Incluye transitivamente T012 (inventario), T019/T028 (confirmaciones y regresión), T049–T056 (fuentes US2), T060–T067 (validación técnica). T055 conserva T041 como construcción previa; no existe arista T056→T041. T070/T071 dependen del gate completo y T072 de ambos humanos. No hay tarea de activación operativa real autorizada.

Correspondencia de IDs respecto de 8189099: T001–T067 sin cambios; antiguos T068→T070, T069→T071 y T070→T072; T068/T069 son nuevos RED/GREEN de preparación. Ninguna tarea se considera ejecutada por renumerarla.

### Camino crítico

Rama técnica más larga (por número de dependencias, sin estimación inventada de duración):

`T001→T002→T004→T005→T006→T007→T010→T011→T012→T013→T014→T015→T018→T019→T020→T021→T022→T023→T024→T025→T031→T032→T035→T036→T037→T039→T042→T043→T044→T045→T047→T048→T058→T059→T060→T061→T062→T063→T064→T065→T066→T067→T068→T069→T070→T072`.

También se necesitan las ramas RED T026/T029/T031/T034/T038/T040/T042/T046 y los cambios T049–T057 antes de converger en T060. T071 puede ser el último gate humano tanto como T070; el plazo real depende de disponibilidad de participantes, no solo del largo del DAG. No llamar a esta ruta una estimación de calendario.

### Oportunidades y ejemplos por historia

- Setup: T002 y T003 después de T001, archivos/artefactos distintos; T016 puede avanzar tras T007 junto al trabajo de barrera/seed. Mantener bases aisladas por suite.
- US1: tras T021, ejecutar T022 y T026 en paralelo (preparación y referido en pruebas distintas). T027 espera ambos T026 y T025. No paralelizar escritores de los mismos repositorios de recurso.
- US3: T029 puede avanzar junto a T018 después de Foundation. El GREEN T030 puede avanzar fuera del camino de booking porque sus DTO/rutas existentes son distintos; T032 espera T027 por el archivo compartido notification-eligibility.ts.
- US4: T036 y T038 tras T035 son pruebas en archivos distintos; T040 puede avanzar tras T037 mientras T039 trabaja API, y T042 tras T039 mientras finaliza startup T041. Serializar GREEN que edita app.ts.
- US6: T045 y T046 tras T033/T044; T047 requiere ambos. Las escrituras de evidencia humana en tasks.md son seriales, aunque se pueda coordinar disponibilidad de evaluadores; no se marca [P] falsamente sobre el mismo archivo.
- US2: tras T028/T037, T049, T051 y T053 en paralelo; T055 también tras T041. Los GREEN T050/T052/T054/T056 conservan orden por lifecycle/eligibility/worker compartidos. No saltar RED por tener un helper genérico previo.
- US5: T058 puede avanzar tras T048 junto a pruebas API US2 en bases distintas; T059 modifica NotificationConsentPanel.tsx solo después de T047, sin competir con cambios de UI P1. No hay dos tareas internas independientes: su RED→GREEN se mantiene serial.

No ejecutar simultáneamente tareas que escriban el mismo archivo, compartan base/fixture mutable o modifiquen helpers comunes; [P] es una oportunidad después de prerequisitos, no obligación de usar agentes.

## Trazabilidad y cobertura

| FR     | AC                         | SC                     | Tareas de implementación / validación            |
| ------ | -------------------------- | ---------------------- | ------------------------------------------------ |
| FR-001 | AC-001–004                 | SC-001–002             | T018–T028, T065                                  |
| FR-002 | AC-002/009–011             | SC-001/006             | T008–T013, T018–T019, T029–T033                  |
| FR-003 | AC-001–003/012/015         | SC-001/003–005         | T018–T028, T040–T041, T049–T056                  |
| FR-004 | AC-002–003/008/010–015     | SC-001/003–005         | T010–T013, T024–T025, T031–T032, T049–T056, T061 |
| FR-005 | AC-004/016/020             | SC-002/006/008         | T014–T017, T024–T028, T038–T044, T065–T071       |
| FR-006 | AC-012–015/020             | SC-002/004–005         | T020–T025, T034–T041, T061                       |
| FR-007 | AC-013–015                 | SC-004–005             | T004–T015, T018–T028, T034–T041                  |
| FR-008 | AC-008/013–015             | SC-003–005             | T016–T017, T036–T037, T055–T057                  |
| FR-009 | AC-014–015/020             | SC-004–005/008         | T024–T025, T034–T044, T046–T048, T071            |
| FR-010 | AC-009/016                 | SC-001/006             | T008–T015, T029–T033, T038–T044, T065–T067       |
| FR-011 | AC-003/006–008/011/018/020 | SC-001/003–004/007–008 | T018–T028, T031–T033, T049–T059, T065–T071       |
| FR-012 | AC-019–020                 | SC-009                 | T045–T048, T067–T070                             |
| FR-013 | AC-017–018                 | SC-007                 | T058–T059, T072                                  |
| FR-014 | AC-001–004/006–008/016/020 | SC-002–003/006/008     | T018–T028, T038–T044, T049–T057, T071            |
| FR-015 | AC-001/005–008/013–015     | SC-003–005/008         | T016–T017, T024–T025, T036–T037, T049–T057       |

| Diseño / observación                | Tareas que lo hacen verificable                                  |
| ----------------------------------- | ---------------------------------------------------------------- |
| D1 / ARQ-007-01/05                  | T006–T007, T018–T021, T026–T028, T040–T041, T049–T056, T068–T069 |
| D2 / ARQ-007-02                     | T010–T015, T024–T025, T053–T054, T061                            |
| D3 / ARQ-007-03/04/08               | T020–T025, T034–T041, T061                                       |
| D4 / ARQ-007-07                     | T016–T017, T024–T025, T049–T057                                  |
| D5 / ARQ-007-06/09                  | T008–T015, T029–T048, T065–T071                                  |
| B-007-01, pruebas pendientes        | T024–T025, T031–T037, T040–T041, T061                            |
| OBS-007-01, COM corregidos          | T026–T028, T036–T037, T057, T072                                 |
| OBS-007-02, privacidad ratificada   | T014–T017, T024–T028, T038–T048, T065–T071                       |
| OBS-007-03, RF-031 pendiente        | T058–T059, T072                                                  |
| OBS-007-04, recordatorios obsoletos | T049–T057                                                        |
| OBS-007-05, evidencia/presupuesto   | T014–T015, T022–T025, T034–T037                                  |
| OBS-007-06, barrera/locks/FKs       | T010–T015, T022–T025, T053–T054, T061                            |
| OBS-007-07, tiempo real             | T016–T017, T024–T025, T055–T057                                  |
| OBS-007-08, honestidad académica    | T029–T030, T042–T048, T070–T071                                  |

### Modelo de datos y contrato

Citas de cada campo restringido se encuentran en los GREEN escritores: NotificationSourceSnapshot T019 (§2), AdministrativeNotification T021 (§3), NotificationAttempt T023 (§4), DemoMailCapture T025 (§5), NotificationEvidence T015 (§6), NotificationScope/NotificationMechanismState T009 (§6–7). T007 resuelve su persistencia conjunta, restricciones, índices e inmutabilidad; estas citas también gobiernan ese incremento, sin reinterpretar la fuente canónica. Los tres digests de NotificationAttempt se citan individualmente, sin alias compuesto; restantes campos agrupados y E/T se resuelven con la convención inicial.

| operationId aprobado                      | Historia | RED → GREEN | Regresión      |
| ----------------------------------------- | -------- | ----------- | -------------- |
| getOwnNotificationConsent                 | US3      | T029→T030   | T033/T066      |
| updateOwnNotificationConsent              | US3      | T029→T030   | T031–T033/T066 |
| listAdministrativeNotifications           | US4      | T038→T039   | T042–T044/T066 |
| getAdministrativeNotification             | US4      | T038→T039   | T042–T044/T066 |
| requestAdministrativeNotificationRecovery | US4      | T038→T039   | T034–T044/T066 |

No endpoint nuevo de SMTP, cuerpo, bandeja o administración de scopes. Los negativos y límites de los nueve schemas se prueban en T029/T038/T066, incluidas las proyecciones de data-model.md §4, propiedades extra, formatos, required, nulls, enums, límites numéricos y contratos reales HTTP, no solo shape de una ruta.

Asignación explícita de schemas: T029 cubre UpdateConsentRequest, ConsentResponse, ConsentEvent y ConsentSummary; T038 cubre NotificationView, NotificationPage, RecoverRequest y RecoveryView; ambos cubren SafeError. T066 verifica los nueve sin sustituir las respuestas HTTP por ejemplos documentales.

## Implementation Strategy

### MVP first y entrega incremental

MVP técnico de US1: Setup + Foundation + T018–T028 para demostrar confirmación consentida sobre artefacto de validación, con la garantía del recurso ya probada. Esto no habilita por sí solo operación final ni declara aceptación del incremento completo. El incremento técnico P1 agrega US3/US4/US6 y sus controles de recuperación/acceso; no constituye MVP operativo habilitable. La capacidad operativa sigue deshabilitada hasta completar también US2/US5, validación técnica y gate T068/T069; comprobar preparación no ejecuta habilitación operativa. La entrega final SPEC-007 incluye también US2/US5 y gates T060–T072. No reducir el alcance aprobado al MVP.

Entregar por unidades RED→GREEN con regresión y commit individual. Completar Source/Intent/R/P antes de recuperación, recuperación antes de operación/worker, luego UI y eventos restantes; las pruebas independientes pueden adelantarse según el DAG. No ejecutar despliegue público, fusionar main ni abrir PR por completar una fase.

## Notes y validación documental de Tasks

### Ejecución Implement — evidencia por incremento

- T028: checkpoint US1 real fuente→intención→P→comando R→commit/artefacto y supresión, con confirmaciones propias/asistidas/referidas. Ejecución conjunta notification-source/resource/referred-confirmation: 21 passed / 3 archivos, 56.25 s, cero saltos. Inspección del artefacto exclusivamente en fixture, sin buzón paciente ni entrega SMTP atribuida. Los gates humanos y validación técnica final continúan pendientes.

- T026/T027: RED 2 failed por ausencia de fuente referida / 1 regresión PENDING→NOT_COMMITTED passed. GREEN programación: 5 passed / 2 archivos; conciliación/fuente ampliada: 9 passed / 3 archivos, 16.44 s, sin saltos. Captura posterior al recibo en la misma transacción, inspectReferralScheduling real antes de elegibilidad, scheduling_attempt_id histórico y proveedor SQL de asociación/ticket/recibo dentro del recurso. Proyección SQL de asociación incoherente rechazada, MIME sin IDs/folio, aceptación coherente única y evaluación tardía EXPIRED sin reiniciar E ni reservar otra cita. Fuente activa sin puerto inyectado falla cerrada; replay no recaptura. Typecheck API y ESLint aprobados.

- T024/T025: RED inicial 7 failed por materializador ausente; ampliación detectó pérdida real .123456→.123000 al copiar timestamps mediante Date y se corrigió con copia/comparación íntegra en SQL. GREEN final recurso+fuente: 18 passed / 2 archivos, 54.99 s; regresión lifecycle anterior: 19 passed / 3 archivos. Casos: correo íntegro único/doble llamada R, aceptación solo visible tras commit, revocación antes/después del comando, vencimiento post-lock, cuenta/rol/contacto/verificación/vínculo/época/pertinencia inválidos, nonce incorrecto, xid obsoleto, backend terminado, timeout idle servidor y rollback antes/después de escritura con presupuesto durable. Digests solo de revalidación real y nulos tras rollback; errores PG normalizados sin MIME/contacto/detail/cause. Proveedor SQL de pertinencia propiedad de citas inyectado; reloj TEST verificado en base aislada, producción clock_timestamp dentro del comando. Typecheck API y ESLint aprobados. CI de la corrección de upgrade de1e9d4a1e4ad6df910b29a9ca9949047f36f1d9 (46779215146) satisfactoria, sin reejecutar la CI fallida. No se declara aún la validación integral B-007-01 ni gates técnicos finales.

- T022/T023: RED 3 failed por P/R ausentes; GREEN ampliado 5 passed / 1 archivo, 11.59 s, cero omisiones; typecheck API y ESLint aprobados. Dos P equivalentes y replay convergen en un slot; P completa mientras EXCLUSIVE espera a R, sin readquirir SHARED ni adquirir cuenta/HRA. Se bloqueó la respuesta después de COMMIT durable y se terminó ese backend TEST: recuperación conserva id/ordinal y presupuesto 1. P confirma incluso con R ya terminado, sin inventar comienzo ni digests. R dedicado READ COMMITTED, xid8/nonce/fence, límites locales 1s/2s/2s y watchdog 5s; sin reconexión/savepoints. Tres HMAC con claves/arrays separados por propósito/intento y microsegundos; no autoridad ni evidencia de inicio. Inyección de fallo restringida a URL local TEST aleatoria y NODE_ENV=test.

- Corrección de CI 46777728255: único fallo backend (256 passed / 1 timeout) en upgrade poblado 0017, por lanzar 17 procesos Prisma resolve. El corte histórico ahora se copia exactamente a directorio temporal propio, se aplica con un único Prisma migrate deploy real y se elimina tras verificar el destino absoluto; configuración temporal sin credenciales. Se conservan archivos/checksums originales y timeout 60 s. Validación persistencia completa: 5 passed / 1 archivo, 10.10 s; typecheck y ESLint aprobados. No se relanzó la CI fallida ni se ampliaron timeouts.

- T020/T021: RED 2 failed por consumidor ausente. GREEN y regresión de fuente: 5 passed / 2 archivos, 10.12 s, cero omisiones; 100 evaluaciones concurrentes equivalentes devuelven una sola identidad, replay conserva E/T, dos eventos elegibles distintos producen dos intenciones y fuentes ineligible no se convierten. Descubrimiento acotado a 25 sin locks cuenta/HRA retenidos; unicidad PostgreSQL, sin repetir reserva ni resetear plazos. Typecheck API y ESLint aprobados. CI del punto T017 (46777728255): lint/typecheck/build correctos, backend 256 passed / 1 failed por timeout 60 s del upgrade 0017; se investiga el coste de 17 procesos Prisma resolve, sin ampliar timeouts ni relanzar CI.

- T018/T019: RED 2 failed por ausencia de snapshots tras reserva propia/asistida consentida. GREEN con reservas propias/asistidas existentes: 5 passed / 3 archivos, 8.21 s, cero saltos; typecheck API y ESLint aprobados. Snapshot en transacción fuente con UUID/E/T originales y digest versionado, replay sin nuevas filas, decisión ineligible sin destinatario y sin campaña tras opt-in posterior. Trigger TEST que rechaza snapshot revierte cita/evento/ocupación; sin consumidor queda snapshot recuperable y cero intenciones. Puerto shared inyectado desde app.ts; ninguna importación notifications↔appointments circular. Mecanismo solo habilitado en bases TEST aleatorias verificadas bajo EXCLUSIVE; operación ordinaria disabled, sin watermark definitivo.

- T016/T017: RED 3 failed por módulos aún ausentes; GREEN 3 passed / 1 archivo, 206 ms, cero saltos. Ventanas semiabiertas y antelación exacta 24 h, inmediatos min(E+24h,T), reintentos solo NOT_COMMITTED transitorio con presupuesto y esperas 1/5 min. Composición de cinco MIME genéricos con portal /mi-portal sin query, Message-ID opaco, SHA-256 y límite 16 KiB; contacto no sintético rechazado. Nodemailer solo streamTransport/buffer, sin adaptador SMTP. Se corrigió union Buffer/Readable mediante guard de integridad; typecheck API y ESLint aprobados.

- T014/T015: RED 1 failed por repositorio ausente / 1 regresión append-only passed. GREEN final con auditoría: 8 passed / 3 archivos, 3.65 s, sin saltos. Cuenta bloqueada FOR UPDATE en conexión independiente no impide P con actor null; trigger TEST rechaza auditoría y se comprueba rollback completo de evidencia. Metadata privada rechazada antes de SQL, evidencia inmutable y actor PREPARED atribuido rechazado. Repositorio comparte transacción Prisma/pg con AuditRepository; preexistente bitácora conserva minimización. Typecheck API y ESLint aprobados.

- T012/T013: RED 8 failed / 1 passed: siete entradas sin barrera y reserva real que no bloqueaba en EXCLUSIVE. GREEN inventario/impactos/consentimiento: 15 passed / 3 archivos; referido: 2 passed / 1 archivo; activación/contact-delivery/RBAC: 14 passed / 3 archivos. Inventario caller→entrada→modo en notification-writer-inventory.test.ts, con fuente inválida rechazada; se verificó barrera antes de operación/cuentas/HRA en siete entradas. Tipado detectó revokeGrant invocado desde referencias: solo revoca delegación no consumida, sin evento de cita; su tipo se acotó a tx/now, sin inventar otra fuente ni alterar negocio. Typecheck y ESLint aprobados. Transporte auth intacto; singleton operativo continúa disabled.

- T010/T011: RED 2 failed (preámbulo no ejecutado y barrera ausente). GREEN con PostgreSQL real: SHARED coexistentes, EXCLUSIVE observado bloqueado mediante pg_locks, no readquisición mientras writer espera y cambio de modo rechazado. Preámbulo antes de advisory/authorize, incluido replay; contexto ligado a xid actual. Regresión con persistence-foundations: 6 passed / 2 archivos, 3.49 s, sin saltos; typecheck API y ESLint aprobados. Primera selección de regresión usó un nombre de archivo inexistente y solo ejecutó los dos casos nuevos; se corrigió al archivo real, sin atribuirle cobertura inexistente.

- T008/T009: RED 3 failed por singleton/permisos ausentes. GREEN y regresión histórica SPEC-006: 8 passed / 2 archivos, 41.83 s, cero omisiones; seed doble preserva scope revocado, watermark histórico y cuentas; cero consentimiento/fuentes/intenciones creados por siembra. Permisos read_work/recover para ADMISION_HRA sin ámbitos globales, no ADMIN_SEGURIDAD; singleton disabled y activated_from null inicial. Catálogo RBAC actualizado como dependencia directa. Primera regresión detectó una aserción SPEC-006 que comparaba toda la cola de migraciones con solo 0016/0017: se acotó exactamente a posiciones 15–17, sin modificar criterios ni migraciones. Typecheck API y ESLint aprobados.

- T006/T007: RED 2 failed por siete tablas ausentes (3 casos anteriores excluidos por filtro). GREEN selectivo 2 passed; regresión conjunta persistencia clean/upgrade poblado y reservas: 6 passed / 2 archivos, 26.05 s, cero omisiones. Tipado API y generación Prisma aprobados. 0019 incorpora siete entidades, checks de slots/certeza/HMAC/MIME, xid8, identidad única e índices, inmutabilidad/no borrado y fuente sin FK de destinatarios. Mapeo Prisma de campos/enum; SQL conserva FKs/índices parciales/triggers no representables por el cliente. Solo bases TEST aleatorias, con eliminación posterior; 0001–0017 sin diferencias.

- T004/T005: RED real 2 failed / 1 passed por ausencia de las seis acciones en clean y upgrade poblado 0017; checksums 0001–0017 y registros sintéticos comprobados. GREEN tras 0018 y enum Prisma aditivos: 6 passed en 2 archivos (persistencia y contrato auth), cero saltos, 21.52 s. prisma generate y typecheck API aprobados tras corregir inferencia genérica del arnés; ESLint de pruebas aprobado. Solo bases TEST creadas por fixture; ningún deploy sobre base DEMO. Migraciones 0001–0017 sin editar.

- T003: arnés Ajv 2020 estricto con formatos Zod, resolución de schemas/headers/respuestas y cinco operaciones. Vitest selectivo T003: 1 passed, 1 skipped por filtro (T004), compilación de nueve schemas y ejemplos positivos/negativos de recuperación. El comando selectivo correcto es npm.cmd run test --workspace apps/api -- <archivo> -t <patrón>; el wrapper raíz consumió -t en el primer intento, que ejecutó ambos casos (T003 pasó y T004 mostró RED real por seis acciones AuditAction ausentes). El arnés se conservará en los contratos HTTP reales; no se atribuye implementación a estos ejemplos.

- T002: smoke real mediante node --import tsx: fixture PostgreSQL 16 creada/migrada/sembrada y eliminada, dos titulares vinculados, operadores con/sin ámbito y seguridad; proceso Node independiente conectado al mismo destino TEST y cerrado. Guard rechaza destino DEMO y remoto; terminación de backend limitada a current_database. Señales Promise y reloj de fixture existente, sin sleeps ni cambios de timeouts. Se reutiliza patient-portal-fixture → appointments-fixture, que integra los soportes HTTP/autenticación existentes. ESLint y Prettier de los dos archivos aprobados.

- T001 (2026-12-01): rama 007-notifications y HEAD local/remoto c245afd2af927601dd62c5661dda4e8567335d2b comprobados; main local/remoto 2d101515df3eee79c36db44aa2cdc672d70cfe73, árbol inicialmente limpio. Constitución v1.0.0 y SC-001 conservados. Prerrequisitos nativos resuelven este FEATURE_DIR y todos los artefactos; requirements.md 16/16, solo lectura, sin hooks. Ignore existentes adecuados para este incremento; paquetes privados, sin publicación npm. Node 26.13.1, npm 11.20.0, Prisma/client 7.10.1 y Playwright 1.65.1 comprobados. Docker Desktop existente iniciado; daemon 29.9.3, PostgreSQL 16.16 local en 5433 y Mailpit local 1025/8025 disponibles. Consulta de diagnóstico exclusivamente a postgres, sin migrar ni sembrar hra_citas_v2. Bases futuras aleatorias hra_test_appointments_<32 hex> verificadas por fixture; PostgreSQL personal 18 en otro servicio excluido. Prisma requiere ejecución fuera del sandbox para sus procesos hijos. Comandos vigentes: npm.cmd run lint/typecheck/build, npm.cmd test, npm.cmd run test:e2e; pruebas selectivas mediante npm.cmd test -- <archivo>. T070/T071/T072 permanecen fuera del alcance autorizado.

El inventario T012/T013 es obligatorio antes de fuentes: booking/lifecycle/resultados, programación referida y conciliación, agendas/catálogos/impactos/sweep, consentimiento, contacto, roles/estado y link. Futuros cambios de correo/unlink deben integrarse con EXCLUSIVE; no se inventan rutas existentes. T040/T041 construyen el mecanismo y permiten activación aislada TEST; T068/T069 comprueban la preparación completa y prueban el cutover solo en TEST después de todas las fuentes. La habilitación operativa requiere autorización posterior del entorno y procedimiento coordinado comprobable sin escritor antiguo; una marca local no prueba ausencia de otros procesos.

La calidad documental se verifica en esta etapa: formato nativo, IDs, etiquetas/rutas, aristas acíclicas y RED anteriores, cobertura 6 US/15 FR/20 AC/9 SC, 7 entidades/campos y 5 operaciones, D1–D5/9 ARQ/8 OBS. SC-001 se compara literalmente con el HEAD aprobado sin editar spec.md. Los resultados funcionales, RED/GREEN y humanos siguen todos pendientes; Tasks no los da por aprobados. La ausencia de herramientas/datos de participantes bloquearía esas tareas de Implement, no autoriza fabricar resultados ni constituye un bloqueo de generación de Tasks.

Validación anterior de Tasks (8189099): la afirmación de 101 campos completamente resueltos era incorrecta; Analyze comprobó 98 referencias directas y tres sin definición canónica. Esta remediación añade las tres definiciones independientes y exige volver a comprobar las 101 referencias; los resultados documentales de esta intervención se registran tras la comprobación, sin atribuir resultados funcionales o humanos.

Validación documental de la remediación I1/C1/A1: 72 tareas pendientes (27 RED, 26 GREEN, 15 CHECK, 2 SETUP, 2 HUMAN), 108 aristas explícitas topológicas sin ciclos, cada GREEN con RED directo y camino crítico de 46 nodos según la secuencia anterior. El gate T069 tiene 68 predecesores transitivos, incluidas todas las fuentes y T060–T067; T070/T071 siguen siendo humanos obligatorios antes de T072. Se resolvieron 101/101 referencias Entity.field en siete entidades (24/24/20/14/12/4/3 en el orden de la sección de modelo), incluidas las tres definiciones individuales de C1. Cobertura documental comprobada: 6 US, 15 FR, 20 AC, 9 SC, cinco operationId y nueve schemas asignados explícitamente. Ajv compiló los nueve schemas; las diez filas de proyección son válidas como NotificationView y RecoveryView acepta EVALUATION_QUEUED; se rechazaron 20 ejemplos con state PREPARED/UNKNOWN y 40 con campos privados adicionales. Esto valida ejemplos/contrato, no respuestas HTTP ni comportamiento implementado. Veinte enlaces relativos, formato Prettier y git diff --check comprobados; spec.md completo (SC-001 literal), OpenAPI y restantes artefactos/código/constitución/AGENTS sin diferencias frente a 8189099. Solo se modifican tasks.md y data-model.md. Las pruebas funcionales y humanas permanecen pendientes; no se repite Analyze.

El setup nativo `setup-tasks.ps1 -Json` resolvió FEATURE_DIR absoluto, TASKS_TEMPLATE, TASKS_TEMPLATE_CONTENT y AVAILABLE_DOCS; se usó esa estructura, sin inicializar el proyecto. Hooks before_tasks/after_tasks: no existe `.specify/extensions.yml`; no hay comandos pendientes. En la etapa original solo se creó `specs/007-notifications/tasks.md`. La remediación posterior autorizada I1/C1/A1 modifica este archivo y data-model.md, sin repetir Analyze ni ejecutar otras fases. STOP después de la remediación documental.
