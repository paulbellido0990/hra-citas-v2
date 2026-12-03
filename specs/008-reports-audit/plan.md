# Implementation Plan: SPEC-008 — Reports, Audit & Authorized Observability

**Branch**: `008-reports-audit` | **Date**: 2026-12-02 | **Spec**: [spec.md](spec.md)

**Input**: Especificación con Clarify y OBS-008-04. Base de Clarify `f854ed1ea198f03af9f52735ff1f83463a375b8f`.

## Summary

El módulo de reportes agrega resultados de citas, capacidad y referencias del HRA sobre un corte coherente. La exportación autentica el resultado revisado y exige autorización vigente. El incremento reutiliza la bitácora y health, añade readiness y ofrece diagnóstico protegido por instancia. Las decisiones técnicas se justifican en [research.md](research.md).

## Technical Context

**Language/Version**: Node 24+, TypeScript, React y Express del lockfile del proyecto.

**Primary Dependencies**: Prisma/pg, Zod, Pino, crypto de Node y el cliente HTTP del frontend. Sin paquetes de ejecución nuevos previstos.

**Storage**: PostgreSQL 16. Reportes y exportación son dueños de un lease pg del pool existente. Mantener un ejecutor ligado a la transacción para autorización, lectura y evidencia. Persistencia en registros de dominio existentes y una relación aditiva de concesiones. Agregados y sellos sin almacenamiento auxiliar. Métricas acotadas en memoria local.

**Testing**: Vitest, Supertest, Ajv, PostgreSQL real, Playwright y axe. [Quickstart de validación](quickstart.md).

**Target Platform**: Laboratorio Windows/PowerShell con PostgreSQL aislado y CI vigente.

**Project Type**: Aplicación web y API en monolito modular.

**Performance Goals**: Readiness dentro de cinco segundos. Reportes y métricas con límites iniciales en R1/R5.

**Constraints**: Datos sintéticos HRA, MFA, mínimo privilegio, autoridad exclusiva de Express y PostgreSQL, auditabilidad antes de entrega, preservación de migraciones 0001–0019 y WCAG 2.2 AA.

**Scale/Scope**: Una instancia de diagnóstico, dos familias de reportes, tres universos en citas/capacidad y una exportación CSV por reporte revisado. Se mantiene compatibilidad de diseño del sello con futuras réplicas.

## Constitution Check

| Principio | Puerta inicial                                                            | Revisión posterior al diseño                                                                                                                                            |
| --------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I         | Cumple. Lecturas administrativas HRA y datos sintéticos.                  | Cumple. El ámbito se aplica a fuentes y proyecciones. Exportación sin detalle individual.                                                                               |
| II        | Cumple. Express y PostgreSQL conservan autoridad.                         | Cumple. Módulo dentro de la aplicación existente, dependencias de dominio en lectura y ningún almacenamiento adicional externo.                                         |
| III       | Cumple. Spec ratificada y Plan nativo.                                    | Cumple. Diseño y contratos trazados, sin código ni tareas ejecutables.                                                                                                  |
| IV        | Cumple bajo el diseño de autorización, auditoría y corte.                 | Cumple a nivel documental. R1, R3 y R4 fijan posesión del lease, locks, validación, revocación y commit de auditoría. La evidencia funcional se producirá en Implement. |
| V         | Cumple si se reutilizan las reglas de dominio.                            | Cumple. Validadores compartidos, un catálogo, una bitácora y un sello sin tabla auxiliar.                                                                               |
| VI        | Cumple con validación documental proporcional.                            | Cumple a nivel de diseño. Quickstart define fixture E2E con API real en local y CI, oráculos independientes, TDD, WCAG y evidencia trazable para evaluación.            |
| VII       | Cumple. OBS-008-04 corrige estructura y restaura una obligación heredada. | Cumple. FR, AC y SC preservados. Los controles de autorización, corte, descarga y readiness reciben la revisión más estricta.                                           |

No se identificaron excepciones constitucionales que requieran justificación. Los límites técnicos quedan sujetos a pruebas futuras sin alterar los criterios ratificados.

## Project Structure

### Documentation (this feature)

- [plan.md](plan.md) organización y trazabilidad.
- [research.md](research.md) decisiones y alternativas.
- [data-model.md](data-model.md) entidades, invariantes y transiciones.
- [reports-openapi.json](contracts/reports-openapi.json) contrato documental de operaciones nuevas y health conservado.
- [quickstart.md](quickstart.md) validación reproducible posterior.

### Source Code (repository root)

- `apps/api/src/modules/reports/` proyectado para lectura agregada y exportación. Consume consultas de appointments, medical-schedules y referrals mediante interfaces internas de lectura. Ningún dominio operativo depende del módulo de reportes.
- `apps/api/src/modules/access-control/` extiende comandos administrativos de cuenta y autorización transaccional. `modules/audit/` conserva repositorio y consulta, y expone el catálogo protegido.
- `apps/api/src/shared/observability/` conserva correlación y logger, agrega registro acotado y métricas. La aplicación monta health/readiness fuera del router de negocio y diagnóstico dentro del límite autenticado.
- `apps/api/prisma/` esquema y catálogo de semillas. La única migración prevista es aditiva conforme al modelo.
- `apps/web/src/features/` incorpora tableros y diagnóstico en el área administrativa y reutiliza la pantalla de auditoría y navegación existente. Las capacidades del servidor controlan accesos y visibilidad. Las vistas pueden mostrar tablas accesibles como representación primaria, con definiciones y filtros efectivos junto al indicador. Carga, mensaje de error, vacío y no aplicable tienen estados distintos. Una revocación limpia el resultado privado y el sello. El foco va al estado o encabezado tras actualización y los errores se asocian al campo. Descarga verificada en memoria antes de ofrecer el archivo. Ventanas de 360/320 CSS px según FR-018.
- `apps/api/tests/` unitarias, integración y contratos. `apps/web/` conserva el entorno Playwright vigente.

**Structure Decision**: Separar agregación, serialización de exportación y observabilidad técnica dentro de la aplicación. La gestión de permisos y la evidencia permanecen con sus módulos propietarios.

## Trazabilidad de diseño y aceptación

| Origen                                  | Requisitos y criterios                         | Diseño y validación                                            |
| --------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------- |
| RF-057, RN-01–04/08/12, COM-087/088/091 | FR-002–005/008, AC-008/012–015, SC-001/002/009 | R1/R2, modelo de universos y quickstart A                      |
| RF-058, RN-08/09/12/19                  | FR-002/006–008/010, AC-016–019, SC-003/005/009 | R1/R2, modelo de referencias y quickstart B                    |
| RF-060, RN-09/11/19, RNF-001/005/035    | FR-001/009–011, AC-009–011/019, SC-004/005/007 | R3/R4, contrato de descarga y quickstart C/D                   |
| RF-061, RN-09/11, COM-089/090           | FR-011–013/015/017, AC-004–008/011, SC-005/007 | R4, contrato de catálogo y quickstart D                        |
| RF-059, RNF-014/021/022, COM-100        | FR-014–017, AC-001–004, SC-006/008             | R5, contrato de señales y diagnóstico, quickstart E            |
| Constitución VI, RNF-018–020/023–025    | FR-018, AC-020, SC-010                         | Modularidad, contratos, controles de PR futuros y quickstart F |

COM-083 y COM-091 orientan el alcance, permisos y comprobación independiente. RF-031 queda diferido. Notificaciones conservan captura DEMO. RF-059 aquí es funcional y no adelanta SPEC-009–012, balanceo ni despliegue.

## Complexity Tracking

Sin infracciones ni excepciones. Verificar en laboratorio coste de lotes, abortos de lectura, límites del pool, cardinalidad de métricas y descarga íntegra antes de aceptación. La clasificación de CI documental no sustituye estas verificaciones.
