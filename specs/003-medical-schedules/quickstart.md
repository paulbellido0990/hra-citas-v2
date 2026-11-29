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

## Comandos previstos al terminar la implementación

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
lector, versión y hallazgos para F. Estas verificaciones son previstas.
