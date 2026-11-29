# Implementation Plan: SPEC-003 — Médicos, turnos, agendas y disponibilidad del HRA

**Branch**: `003-medical-schedules` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md)

**Input**: SPEC-003 con políticas DEMO aprobadas en COM-033.

## Summary

Incorporar identidad médica sintética, programación y consulta de oferta al
establecimiento único HRA. Reutilizar el control de acceso de
[SPEC-001](../001-auth-roles/spec.md) y las referencias de
[SPEC-002](../002-hra-catalogs/spec.md). Conservar identidades que SPEC-004 pueda
referenciar cuando se defina la reserva.

## Technical Context

- **Lenguaje y plataforma.** TypeScript estricto, Node.js 24, Linux en CI y
  PowerShell en desarrollo. Express 5, React 19/Vite y Prisma 7 en el monorepo.
- **Persistencia.** PostgreSQL 16+. Migración aditiva tras el último esquema
  vigente. SQL para exclusiones, restricciones e índices complementarios.
- **Pruebas.** Vitest, Supertest y PostgreSQL real para persistencia y contrato.
  Playwright y axe-core para navegación y accesibilidad, más validación manual.
- **Objetivos.** Evaluar los siete criterios de SPEC-003 con datos sintéticos.
  Tomar métricas de contención y consulta durante las pruebas. La especificación
  no fija umbrales de rendimiento adicionales.
- **Restricciones.** HRA único, sin reservas ni servicios adicionales. Conservar
  permisos, flujos y compatibilidad contractual de SPEC-001 y SPEC-002.

## Constitution Check

| Principio | Control previo | Revisión posterior al diseño |
| --- | --- | --- |
| I. Alcance y datos | HRA único y DEMO sintética | La oferta es de solo lectura y excluye pacientes, reservas y operación externa |
| II. Autoridad | Monolito y PostgreSQL | Express concentra decisiones y exige confirmación transaccional |
| III. Incrementos | SPEC-003 y COM-033 como base | Cada historia tiene prueba y frontera verificable |
| IV. Seguridad | Reutilización de autenticación, MFA, CSRF y auditoría | Revalidación previa a replay y precedencia de bloqueos documentadas |
| V. Simplicidad | Reutilización del stack | Una extensión suministrada por PostgreSQL refuerza las dos invariantes |
| VI. Calidad | Cobertura de AC y SC | Guía reproducible con regresión, accesibilidad manual y automatizada |
| VII. Aceptación estable | Se heredan AC-001–AC-027 y SC-001–SC-007 | Las decisiones de diseño permiten verificar la especificación vigente |

Resultado documental favorable antes de investigar y después del diseño. La
implementación deberá acreditar las restricciones físicas y la revisión de seguridad.

## Precisiones de implementación aprobadas

- **P01.** `GET /admin/scheduling/policy` conserva su vista completa por defecto.
  Con `view=preparation` devuelve solo versión, vigencia, zona, duración, horizonte,
  días, turnos y la excepción de la fecha consultada. Exige `schedule:prepare`,
  sesión vigente y MFA. `policy:manage` sigue separado y se exige para la vista
  completa y las escrituras. La lectura reducida pertenece a la misma operación.
- **P02.** El tope es acumulado por médico, fecha civil en Lima y turno. Sumar la
  capacidad de todas las agendas con ocupación vigente en ese grupo, aun si están
  bloqueadas. En una revisión excluir la aportación previa de la misma agenda.
  Verificar grupos anterior y nuevo bajo el singleton antes de escribir. Ninguna
  agenda retirada consume el tope hasta reclamar ocupación.
- **P03.** Una política es vigente en el intervalo `[effectiveFrom, effectiveUntil)`.
  Un fin nulo es abierto. Cada activación cierra la anterior en el mismo instante.
  La agenda conserva la versión original como procedencia. Solo la revisión actual
  de la agenda es candidata y requiere compatibilidad con la política vigente al
  publicar, reanudar y consultar. Un vacío de vigencia retira oferta y bloquea
  publicación. La activación posterior revisa las publicaciones afectadas por el
  vacío y conserva la supresión hasta reanudación expresa. La política que reduce un
  tope por debajo del total ocupado deja inelegible ese grupo hasta conciliación
  administrativa y reanudación.
- **P04.** El resultado automatizado de teclado, contraste y axe-core se registra
  aparte. T027 acredita la regresión automatizada. T028, T029 y T030 conservan su
  dependencia de la revisión manual real y SC-007 queda pendiente si falta esa
  evidencia. Los escenarios y criterios de `spec.md` conservan su texto.


## Project Structure

### Documentation (this feature)

- [Especificación y decisiones DEMO](spec.md)
- [Investigación y alternativas](research.md)
- [Modelo y protocolo transaccional](data-model.md)
- [Contrato OpenAPI](contracts/schedules-openapi.yaml)
- [Guía de verificación](quickstart.md)

### Source Code (repository root)

- `apps/api/src/modules/medical-schedules/` coordinará médicos, parámetros,
  agendas, excepciones y consulta de oferta. `apps/api/src/app.ts` integrará el
  módulo con protecciones existentes.
- `apps/api/prisma/` incorporará modelo y migración. Los adaptadores de
  `apps/api/src/modules/catalogs/` compartirán la invalidación y el bloqueo
  al mutar recursos que puedan cambiar la elegibilidad.
- `apps/web/src/features/medical-schedules/` reutilizará shell, sesión y cliente
  HTTP. La navegación solo muestra las acciones autorizadas.
- `apps/api/tests/` y `apps/web/tests/e2e/` concentrarán las verificaciones.

## Secuencia de implementación prevista

1. Establecer migración, restricciones, frontera transaccional y permisos aditivos.
2. Entregar administración médica y disponibilidad, después preparación de agendas
   y validación de capacidad. Integrar con las mutaciones existentes de catálogos
   antes de habilitar publicación.
3. Entregar publicación, consulta y excepciones con pruebas de visibilidad tras
   cambios de estado. Conservar el recorrido accesible al completar cada vista.
4. Revisar auditoría, carreras, escenarios de aceptación y regresión de las dos
   especificaciones previas. El cierre exige evidencia manual de accesibilidad.
