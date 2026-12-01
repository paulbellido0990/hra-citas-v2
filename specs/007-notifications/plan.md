# Implementation Plan: Notificaciones administrativas consentidas del HRA

**Branch**: `007-notifications` | **Date**: 2026-12-01 (America/Lima) | **Spec**: [spec.md](spec.md)

**Input**: Specify aprobado en `12c837681b6e9de707f8ac986b983c2f5daebedd`, base integrada `2d101515df3eee79c36db44aa2cdc672d70cfe73`.

**Status**: ERROR — investigación adicional A/B/C completada; B-007-01 abierto y pendiente de ratificar el cambio material de transporte DEMO propuesto. Phase 0 no cerrada; Phase 1 no iniciada. La especificación permanece íntegra.

## Summary

Se ejecutó el setup nativo y se investigaron integración, persistencia y concurrencia sobre el código existente. La captura transaccional de eventos sobre PostgreSQL es viable como candidata, pero no resuelve por sí sola la frontera entre revocación consolidada e inicio real SMTP exigida por AC-010/SC-001. El contraejemplo y las alternativas están en [research.md](research.md).

La instrucción autorizada exige detenerse ante garantías imposibles de justificar y prohíbe debilitar la aceptación. Se conserva evidencia revisable en estos dos artefactos nativos; no se generan modelo de datos, contratos ni quickstart como si estuviera completo el prerrequisito Phase 0.

## Technical Context

**Language/Version**: Node.js >=24 según engines; TypeScript 5.x, Express 5, React 19 y Prisma 7 existentes. No se cambian versiones ni dependencias.

**Primary Dependencies**: PostgreSQL mediante PrismaPg/pg, Zod, Pino, Nodemailer; Mailpit v1.24 en Compose existente. El puerto actual ContactDeliveryPort está orientado a tokens de autenticación; no constituye un puerto ya existente de avisos administrativos.

**Storage**: PostgreSQL 16 como única fuente transaccional. Eventos de citas y consentimiento persistidos existentes. Outbox transaccional candidata, sin esquema o migración aprobados en esta ejecución. Migraciones 0001–0017 intactas.

**Testing**: Vitest, Supertest, Ajv/js-yaml, Playwright y revisión humana existentes. En Plan se ejecutan solo comprobaciones documentales. La carrera de pérdida de sesión descrita requiere una prueba futura determinista; no se afirma haberla ejecutado con SMTP/PostgreSQL reales.

**Target Platform**: Monolito apps/api + apps/web y entorno sintético local PostgreSQL/Mailpit. Sin infraestructura distribuida adicional.

**Project Type**: Aplicación web con autoridad Express y persistencia PostgreSQL.

**Performance Goals**: Preservar operación de citas y revocación sin bloqueos indefinidos. Los límites de red no prueban atomicidad PostgreSQL/SMTP. No se fijan ni se dan por medidos objetivos de latencia nuevos antes de resolver B-007-01.

**Constraints**: VERIFIED_ACCOUNT_EMAIL exclusivo; opt-in SPEC-006; cinco tipos de aviso genérico; revocación AC-010; máximo tres intentos, separaciones mínimas de 1/5 minutos; incertidumbre sin reenvío ciego; ventanas aprobadas y minimización; WCAG 2.2 AA. RF-031 permanece pendiente global con etapa futura por ratificar. SPEC-008–012 fuera de alcance.

**Scale/Scope**: Una intención lógica ante 100 evaluaciones equivalentes, compatible con futuros procesos múltiples; sin depender de memoria local como fuente de verdad. El diseño integral sigue bloqueado.

## Constitution Check

La evaluación inicial se realizó antes de investigar alternativas. No había una excepción constitucional aprobada; se abrió la investigación de la garantía de inicio. El resultado de Phase 0 impide pasar la puerta de seguridad. No se simula una evaluación posterior a un diseño de Phase 1 inexistente.

| Principio                                     | Entrada a investigación                             | Resultado de Phase 0 / condición de salida                                                                                                              |
| --------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. HRA, síntesis y administración             | Compatible: avisos administrativos sintéticos.      | Conservado; no se amplió alcance.                                                                                                                       |
| II. Monolito y autoridad única                | Compatible con captura PostgreSQL y Express.        | Conservado como restricción. Investigación de transporte coordinado autorizada; adopción de un cambio material de transporte pendiente de ratificación. |
| III. SDD e incrementos atómicos               | Setup nativo sobre la rama aprobada y sin código.   | Conservado: registrar hallazgo y detenerse antes de Phase 1.                                                                                            |
| IV. Seguridad, privacidad e integridad        | Requiere demostrar AC-010 bajo concurrencia/fallos. | **ERROR**: no se acredita la frontera real ante pérdida independiente de sesión y posterior reanudación SMTP. No hay excepción aprobada.                |
| V. Simplicidad y fuente documental única      | Reusar PostgreSQL/Mailpit, sin nuevos servicios.    | Conservado: solo plan/research; no se inventa coordinación adicional para ocultar la incompatibilidad.                                                  |
| VI. Calidad, accesibilidad y trazabilidad     | Pruebas reproducibles y CI proporcionales.          | Evidencia documental trazada; pruebas funcionales y evaluación humana no ejecutadas. No equivalen a aprobación del diseño.                              |
| VII. Aceptación estable y revisión por riesgo | Spec aprobada sin cambios.                          | Conservado: no renombrar autorización como inicio ni restringir silenciosamente el modelo de fallos.                                                    |

**Puerta post-diseño**: no evaluable; Phase 1 no iniciada. No quedan gates marcados como aprobados por el mero hecho de diseñar una prueba.

## Project Structure

### Documentation (this feature)

```text
specs/007-notifications/
  spec.md                         # aprobado, sin cambios
  checklists/requirements.md      # Specify 16/16, sin cambios
  plan.md                         # este estado bloqueado
  research.md                     # evidencia, alternativas y B-007-01
```

No se crearon data-model.md, contracts/, quickstart.md ni tasks.md.

### Source Code (repository root)

```text
apps/api/src/modules/
  appointments/                   # booking, lifecycle, impacts y sweep
  medical-schedules/              # autoridad de agenda y singleton HRA
  referrals/                      # programación y conciliación
  patient-portal/                 # consentimiento SPEC-006
  access-control/                 # autorización transaccional y MFA
  audit/                          # evidencia existente
apps/api/src/shared/
  db/                             # PostgreSQL mediante pg/Prisma
  delivery/                       # correo sintético de autenticación
apps/web/src/features/patient-portal/ # controles de consentimiento
```

**Structure Decision**: conservar límites existentes. Una futura integración debe declarar un puerto de captura acíclico y no importar notificaciones desde proveedores concretos de transporte dentro de los dominios. Esta ejecución no crea módulos ni rutas nuevos.

## Phase 0: resultado y bloqueo

- Setup real ejecutado: `.specify/scripts/powershell/setup-plan.ps1 -Json`; resolvió los cuatro paths y la rama esperada sin reiniciar Specify.
- Investigación delegada de concurrencia e integración conforme a la skill, exclusivamente de lectura; hallazgos consolidados en research.md.
- B-007-01 afecta FR-004, AC-010, SC-001 y las garantías de recuperación/concurrencia FR-006–009, AC-012–015. No es una petición de permiso rutinaria ni una falta de información disponible en código.
- Ninguna alternativa evaluada demuestra simultáneamente inicio SMTP físico coordinado, revocación consolidable sin espera indefinida y recuperación tras fallos independientes con el transporte existente.
- La autorización de investigar una frontera coordinada se ejecutó. Para continuar se requiere ratificar la propuesta B documentada: transporte final de captura íntegra en PostgreSQL sin SMTP posterior para avisos administrativos. Cambia materialmente la observación del correo y no se adopta unilateralmente. No se reduce el modelo de fallos ni se modifica spec.md.

## Phase 1: no iniciada

Modelo de datos, contratos de API, secuencias definitivas y guía reproducible quedan sin generar: dependen de resolver el gate. El mapa completo de cobertura pendiente consta en research.md; no acredita implementación ni diseño terminado.

## Complexity Tracking

No se adopta complejidad adicional ni excepción constitucional. La coordinación nueva necesaria para superar B-007-01 excede lo demostrado y requiere decisión antes de aprobar un diseño. Outbox, leases o bloqueos no se presentan como solución a una garantía que no proporcionan.

## Continuación autorizada: resultado A/B/C

Se investigó el mandato arquitectónico posterior al commit d1761df, preservando el contraejemplo original. No se repitió setup-plan, ya ejecutado, ni se sobrescribió Specify. Las versiones exactas del lockfile y los archivos Nodemailer locales se contrastaron; el tag Mailpit v1.24 no se confundió con un patch/runtime acreditado.

- **A, SMTP con gateway/fencing no aplicado por receptor**: sigue existiendo un emisor independiente capaz de iniciar después de perder la sesión. Ni credenciales versionadas, cancelación solicitada ni consulta del gateway prueban seguridad.
- **B, captura final transaccional PostgreSQL**: propuesta recomendada, no adoptada. Materializa el sobre verificado y el mensaje completo con evidencia; no equivale a marcar estado ni a generar bytes. Inicio real en el recurso y aceptación al commit se distinguen. Sin SMTP posterior y sin bandeja del paciente. Autenticación conserva su transporte actual.
- **C, otras soluciones**: PREPARE conserva locks pero no resuelve seguridad y progreso simultáneamente con SMTP independiente. Un ejecutor SMTP dentro del propio backend es concebible, pero exigiría una extensión/runtime no existente, red privilegiada y prueba de cancelación/vida del emisor; no se afirma imposibilidad universal ni se adopta complejidad no justificada.

### Modelo, seguridad y progreso

Se consideran suspensión/reanudación arbitrarias, terminación independiente de sesión PostgreSQL, pérdida de conectividad, reinicios, respuestas perdidas y futuros procesos múltiples. No se exige disponibilidad cuando el propio PostgreSQL no puede operar.

Seguridad: cero inicios posteriores a revocación consolidada, revalidación real y evidencia del efecto. Progreso: un emisor fallido no debe impedir indefinidamente revocar cuando PostgreSQL vuelve a funcionar. La propuesta B permite argumentar ambas al ubicar el efecto final en la misma autoridad; los timeouts servidor solo permiten liberar trabajo abandonado y no sustituyen exclusión. Las pruebas e instrumentación de esa frontera todavía no existen ni se declaran aprobadas.

El problema cuenta→HRA frente a HRA→cuenta en impactos/sweep sigue explícito: no se resuelve agregando bloqueos de destinatarios después de HRA. No se ejecuta I/O SMTP mientras se retiene el singleton para citas. La aceptación del transporte candidato es una transacción distinta de la captura fuente de eventos.

### Decisión humana concreta pendiente

Ratificar el transporte B implica sustituir entrega SMTP/Mailpit de avisos administrativos por captura final verificable dirigida al correo verificado. No acredita recepción ni lectura; los detalles siguen en el portal. La investigación no puede afirmar unilateralmente equivalencia de US1/RF-056/COM-085 con ese modo de demostración.

[research.md](research.md) contiene texto actual y texto propuesto de FR-001, US1, AC-010 y AC-020, impacto, riesgos, garantías conservadas y pruebas futuras. Se conserva literalmente la garantía estricta de SC-001, sujeta al recurso final que se ratifique. B-007-01 permanece abierto hasta esa decisión; no se transforma una autorización persistida en inicio físico.

### Constitution Check de esta continuación

- I: conservado HRA, datos sintéticos y administración.
- II: conservados Express y PostgreSQL; B no añade infraestructura distribuida. El transporte candidato sigue pendiente de ratificación.
- III: conservada la investigación en artefactos nativos; no se adelanta Phase 1.
- IV: gate de seguridad sigue abierto para la aceptación vigente; argumento condicional B sin declaración de implementación o cumplimiento funcional.
- V: se compararon opciones simples y se descartó trasladar la carrera a gateways/leases; no se añaden dependencias ni documentos paralelos.
- VI: versiones, trazabilidad y validación documental verificadas; carreras, PostgreSQL, SMTP, accesibilidad y evaluación humana no ejecutados en esta etapa.
- VII: spec.md y checklist Specify intactos. Cambio material propuesto con texto revisable antes de cualquier adopción.

**Resultado**: no hay excepción constitucional aprobada ni diseño Phase 1 que reevaluar. El único bloqueo material de esta continuación es la ratificación de la semántica propuesta de transporte; permanecen decisiones técnicas ordinarias para el diseño posterior. No se requiere otra ronda de investigación equivalente sobre los mismos gateways/timeouts.
