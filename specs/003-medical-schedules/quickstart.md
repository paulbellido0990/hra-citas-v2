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
| F | `spec003-scheduling.spec.ts` automatiza consulta, publicación y bloqueo por teclado y comprueba foco visible, resultado vacío, reflujo a 320 px y cero infracciones detectadas por axe-core en las vistas comprobadas. La revisión humana se registra en el cierre de COM-045. |

Las regresiones RED/GREEN registradas incluyen la ausencia de tablas y exclusiones,
el alta y la publicación sin rutas, la separación de permisos de preparación, la
proyección de auditoría y el foco tras publicar. La prueba de rollback también
detectó en rojo la acción de auditoría incorrecta tras un cambio de capacidad.

Las migraciones `0003_medical_schedules` y `0004_scheduling_audit_actions`
se aplicaron en bases TEST limpias y pobladas con SPEC-002. La prueba verifica
los checksums de las dos migraciones históricas y preserva filas y permisos de
origen. La resembra añade permisos de programación y conserva las políticas
administradas. PostgreSQL local 16.16 admitió `btree_gist` 1.7.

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

## Cierre de COM-045

### Evidencia humana del escenario F

El usuario confirmó el recorrido en escritorio y en la vista móvil del
laboratorio TEST. Usó Narrador de Windows en ambos tamaños. La vista móvil
se comprobó visualmente a 320 × 720 px. El navegador de la sesión humana,
su versión, la versión del lector y las dimensiones de escritorio no se
informaron. Las fechas de las agendas son datos sintéticos en hora de Lima.

| Vista | Publicación y consulta | Bloqueo y resultado |
| --- | --- | --- |
| Escritorio, 01/12/2026 | Admisión con MFA publicó la agenda de 08:00 a 09:00. PACIENTE consultó por teclado y Narrador los dos cupos, 08:00–08:20 y 08:20–08:40. | Se bloqueó 08:00–08:20 por ausencia. La consulta posterior mostró un cupo, 08:20–08:40. |
| Móvil, 02/12/2026 | Se publicó y consultó la agenda con los mismos dos cupos. | Se bloqueó 08:00–08:20. La consulta posterior mostró un cupo, 08:20–08:40. |

El usuario confirmó publicación y bloqueo por teclado, foco visible, lectura de
etiquetas y controles, anuncios de resultados, errores y confirmaciones, y
ausencia de desplazamiento horizontal injustificado. Como comprobación
independiente anterior a la limpieza, PostgreSQL conservaba dos cupos y una
supresión por fecha, con inicio 08:20 para el cupo restante. La bitácora TEST
también conservaba un evento exitoso de publicación y uno de bloqueo por
fecha, con motivo `ABSENCE` en ambos bloqueos.

### Mediciones y regresión automatizadas

Playwright ejecutó el recorrido en Chromium 159.0.8154.6, con viewport de
320 × 720 CSS px. Se midió la luminancia relativa a partir de los colores
computados convertidos a sRGB. Las aserciones usan las relaciones sin redondear.
Se muestrearon los controles y estados del recorrido. La medición no abarca
otras combinaciones de navegador y tecnología de asistencia.

| Muestra | Colores efectivos | Relación | Mínimo aplicado |
| --- | --- | --- | --- |
| Texto de campo, cupo, resultado vacío y confirmaciones | `oklch(0.208 0.042 265.755)` sobre blanco | 17,83:1 | 4,5:1 |
| Texto y superficie de los botones principales | Blanco y `oklch(0.391 0.09 240.876)` | 9,48:1 | 4,5:1 para texto, 3:1 para superficie |
| Bordes de fecha, especialidad y motivo del bloqueo | `oklch(0.554 0.046 257.417)` frente a blanco | 4,76:1 | 3:1 |
| Foco de consulta, publicación y bloqueo | `#0369a1` frente a blanco | 5,93:1 | 3:1 |
| Alerta por intervalo inválido | `oklch(0.444 0.177 26.899)` sobre blanco | 8,36:1 | 4,5:1 |

El ancho del documento y del contenido principal fue de 320 CSS px en la
consulta vacía y con resultados, en la publicación y en el bloqueo con error
y confirmado. Los controles y mensajes inspeccionados quedaron dentro del
viewport. Axe-core devolvió cero infracciones en las vistas comprobadas.
La aserción de «1 cupo disponible» falló antes de corregir la redacción y
pasó después. Las muestras comprobadas conservaron sus estilos.

Referencias de medición
[WCAG 2.2 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html),
[1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html) y
[1.4.10](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html).

### Cierre del laboratorio

Se detuvieron la API y la web de COM-045, se retiró su contenedor PostgreSQL
con almacenamiento temporal y se eliminaron los archivos locales de acceso.
Las cuentas, sesiones y factores sintéticos dejaron de existir con la base
TEST. PostgreSQL de desarrollo y Mailpit continuaron disponibles. Se verificó
el mismo SHA-256 de `.env` antes y después de la limpieza.

### Resultado de aceptación

`verify-spec001.ps1` terminó con código 0 y acreditó lint, tipos, build,
35 archivos backend con 122 pruebas y 12 E2E. Los contratos se verificaron
sobre 49 operaciones HTTP reales, 18 de AUTH, 14 de catálogos y 17 de
programación. Pasaron los controles automatizados A–F de SPEC-003 y las
suites de regresión de SPEC-001/002, incluidas migración limpia, actualización
sobre datos sintéticos, doble siembra y auditoría.

En corridas previas se observó un límite de 5 segundos agotado en la prueba
de siembra y un fallo intermitente del anuncio de expiración de sesión de
SPEC-001. La corrida final usó `VITEST_MAX_WORKERS=4` para limitar la carga
local y completó la suite de navegador con un solo resultado por prueba.
Los límites y las aserciones de las pruebas anteriores se conservaron.
Sigue registrado el riesgo transitivo de Effect indicado en la evidencia
de implementación.

La evidencia humana y las comprobaciones automatizadas del escenario F
satisfacen SC-007 para los recorridos de aceptación. T028–T030 quedan
completadas.
