# Implementation Plan: Recepción y seguimiento administrativo de referencias del HRA

**Branch** `005-hospital-referrals` · **Date** 2026-11-29 (America/Lima) · **Spec** [SPEC-005](spec.md)

**Input** [Especificación ratificada](spec.md) en `86c18330a9f47bb57cc79fc5719f9bd418314cb6`, sobre main integrada `ede58137b915f6c694a077ee0b477dbf4b679786`.

## Summary

Agregar recepción, evaluación, consulta propia, programación referida y retorno/cierre al monolito modular del HRA. `referrals` gobierna referencia, revisiones y cierre. El módulo de citas sigue gobernando la reserva y sus efectos, y programación médica gobierna la oferta. Una transacción PostgreSQL compartida consolida reserva referida, vínculo, conformidad, ticket, auditoría y recibo. El resultado incierto se recupera mediante la identidad durable de la misma operación.

## Technical Context

| Dimensión | Diseño |
| --- | --- |
| Lenguaje y dependencias | Node 24, TypeScript, Express 5, React 19, Prisma 7 y Zod 4 del lockfile existente. |
| Persistencia | PostgreSQL 16 del entorno vigente, migraciones incrementales posteriores a `0010_appointment_outcome_scope`, restricciones y pruebas físicas. |
| Validación | Vitest, Supertest, PostgreSQL TEST, AJV 2020, Playwright/Chromium, axe-core y k6 del proyecto. |
| Plataforma | Windows/PowerShell en laboratorio y GitHub Actions. Datos sintéticos y destino TEST efímero. |
| Capacidad | Bandeja paginada de 100 000 filas. Concurrencia de al menos 100 solicitudes elegibles por un cupo. RNF-009 p95 < 1 500 ms en perfil normal D4. |
| Alcance | Un HRA, sin portal emisor, REFCON oficial, clínica, proveedores reales ni exportación añadida. Retorno y cierre distintos, ambos expresos. |

## Constitution Check

| Principio | Filtro previo a investigación | Reevaluación posterior al diseño |
| --- | --- | --- |
| I. Frontera y síntesis | Solo recepción administrativa HRA. | Origen descriptivo de DEMO, entrada administrativa acotada, sin clínica ni envío oficial. |
| II. Arquitectura y autoridad | Express y PostgreSQL conservan autoridad. | Una conexión transaccional para cita y vínculo, módulos internos y sin almacén alternativo. |
| III. SDD y atomicidad | Clarify ratificado y secciones nativas. | Artefactos de Plan trazados al spec y a validación, publicación documental en un commit. |
| IV. Seguridad e integridad | Denegación por defecto, MFA, privacidad y auditoría. | Permisos independientes, segregación por persona y versión, autorización antes de replay, garantías físicas y auditoría transaccional. |
| V. Simplicidad | Reutilizar contratos y mecanismos compartidos. | Sin nuevas dependencias ni servicios. Una sola bandeja y un único motor de reservas. |
| VI. Calidad y accesibilidad | Trazabilidad, escenarios reproducibles y WCAG 2.2 AA. | Matriz A–F, cobertura de UT/E2E histórica, revisión humana compacta y oráculos TEST. |
| VII. Estabilidad de aceptación | Conservar las cinco decisiones y los IDs. | 6 recorridos, 22 AC, 11 FR, 7 NFR y 7 SC conservados. Controles técnicos sin nuevas atribuciones de negocio. |

Pasan las puertas de diseño. La comprobación funcional queda para implementación y aceptación. La decisión sobre el motor transaccional se documenta en [research.md](research.md).

## Project Structure

### Documentation (this feature)

```text
specs/005-hospital-referrals/
  plan.md
  research.md
  data-model.md
  contracts/referrals-openapi.yaml
  quickstart.md
```

### Source Code (repository root)

| Ruta futura o punto de integración | Responsabilidad |
| --- | --- |
| `apps/api/src/modules/referrals/` | Estados y proyecciones, comandos de referencia, autorización por objeto y coordinación de programación. |
| `apps/api/src/modules/appointments/` | Reutilizar `runAppointmentTransaction`, `confirmAppointment`, conformidad y efectos de ciclo de vida. Ajustar exclusivamente las fronteras necesarias para REFERRED. |
| `apps/api/src/modules/access-control/`, `apps/api/src/modules/audit/` | Catálogo específico de permisos, resolución vigente, revocación y eventos tipados con proyección mínima. |
| `apps/api/prisma/` | Orígenes de prueba, referencias, revisiones, eventos, vínculos, operación durable, retorno y ampliaciones compatibles. |
| `apps/web/src/features/referrals/` | Bandeja, detalle, acciones por permiso y estado, seguimiento propio y conformidad de programación referida. |
| `apps/api/tests/`, `apps/web/tests/e2e/` | Validaciones físicas, HTTP, seguridad, carga, accesibilidad y no regresión integrada. |

### Fronteras de autorización y contratos

El rol identifica el perfil y **cada acción exige autorización explícita**. Para acciones laborales se verifica además una concesión individual HRA por acción, siguiendo el ámbito de resultados de SPEC-004. No se habilita administración de concesiones. Admisión usa `referral:read_work`, `receive`, `start_review`, `observe`, `correct`, `resubmit`, `decide`, `schedule`, `record_return` y `close`, todos en el recurso `referral`. MFA verificado y ámbito HRA por objeto preceden el resultado, incluyendo reintentos. Evaluar, observar y decidir comparan el actor con los preparadores de la versión. Acceso de seguridad conserva su proyección de auditoría existente.

El paciente usa `referral:read_own` y, para emitir o revocar conformidad, `referral:authorize_schedule` junto con `appointment:authorize_assistance`. La confirmación requiere tanto `referral:schedule` como `appointment:book_assisted`. El cuerpo de confirmación no designa un paciente ni un cupo alternativo. Los deriva de la conformidad de titular y los vuelve a verificar.

El titular elige un destinatario mediante opciones acotadas a la referencia aceptada y la versión actual. El servidor devuelve solo un alias sintético y una opción opaca. Vincula la selección de cupo a la especialidad autorizada, reutilizando la disponibilidad filtrada de SPEC-003. Admisión abre su bandeja de conformidades vigentes, filtrada por su propia cuenta. Las dos consultas nuevas reutilizan los permisos de conformidad y programación, además de controles de abuso. Ningún participante escribe o copia UUID.

La [propuesta OpenAPI](contracts/referrals-openapi.yaml) define 22 operaciones. Incluye consultas del titular, conformidad y revocación, lista descriptiva de orígenes, bandeja y detalle laboral, historial, transiciones, programación y conciliación, retorno y cierre. Las lecturas y la conciliación laboral aplican proyecciones mínimas. El recibo completo se recupera por el actor original con la misma clave y autorización vigente. La conciliación por otro operador autorizado no ejecuta una reserva en nombre del actor original. La coherencia derivada protege programación, retorno y cierre aun si el intento ya consta como COMMITTED.

Durante implementación deberán ampliarse las **proyecciones** de modalidad y las **variantes de conformidad para afectación** de SPEC-004 cuando se refieran a una cita REFERRED válida. La reserva genérica conserva SIS y particular. Extender también los eventos y metadatos permitidos en el contrato de auditoría de SPEC-001, conservando las formas y permisos anteriores. Los contratos integrados quedan intactos durante Plan. Las decisiones de compatibilidad se detallan en [research.md](research.md).

### Fases de diseño y aceptación

| Fase | Salida |
| --- | --- |
| 0 | Decisiones sobre identidad, permisos, conformidad, atomicidad, conciliación, rendimiento y riesgo en [research.md](research.md). |
| 1 | [Modelo](data-model.md), [contrato candidato](contracts/referrals-openapi.yaml) y [validación prevista](quickstart.md). |
| Posterior | Tasks descompone la implementación y sus puertas. La aceptación del producto requerirá evidencia automatizada y una revisión humana compacta. |

## Complexity Tracking

Sin excepciones constitucionales. El registro durable de una reserva en curso cubre AC-016 mediante PostgreSQL y no introduce una segunda autoridad. El requisito de asociación consistente se mantiene ante pérdida de respuesta y cambios concurrentes.
