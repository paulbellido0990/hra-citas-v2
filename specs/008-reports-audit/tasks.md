---
description: 'Tareas de implementación y validación TDD para SPEC-008'
---

# Tasks: SPEC-008 — Reports, Audit & Authorized Observability

**Input**: Diseño vigente en `specs/008-reports-audit/` con OBS-008-05–08.

**Prerequisites**: [plan.md](plan.md) · [spec.md](spec.md) · [research.md](research.md) · [data-model.md](data-model.md) · [OpenAPI](contracts/reports-openapi.json) · [quickstart.md](quickstart.md)

**Tests**: TDD explícito. Estas tareas quedan pendientes. Cada RED debe reproducir una ausencia de comportamiento mediante una frontera existente y un arnés válido. Una ruta aún ausente se comprueba con una solicitud válida y una expectativa funcional específica. Un import, esquema de laboratorio, fixture o sintaxis rota no constituye RED. Tras GREEN se ejecuta el caso original sin suavizar expectativas. Si una aserción ya pasa, registrar la cobertura y no fabricar un fallo. Confirmar cambios atómicos según AGENTS.md. Conservar el árbol entregable en verde y guardar evidencia del RED antes del commit del incremento correspondiente.

**Organization**: Fases por historia, con prioridades P1/P2 originales. La fase de US4 precede al cierre de US3 porque la exportación P1 necesita una proyección auténtica y revisada. US1 y US2 son verificables sin tableros. Las referencias amplían la descarga al integrar US5.

## Format: `[ID] [P?] [Story?] Clase — descripción`

- **[P]** indica archivos independientes dentro de una tanda y predecesores completados. Usar esquemas/fixtures TEST separados al ejecutar en paralelo.
- **RED / GREEN / CHECK / HUMANA** distingue pruebas primero, implementación mínima, verificaciones y validación humana. Cada tarea de historia hereda la trazabilidad FR/AC/SC/R declarada en su fase.
- Las rutas son relativas a la raíz. Un archivo futuro puede no existir todavía. Las referencias resuelven contra las definiciones de diseño vigentes.

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Preparar el arnés TEST y la base de comprobación reproducible.

### Comprobación

- [ ] T001 CHECK — Comprobar el entorno aislado descrito en `specs/008-reports-audit/quickstart.md` y el runner de `apps/web/playwright.config.ts`. Registrar versión del lockfile, aislamiento de PostgreSQL y baseline de migraciones/fixtures en evidencia del laboratorio. Confirmar que dos conexiones de prueba pueden sincronizarse mediante barreras. Trazabilidad: R1–R5.

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Proveer esquema, permisos por cuenta, administración y navegación protegida. El contrato de reportes y las pruebas de lectura no necesitan sembrar permisos automáticos.

### Pruebas primero

- [ ] T002 [P] RED — En `apps/api/tests/integration/report-scope-migrations.test.ts`, probar creación limpia y upgrade desde 0019 con datos sintéticos poblados, catálogo y claves/FK, conservación de historia y ausencia de concesiones automáticas. Trazabilidad: FR-001/011; AC-007/008; SC-005/007; R4. Depende de T001.
- [ ] T003 [P] RED — En `apps/api/tests/contract/report-scopes.contract.test.ts`, cubrir `reportScopes`, `setReportScope` y `reportsCapabilities` por HTTP con Ajv/Supertest, 400/401/403/404/409, CSRF, proyección cerrada, CORS, no-store, correlación y replay. Trazabilidad: FR-001/011/017; AC-004/007/011/019; SC-005/007; R4. Depende de T001.

### Implementación

- [ ] T004 GREEN — Añadir esquema en `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/0020_report_scopes_and_audit_actions/migration.sql` y semilla en `apps/api/prisma/seeds/synthetic.seed.ts`. Separar en `apps/api/prisma/migrations/0021_report_audit_consumers/migration.sql` solo si un consumidor SQL necesita enum ya confirmado. Implementar [data-model.md](data-model.md) para `ReportScope.accountId`, `ReportScope.establishmentId`, `ReportScope.action`, `ReportScope.generation`, `ReportScope.updatedAt` y `ReportScope.revokedAt`. Trazabilidad: FR-001/011; AC-007/008; SC-005/007; R4. Depende de T002.

### Pruebas primero · T005

- [ ] T005 [P] RED — En `apps/api/tests/integration/report-scopes.integration.test.ts`, probar las cinco acciones, MFA, rol, ámbito, estado y expiración, objetivo y autoconcesión. Coordinar cambio/revocación en ambos órdenes con PostgreSQL. Probar recibo equivalente histórico, intención diferente, recibo vencido con revisión obsoleta, pérdida y recuperación de rol, reconcesión, rollback y ausencia de restauración o doble auditoría. Trazabilidad: FR-001/011/017; AC-004/007/008/011/019; SC-005/007; R1/R4. Depende de T004.
- [ ] T006 [P] RED — Extender `apps/api/tests/integration/audit-repository.integration.test.ts` con acciones SPEC-008, correlación y rechazo de metadatos fuera de lista, incluido intento de guardar sello, archivo o valor privado. Trazabilidad: FR-011/013/015; AC-005/008–011; SC-005/007; R4/R5. Depende de T004.

### Implementación · T007

- [ ] T007 GREEN — Añadir metadatos mínimos y acciones a `apps/api/src/modules/audit/audit.repository.ts` y conservar proyección e inmutabilidad en `apps/api/src/modules/audit/audit-query.service.ts`. Verificar reglas de [data-model.md](data-model.md) para evidencia de ReportScope y R4. Trazabilidad: FR-011/013/015; AC-005/008–011; SC-005/007; R4/R5. Depende de T006.
- [ ] T008 GREEN — Implementar autorización individual, gestión y ciclo de vida en `apps/api/src/modules/access-control/transactional-authz.ts`, `apps/api/src/modules/access-control/account-admin.service.ts` y `apps/api/src/modules/access-control/admin-accounts.routes.ts`. En `apps/api/src/shared/http/idempotency.middleware.ts` reutilizar recibo y admisión de intención validada solo para el comando nuevo. Aplicar R4 y [data-model.md](data-model.md) `ScopeView.action`, `ScopeView.enabled`, `ScopeView.revision`, `ScopeCommand.enabled`, `ScopeCommand.revision`, `ScopeReceipt.action` y `ScopeReceipt.enabled`. Trazabilidad: FR-001/011/017; AC-004/007/008/011/019; SC-005/007; R1/R4. Depende de T003, T005, T007.
- [ ] T009 GREEN — Exponer capacidades propias con MFA y scopes efectivos en `apps/api/src/modules/reports/report-capabilities.routes.ts` y montar en `apps/api/src/app.ts`. Aplicar [data-model.md](data-model.md) `ReportCapability.actions` y R4, sin inferencia por rol. Trazabilidad: FR-001/017; AC-004/007/019; SC-005; R4. Depende de T008.

### Pruebas primero · T010

- [ ] T010 RED — Probar con TEST real en `apps/web/tests/e2e/spec008-report-scopes.spec.ts` la gestión de cuenta ajena, refresco GET tras PUT/replay, revocación visible y navegación basada en capacidades del servidor. Trazabilidad: FR-001/017; AC-004/007/011/019; SC-005; R4. Depende de T009.

### Implementación · T011

- [ ] T011 GREEN — Integrar gestión de concesiones y lectura de capacidades en `apps/web/src/features/admin-security/AccountAccessPage.tsx` y `apps/web/src/features/reports/report-capabilities.ts`. Mostrar conflicto y refrescar tras confirmación histórica. Usar `ScopeView.revision` y `ReportCapability.actions` de [data-model.md](data-model.md). Trazabilidad: FR-001/017; AC-004/007/011/019; SC-005; R4. Depende de T010.

### Comprobación · T012

- [ ] T012 CHECK — Ejecutar las pruebas de migración, permisos y regresión de cuenta/roles/sesiones en `apps/api/tests/integration/report-scopes.integration.test.ts`, `apps/api/tests/integration/us4-rbac-object-authz.integration.test.ts` y la suite Playwright de concesiones. Verificar checksums 0001–0019 y cero concesiones ordinarias. Trazabilidad: FR-001/011/017; AC-004/007/008/011/019; SC-005/007; R4. Depende de T011, T003.

## Phase 3: User Story 1 - Distinguir vida, preparación y fallos del servicio (Priority: P1)

**Goal and Independent Test**: Con PostgreSQL real, distinguir health de readiness en pérdida y recuperación, y comprobar conteos y latencia de una instancia con accesos protegidos. FR-014–017, AC-001–004, SC-005–008, R5.

### Pruebas primero · T013

- [ ] T013 [P] [US1] RED — Cubrir `health`, `ready` y `observabilityMetrics` en `apps/api/tests/contract/report-observability.contract.test.ts`. Verificar health heredado, 200/503 mínimos, acceso explícito, respuestas cerradas y no-store. Depende de T012.
- [ ] T014 [P] [US1] RED — Demostrar en `apps/api/tests/integration/report-readiness.integration.test.ts` que la sonda nueva debe distinguir pérdida, recuperación, pool saturado, checkout tardío, interrupción y timeout. Medir presupuesto con reloj monotónico, comprobar cancelación y contar liberaciones únicas, conexiones y listeners. Depende de T012.
- [ ] T015 [P] [US1] RED — Probar en `apps/api/tests/integration/report-metrics.integration.test.ts` conteo por finish, exclusión de close prematuro, 4xx vs 5xx, p50/p95 independientes, reinicio/rotación, saturación, censura, fallback y catálogo ensamblado. Verificar límite de series, memoria total y accesos denegados. Depende de T012.
- [ ] T016 [P] [US1] RED — Extender `apps/api/tests/unit/observability.unit.test.ts` con sentinelas de destino privado, credencial y PII en rutas, errores y respuesta parcial. Acreditar que solo salen operación, duración, resultado y correlación segura. Depende de T012.

### Implementación · T017

- [ ] T017 [US1] GREEN — Implementar sonda compartida y destrucción segura del lease en `apps/api/src/shared/observability/readiness.ts`, timeout del pool en `apps/api/src/shared/db/prisma.ts` y montaje en `apps/api/src/app.ts`. Usar `Health.status`, `Health.service`, `Readiness.status` de [data-model.md](data-model.md) y los presupuestos R5. Depende de T014, T013.
- [ ] T018 [US1] GREEN — Registrar catálogo, clasificar y exponer ventana protegida en `apps/api/src/shared/observability/operation-registry.ts`, `apps/api/src/shared/observability/metrics.ts`, `apps/api/src/modules/reports/diagnostics.routes.ts` y `apps/api/src/app.ts`. Implementar [data-model.md](data-model.md) `MetricSeries.operation`, `MetricSeries.method`, `MetricSeries.completed`, `MetricSeries.success`, `MetricSeries.expected`, `MetricSeries.technicalFailures`, `MetricSeries.technicalFailureRate`, `MetricSeries.p50Ms`, `MetricSeries.p95Ms`, `MetricSeries.latencyCensored`, `MetricSeries.saturated`, `MetricsWindow.instance`, `MetricsWindow.startedAt`, `MetricsWindow.windowStart`, `MetricsWindow.windowEnd`, `MetricsWindow.cut`. Confirmar evidencia antes de responder. Depende de T015, T017.
- [ ] T019 [US1] GREEN — Proyectar logs de petición con el catálogo y correlación, incluidos errores tras cabeceras, en `apps/api/src/shared/observability/logger.ts` y `apps/api/src/shared/http/errors.ts`. Aplicar lista cerrada de R5 y conservar registros internos protegidos de auditoría. Depende de T016, T018.

### Pruebas primero · T020

- [ ] T020 [US1] RED — Cubrir diagnóstico actual y rechazo sin permiso en `apps/web/tests/e2e/spec008-diagnostics.spec.ts` con sesiones TEST reales. Depende de T018.

### Implementación · T021

- [ ] T021 [US1] GREEN — Integrar navegación protegida y lectura de latencia, censura y ventana en `apps/web/src/features/reports/DiagnosticsPage.tsx` y `apps/web/src/app/App.tsx`. Usar `MetricsWindow.cut` y `MetricSeries.latencyCensored` de [data-model.md](data-model.md). Depende de T020.

### Comprobación · T022

- [ ] T022 [US1] CHECK — Comprobar readiness bajo cinco segundos y regresar después de cada fallo. Ejecutar las suites del pool compartido según `specs/008-reports-audit/quickstart.md`, `apps/api/tests/unit/health.test.ts` y los tests SPEC-008 de señales, métricas, logs y diagnóstico. Depende de T021, T019.

## Phase 4: User Story 2 - Investigar evidencia de auditoría autorizada (Priority: P1)

**Goal and Independent Test**: Filtrar y paginar evidencia existente y seleccionar eventos de referencia y notificación con MFA. FR-011–013, AC-005–008, SC-005/007, R4.

### Pruebas primero · T023

- [ ] T023 [P] [US2] RED — Probar `auditActionCatalog` en `apps/api/tests/contract/report-audit-catalog.contract.test.ts`, con denegación MFA y catálogo completo. Extender `apps/api/tests/integration/us6-audit.integration.test.ts` con acciones vigentes, correlación, rollback, proyección, escritura denegada y continuidad de filtros y cursor. Depende de T012.
- [ ] T024 [P] [US2] RED — Añadir caso de selección de acción obtenida del servidor y recorrido de filtros en `apps/web/tests/e2e/us6-audit.spec.ts` usando evidencia sintética real. Depende de T012.

### Implementación · T025

- [ ] T025 [US2] GREEN — Servir el catálogo generado bajo `security_audit:read` y MFA con auditoría previa en `apps/api/src/modules/audit/audit.routes.ts` y `apps/api/src/modules/audit/audit-query.service.ts`. Respetar [data-model.md](data-model.md) `AuditActionCatalog.actions`. Mantener la ruta, filtros y proyección heredados. Depende de T023.
- [ ] T026 [US2] GREEN — Sustituir el selector fijo por consulta protegida y etiquetas tolerantes a nuevas acciones en `apps/web/src/features/admin-security/AuditLogsPage.tsx`. Aplicar [data-model.md](data-model.md) `AuditActionCatalog.actions`. Depende de T025, T024.

### Comprobación · T027

- [ ] T027 [US2] CHECK — Ejecutar contrato, integración y recorrido `apps/web/tests/e2e/us6-audit.spec.ts`, incluida la bitácora inmutable de SPEC-001 y evidencia de SPEC-005/007. Depende de T026.

## Phase 5: User Story 4 - Consultar citas, cancelaciones y capacidad conciliables (Priority: P2)

**Goal and Independent Test**: Conciliar totales y tasas con registros independientes y comprobar snapshots concurrentes. Provee el primer reporte revisable para US3. FR-002–005/008, AC-008/012–015, SC-001/002/009, R1/R2.

### Pruebas primero · T028

- [ ] T028 [P] [US4] RED — Cubrir `reportAppointments` y `reportFilterOptions` en `apps/api/tests/contract/report-appointments.contract.test.ts`: fechas, filtros permitidos, extensión de catálogo paginada, JSON cerrado, no-store, 400/401/403/422/429/503, catálogos de HRA y sello nullable. Incluir parámetros extra y estado que no aplica a capacidad. Depende de T012.
- [ ] T029 [P] [US4] RED — Preparar `apps/api/tests/integration/report-appointments.integration.test.ts` y oráculo SQL separado en `apps/api/tests/integration/report-appointments-oracle.ts`. Demostrar cuatro estados, modalidad, última asignación y canceladas, tasa estable ante estado, eventos por destino, replay, cupos elegibles ocupados/no ocupados, afectación abierta, fuera de D, cero, Lima a microsegundo y corte coherente. Depende de T012.
- [ ] T030 [P] [US4] RED — En `apps/api/tests/integration/report-transaction-budget.integration.test.ts`, inducir espera de conexión, lock y statement, rollback definitivo, nueva autorización/corte tras 40001/40P01, commit incierto sin retry y limpieza del pool. Usar barreras y presupuestos de R1. Probar que un fallo no produce un cero de reporte ni artefactos de auditoría de éxito ficticios. Depende de T012.

### Implementación · T031

- [ ] T031 [US4] GREEN — Entregar primera consulta real en `apps/api/src/modules/reports/report-transaction.ts`, `apps/api/src/modules/reports/appointment-report.service.ts`, `apps/api/src/modules/reports/reports.routes.ts` y `apps/api/src/app.ts`. Compartir elegibilidad y supresión en `apps/api/src/modules/medical-schedules/availability.service.ts`. Aplicar R1/R2 y [data-model.md](data-model.md) `ReportProjection.family`, `ReportProjection.cut`, `ReportProjection.zone`, `ReportProjection.period.from`, `ReportProjection.period.to`, `ReportProjection.requestedFilters`, `ReportProjection.demo`, `IndicatorGroup.dateBasis`, `IndicatorGroup.effectiveFilters`, `IndicatorGroup.values`, `ReportFilter.specialty`, `ReportFilter.modality`, `ReportFilter.state`, `ReportFilterPage.items`, `ReportFilterPage.nextOffset`, `ReportFilterOption.code`, `ReportFilterOption.label`, `AppointmentIndicators.states`, `AppointmentIndicators.visibleTotal`, `AppointmentIndicators.openImpacted`, `CancellationIndicators.cancelled`, `CancellationIndicators.baseTotal`, `CancellationIndicators.rate`, `CapacityIndicators.eligible`, `CapacityIndicators.occupied`, `CapacityIndicators.free`, `CapacityIndicators.occupiedOutsideEligible`, `CapacityIndicators.rate`, `RescheduleIndicators.events`. Depende de T028, T029, T030.

### Pruebas primero · T032

- [ ] T032 [US4] RED — Probar tablero, filtros efectivos, corte y estados de carga, error, vacío y no aplicable en `apps/web/tests/e2e/spec008-appointment-reports.spec.ts` con API real y referencias al oráculo del fixture. Depende de T031.

### Implementación · T033

- [ ] T033 [US4] GREEN — Montar tablero de citas/capacidad en `apps/web/src/features/reports/AppointmentReportsPage.tsx` y `apps/web/src/app/App.tsx`. Mostrar definición y universo de los indicadores de [data-model.md](data-model.md) `IndicatorGroup.dateBasis` y `IndicatorGroup.effectiveFilters`. Depende de T032.

### Comprobación · T034

- [ ] T034 [US4] CHECK — Verificar la muestra con SQL independiente y ejecutar `apps/api/tests/integration/report-appointments.integration.test.ts`, la prueba de presupuesto y `apps/web/tests/e2e/spec008-appointment-reports.spec.ts`. Revisar EXPLAIN inicial y conservación de SPEC-003/004. Depende de T033.

## Phase 6: User Story 3 - Exportar evidencia agregada de evaluación (Priority: P1)

**Goal and Independent Test**: Descargar un CSV igual al corte revisado tras cambios en la base. El cierre integral requiere un productor real de US4 y se amplía a referencias al completar US5. FR-001/009–011, AC-009–011/019, SC-004/005/007, R3/R4.

### Pruebas primero · T035

- [ ] T035 [US3] RED — En `apps/api/tests/contract/report-export.contract.test.ts` y `apps/api/tests/integration/report-export.integration.test.ts`, cubrir `reportExport` y validar el primer recorrido contra el productor real de citas de US4. Probar corte antiguo, familia, manipulación, versión/propósito, cuenta/sesión, generaciones de concesión, revocación, rotación, vencimiento, replay permitido, tamaño, bytes, fallos de generación/commit y auditoría antes de entrega. Depende de T031.

### Implementación · T036

- [ ] T036 [US3] GREEN — Configurar clave exclusiva en `apps/api/src/config/env.ts` y `.env.example`. Emitir y comprobar sello en `apps/api/src/modules/reports/report-seal.ts` y conectarlo a la proyección revisada en `apps/api/src/modules/reports/reports.routes.ts`. Aplicar [data-model.md](data-model.md) `ReportSeal.version`, `ReportSeal.purpose`, `ReportSeal.family`, `ReportSeal.issuedAt`, `ReportSeal.expiresAt`, `ReportSeal.projection`, `ReportSeal.binding`, `ReportSeal.mac`. Depende de T035.
- [ ] T037 [US3] GREEN — Serializar CSV y autorizar descarga por familia en `apps/api/src/modules/reports/report-csv.ts`, `apps/api/src/modules/reports/report-export.routes.ts` y `apps/api/src/app.ts`. Verificar neutralización, salida cerrada, tamaño, evidencia, CORS y [data-model.md](data-model.md) `CsvDownload.contentLength`, `CsvDownload.contentDigest`, `CsvDownload.contentDisposition`. Depende de T036.

### Pruebas primero · T038

- [ ] T038 [US3] RED — En `apps/web/tests/e2e/spec008-report-export.spec.ts`, probar descarga exacta, revocación, transferencia truncada y digest incorrecto. Alterar la transferencia de una respuesta real en el arnés, preservando autorización y generación reales. Depende de T037.

### Implementación · T039

- [ ] T039 [US3] GREEN — Agregar recepción binaria verificada al cliente en `apps/web/src/shared/api/httpClient.ts` y acción de descarga en `apps/web/src/features/reports/ReportDownload.tsx`. Verificar [data-model.md](data-model.md) `CsvDownload.contentLength`, `CsvDownload.contentDigest`, `CsvDownload.contentDisposition` y limpiar el sello cuando se reemplaza la consulta. Depende de T038.

### Comprobación · T040

- [ ] T040 [US3] CHECK — Ejecutar `apps/api/tests/integration/report-export.integration.test.ts` y `apps/web/tests/e2e/spec008-report-export.spec.ts` con cita real revisada. Completar paridad de exportación de referencias en el CHECK de US5. Depende de T039.

## Phase 7: User Story 5 - Revisar referencias sin confundir aceptación y reserva (Priority: P2)

**Goal and Independent Test**: Conciliar las seis distribuciones de referencia e intentos con historia verificable. FR-006–008/010, AC-016–019, SC-003/005/009, R1/R2.

### Pruebas primero · T041

- [ ] T041 [P] [US5] RED — Cubrir `reportReferrals` y catálogo de origen en `apps/api/tests/contract/report-referrals.contract.test.ts`. En `apps/api/tests/integration/report-referrals.integration.test.ts` usar casos canónicos de SPEC-005 y SQL independiente para recepción, origen/especialidad, seis estados, intentos y vínculos, incoherencia, reemplazos, agregados pequeños y límites de volumen. Verificar que no se reconcilia ni se escribe negocio. Depende de T031.
- [ ] T042 [P] [US5] RED — Agregar en `apps/api/tests/integration/referral-report-evaluator-equivalence.test.ts` pruebas del resultado por lote esperado para las mismas evidencias reales de `apps/api/tests/integration/referrals-scheduling-fixture.ts`. Comparar correspondencia y diferencias de conteo esperadas con el inspector en una sola instantánea. Depende de T031.

### Implementación · T043

- [ ] T043 [US5] GREEN — Extraer evaluador compartido y carga por lotes en `apps/api/src/modules/referrals/referral-scheduling.service.ts`. Exponer agregados por familia en `apps/api/src/modules/reports/referral-report.service.ts` y `apps/api/src/modules/reports/reports.routes.ts`. Aplicar [data-model.md](data-model.md) `ReportFilter.origin`, `ReportProjection.referralNotice`, `ReferralIndicators.total`, `ReferralIndicators.states`, `ReferralIndicators.historicallyScheduledReferrals`, `ReferralIndicators.historicallyCommittedAppointments`, `ReferralIndicators.activeConfirmedReferrals`, `ReferralIndicators.pendingReferrals`, `ReferralIndicators.inconsistentReferrals`, `ReferralIndicators.attempts`. Reutilizar R1 y el camino del sello R3 cuando esté listo. Depende de T041, T042, T037.

### Pruebas primero · T044

- [ ] T044 [US5] RED — En `apps/web/tests/e2e/spec008-referral-reports.spec.ts`, comprobar navegación, filtros de recepción/origen/especialidad, vacío, incertidumbre, privacidad y descarga de agregados pequeños. Depende de T043, T039.

### Implementación · T045

- [ ] T045 [US5] GREEN — Agregar `apps/web/src/features/reports/ReferralReportsPage.tsx` y ruta protegida en `apps/web/src/app/App.tsx`. Reutilizar descarga y presentar `ReportProjection.referralNotice` y `IndicatorGroup.effectiveFilters` de [data-model.md](data-model.md). Depende de T044.

### Comprobación · T046

- [ ] T046 [US5] CHECK — Ejecutar equivalencia, regresiones SPEC-005, pruebas de conteos y navegación de `apps/web/tests/e2e/spec008-referral-reports.spec.ts`, además de contraste CSV/reporte de referencias en `apps/api/tests/integration/report-export.integration.test.ts`. Depende de T045.

## Phase 8: User Story 6 - Consultar y exportar con accesibilidad (Priority: P2)

**Goal and Independent Test**: Completar tableros, auditoría y descarga por teclado incluyendo estados y permisos vigentes. FR-018, AC-020, SC-010, R3–R5.

### Pruebas primero · T047

- [ ] T047 [US6] RED — En `apps/web/tests/e2e/spec008-report-accessibility.spec.ts`, comprobar teclado, foco, etiquetado, errores, estados y equivalente textual, en escritorio, 360 CSS px y reflujo a 320 CSS px. Combinar axe y aserciones observables con la API TEST. Depende de T034, T046, T022, T027, T040.

### Implementación · T048

- [ ] T048 [US6] GREEN — Corregir brechas observadas en `apps/web/src/features/reports/AppointmentReportsPage.tsx`, `apps/web/src/features/reports/ReferralReportsPage.tsx`, `apps/web/src/features/reports/ReportDownload.tsx` y `apps/web/src/features/admin-security/AuditLogsPage.tsx`. Preservar filtros y resultados previos solo cuando aún estén autorizados. Depende de T047.

### Comprobación · T049

- [ ] T049 [US6] CHECK — Ejecutar `apps/web/tests/e2e/spec008-report-accessibility.spec.ts` y `apps/web/tests/e2e/accessibility-wcag22.spec.ts`. Registrar controles automáticos y preparar revisión manual del quickstart F. Depende de T048.

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Cerrar evidencia y regresiones en laboratorio aislado según la constitución.

### Comprobación · T050

- [ ] T050 CHECK — Validar forma y cobertura de las 11 operaciones de `specs/008-reports-audit/contracts/reports-openapi.json` con la especificación oficial y Ajv sobre respuestas reales. Reejecutar contratos previos afectados y comprobar `git diff --check` y trazabilidad desde `specs/008-reports-audit/plan.md`. Trazabilidad: FR-001–018; AC-001–020; SC-001–010; R1–R5. Depende de T049.
- [ ] T051 CHECK — Ejecutar controles del `package.json` de raíz y suites afectadas en `apps/api/tests/integration/report-transaction-budget.integration.test.ts` y `apps/web/tests/e2e/spec008-report-accessibility.spec.ts` conforme a `specs/008-reports-audit/quickstart.md`. Verificar que migraciones históricas y riesgos de SPEC-001–007 conservan su alcance. Trazabilidad: FR-001–018; AC-001–020; SC-001–010; R1–R5. Depende de T050.

### Validación humana

- [ ] T052 HUMANA — Realizar conciliación de citas/referencias y cotejo CSV/consulta según `specs/008-reports-audit/quickstart.md` A–D. Retener evidencia sintética del corte, SQL independiente, revocación y correlación. Trazabilidad: FR-001–013; AC-005–019; SC-001–005/007/009; R1–R4. Depende de T051.
- [ ] T053 HUMANA — Verificar una caída y recuperación y recorridos manuales de teclado, foco y reflujo según `specs/008-reports-audit/quickstart.md` E/F. Registrar latencias y evidencia de accesibilidad con identidades sintéticas. Trazabilidad: FR-014–018; AC-001–004/020; SC-005/006/008/010; R5. Depende de T051.
- [ ] T054 HUMANA — Retirar solo recursos TEST creados para esta validación tras comprobar nombre, propietario y aislamiento. Registrar limpieza y excepciones en la evidencia de `specs/008-reports-audit/quickstart.md`. Trazabilidad: RN-19; R1–R5. Depende de T052, T053.

## Dependencies & Execution Order

| Incremento  | Dependencia                                                            | Prueba independiente                                                             |
| ----------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Fundamentos | Setup → esquema y proyección de auditoría → concesiones y capacidades. | Upgrade desde 0019 y matriz de roles/acciones.                                   |
| US1         | Fundamentos.                                                           | Caída/recuperación y ventana de métricas en PostgreSQL real.                     |
| US2         | Fundamentos.                                                           | Catálogo, evidencia y filtros sin tablero.                                       |
| US4         | Fundamentos.                                                           | Conciliación SQL de estados, capacidad y eventos, incluidos cortes concurrentes. |
| US3         | Consulta real de US4 (T031).                                           | Corte de cita revisado y CSV íntegro con control de revocación.                  |
| US5         | Transacción de US4 y descarga de US3.                                  | Cohorte y evidencias reales de referencias.                                      |
| US6         | Cierres de US1–US5.                                                    | Recorrido completo y accesibilidad con el entorno TEST.                          |
| Cierre      | US6 y regresiones acumuladas.                                          | Evidencia humana antes de limpiar el laboratorio.                                |

```text
Setup → Fundamentos → US1 ───────────────────────────────┐
                     ├→ US2 ─────────────────────────────┤
                     └→ US4 → US3 → US5 ──────────────────┴→ US6 → Cierre
```

Dentro de cada fase respetar las dependencias declaradas en las tareas. Los cambios en `apps/api/src/app.ts`, `apps/web/src/app/App.tsx` y `reports.routes.ts` se integran de forma secuencial. Los cambios posteriores que activen nuevas rutas registran su operación estática y repiten el control de cardinalidad de R5. No combinar migraciones con cambios destructivos ni desplegar cambios mientras falte evidencia de cierre.

### Parallel Opportunities

| Historia | Tanda segura                                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| US1      | T013, T014, T015 y T016 tras T012, con bases o archivos aislados.                                                                |
| US2      | T023 y T024 tras T012.                                                                                                           |
| US4      | T028, T029 y T030 tras T012.                                                                                                     |
| US3      | Secuencia obligatoria entre sello, CSV y frontend. Puede avanzar mientras se desarrolla US2 si se reservan archivos compartidos. |
| US5      | T041 y T042 tras T031, mientras se prepara el cierre de descarga.                                                                |
| US6      | Sin [P] interno. Un recorrido real reúne historias y se valida tras sus cierres.                                                 |

### Cobertura de contratos

| Operaciones                                       | RED principal |
| ------------------------------------------------- | ------------- |
| health, ready, observabilityMetrics               | T013          |
| auditActionCatalog                                | T023          |
| reportsCapabilities, reportScopes, setReportScope | T003          |
| reportAppointments, reportFilterOptions           | T028          |
| reportExport                                      | T035          |
| reportReferrals                                   | T041          |

## Implementation Strategy

**MVP**: Setup, fundamentos y US1. Acreditar señales, métricas protegidas y regresión de health y pool. Después entregar US2 y el primer reporte real, habilitar exportación sin recalcular, integrar referencias y cerrar accesibilidad.

**Partición del trabajo**: priorizar permisos y evidencia, mantener cada incremento verificable y hacer regresión acumulada de SPEC-001–007. No incorporar Redis, servicios externos, requisitos de despliegue, datos reales, lista de espera ni correo operativo. La revisión de tareas y la ejecución pertenecen a etapas posteriores.

## Notes

El registro de cada comprobación distingue ejecución automatizada de evidencia humana. Un fallo real bloquea el incremento afectado y se documenta con correlación o evidencia sintética. Los límites y políticas de R1–R5 tienen como fuente [research.md](research.md), las restricciones de campos se interpretan en [data-model.md](data-model.md) y las proyecciones completas en [OpenAPI](contracts/reports-openapi.json).
