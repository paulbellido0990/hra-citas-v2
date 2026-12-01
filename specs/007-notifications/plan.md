# Implementation Plan: Notificaciones administrativas consentidas del HRA

**Branch**: `007-notifications` | **Date**: 2026-12-01 (America/Lima) | **Spec**: [spec.md](spec.md)

**Input**: Specify original 12c8376, investigación 58af4ec y ratificación formal B en bcecdeb; base main `2d101515df3eee79c36db44aa2cdc672d70cfe73`.

**Status**: Phase 0 y Phase 1 completadas documentalmente. B-007-01 resuelto arquitectónicamente para la modalidad B ratificada. No hay implementación ni resultados funcionales aprobados. STOP después de Plan.

## Summary

Capturar eventos/eligibilidad histórica en un outbox PostgreSQL dentro de la transacción de citas; consumirlos para generar intenciones únicas y materializar mensajes completos RFC 822/MIME como efecto final de un transporte DEMO transaccional. Sin SMTP, relay o importación posterior a Mailpit para estos avisos. Autenticación conserva sus adaptadores. La captura académica no es entrega al buzón del titular, recepción ni lectura; no implica aprobación docente/HRA y no agrega bandeja del paciente.

Una barrera SHARED/EXCLUSIVE de elegibilidad adquirida antes de filas elimina inversión cuenta/HRA y estabiliza el snapshot. Una preparación durable consume presupuesto antes del recurso y se vincula al xid8 de una sola transacción materializadora; rollback no devuelve presupuesto ni inventa evidencia de inicio. [research.md](research.md) conserva el contraejemplo SMTP y desarrolla decisiones D1–D5, alternativas/riesgos y la demostración arquitectónica.

## Technical Context

**Language/Version**: Node >=24, TypeScript 5.9.3, Express 5.3.0; React existente. Versiones contrastadas con package-lock.json, sin nuevas dependencias.

**Primary Dependencies**: Prisma Client/PrismaPg 7.10.1, pg 8.23.1, Nodemailer 10.6.1 solo como compositor administrativo, Zod/Pino/crypto existentes. Para R/P, pg dedicado permite controlar xid8 y evitar reintentos/savepoints opacos. ContactDeliveryPort/SyntheticOutbox de autenticación no cambian.

**Storage**: PostgreSQL 16; outbox fuente e intención separados del objeto de correo final. Modelo, restricciones, índices y migraciones aditivas 0018/0019 **proyectados** en [data-model.md](data-model.md). Migraciones 0001–0017 intactas; no se crean SQL ejecutables en Plan.

**Testing**: Vitest/Supertest/Ajv + PostgreSQL real, Playwright/axe y evaluación humana existentes. Estrategia RED → GREEN por incremento. Contrato OpenAPI 3.1 JSON y guía de pruebas futuras; solo validaciones documentales ejecutadas en esta fase.

**Target Platform**: Monolito modular apps/api + apps/web, PostgreSQL único y correo de autenticación sintético existente. Sin Redis, brokers, nuevos servicios o infraestructura distribuida.

**Project Type**: Aplicación web con puertos internos proyectados y tres operaciones administrativas nuevas; GET/PUT de consentimiento existentes evolucionan únicamente en capacidad/aviso DEMO.

**Performance Goals**: Consumidor cada 1 s, lote máximo 25 candidatos, un trabajo por proceso y hasta dos conexiones dedicadas R/P. Selección SKIP LOCKED corta solo descubre candidatos; se libera antes de tomar cuentas/HRA. Exclusión real proviene del recurso PostgreSQL, no del timer/mutex local. Son parámetros de diseño por validar, no rendimiento medido. Preservar integridad y regresión de citas sin I/O externo bajo locks.

**Constraints**: 15 FR, 20 AC y 9 SC, SC-001 literal. Tres slots máximos, waits mínimos 1/5 minutos desde fallo observado cuando no consta hora real; ventanas exactas aprobadas. En R/P: lock_timeout 1 s, statement_timeout 2 s e idle-in-transaction 2 s, sin afectar globalmente al pool. En fuentes/escritores participantes usar límites servidor compatibles con sus máximos existentes (hasta 20 s), sin imponer el límite de 2 s a trámites de citas. Un backend que no puede ejecutar/abortar hace indisponible ese recurso; no prometer disponibilidad absoluta durante esa condición.

**Scale/Scope**: Dos procesos y 100 evaluaciones equivalentes como objetivos verificables; HRA exclusivo y datos sintéticos. RF-031 sigue requisito global pendiente fuera de SPEC-007, sin etapa futura asignada. SPEC-008–012 fuera de alcance.

## Constitution Check

La puerta previa al diseño se reevalúa tras ratificación formal de B: ya no hay una sustitución material no aprobada. El post-diseño verifica el protocolo, no una implementación inexistente.

| Principio                              | Antes del diseño                                                | Después de Phase 1                                                                                                                                  |
| -------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. HRA/síntesis/administración         | PASA: modalidad académica ratificada y cinco eventos genéricos. | PASA documental: dirección sintética exclusiva, contenido mínimo, sin clínica ni entrega externa atribuida.                                         |
| II. Monolito/autoridad                 | PASA: Express y PostgreSQL existentes, sin servicios nuevos.    | PASA: puertos acíclicos, outbox y recurso final en DB única. SQL aplica invariantes técnicas; Express conserva reglas/autorización.                 |
| III. SDD/incrementos                   | PASA: Specify ratificado antes de diseño.                       | PASA: separación commit Specify/Plan; sin código ni Tasks.                                                                                          |
| IV. Seguridad/integridad               | PASA para diseñar B con prueba obligatoria de exclusión.        | PASA arquitectónico: D2–D4, cuenta/vínculo/contacto, MFA/ámbitos y evidencia durable, sin SMTP independiente. Cumplimiento funcional pendiente.     |
| V. Simplicidad/fuente única            | PASA: reutilización y sin nuevas dependencias.                  | PASA: barrera y binding xid8 mínimos para los contraejemplos concretos; sin gateway, broker, PREPARE o autoridad paralela.                          |
| VI. Calidad/accesibilidad/trazabilidad | PASA: validación proporcional.                                  | PASA documental: matriz completa, PostgreSQL/concurrencia/contratos/E2E y humano WCAG/SC-008 definidos; sin afirmar pruebas funcionales ejecutadas. |
| VII. Criterios estables                | PASA: cambio B expresamente ratificado; SC-001 literal.         | PASA: ventanas/retries/RF-031 intactos. Estado desconocido nunca se convierte en inicio/recepción inventados.                                       |

Sin excepciones constitucionales. La investigación histórica bloqueada se conserva en research.md, identificada como histórica; no es el estado vigente.

## Project Structure

### Documentation (this feature)

```text
specs/007-notifications/
  spec.md
  checklists/requirements.md
  plan.md
  research.md
  data-model.md
  contracts/notifications-openapi.json
  quickstart.md
```

No tasks.md. `.specify/feature.json` permanece local ignorado y apunta al mismo feature directory. El setup nativo ya ejecutado no se reinicia ni sobrescribe; no hay hooks before_plan/after_plan configurados.

### Source Code (repository root)

```text
apps/api/src/shared/                  # puerto de captura + barrera proyectados
apps/api/src/modules/notifications/   # módulo nuevo proyectado, no creado en Plan
apps/api/src/modules/appointments/    # captura en booking/lifecycle/impact/sweep
apps/api/src/modules/referrals/       # coherencia y conciliación existentes
apps/api/src/modules/patient-portal/  # consentimiento único y capacidad DEMO
apps/api/src/modules/access-control/  # autorización, preámbulo de writer y MFA
apps/api/src/modules/medical-schedules/ # captura de impactos en contexto ordenado
apps/api/src/modules/catalogs/        # cambios que afectan citas
apps/web/src/features/patient-portal/ # aviso/capacidad, no bandeja
apps/web/src/features/notifications/  # vista operativa proyectada
```

**Structure Decision**: puerto shared de captura inyectado en fuentes existentes y proveedor de pertinencia del dominio inyectado en coordinador; composición en app.ts, procesamiento en ciclo controlado/drain del monolito. No importar notifications desde appointments y a la vez appointments desde notifications. El adaptador final no importa el transporte de tokens.

## Secuencia crítica e integración

1. Fuentes: confirmAppointment, changeOwnAppointment, registerAppointmentImpacts y sweepAppointmentImpacts escriben AppointmentEvent + snapshot en su transacción. Programación referida usa la transacción final de scheduleReferral; PENDING no habilita aviso y inspectReferralScheduling decide coherencia. UUID/E/T nunca se regeneran al recuperar.
2. Barrera de elegibilidad en entrada exterior antes de cuentas/HRA. En idempotency.executeAtomic se proyecta callback beforeTransactionLocks antes del advisory de operación; añadirlo solo en authorize sería tardío. Aplicar modo EXCLUSIVE a activación de contacto, consent update, estado/roles y link en su wrapper exterior. El transporte de autenticación no se modifica por agregar coordinación a su cambio de elegibilidad.
3. Consumidor materializa intención de snapshot ELIGIBLE y tipo/asignación con unicidad física. Snapshot ineligible no revive por opt-in posterior. Fuente anterior al cutover sin prueba histórica no se convierte en campaña retroactiva.
4. R/P: conexión recurso dedicada con xid8/fence, preparación durable separada sin gate/filas de cuenta, luego validación post-lock y comando efectivo de materialización con reloj servidor. Segundo comando exitoso recupera mismo objeto, no inicia de nuevo. R no usa savepoints/autoretry.
5. Recuperador no espera el resource lock con filas adquiridas. Resultado positivo recupera aceptación; resultado no acreditado conserva UNCERTAIN. Presupuesto gastado sobrevive rollback; token/xid antiguo no revive. La evidencia de preparación y la de inicio real son distintas.
6. Reprogramación/cancelación/afectación incompatible invalidan recordatorios anteriores; versión/asignación actual se revalida antes de comenzar, sin necesidad de borrar filas históricas. Se evalúa nuevo recordatorio solo con >=24 h respecto de nuevo T. Reactivación sola no lo restaura.

## Interfaces y seguridad

[OpenAPI proyectado](contracts/notifications-openapi.json): listar/consultar estados operativos y solicitar recuperación, sin cuerpo/dirección completa/IDs de expediente. Permisos por acción y objeto, MFA, ámbito HRA, rate budget y 404 seguro. Recuperación 202 solo agenda evaluación; no resetea intentos, ventanas o destinatario. Autorizar antes de replay e idempotencia existente con clave ASCII imprimible de 16–128 caracteres y CSRF.

GET/PUT de consentimiento conservan autoridad, validación optin-v1 y versiones SPEC-006; deliveryActive boolean representa capacidad DEMO disponible, nunca recepción. Nueva UI operativa accesible en ruta proyectada `/admin/notificaciones`, denegada sin permiso/scope; sin portal de buzón, reportes, exportación o API de concesiones. La inspección académica de MIME es de fixtures/herramientas autorizadas fuera del producto.

## Phase 0 y Phase 1

Phase 0: D1–D5 y ARQ-007-01–09 resueltos. B-007-01 cerrado para B, manteniendo contraejemplo SMTP. OBS-007-05: preparación/certeza/presupuesto; 06: barrera y FKs sin inversión; 07: inicio temporal efectivo; 08: honestidad DEMO y SC-008 humana.

Phase 1: modelo, contrato y quickstart completos. La matriz FR/AC/SC de research.md cubre los 15/20/9 y la guía A–G enlaza sus escenarios; no hay cambios a identificadores ni pruebas funcionales declaradas satisfechas.

## Estrategia incremental y TDD futura

1. Fundamentos/migraciones aditivas, snapshots, barrera y permisos: RED de rollback/upgrade/FK/lock antes de cambios.
2. Captura fuente y consumo idempotente: RED de eligibilidad histórica, impactos/sweep y referido; GREEN sin transporte externo.
3. Recurso final, R/P y recuperación: RED de xid viejo, 3 slots, abortos, commit perdido, tiempo y revocación ambos órdenes; GREEN sobre PostgreSQL real.
4. API/portal/vista operativa: contratos primero, luego E2E y privacidad; capacidad DEMO explícita.
5. Regresión afectada SPEC-001–006, dos procesos/100 evaluaciones, WCAG humana y SC-008 con cinco participantes. No fabricar evidencias RED/humanas ni convertir este plan en tasks.md.

Comandos y condiciones reproducibles se concentran en [quickstart.md](quickstart.md); no se duplican suites ni código de implementación.

## Complexity Tracking

Sin violaciones constitucionales. Outbox evita pérdida de evento/eligibilidad, barrera evita inversión de locks y snapshot inestable, R/P con xid8 evita presupuesto reiniciado por rollback y emisor antiguo. Se descartaron SMTP/gateways y slots reutilizables por contraejemplos concretos; no se introduce infraestructura distribuida. Riesgos por verificar: costo de barrera, participación de todos los writers, aislamiento R/P/pool, enforcement de guards sin savepoints y reloj efectivo, y prueba humana de modalidad. No son bloqueos de diseño ni resultados medidos.

## Validación documental de esta ejecución

Se ejecutaron Prettier sobre los cinco artefactos Plan, verificación de enlaces locales y referencias OpenAPI, compilación Ajv 2020 de nueve esquemas con ejemplos positivos/negativos de recuperación, consentimiento e idempotencia, y comprobación de cobertura 15 FR/20 AC/9 SC, nueve controles ARQ y OBS-007-05–08. Se comprobó SC-001 literal frente a 58af4ec y se revalidó checklist Specify 16/16. Revisión de dos agentes identificó y permitió corregir INVALID_JSON faltante, alcance de eventos notificables y FK implícita de auditoría P; no halló bloqueos materiales restantes.

No se ejecutaron suites funcionales, PostgreSQL, SMTP, E2E, TDD RED/GREEN ni evaluación humana en Plan. git diff --check y el control de alcance se ejecutan antes del commit; CI y HEAD remoto se informan en el cierre de ejecución. Los hooks after_plan se comprobaron: no existe .specify/extensions.yml, por lo que no hay comandos pendientes.
