# Quickstart — Validación prevista de SPEC-005

[Especificación](spec.md) · [Plan](plan.md) · [Modelo](data-model.md) · [Contrato](contracts/referrals-openapi.yaml)

## Preparación

Usar Windows/PowerShell con Node 24, npm del proyecto, PostgreSQL local TEST, Mailpit para regresión y Chromium. El arnés valida destino TEST, crear una base aleatoria sobre loopback, identificarla antes de migrar y cerrarla al terminar. No apuntar a desarrollo ni cargar datos personales. Preparar dos titulares y al menos dos personas distintas de Admisión, roles vigentes, MFA, permisos laborales explícitos por acción, una cuenta ADMISION_HRA sin concesiones de referencia, otra revocable y un usuario de seguridad para auditar. Proveer orígenes, folios, referencias, cupos y proveniencias de prueba.

Al implementar, sobre el destino aislado confirmado, ejecutar `npm ci`, `npm run db:generate`, `npm run db:migrate`, dos `npm run db:seed:synthetic` y verificar checksums e idempotencia. Repetir migración en copia poblada de SPEC-001–004. Las sentencias físicas de prueba se ejecutan exclusivamente sobre esa base. El arnés debe limpiar los recursos que cree.

## Recorridos A–F

| ID | Preparación y acción | Resultado esperado y trazabilidad |
| --- | --- | --- |
| A. Recepción y bandeja | Registrar desde HRA con entradas autorizadas. Repetir el mismo intento, variar su contenido y correr dos altas simultáneas con claves distintas y el mismo remitente-folio. Consultar filtros y cambio de página desde otro ámbito. | Una alta, un historial de éxito. Replay equivalente, conflicto para contenido distinto y duplicado de negocio. Sin fuga de filas o totales. AC-001–004, SC-001/003, RF-037/038 y E2E-07. |
| B. Evaluación y corrección | Abrir por persona distinta del preparador, observar con y sin motivo, corregir y reenviar con nueva revisión. Probar error de titular/origen/folio/destino, revocación durante espera y carrera aceptar/rechazar en ambos órdenes. | Una decisión válida, sin edición de identidad ni pérdida de procedencia. Cero éxito con permisos revocados, versión obsoleta o fallo de auditoría. AC-005–010, SC-002, RF-039–041, UT-09/11 y E2E-08. |
| C. Consulta y cita | Comparar titular y tercero. Aceptar sin oferta y verificar ausencia de cita. El titular elige su referencia, el destinatario de la lista acotada y el cupo elegible de la oferta filtrada, y confirma la conformidad. Admisión la abre desde su bandeja de destinatario, sin copiar UUID. Programar explícitamente. Repetir con sujeto, versión, destino, especialidad o consentimiento discordantes. | Solo titular obtiene estado propio y ticket referido verificado. Aceptación no crea cita. No hay bypass de conformidad, origen ni permiso. AC-011–015, SC-003/004, RF-042/043, UT-10/11 y E2E-09. |
| D. Consistencia y ciclo de vida | Cortar respuesta después del commit, interrumpir antes de ejecución y provocar rollback en vínculo, ticket o auditoría. Reintentar con la clave original y con una nueva. Conciliar con otro operador autorizado después de revocar al original. Correr cancelación/reemplazo, reprogramación, bloqueo/afectación y retirada de permiso en ambos órdenes. | Se recupera el mismo resultado y un pendiente bloquea otra reserva y el cierre. Se preserva el ticket. Una cita activa por referencia, una referencia por cita e historial con reemplazo tras cancelación comprobada. La conciliación laboral solo devuelve estado y no reserva. AC-015–017, SC-004, RF-043. |
| E. Retorno, cierre y protección | Registrar resultados Atendida o No asistió con el flujo vigente. Ejecutar retorno, luego cierre con otro permiso. Probar falta de resultado, retorno, motivo o permiso, fallo de auditoría, carrera retorno/cierre y nuevos intentos sobre cerrado. | Tras retorno sigue Aceptada. Solo cierre expreso válido transita a Cerrada. Cero reenvío externo, doble cierre o asociación con resultados inventados. AC-018–019, SC-005, RF-044. |
| F. Alcance y accesibilidad | Revisar rótulo en bandeja, detalle, seguimiento y retorno. Si existe una exportación aplicable autorizada, revisar el artefacto. Ejecutar Chromium con axe-core, teclado, contraste/reflujo y lector humano según la pauta inferior. | Rótulo explícito en la muestra, cero datos reales y proveedores obligatorios. Evidencia automatizada y humana trazada individualmente. AC-020–022, SC-006/007, RF-045. |

UT-09–11 y E2E-07–09 conservan sus objetivos de D4. El emisor histórico de E2E-07/08 se representa como dato sintético registrado por HRA. UT-11 conserva la negativa de quien carece del permiso de decisión, incluida una cuenta HRA limitada. El filtro de origen no da identidad ni acceso.

Cobertura por requisito local: A verifica FR-001/002; B, FR-003–005; C, FR-006 y el éxito de FR-007; D, los límites y la recuperación de FR-007; E, FR-008; F, FR-009/011. FR-010 se contrasta transversalmente en A–E con reintentos, fallos, segregación, auditoría y autorización vigente. NFR-001–003 se prueban en A–E; NFR-004 se mide con paginación e instrumentación; NFR-005 se verifica en F; NFR-006 mediante regresión y contrato; NFR-007 mediante carga normal e independencia de proveedores.

En C, el E2E debe hacer la selección con los controles de la aplicación. Probar ausencia de personal y de cupo, tercero, opción para otra referencia o versión y revocación de la concesión del empleado antes de emitir y nuevamente entre emisión y consumo. Confirmar que la bandeja excluye conformidades ajenas, vencidas, revocadas o consumidas y que la opción y la conformidad se vuelven a comprobar en el servidor.

## Pruebas físicas, contrato y rendimiento

- Ejecutar RED/GREEN por comportamiento. Restringir pruebas destructivas al destino aislado. Incluir comprobaciones SQL directas de inmutabilidad, duplicidad, titular distinto, restricción activa, eventos y retorno. Para carreras, usar conexiones independientes, barreras confirmadas y ambos órdenes de llegada. Oráculo SQL independiente de la respuesta HTTP.
- En D, comprobar tres cortes con barreras observables y conexiones separadas. Primero detener al ejecutor tras admitir PENDING y conciliar antes de liberarlo. Debe obtenerse NOT_COMMITTED y el ejecutor tardío queda excluido. Después probar el orden inverso, con el ejecutor dentro de la transacción antes de conciliar. La lectura autoritativa debe esperar y comprobar el resultado consolidado. Finalmente descartar la respuesta después del commit y recuperar con la misma clave, comprobando un solo conjunto de cita, vínculo, ticket, consumo, auditoría y recibo.
- En D, verificar también una inconsistencia con intento terminal COMMITTED y una discrepancia inversa de cita sin evidencia suficiente del intento. Sobre TEST aislado, usar un doble de lectura controlado para estados incompatibles que las restricciones físicas impiden generar. Conservar las pruebas físicas de esas restricciones por separado. Bajo el mismo cerrojo, comprobar 409 REFERRAL_EVIDENCE_INCONSISTENT, estado terminal intacto, cita y ticket preservados, ninguna reserva adicional, cierre denegado y ausencia de liberación por timeout. Un recorrido coherente de cancelación o reprogramación no se marca como inconsistente.
- En E, comprobar que el operador actúa sobre la referencia y su versión vigente. El servidor deriva la cita del vínculo exclusivo no cancelado y verifica el resultado registrado. Probar retorno con historial de cancelaciones, sin cita apta y con un identificador de cita enviado como campo adicional. El campo ajeno se rechaza y la proyección del titular no cambia.
- En HTTP, verificar todos los métodos de [OpenAPI](contracts/referrals-openapi.yaml) mediante cuerpos, cabeceras, permisos, versión, cursor y errores. Verificar revocación después de espera y antes de replay, identidad ajena, fuga nula de notas/actores y regresión de las 63 operaciones previas. Regresión de log y auditoría sin secretos ni texto libre de solicitantes.
- Escala: 100 000 referencias sintéticas con diversidad de fechas, estados y orígenes. Recorrer páginas de un conjunto fijo, exigir orden estable y ausencia de omisiones, duplicados o filtración. Intentar cursores cruzados entre filtros, actores y ámbitos. Registrar percentiles/errores y plan de consulta. Usar datos controlados para distinguir páginas en ejecución de cambios durante la navegación.
- Contienda: al menos **100 solicitudes válidas**, con referencias, titulares, conformidades y claves independientes, para un solo cupo. No aceptar reintentos automáticos. Usar barrera comprobable del HRA y oráculo SQL. Una confirmación, las demás `SLOT_UNAVAILABLE`, cero duplicados, respuestas inesperadas o filtraciones. Probar contienda adicional por mismo expediente y destinos distintos.
- Línea base RNF-009: 30 s de calentamiento a 1 VU, separación de 5 s, 180 s con 10 VU y pausa 1,25 s por VU, cupos suficientes, sin barrera y sin reintentos. Medir desde la solicitud de programación referida hasta la respuesta, con conformidades válidas preparadas. Registrar entorno, volumen, p50/p95/p99, fallos y conflictos por separado. Exigir p95 < 1 500 ms, errores inesperados < 1 % y cero conflictos de cupo en este escenario. Conservar protocolo y referencia del perfil documentado en [SPEC-004](../004-appointment-booking/quickstart.md#rnf-009--línea-base-de-reserva-sin-barrera).
- Al cierre ejecutar `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, `npm run test:e2e`, `powershell -NoProfile -File scripts/dev/verify-spec001.ps1` y `git diff --check`. Revalidar SPEC-002 A–E, SPEC-003 A–F y SPEC-004 A–F con evidencia pertinente. No registrar resultados de ejecución durante Plan.

## Revisión humana compacta al cierre

Una sesión sintética en escritorio y otra a 360 CSS px con los mismos recorridos esenciales. Capturar navegador y lector con versión, viewport, operador sintético, pasos, foco visible y útil, etiquetas y anuncios de confirmación, error y estado. Complementar contraste, teclado, errores y estados con resultados de Chromium/axe-core y revisión humana proporcional. Comprobar reflujo a 320 CSS px en vistas aplicables como evidencia específica, sin repetir allí toda la sesión manual. Conservar diferencias entre resultados humanos y automatizados. Si falta revisión humana, SC-007 sigue pendiente.

## Línea base de implementación T002

Rama en `05d2c6f`. Instalación reproducible en árbol aislado con Node 24.22.3 y npm 11.19.1. El verificador `scripts/dev/verify-spec001.ps1` devolvi? 0 con `VITEST_MAX_WORKERS=2`: lint, typecheck, build, 152/152 backend, 15/15 E2E, escenarios A–F y verificaciones automatizadas de SPEC-001 y SPEC-003. Con el paralelismo inicial hubo cinco tiempos agotados en suites heredadas. La repetición focalizada con un worker pas? 14/14 sin elevar tiempos ni cambiar aserciones.

SHA-256 sobre los bytes versionados con finales LF de la línea base. El arnés comprueba los checksums almacenados por Prisma sobre ambos caminos de migración.

| Artefacto | SHA-256 |
| --- | --- |
| `0001_init_auth_roles` | `874215d3d6fe978a6eda62d71a21625368cb7abf6a03cb9bd2b816e3eff22415` |
| `0002_hra_catalogs` | `d12dc192295bd859b7b1c0fe50a279204cd0b66db7287c61c6eaa0a6e0d77500` |
| `0003_medical_schedules` | `c9fb1cad7f63fe9bc07ada600b3b6373add696ec27db478a628480bc0ec16d03` |
| `0004_scheduling_audit_actions` | `114184026d2798f150bf3c3cb8106c2074fde500d170199b5c1f81ba471cd26f` |
| `0005_appointment_booking` | `9d5d3a07ad34e8406b1c74233b0097cce0ed37a8652f6499b8d466634961d199` |
| `0006_appointment_audit_actions` | `09e4deed84f63d10a4841e14b5dcabd5a3f799bd62fd9a486017b6d4647303a2` |
| `0007_appointment_demo_eligibility` | `3ee2b7ef3c39b21b3f1d0f0e6a5fe41886e03188f6693be3a44f32f95fc056c6` |
| `0008_appointment_assistance_impacts` | `743970842b1fce046e870720c567b5552e20f716091040494572073e2304dc4b` |
| `0009_appointment_impact_checkpoint` | `7202a9c757b0294e4933822ef0d002f9d1d71b4a2aff74f4071fe5e9d32b4a19` |
| `0010_appointment_outcome_scope` | `7ed59b7200f8372142018d67fff569d263de44ece8531b0aa76b3b90c31aa41e` |
| `package-lock.json` | `ea2250a922ed3660265d7bbff8c19a588eae6b9732058097c6c78d4eba683f3d` |

## Escala de la bandeja T046

PostgreSQL TEST efímero, Node 24.22.3 y solicitudes HTTP secuenciales sin datos reales.
Se compararon 100 000 referencias sintéticas en 1 000 páginas de 100 con el orden
SQL independiente. No hubo omisiones, duplicados, filtraciones ni errores inesperados.
p50 42,70 ms, p95 57,17 ms y máximo 105,33 ms. El EXPLAIN de la consulta con estado
y origen usó `referrals_work_order_idx`. Se denegó al actor sin ámbito y se
rechazaron cursores ajenos o con filtros distintos.

## Evidencia automatizada del corte

`scripts/dev/verify-spec001.ps1` terminó con código 0. Pasaron lint, typecheck,
build, 197/197 pruebas backend en 65 archivos y 21/21 E2E en Chromium, seis de
SPEC-005. Las comprobaciones automatizadas de la matriz cubrieron teclado, nombres
y foco, axe-core en escritorio y a 360 CSS px, y reflujo a 320 CSS px. Secciones
A–F de SPEC-005 se trazan en la tabla. La revisión humana de F sigue pendiente.

| Recorrido | Evidencia ejecutada |
| --- | --- |
| A | Recepción HTTP, clave repetida y folio en contienda, cursores vinculados al filtro y al actor, y bandeja en Chromium. SC-001 y SC-003. |
| B | Observación y reenvío con procedencia, segregación, ambas decisiones en contienda, revocación durante espera y rollback de auditoría. SC-002. |
| C | Proyección propia mínima, aceptación sin reserva, selector y conformidad de cupo exacto, bandeja del destinatario y ticket tras confirmación. SC-003 y SC-004. |
| D | Ambas intercalaciones ejecutor–conciliador, respuesta perdida, recuperación por la misma clave, incompatibilidad de evidencia en ambas direcciones, reemplazo tras cancelación y cuotas de ocupación. SC-004. |
| E | Resultado existente, retorno e inicio de cierre bajo sus permisos, evidencia inmutable, cierre expreso y rollback por fallo de auditoría. SC-005. |
| F | Rótulos, respuesta y auditoría sin datos sensibles, redacción de rutas en Pino, axe-core, teclado y reflujo comprobados en Chromium. SC-006 y parte automatizada de SC-007. |

El contrato conserva los códigos `SLOT_UNAVAILABLE`,
`PATIENT_SPECIALTY_DATE_CONFLICT`, `PATIENT_TIME_CONFLICT`,
`REFERRAL_EVIDENCE_INCONSISTENT` y `REFERRAL_ELIGIBILITY_FAILED`.
La suite verifica 22 operaciones nuevas y el inventario de 31 esquemas, además
de la regresión de 63 operaciones acumuladas de SPEC-001–004.

La instalación `npm ci` y la generación Prisma se ejecutaron en el árbol aislado.
Se aplicaron las migraciones 0011–0015 en un destino limpio y a partir del prefijo
0001–0010 poblado. Se verificaron los checksums históricos en ambas rutas y la
doble siembra conservó las identidades preexistentes. `prisma migrate diff` entre
la base limpia migrada y el esquema no generó SQL. Docker Compose validó su
configuración con `config -q`. El lockfile y la configuración de desarrollo se
conservaron.

El RED físico inicial reprodujo la falta de restricciones con SQL en un destino
aislado. También se comprobaron rutas HTTP ausentes y el foco de validación sin
la corrección. La regresión de privacidad reprodujo un segmento inválido visible
en Pino antes de su corrección. Las suites verdes verifican los invariantes
directamente contra PostgreSQL y Chromium.

`npm audit` y `npm audit --omit=dev` mantienen tres entradas altas de la cadena
Prisma 7 / @prisma/config / Effect, asociadas a [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw).
La revisión no identificó una ruta HTTP directa al esquema afectado. El riesgo
se conserva en [R06](research.md#r06-verificación-y-riesgo-residual). No se aplicó
la sustitución de versión mayor propuesta por npm.

## Carga y contienda T045

Se ejecutaron dos campañas en bases PostgreSQL TEST distintas, creadas por el
arnés y eliminadas al terminar. Equipo local Windows 11, Intel Core i7-12650H
(16 procesadores lógicos), Node 24.22.3, contenedor `postgres:16-alpine` y k6 2.3.0.
El controlador `apps/api/tests/integration/referral-load-oracle.ts` ejecuta el perfil
de contienda por omisión y el normal con `--normal`. Requiere `HRA_K6_BINARY` si
k6 no está en PATH. Ejecutar uno por vez y cargar la configuración TEST sin
persistirla en nuevas copias de `.env`.

| Perfil | Configuración y volumen | Latencia p50 / p95 / p99 | Resultado |
| --- | --- | --- | --- |
| Contienda de un cupo | 100 solicitudes elegibles alcanzaron la barrera. Liberación a los 550 ms, ocho esperas observadas. | 11 669,72 / 12 301,73 / 12 355,33 ms | 1 confirmación, 99 `SLOT_UNAVAILABLE`, 0 errores inesperados, 0 filtraciones. k6 salió con 0. |
| RNF-009 normal D4 | Sin barrera. 30 s a 1 VU, separación 5 s, 180 s a 10 VU, pausa 1,25 s por VU. 1 619 destinos preparados, 21 reservas de calentamiento y 1 238 medidas. | 176,07 / 360,76 / 812,07 ms | 0 % de errores inesperados, 0 conflictos de cupo y salida 0. Cumple p95 < 1 500 ms y errores inesperados < 1 %. |

El oráculo SQL independiente verificó cita, ocupación, asignación, ticket,
recibo durable, intento confirmado, conformidad consumida, historial y auditoría.
Cada categoría tuvo 1 fila en contienda y 1 259 en el perfil normal (incluye
calentamiento). Las latencias de contienda corresponden a la barrera del escenario
concurrente. RNF-009 se acredita con el perfil normal.

## Revisión humana pendiente T049

Usar el mismo entorno TEST de los recorridos A–F, con dos titulares sintéticos vinculados
y personal HRA con MFA y las concesiones individuales de cada acción. Preparar de
antemano una referencia observada para corrección, una aceptada con oferta elegible y
otra con cita vinculada y resultado registrado. Usar únicamente orígenes y fuentes
controlados de la DEMO.

Para reproducir la preparación con Chromium visible, ejecutar desde la raíz
`npm exec --workspace apps/web -- playwright test --debug spec005-referral-intake.spec.ts spec005-referral-review.spec.ts spec005-referral-scheduling.spec.ts spec005-referral-return.spec.ts`.
El Inspector permite avanzar hasta cada vista y revisar allí con el lector de
pantalla del equipo. El arnés crea las cuentas, bases y servidores efímeros de
cada recorrido. Las sesiones de navegador son fixtures TEST con nivel ya
acreditado para probar las vistas. Esta preparación no mide un nuevo enrolamiento
MFA ni acredita la revisión humana. No copiar cookies ni valores de sesión a las
evidencias. Cerrar al terminar para que el arnés descarte la base.

| Recorrido | Acción esencial de la revisión |
| --- | --- |
| A–B | Recorrer recepción, filtro de bandeja y evaluación. Provocar una omisión de campo, corregirla y verificar foco, asociación del mensaje y confirmación. |
| C–D | Consultar como titular. Elegir destinatario y cupo con el teclado. En Admisión recuperar la conformidad de la bandeja y verificar las diferencias entre pendiente, confirmada y agotada o sin opciones. Leer el ticket. |
| E–F | Registrar contrarreferencia y cerrar mediante acciones separadas. Leer estados, mensajes y rótulos de simulación sin depender del color. |

Hacer los recorridos esenciales con teclado y lector en escritorio y a 360 CSS px.
Registrar navegador y versión, lector y versión, ancho y alto reales del viewport,
vistas revisadas, contraste pertinente, foco, nombres accesibles, mensajes y cualquier
incidencia. A 320 CSS px verificar específicamente el reflujo de las vistas aplicables.
Los oráculos SQL, los análisis de axe-core y las mediciones de carga son evidencia
automatizada. T049 y SC-007 esperan la revisión humana.
