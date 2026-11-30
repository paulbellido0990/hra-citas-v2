---
description: "Tareas de implementación de SPEC-005 para referencias hospitalarias del HRA"
---

# Tasks: Recepción y seguimiento administrativo de referencias del HRA

**Input**: `/specs/005-hospital-referrals/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [OpenAPI](contracts/referrals-openapi.yaml) y [quickstart.md](quickstart.md).

**Tests**: TDD obligatorio. Registrar RED reproducible antes de cambiar el comportamiento y GREEN después, con los mismos casos. Un fallo de aprovisionamiento o compilación no acredita RED funcional.

**Organization**: Fundamentos compartidos y seis incrementos de usuario, con comprobaciones independientes mediante datos sintéticos del HRA.

## Format: `[ID] [P?] [Story] Description`

- `[P]` indica trabajo independiente de sus pares tras satisfacer las dependencias directas y sin compartir archivos editados o bases TEST.
- `[USn]` identifica la historia de la especificación. Las rutas son relativas a la raíz.
- `Depende de` enumera las precedencias directas. Los rangos de criterios son inclusivos.
- Los IDs RF, UT y E2E conservan la adaptación C01/C02. Las operaciones se identifican por `operationId`.

## Phase 1: Setup (Shared Infrastructure)

- [X] T001 Preparar el destino aislado y el arnés común en `apps/api/tests/integration/referrals-fixture.ts`, reutilizando `apps/api/tests/integration/appointments-fixture.ts`. Verificar loopback, base efímera identificada, Docker/PostgreSQL, Mailpit de regresión y cierre de recursos. Fijar el modo de prueba de migraciones por prefijo para base limpia y base SPEC-001–004, sin escribir en desarrollo.
- [X] T002 [P] Inventariar los checksums de 0001–0010 en `apps/api/prisma/migrations/`, verificar Node/npm y las resoluciones de `package-lock.json`, y registrar la línea base de regresión mediante `scripts/dev/verify-spec001.ps1` sobre TEST. Mantener contratos, migraciones y dependencias históricas fuera del nuevo delta.

## Phase 2: Foundational (Blocking Prerequisites)

- [X] T003 [P] Escribir y ejecutar RED en `apps/api/tests/integration/referrals-foundation.test.ts` para unicidad física de remitente-folio, identidad inmutable, vínculo HRA/paciente sintético, revisiones e historial inmutables, FKs sin cascada, versión inicial y compatibilidad con base poblada. Depende de T001, T002.
- [X] T004 [P] Escribir y ejecutar RED en `apps/api/tests/integration/referrals-security.test.ts` para sesión completa, rol y permiso más concesión explícita de ámbito, MFA, aislamiento, revocación antes de replay, resultado sensible sin evidencia y auditoría independiente tras rollback. Depende de T001, T002.
- [X] T005 Crear la migración aditiva `apps/api/prisma/migrations/0011_referral_foundations/migration.sql` y sincronizar `apps/api/prisma/schema.prisma`. Implementar llaves, restricciones, revisiones, historial, concesiones y recibos mínimos. Sembrar orígenes y concesiones solo en el aprovisionamiento sintético autorizado, sin sobrescribir historia ni conceder acceso a toda Admisión. Llevar T003 a GREEN en base limpia y poblada. Campos de [data-model.md](data-model.md): `ReferralOrigin.id`, `ReferralOrigin.code`, `ReferralOrigin.label`, `Referral.id`, `Referral.originId`, `Referral.folio`, `Referral.establishmentId`, `Referral.patientId`, `Referral.originLabelAtReceipt`, `Referral.receivedAt`, `Referral.state`, `Referral.version`, `Referral.currentRevisionId`, `Referral.identityError`, `ReferralRevision.id`, `ReferralRevision.referralId`, `ReferralRevision.ordinal`, `ReferralRevision.recordedBy`, `ReferralRevision.recordedAt`, `ReferralRevision.issueDate`, `ReferralRevision.requestedSpecialtyId`, `ReferralRevision.sourceRef`, `ReferralRevision.sourceReceivedAt`, `ReferralRevision.correctionReason`, `ReferralEvent.id`, `ReferralEvent.referralId`, `ReferralEvent.sequence`, `ReferralEvent.revisionId`, `ReferralEvent.actorAccountId`, `ReferralEvent.fromState`, `ReferralEvent.toState`, `ReferralEvent.action`, `ReferralEvent.reasonCode`, `ReferralEvent.occurredAt`, `ReferralEvent.correlationId`, `ReferralScope.accountId`, `ReferralScope.establishmentId`, `ReferralScope.action`, `ReferralScope.revokedAt`, `ReferralReceipt.actorAccountId`, `ReferralReceipt.operation`, `ReferralReceipt.keyDigest`, `ReferralReceipt.intentDigest`, `ReferralReceipt.targetId`, `ReferralReceipt.resultStatus`, `ReferralReceipt.resultProjection`, `ReferralReceipt.recordedAt`. Depende de T003.
- [X] T006 Implementar autorización de referencias en `apps/api/src/modules/referrals/referral-authorization.ts` y extender el catálogo de `apps/api/src/modules/access-control/rbac-policy.ts`. Reusar `authorizeInTransaction`, lock de cuenta, revocación y abuso de SPEC-001. Verificar permiso por acción, objeto, ámbito, versión y MFA vigente, con proyecciones distintas. Ejercer las negativas de autorización de T004. NFR-001/002. Depende de T004, T005.
- [X] T007 Implementar la frontera de escritura en `apps/api/src/modules/referrals/referral-transaction.ts` y la extensión tipada de bitácora en `apps/api/src/modules/audit/audit.repository.ts`, `apps/api/prisma/migrations/0012_referral_audit_actions/migration.sql`, `apps/api/prisma/schema.prisma` y `specs/001-auth-roles/contracts/auth-openapi.yaml`. Reusar idempotencia y autorización antes de consultar recibos. Consolidar éxito con el efecto y registrar fallo/denegación con metadatos mínimos tras rollback. Llevar T004 a GREEN. FR-010, NFR-001/002/003/006. Depende de T006.
- [X] T008 [P] Preparar el verificador reutilizable de OpenAPI en `apps/api/tests/contract/referrals-openapi-contract.ts` y `apps/api/tests/contract/referrals-openapi.contract.test.ts`. Validar 22 operaciones y 31 esquemas, referencias, cabeceras de seguridad y una matriz de solicitudes/respuestas, usando AJV y las convenciones de los contratos previos. Los casos HTTP reales se implementan por historia. NFR-006. Depende de T001, T002.

**Checkpoint**: Esquema, permisos, auditoría y prueba contractual disponibles. Todas las historias esperan T007 y T008 para comenzar.

## Phase 3: User Story 1 - Registrar y localizar una referencia recibida (Priority: P1)

**Goal**: Registrar recepción sintética y consultarla en la bandeja laboral autorizada.

**Independent Test**: Registrar dos orígenes distintos y recuperar la referencia propia del ámbito HRA sin habilitar la evaluación.

### Tests for User Story 1

- [X] T009 [P] [US1] Escribir y ejecutar RED HTTP en `apps/api/tests/contract/referrals-intake.contract.test.ts` para `listSyntheticReferralOrigins`, `listReceivedReferrals`, `receiveSyntheticReferral` y `getReceivedReferral`. Validar rechazo de campos ajenos, límites de proyección, paginación y cabeceras. AC-001–004. Depende de T007, T008.
- [X] T010 [P] [US1] Escribir y ejecutar RED unitario e integración en `apps/api/tests/unit/referral-intake.unit.test.ts` y `apps/api/tests/integration/referrals-intake.test.ts` para normalización de folio, orígenes, paciente y fuente controlados, duplicidad histórica y concurrente por remitente-folio, replay equivalente y conflicto por contenido distinto, misma cifra de folio con distinto origen, filtros y cursores. Antes del GREEN demostrar el orden receivedAt DESC, id DESC con fechas empatadas, aplicar autorización antes de paginar y contar, rechazar cursores cruzados entre actor, ámbito y filtros, y comprobar que filas y totales ajenos no se exponen. E2E-07 como objetivo funcional, FR-001/002, SC-001/003. Depende de T007, T008.
- [X] T011 [P] [US1] Escribir y ejecutar RED Playwright en `apps/web/tests/e2e/spec005-referral-intake.spec.ts` para alta, errores de validación, bandeja HRA, rotulado y negativa de acceso laboral. Utilizar exclusivamente datos de prueba sintéticos. E2E-07, recorrido A. Depende de T007, T008.

### Implementation for User Story 1

- [X] T012 [US1] Implementar normalización, recepción, proyección y consultas laborales en `apps/api/src/modules/referrals/referral-intake.service.ts`, `apps/api/src/modules/referrals/referrals.routes.ts` y su montaje en `apps/api/src/app.ts`. Reusar conjunto autorizado de orígenes de prueba, historial, permisos y cursores ligados a actor, ámbito y filtros. Aplicar autorización antes de paginar y contar y el orden receivedAt DESC, id DESC con desempate determinista. Los totales internos y cualquier total proyectado se derivan del conjunto autorizado. Llevar T009/T010 a GREEN. RF-037/038/045, FR-001/002/009, AC-001–004, SC-001/003/006, recorrido A. Depende de T009, T010.
- [X] T013 [US1] Implementar alta, bandeja y detalle inicial en `apps/web/src/features/referrals/ReferralIntakePage.tsx`, `apps/web/src/features/referrals/ReferralWorkPage.tsx`, `apps/web/src/app/App.tsx` y `apps/web/src/app/Layout.tsx`, con filtros y paginación completos y sin catálogo emisor operativo. Llevar T011 a GREEN. Depende de T011, T012.

## Phase 4: User Story 2 - Observar, corregir y reevaluar (Priority: P1)

**Goal**: Evaluar con segregación y conservar versión, procedencia y resultado.

**Independent Test**: Partir de una referencia RECIBIDA de prueba y dos personas con permisos separados.

### Tests for User Story 2

- [X] T014 [P] [US2] Escribir y ejecutar RED HTTP en `apps/api/tests/contract/referrals-review.contract.test.ts` para `listReferralHistory`, `startReferralReview`, `observeReferral`, `correctObservedReferral`, `resubmitObservedReferral` y `decideReferral`. Cubrir campos inmutables, versión, motivos, permisos por acción y proyección laboral. AC-005–010. Depende de T012.
- [X] T015 [P] [US2] Escribir y ejecutar RED unitario y físico en `apps/api/tests/unit/referral-review.unit.test.ts` y `apps/api/tests/integration/referrals-review.test.ts`. Cubrir preparador sin posibilidad de revisar, observar o decidir su versión, corrección válida y rechazo de identidad, historia de versiones, motivos, aceptar/rechazar simultáneos en ambos órdenes, revocación durante espera y ausencia de efecto tras fallo de auditoría. UT-09 y UT-11, FR-003–005/010, SC-002. Depende de T012.
- [X] T016 [P] [US2] Escribir y ejecutar RED Playwright en `apps/web/tests/e2e/spec005-referral-review.spec.ts` para el recorrido entre preparador y evaluador, observación con motivo, corrección, reenvío e historial. E2E-08, recorrido B. Depende de T013.

### Implementation for User Story 2

- [X] T017 [US2] Implementar transiciones, historial y versiones en `apps/api/src/modules/referrals/referral-review.service.ts` y `apps/api/src/modules/referrals/referrals.routes.ts`. Distinguir revisión documental de versión de concurrencia, preservar identidad y procedencia, exigir motivos y registrar rechazo cuando corresponda. Acreditar que aceptar no crea cita ni cupo. Llevar T014/T015 a GREEN. RF-039–041, AC-005–010, FR-003–005/010, SC-002/004, NFR-003. Depende de T014, T015.
- [X] T018 [US2] Incorporar acciones de evaluación, corrección e historial en `apps/web/src/features/referrals/ReferralWorkPage.tsx` y `apps/web/src/features/referrals/ReferralReviewPanel.tsx`, con control de versión y feedback accesible. Llevar T016 a GREEN. Depende de T016, T017.

## Phase 5: User Story 3 - Consultar el estado propio (Priority: P1)

**Goal**: Consultar estado y programación propios con la proyección mínima.

**Independent Test**: Dos titulares y un tercero intentan recuperar referencias sintéticas separadas.

### Tests for User Story 3

- [ ] T019 [P] [US3] Escribir y ejecutar RED en `apps/api/tests/contract/referrals-own.contract.test.ts` para `listOwnReferrals` y `getOwnReferral`, con esquemas, propiedad, cursores cruzados, 404 uniforme y campos mínimos. Depende de T012.
- [ ] T020 [P] [US3] Escribir y ejecutar RED en `apps/api/tests/integration/referrals-own.test.ts` para titular con vínculo vigente, cuenta ajena o sin vínculo, sesión revocada y expediente aceptado sin cita. Limitar el RED/GREEN de US3 a casos disponibles, incluida referencia aceptada sin cita. Los casos pendiente, confirmado e histórico se ejecutan por primera vez en T028 antes de integrar US4. AC-011–013, SC-003, UT-10 y E2E-09. Depende de T017.
- [ ] T021 [P] [US3] Escribir y ejecutar RED Playwright en `apps/web/tests/e2e/spec005-referral-own.spec.ts` para lista, estado, vacío, acceso ajeno y diferenciación de aceptación y programación. Recorrido C. Depende de T013.

### Implementation for User Story 3

- [ ] T022 [US3] Implementar consultas del titular en `apps/api/src/modules/referrals/referral-own.service.ts` y `apps/api/src/modules/referrals/referrals.routes.ts`, con revalidación por objeto, proyección sin actores ni motivos laborales y estado de programación fiel. Llevar T019/T020 a GREEN de US3 para acceso propio y estado sin programación confirmada. La evidencia de ese GREEN no incluye proyecciones de US4. RF-042/045, FR-006/009, AC-011–013, SC-003/006. Depende de T019, T020, T017.
- [ ] T023 [US3] Implementar seguimiento propio en `apps/web/src/features/referrals/OwnReferralsPage.tsx`, `apps/web/src/app/App.tsx` y `apps/web/src/app/Layout.tsx`, reutilizando consulta propia de cita y ticket cuando exista vínculo comprobado. Llevar T021 a GREEN para estados disponibles. Depende de T021, T022, T018.

## Phase 6: User Story 6 - Reconocer y usar el recorrido simulado (Priority: P1)

**Goal**: Aplicar rótulo y accesibilidad desde los recorridos P1 y reutilizarlos en P2.

**Independent Test**: Verificar recepción, bandeja y seguimiento con teclado, nombres accesibles y rótulos. Las vistas posteriores se verifican con T047.

### Tests for User Story 6

- [ ] T024 [US6] Escribir y ejecutar RED Playwright en `apps/web/tests/e2e/spec005-referral-accessibility.spec.ts` para rótulo inequívoco, teclado, foco, anuncios y contraste en escritorio y 360 CSS px, más reflujo puntual a 320 CSS px. Cubrir la exclusión de datos reales y que el recorrido opere sin proveedores oficiales. AC-020–022, FR-009/011, NFR-005/007, SC-006/007. Depende de T013, T018, T023.

### Implementation for User Story 6

- [ ] T025 [US6] Implementar rótulos y mensajes accesibles reutilizables en `apps/web/src/features/referrals/ReferralFeedback.tsx`, `apps/web/src/features/referrals/ReferralIntakePage.tsx`, `apps/web/src/features/referrals/ReferralWorkPage.tsx` y `apps/web/src/features/referrals/OwnReferralsPage.tsx`. Llevar T024 a GREEN. Verificar el rótulo de una exportación solo cuando exista una capacidad aplicable autorizada. RF-045, recorrido F. Depende de T024.

## Phase 7: User Story 4 - Programar expresamente una cita asociada (Priority: P2)

**Goal**: Programar, recuperar y mantener el vínculo referido con las garantías de SPEC-004.

**Independent Test**: Usar referencia aceptada, titular vinculado, conformidad para destinatario y cupo elegible, con recuperación frente a fallos controlados.

### Tests for User Story 4

- [ ] T026 [P] [US4] Escribir y ejecutar RED HTTP en `apps/api/tests/contract/referrals-scheduling.contract.test.ts` para `listOwnReferredSchedulingOptions`, `listAssignedReferredSchedulingGrants`, `createOwnReferredSchedulingGrant`, `revokeOwnReferredSchedulingGrant`, `getAssignedReferredSchedulingContext`, `scheduleReferredAppointment`, `getReferredSchedulingAttempt` y `reconcileReferredSchedulingAttempt`. Cubrir permisos combinados, 201/202/409/503, recuperación por actor original, y proyección mínima para conciliador. AC-014–017. Probar selector mínimo y acotado por referencia/versión/actor, bandeja exclusiva del destinatario, 429/Retry-After, resultados vacíos, opciones ajenas y revocadas, y expiración. Verificar errores específicos del motor y la respuesta a evidencia incompatible según R03/R04. Depende de T007, T008, T017, T022.
- [ ] T027 [P] [US4] Escribir y ejecutar RED físico en `apps/api/tests/integration/referrals-scheduling-persistence.test.ts` para vínculo REFERRED inmutable, FK de mismo titular, una referencia por cita y exclusividad en CONFIRMED incluso con afectación, ATTENDED y NO_SHOW. Probar reemplazo solo tras CANCELLED, historial de cancelaciones, único PENDING, formas válidas de estados y SQL directo negativo. OBS-005-03, NFR-003. Depende de T007, T008, T017, T022.
- [ ] T028 [P] [US4] Escribir y ejecutar RED en `apps/api/tests/integration/referrals-scheduling.test.ts` y `apps/api/tests/integration/referrals-reconciliation.test.ts`. Usar dos conexiones y barreras observables para admitir PENDING y pausar al ejecutor antes de reservar. Si la conciliación gana debe resolver NOT_COMMITTED y excluir al ejecutor tardío. En el orden inverso debe esperar y recuperar COMMITTED sin repetir. Descartar respuesta después del commit y recuperar con la misma clave. Probar reversión comprobada, indisponibilidad, rechazo de clave nueva, distinto contenido, auditoría fallida y permiso revocado con conciliación por otro actor sin reserva. Oráculo independiente para cita, vínculo, ocupación, ticket, conformidad, evento, auditoría y recibo. OBS-005-05, AC-016, SC-004. Escribir y ejecutar el RED de las proyecciones propia y laboral PENDING_VERIFICATION, CONFIRMED e histórica tras cambios en la cita, antes de T031-T034, con un doble de lectura si el esquema futuro todavía no existe. Ejecutar pruebas deterministas de evidencia incompatible con COMMITTED y de cita referida sin intento/recibo válidos, sin desactivar invariantes. Comprobar respuesta 409, protección sin plazo, terminal intacto, cero nuevas reservas, preservación de cita, vínculo y ticket, y vista propia mínima. Un fallo de infraestructura, compilación o migración no acredita RED. Depende de T007, T008, T017, T022.
- [ ] T029 [P] [US4] Escribir y ejecutar RED de compatibilidad en `apps/api/tests/integration/referrals-appointment-compat.test.ts` y `apps/api/tests/contract/appointments-openapi.contract.test.ts`. Probar rechazo de REFERRED por las vías genéricas, aislamiento SIS/PARTICULAR, afectación/RBAC/conformidad, cambio de cupo de misma especialidad, cancelación/reemplazo en ambos órdenes, ATTENDED/NO_SHOW sin reemplazo y vigencia exacta de la conformidad. FR-007/010, AC-014–017, NFR-001/003/006. Probar 409 SLOT_UNAVAILABLE, PATIENT_SPECIALTY_DATE_CONFLICT y PATIENT_TIME_CONFLICT por separado. Verificar protecciones compartidas de 400/401/403/404/429 y el manejo sanitizado 500/503 sin cambiar SIS/PARTICULAR; probar REFERRAL_ELIGIBILITY_FAILED solo por la condición referida. Depende de T007, T008, T017, T022.
- [ ] T030 [US4] Escribir y ejecutar RED Playwright en `apps/web/tests/e2e/spec005-referral-scheduling.spec.ts` para aceptación sin cita, conformidad explícita de titular, confirmación de Admisión, recuperación y ticket verificado. E2E-09, recorridos C/D. El titular elige su referencia, destinatario elegible y cupo exacto en la oferta de su especialidad. Admisión recupera la conformidad desde su bandeja y confirma sin copiar UUID. Probar lista vacía, cupo agotado, exclusiones de bandeja y revocación entre selección/emisión y entre emisión/consumo. Depende de T025.

### Implementation for User Story 4

- [ ] T031 [US4] Incorporar REFERRED mediante migración aditiva en `apps/api/prisma/migrations/0013_appointment_referred_modality/migration.sql` y sincronizar `apps/api/prisma/schema.prisma`. Confirmar el valor del enum antes de usarlo en restricciones nuevas. Mantener clausuradas las entradas genéricas y comprobar checksums históricos. Depende de T026, T027, T028, T029, T030.
- [ ] T032 [US4] Implementar almacenamiento de vínculo, conformidad y estado durable en `apps/api/prisma/migrations/0014_referral_booking_integrity/migration.sql` y `apps/api/prisma/schema.prisma`. Proteger asociación compuesta e inmutable, exclusividad no cancelada, un intento PENDING por referencia y resolución terminal. Llevar T027 a GREEN. Campos de [data-model.md](data-model.md): `Appointment.referralId`, `AssistanceGrant.referralId`, `AssistanceGrant.referralVersion`, `ReferralSchedulingAttempt.id`, `ReferralSchedulingAttempt.referralId`, `ReferralSchedulingAttempt.actorAccountId`, `ReferralSchedulingAttempt.grantId`, `ReferralSchedulingAttempt.requestedVersion`, `ReferralSchedulingAttempt.keyDigest`, `ReferralSchedulingAttempt.intentDigest`, `ReferralSchedulingAttempt.status`, `ReferralSchedulingAttempt.openedAt`, `ReferralSchedulingAttempt.resolvedAt`, `ReferralSchedulingAttempt.appointmentId`. Depende de T031.
- [ ] T033 [US4] Implementar emisión, revocación y lectura de conformidad de referido en `apps/api/src/modules/referrals/referral-consent.service.ts`, `apps/api/src/modules/referrals/referrals.routes.ts` y `apps/api/src/modules/appointments/assistance.service.ts`. Vincular titular, referencia, versión, empleado, cupo, confirmación y vencimiento. Reusar política P01, verificación de consentimiento, alcance HRA y caso exacto de replay. Llevar a GREEN los casos de conformidad de T026/T029. Implementar selector y bandeja GET con cuota de abuso, paginación y permisos existentes. La opción opaca se resuelve solo contra destinatarios revalidados. No exponer identificadores de cuenta ni alternar cupo o versión. Reutilizar la consulta de oferta de SPEC-003. Depende de T032.
- [ ] T034 [US4] Implementar admisión de intento, confirmación compartida y conciliación en `apps/api/src/modules/referrals/referral-scheduling.service.ts`, `apps/api/src/modules/referrals/referrals.routes.ts`, `apps/api/src/modules/referrals/referral-own.service.ts`, `apps/api/src/modules/appointments/appointment-transaction.ts` y `apps/api/src/modules/appointments/booking.service.ts`. Reusar motor, reloj y orden R05. Validar referencia, destinatario, cupo y permisos antes de replay y consolidación. Consumir conformidad y guardar cita, ocupación, vínculo, ticket, auditoría, intento resuelto y recibo del motor en una transacción. Conciliar en PostgreSQL bajo el mismo cerrojo; PENDING y evidencia incompatible bloquean nueva reserva y cierre. Derivar la incidencia de R04 incluso para COMMITTED y comprobar la asociación canónica sin mutar cita, vínculo ni estado terminal. Mostrar el estado mínimo autorizado y conservar errores específicos del motor. Ejecutar GREEN integrado con las mismas aserciones RED de T028, incluidas proyecciones pendiente, confirmada e histórica, y verificar regresión T020 y contrato T026. RF-043 y FR-007/010, AC-014–017, SC-004. Depende de T033.
- [ ] T035 [US4] Completar compatibilidad delimitada en `apps/api/src/modules/appointments/appointments.routes.ts`, `apps/api/src/modules/appointments/lifecycle.service.ts`, `apps/api/src/modules/appointments/assistance.service.ts`, `apps/api/src/modules/appointments/appointment-outcomes.service.ts` y `specs/004-appointment-booking/contracts/appointments-openapi.yaml`. Extender solo proyecciones y conformidad por afectación necesarias. Mantener identidad, visto bueno vigente y cupo válido en reprogramación, conservar vínculos históricos y exclusividad tras atención o inasistencia. Confirmar GREEN de T029. Depende de T034.
- [ ] T036 [US4] Implementar consentimiento, programación y estado del intento en `apps/web/src/features/referrals/ReferredSchedulingPanel.tsx`, `apps/web/src/features/referrals/ReferralWorkPage.tsx` y `apps/web/src/features/referrals/OwnReferralsPage.tsx`. Informar pendiente sin representar éxito, reusar clave original y omitir notas internas. Llevar T030 a GREEN. Vincular selector de personal y control de cupo filtrado a la referencia vigente. Integrar la bandeja de conformidades del destinatario y su feedback accesible. La selección y confirmación se completan sin manipular UUID. Depende de T030, T035.

## Phase 8: User Story 5 - Registrar el retorno y cierre de prueba (Priority: P2)

**Goal**: Registrar retorno administrativo y cerrar por una acción independiente.

**Independent Test**: Usar cita referida con resultado terminal verificado y probar cada permiso de forma separada.

### Tests for User Story 5

- [ ] T037 [P] [US5] Escribir y ejecutar RED en `apps/api/tests/contract/referrals-return.contract.test.ts` para `recordSyntheticReferralReturn` y `closeReferral`. Probar que el retorno recibe solo la versión, rechaza `appointmentId` aportado y devuelve la cita derivada. No amplía la vista propia. AC-018–019, OBS-005-02. Depende de T035.
- [ ] T038 [P] [US5] Escribir y ejecutar RED físico y transaccional en `apps/api/tests/integration/referrals-return.test.ts` para coincidencia de cita, resultado ATTENDED/NO_SHOW registrado, historial de CANCELLED, retorno único, cierre expreso posterior, fallo de auditoría, permisos independientes y contienda retorno/cierre. Incluir intento PENDING y negar cierre sin retorno o motivo. FR-008/010, NFR-003, SC-005. Probar denegación de retorno y cierre por evidencia incompatible aun con COMMITTED y su proyección laboral, preservando cita, vínculo y ticket. Usar prueba aislada de lectura controlada cuando la anomalía no sea insertable, sin debilitar las restricciones físicas. Depende de T035.
- [ ] T039 [P] [US5] Escribir y ejecutar RED Playwright en `apps/web/tests/e2e/spec005-referral-return.spec.ts` para registrar retorno sin cerrar y efectuar un cierre distinto, con feedback y estado en vista del titular. Recorrido E, AC-018–019. Depende de T036.

### Implementation for User Story 5

- [ ] T040 [US5] Crear migración aditiva en `apps/api/prisma/migrations/0015_referral_return/migration.sql` y sincronizar `apps/api/prisma/schema.prisma`. Implementar unicidad, inmutabilidad, FK a la cita vinculada y consistencia de resultado, retorno y cierre. Verificar restricciones físicas de T038. Campos de [data-model.md](data-model.md): `ReferralReturn.id`, `ReferralReturn.referralId`, `ReferralReturn.appointmentId`, `ReferralReturn.outcome`, `ReferralReturn.recordedBy`, `ReferralReturn.recordedAt`. Depende de T037, T038.
- [ ] T041 [US5] Implementar retorno y cierre en `apps/api/src/modules/referrals/referral-return.service.ts` y `apps/api/src/modules/referrals/referrals.routes.ts`. Bajo autorización y locks, resolver la cita no cancelada y su resultado sin pedir ID al operador. Exigir permisos independientes, versión, ausencia de conciliación y motivo de cierre; registrar cada evidencia en su transacción. Llevar T037/T038 a GREEN. RF-044, FR-008/010, SC-005. Reutilizar la misma guarda de consistencia R04 bajo los locks incluso con intento terminal; rechazar incompatibilidad sin reparar ni alterar la cita y conservar la evidencia. Depende de T040.
- [ ] T042 [US5] Implementar acciones y mensajes en `apps/web/src/features/referrals/ReferralReturnPanel.tsx` y `apps/web/src/features/referrals/ReferralWorkPage.tsx`. Verificar retorno y cierre separados, rotulado de prueba y proyección propia acotada. Llevar T039 a GREEN. Depende de T039, T041.

## Phase 9: Polish & Cross-Cutting Concerns

- [ ] T043 [P] Ejecutar la matriz acumulada de contrato con `apps/api/tests/contract/referrals-openapi.contract.test.ts` y los archivos de cada historia. Acreditar las 22 operaciones en HTTP real, los 31 esquemas, negativos, cabeceras, reintentos y las extensiones aprobadas de 63 operaciones anteriores, sin rebajar aserciones. NFR-006. Depende de T013, T018, T023, T025, T036, T042.
- [ ] T044 [P] Completar controles de seguridad y privacidad en `apps/api/tests/integration/referrals-security.test.ts` y `apps/api/tests/integration/referrals-privacy.test.ts`. Acreditar abuso, cuenta y permiso revocados antes del replay, aislamiento por objeto, registros sintéticos, auditoría transaccional, ausencia de secretos y datos ajenos en logs/error/historia y cero proveedores reales obligatorios. Conservar riesgo de Prisma–Effect en `specs/005-hospital-referrals/research.md`; revisar auditoría de dependencias sin alterar lockfile automáticamente. FR-010/011, NFR-001/002/007, SC-006. Depende de T013, T018, T023, T025, T036, T042.
- [ ] T045 Construir y ejecutar `apps/api/tests/load/referral-single-slot.k6.js`, `apps/api/tests/load/referral-normal-booking.k6.js` y `apps/api/tests/integration/referral-load-oracle.ts` en bases TEST distintas. Para contienda, al menos 100 solicitudes válidas, barrera observable, una confirmación y todas las demás SLOT_UNAVAILABLE, cero duplicados o filtraciones, sin reintentos y con oráculo SQL independiente. Para RNF-009, reproducir perfil normal D4 de quickstart sin barrera, p95 < 1 500 ms, errores inesperados < 1 % y cero conflictos de cupo con oferta suficiente. NFR-003/007, SC-004. Depende de T036.
- [ ] T046 [P] Escribir y ejecutar la prueba adicional de escala de 100 000 referencias sobre el GREEN funcional de US1 en `apps/api/tests/integration/referrals-pagination-scale.test.ts`. Acreditar orden total, cursor ligado al ámbito y filtros, ausencia de omisiones y duplicados en un conjunto fijo, aislamiento, planes de consulta, percentiles y métricas sin datos personales. NFR-004, SC-003. Depende de T012.
- [ ] T047 Consolidar revisión automatizada en `apps/web/tests/e2e/spec005-referral-accessibility.spec.ts`. Integrar P1 y P2, teclado, foco, lector a través de semántica y mensajes comprobables, contraste, errores, axe-core, escritorio, 360 CSS px y reflujo a 320 CSS px. Si aparece un defecto, reproducir en RED antes de corregir y repetir en GREEN. AC-020–022, NFR-005, SC-006/007, recorrido F. Depende de T025, T036, T042.

## Phase 10: Final Validation & Human Review

- [ ] T048 Ejecutar `scripts/dev/verify-spec001.ps1`, lint, typecheck, build, backend y E2E. Revalidar SPEC-001–004, contrato acumulado y migraciones 0001–0010 con checksums, instalación limpia, actualización de base poblada y doble siembra sintética. Ejecutar recorridos A–F de `specs/005-hospital-referrals/quickstart.md`, separando la parte automatizada de F. Depende de T043, T044, T045, T046, T047.
- [ ] T049 Ejecutar una revisión humana compacta de los recorridos esenciales en escritorio y 360 CSS px y comprobar específicamente reflujo a 320 CSS px. Registrar versiones, tamaño, alcance y observaciones reales en `specs/005-hospital-referrals/quickstart.md`. Distinguir resultado humano de resultados automatizados. Mantener SC-007 pendiente mientras falte evidencia humana. Depende de T048.
- [ ] T050 Consolidar evidencias de FR-001–011, NFR-001–007, AC-001–022, SC-001–007, RF-037–045, UT-09–11 y E2E-07–09 en `specs/005-hospital-referrals/quickstart.md`. Verificar convergencia con `specs/005-hospital-referrals/spec.md`, `specs/005-hospital-referrals/plan.md` y contratos, y verificar CI, integridad de fuentes y `git diff --check`. Cerrar tareas solo al acreditar sus resultados. Entregar para revisión independiente. Depende de T048, T049.

---

## Dependencies & Execution Order

### Phase Dependencies

- Preparación T001/T002 → fundamentos T003–T008. Cada historia respeta sus dependencias directas. La convergencia final espera todos los controles técnicos y la comprobación humana.
- Las cadenas P1 son US1 → US2 → US3 → US6. US4 usa referencia aceptada, vista propia y componentes accesibles. US5 requiere una cita referida con resultado registrado. Las fases posteriores pueden preparar pruebas antes de la UI cuando sus rutas, fixtures y fundamentos previos lo permiten.
- En una historia, los RED de contrato, integración o navegador preceden al cambio que verifica cada grupo. El resultado GREEN verifica los mismos objetivos. No se espera a la siguiente historia para corregir un defecto reproducido.

### User Story Dependencies

| Historia | Entrada técnica | Incremento que puede demostrarse |
| --- | --- | --- |
| US1 | T007, T008 | Recepción y bandeja separadas de evaluación, T013. |
| US2 | T012, T013 | Evaluación con dos personas, corrección e historia, T018. |
| US3 | T012, T017 y T018 para integración web | Estado propio y aceptación sin programación, T023. |
| US6 | T013, T018, T023 | Accesibilidad y rotulado base, T025. Incluye extensión automatizada posterior en T047. |
| US4 | T007, T008, T017, T022, T025 | Conformidad, programación, conciliación y ticket, T036. |
| US5 | T035, T036 | Retorno y cierre con permisos separados, T042. |

### Parallel Opportunities

- T001 y T002 usan un arnés futuro y un inventario de línea base independiente. Usar destinos TEST separados.
- T003/T004/T008, T009/T010/T011, T014/T015/T016 y T019/T020/T021 pueden prepararse en archivos distintos al completar sus respectivas entradas.
- T026–T029 pueden ejecutarse en paralelo en instancias o bases TEST aisladas. Las migraciones y cambios de servicios compartidos conservan el orden T031–T036.
- T037/T038/T039 pueden avanzar con los respectivos prerrequisitos cumplidos. T043/T044/T046 usan bases y puertos independientes. Para medir tiempos válidos, T045 ejecuta cada perfil en exclusiva y sin carga de otras tareas. T047 se reserva para la verificación de accesibilidad integral.

### Parallel Example: User Story 1

Con T007 y T008 satisfechas, lanzar T009 (contrato), T010 (unidad e integración) y T011 (navegador) en árboles sin edición común y bases independientes. T012 espera los RED backend. T013 espera T011 y el GREEN backend de T012.

## Implementation Strategy

### MVP First (User Story 1 Only)

Demostrar alta y bandeja HRA tras preparación y fundamentos. Verificar duplicidad, aislamiento, datos sintéticos y rótulo antes de integrar evaluación.

### Incremental Delivery

Consolidar cada incremento comprobable en un commit lógico. Una vez autorizada Implement, avanzar por dependencias y corregir fallos reproducibles dentro del alcance, sin confirmación por cada tarea o commit. Un punto de control exige evidencia y permite continuar de forma autónoma. Detenerse ante bloqueo material, decisión funcional o revisión humana final.

Cada ejecución de carga y pruebas destructivas usa exclusivamente recursos TEST propios. La aceptación final distingue la prueba normal D4 de la contienda inducida. El riesgo Prisma–Effect permanece visible y el estado de SC-007 requiere evidencia del revisor.
