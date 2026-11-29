# Quickstart — Verificación de SPEC-003

[Especificación](spec.md) · [Plan](plan.md) · [OpenAPI](contracts/schedules-openapi.yaml)

## Entorno

Usar PostgreSQL local y Mailpit de la composición existente. Preparar una base
temporal identificada como TEST y datos sintéticos. Aplicar migraciones en orden
y sembrar los parámetros DEMO y permisos aditivos. Verificar primero que una
base con datos sintéticos de SPEC-001/002 migra y conserva esos datos y permisos.
El reloj de las pruebas será controlado para fijar la fecha local de referencia.

## Escenarios reproducibles

| Escenario | Procedimiento y resultado esperado | Evidencia |
| --- | --- | --- |
| A. Médico y catálogos | Con Admisión y MFA, crear médico sintético, repetir el código, asociar especialidad activa y configurar disponibilidad. Intentar programar con relación inactiva o consultorio incompatible. Inactivar y verificar retiro futuro, conservación histórica y ausencia de restauración automática. | AC-001–AC-005, SC-001 |
| B. Tiempo y capacidad | Probar mañana de 12 y tarde de 9 con intervalos de 20 minutos. Probar capacidad cero y excesos, huecos, medianoche, contigüidad, domingo, feriado y apertura manual. Verificar primer/último día del horizonte y límite excluido. | AC-006–AC-010, SC-002, SC-005 |
| C. Publicación y consulta | Con misma persona autorizada preparar y publicar. Antes de confirmar, consultar y observar oferta vacía. Después comprobar filas, totales, filtros y límites de la información. Retirar, editar, validar y republicar. Comparar IDs de unidades idénticas y reemplazadas. Repetir con sesión vencida y MFA pendiente. | AC-011–AC-014, AC-027, SC-003 |
| D. Excepciones y concurrencia | Bloquear parte de la agenda, aplicar segundo bloqueo solapado, levantar el primero y probar reanudación. Inactivar y reactivar recursos sin reoferta automática. Forzar carreras de publicación/bloqueo, preparación/solapamiento y cambio de catálogo/edición. Coordinar conexiones por barreras y verificar espera efectiva y estado final. | AC-015–AC-018, AC-022, SC-004, SC-005 |
| E. Permisos y auditoría | Comparar la matriz de tres roles con MFA válido, pre-sesión y CSRF incorrecto. Revocar permiso antes de replay. Repetir con payload idéntico y luego distinto. Forzar fallo de auditoría y verificar rollback, evento independiente y correlación. Contrastar motivo y capacidades anterior/posterior. | AC-019–AC-023, SC-005, SC-006 |
| F. Accesibilidad y regresión | Recorrer consulta, publicación y bloqueo con teclado en móvil y escritorio. Verificar foco, lector de pantalla, contraste, errores, resultados vacíos y reflujo a 320 px. Registrar resultados de axe-core y evidencia manual por separado. | AC-024–AC-026, SC-007 |

## Comandos de verificación

```powershell
npm run lint
npm run typecheck
npm run build
npm test
npm run test:e2e
powershell -NoProfile -File scripts/dev/verify-spec001.ps1
git diff --check
```

El verificador existente incluye la ejecución de las suites completas. Conservar
evidencia de los escenarios A–E de [SPEC-002](../002-hra-catalogs/quickstart.md)
y A–F de [SPEC-001](../001-auth-roles/quickstart.md). Comparar estado de PostgreSQL,
respuestas reales y bitácora sanitizada para A–E de esta guía. Registrar navegador,
lector, versión y hallazgos para F.

## Evidencia de implementación — 2026-11-29

| Escenario | Evidencia reproducible |
| --- | --- |
| A | `scheduling-physicians.test.ts`, `scheduling-publication.test.ts` y `spec003-scheduling.spec.ts`. Alta sintética, código normalizado y duplicado, versiones, inactivación, reactivación y suspensión de oferta. |
| B | `scheduling-time.unit.test.ts`, `scheduling-preparation.test.ts` y `scheduling-persistence.test.ts`. Límites de Lima y del horizonte, domingo, excepción manual, capacidad cero y acumulada, contigüidad y exclusiones GiST de médico y consultorio. |
| C | `scheduling-publication.test.ts`. Las 17 operaciones reciben respuestas HTTP reales validadas contra OpenAPI. Verifica paginación, totales, identidad de cupo, vencimiento de la política, renovación sin reoferta y sesión ausente, vencida o pendiente de MFA. |
| D | `scheduling-exceptions.test.ts`, `scheduling-preparation.test.ts` y `scheduling-publication.test.ts`. Barreras observadas con `pg_blocking_pids`, ambos órdenes de llegada, supresión parcial única, reanudación expresa y contención de catálogos. |
| E | `scheduling-security.test.ts`, `scheduling-audit.test.ts` y `scheduling-publication.test.ts`. Permisos por acción, CSRF, revocación antes de replay, actor, motivo, correlación, capacidad antes/después y rollback verificado mediante errores SQL sintéticos. |
| F | `spec003-scheduling.spec.ts` automatiza consulta, publicación y bloqueo por teclado y comprueba foco visible, resultado vacío, reflujo a 320 px y cero infracciones detectadas por axe-core en las vistas comprobadas. La revisión manual con lector de pantalla y el cierre de SC-007 permanecen pendientes. |

Las regresiones RED/GREEN registradas incluyen la ausencia de tablas y exclusiones,
el alta y la publicación sin rutas, la separación de permisos de preparación, la
proyección de auditoría y el foco tras publicar. La prueba de rollback también
detectó en rojo la acción de auditoría incorrecta tras un cambio de capacidad.

Las migraciones `0003_medical_schedules` y `0004_scheduling_audit_actions`
se aplicaron en bases TEST limpias y pobladas con SPEC-002. La prueba verifica
los checksums de las dos migraciones históricas y preserva filas y permisos de
origen. La resembra añade permisos de programación y conserva las políticas
administradas. PostgreSQL local 16.16 admitió `btree_gist` 1.7.

La evidencia automatizada de A–E sustenta SC-001–SC-006. La revisión de F con
lector de pantalla, teclado y reflujo en móvil y escritorio requiere una sesión
manual documentada. Hasta incorporarla, T028–T030 siguen abiertas.

La corrida local del verificador terminó con código 0. Pasaron 122 pruebas
backend y 12 E2E. Los contratos previos conservaron 18 operaciones AUTH y 14
operaciones de catálogos. Se observaron 67–128 ms desde el envío hasta la
detección de la segunda espera en seis carreras controladas y 32 ms en la
mutación de catálogo. Estas mediciones describen la barrera TEST.

`npm audit --omit=dev` devolvió código 1 por la cadena existente
`prisma → @prisma/config → effect`. El lockfile permanece intacto.

La instalación de la extensión y las dos migraciones aditivas se verificaron
también en PostgreSQL de CI para el corte de código `7a70e8e`.
[GitHub Actions, ejecución 46308166634](https://github.com/paulbellido0990/hra-citas-v2/actions/runs/46308166634).
