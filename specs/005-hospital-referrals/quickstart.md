# Quickstart — Validación de SPEC-005

[Especificación](spec.md) · [Plan](plan.md) · [Modelo](data-model.md) · [Contrato](contracts/referrals-openapi.yaml)

## Preparación

Usar Windows/PowerShell con Node 24, npm del proyecto, PostgreSQL local TEST, Mailpit para regresión y Chromium. El arnés valida el destino TEST, crea una base aleatoria sobre loopback, la identifica antes de migrar y la cierra al terminar. No apuntar a desarrollo ni cargar datos personales. Preparar dos titulares y al menos dos personas distintas de Admisión, roles vigentes, MFA, permisos laborales explícitos por acción, una cuenta ADMISION_HRA sin concesiones de referencia, otra revocable y un usuario de seguridad para auditar. Proveer orígenes, folios, referencias, cupos y proveniencias de prueba.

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
- Para la verificación integral T048, ejecutar `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, `npm run test:e2e`, `powershell -NoProfile -File scripts/dev/verify-spec001.ps1` y `git diff --check`. Revalidar SPEC-002 A–E, SPEC-003 A–F y SPEC-004 A–F con evidencia pertinente.

## Revisión humana compacta al cierre

Una sesión sintética en escritorio y otra a 360 CSS px con los mismos recorridos esenciales. Capturar navegador y lector con versión, viewport, operador sintético, pasos, foco visible y útil, etiquetas y anuncios de confirmación, error y estado. Complementar contraste, teclado, errores y estados con resultados de Chromium/axe-core y revisión humana proporcional. Comprobar reflujo a 320 CSS px en vistas aplicables como evidencia específica, sin repetir allí toda la sesión manual. Conservar diferencias entre resultados humanos y automatizados. Si falta revisión humana, SC-007 sigue pendiente.

## Línea base de implementación T002

Rama en `05d2c6f`. Instalación reproducible en árbol aislado con Node 24.22.3 y npm 11.19.1. El verificador `scripts/dev/verify-spec001.ps1` devolvió 0 con `VITEST_MAX_WORKERS=2`: lint, typecheck, build, 152/152 backend, 15/15 E2E, escenarios A–F y verificaciones automatizadas de SPEC-001 y SPEC-003. Con el paralelismo inicial hubo cinco tiempos agotados en suites heredadas. La repetición focalizada con un worker pasó 14/14 sin elevar tiempos ni cambiar aserciones.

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
A–F de SPEC-005 se trazan en la tabla. La revisión humana de F se documenta en T049.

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

## Evidencia humana de cierre T049

El 30/11/2026 (America/Lima), el revisor comunicó su **aprobación expresa general de la revisión funcional y de accesibilidad**. La auditoría externa informó la revisión de **once capturas**. Cada evidencia conserva su alcance:

| Fuente | Evidencia acreditada |
| --- | --- |
| Capturas, según la auditoría externa | Recepción, bandeja, seguimiento propio, estados diferenciados y rótulo de simulación. Se verificó visualmente el alta exitosa de `T049-RECEPCION-ESCRITORIO`. El laboratorio conservaba ese folio en `RECEIVED` con un evento exitoso de recepción. |
| Conformidad humana funcional | Aprobación general de la sesión. El registro comunicado no incluye un resultado humano individual por cada transición, control o tamaño. |
| Conformidad humana de accesibilidad | Navegación por teclado, foco visible y orden lógico. Narrador de Windows en escritorio, teclado y Narrador a 360 CSS px y reflujo a 320 CSS px confirmados por el revisor. |
| Evidencia automatizada T047–T048 | Pruebas Chromium y axe-core del producto. Semántica de controles, teclado, foco, validación y contraste automatizado en escritorio y a 360 CSS px, y comprobaciones de reflujo a 320 CSS px. Esta evidencia se conserva separada de lo observado por el revisor. |
| Evidencia técnica previa | Regresión acumulada de 197 pruebas backend y 21 E2E, contratos, casos PostgreSQL, carga y paginación. La CI del corte ejecutable está archivada en [run 46351162641](https://github.com/paulbellido0990/hra-citas-v2/actions/runs/46351162641). |

**Metadatos verificables del laboratorio.** El arranque quedó registrado el
30/11/2026 a las 11:19:21 (America/Lima), en loopback, con cuentas sintéticas,
MFA verificado para los perfiles laborales y PostgreSQL 16.16 en una base
efímera. El equipo inspeccionado informa Windows 11 Home Single Language 25H2,
compilación 26200.9974, Chrome instalado 158.0.8127.37 y Narrador instalado
10.0.26100.9949 (ProductVersion). Esas versiones son del equipo consultado al
cierre. Las versiones exactas durante la sesión humana no quedaron
consignadas. El revisor confirmó los anchos de 360 y 320 CSS px. El viewport
exacto de escritorio, las alturas, DPR, relaciones manuales de contraste y el
detalle de cada anuncio o movimiento del foco no quedaron consignados.
La aprobación humana general y la evaluación automatizada de la muestra
acreditan T049, AC-021, NFR-005 y SC-007 en el alcance de la DEMO.

**OBS-005-11, resuelta.** En el laboratorio se reprodujo el mensaje exacto con
Evaluación. La bandeja devolvió 200 y la consulta de remitentes 403
`FORBIDDEN`. Evaluación y Programación disponían de MFA y del permiso RBAC
`referral:receive` por rol, pero solo Recepción tenía la concesión individual
HRA `receive`. La solicitud original carece de atribución verificable del actor.
Con Recepción, remitentes y especialidades devolvieron 200 y ambas fichas
precargaron los siete campos. El diagnóstico también detectó un 429 al usar la
cuota consumida por el aprovisionamiento. El arranque local quedó preparado
con actores de revisión separados de los actores que crean expedientes. En la
instancia activa el bloqueo venció por el plazo normal y el folio técnico
`T049-DIAG-OBS00511` se registró con 201 y un único evento de recepción. Este
folio es una comprobación técnica. El folio humano
`T049-RECEPCION-ESCRITORIO` es una evidencia distinta.

El laboratorio se cerró a las 11:50:19 (America/Lima) mediante su señal de
parada. Se verificó la retirada de su base TEST y de sus listeners. PostgreSQL
y Mailpit compartidos y la base de desarrollo permanecieron disponibles.

## Matriz de cierre T050

La tabla consolida la trazabilidad de los recorridos ejecutados. Las rutas de
pruebas que siguen son relativas a `apps/api/tests/` o `apps/web/tests/e2e/`
según el tipo de evidencia.

| Recorrido | Requisitos y aceptación | Evidencia de implementación y pruebas |
| --- | --- | --- |
| A. Recepción y bandeja | RF-037/038, FR-001/002/009/010/011, AC-001–004 y E2E-07 | `referral-intake.service.ts`, migración 0011, `referrals-intake.contract.test.ts`, `referrals-intake.test.ts`, `referrals-security.test.ts`, `referrals-pagination-scale.test.ts` y `spec005-referral-intake.spec.ts`. Recepción humana y acceso a bandeja según capturas. |
| B. Evaluación y corrección | RF-039–041, FR-003–005/010/011, AC-005–010, UT-09, UT-11 y E2E-08 | `referral-review.service.ts`, `referral-review.unit.test.ts`, `referrals-review.contract.test.ts`, `referrals-review.test.ts` y `spec005-referral-review.spec.ts`. Motivo, historial, segregación, versiones, carreras, revocación y fallo de auditoría. |
| C. Consulta y cita | RF-042/043, FR-006/007/009, AC-011–015, UT-10 y E2E-09 | `referral-own.service.ts`, `referral-consent.service.ts`, `referrals-own.contract.test.ts`, `referrals-own.test.ts`, `referrals-scheduling.contract.test.ts`, `spec005-referral-own.spec.ts` y `spec005-referral-scheduling.spec.ts`. Proyección mínima, elegibilidad, conformidad, reserva explícita y ticket. Capturas de seguimiento propio y estados. |
| D. Consistencia y ciclo de vida | RF-043, FR-007/010, AC-015–017 y E2E-09 | `referral-scheduling.service.ts`, migraciones 0013/0014, `referrals-scheduling-persistence.test.ts`, `referrals-reconciliation.test.ts`, `referrals-scheduling.test.ts`, `referrals-appointment-compat.test.ts` y campañas T045 con oráculo independiente. Consistencia, exclusividad, conciliación, historial y compatibilidad con SPEC-004. |
| E. Retorno y cierre | RF-044, FR-008/010, AC-018–019 | `referral-return.service.ts`, migración 0015, `referrals-return.contract.test.ts`, `referrals-return.test.ts` y `spec005-referral-return.spec.ts`. Retorno con resultado verificable y cierre posterior, evidencia inmutable, dos permisos, rollback y replay. |
| F. Rotulado, accesibilidad y frontera local | RF-045, FR-009/011, AC-020–022 | `ReferralFeedback.tsx`, `ReferralReturnPanel.tsx`, `referrals-privacy.test.ts`, `spec005-referral-accessibility.spec.ts` y revisión humana. Rótulos y mensajes accesibles, reflujo y recorrido sintético local. Las exportaciones siguen condicionadas a una capacidad previamente autorizada. |

| NFR | Evidencia de cierre |
| --- | --- |
| NFR-001 | Autorización por objeto, rol, MFA, concesión individual y cuota, con negativas en contratos y `referrals-security.test.ts`. |
| NFR-002 | Validación de orígenes, paciente sintético y fuente de prueba en recepción, proyección propia mínima y ausencia de cadenas privadas en la regresión de privacidad. |
| NFR-003 | PostgreSQL físico, transacciones y auditoría, intercalaciones deterministas y 100 solicitudes de T045. |
| NFR-004 | Paginación de 100 000 filas, sin omisiones ni duplicados, con oráculo SQL y cursor ligado a filtros y ámbito. |
| NFR-005 | T047 y T049, con evaluación automatizada y constatación humana separadas. |
| NFR-006 | Regresión acumulada de 85 operaciones, 22 de SPEC-005 y 63 de SPEC-001–004, y CI sobre el corte ejecutable. |
| NFR-007 | Perfil normal D4 de T045 aprobado y recorrido local de la DEMO con datos sintéticos. |

| Criterio | Dictamen | Evidencia decisiva |
| --- | --- | --- |
| SC-001 | Acreditado | Altas válidas, negativas de validación, deduplicación en contienda y alta humana confirmada. A. |
| SC-002 | Acreditado | Motivo, actor, corrección con historia, segregación y decisiones concurrentes incompatibles. B. |
| SC-003 | Acreditado | Aislamiento de expedientes, proyección propia y paginación de 100 000 filas. A y C. |
| SC-004 | Acreditado | Aceptación sin reserva, cita y ticket coherentes, exclusividad física, recuperación idempotente y vínculo histórico. C y D. |
| SC-005 | Acreditado | Retorno con cita y resultado, cierre expreso posterior, motivo y auditoría. E. |
| SC-006 | Acreditado | Rótulos verificados, datos controlados de la DEMO y recorrido local. F. |
| SC-007 | Acreditado | Conformidad humana de accesibilidad, verificación automatizada en Chromium/axe-core y reflujo a 320 CSS px. F. |

### Convergencia técnica

Se aplicó el flujo nativo `speckit-converge` sobre la especificación,
la planificación y las 50 tareas. Se contrastaron 11 FR, 7 NFR,
22 AC, 7 SC, las decisiones R01–R06 y los siete principios
constitucionales con el modelo, los contratos, la implementación,
las pruebas y esta evidencia. Se comprobaron 101 dependencias de tareas
sin ciclos y se verificó la existencia de 31 archivos de evidencia
citados en la matriz. El resultado fue convergente, con cero brechas
accionables y sin fase adicional de tareas.

En el cierre se ejecutaron 20 pruebas focalizadas en 14 archivos de
contrato, unidad, privacidad y reconciliación. Todas pasaron. La
partición del contrato acumulado es 18 + 14 + 17 + 14 + 22 = 85
operaciones, con 31 esquemas en SPEC-005. La configuración de Docker
Compose también se validó. El delta documental conserva los bytes
del corte ejecutable `963dd13`. Las campañas previas de carga,
contienda y escala siguen siendo la evidencia aplicable. Los SHA-256
de las diez migraciones históricas y del lockfile coinciden con la
línea base integrada. El checklist documental queda en 16/16.

### Observaciones y riesgos residuales

- **Prisma–Effect:** se conserva la evaluación y el riesgo transitivo consignados
  en [R06](research.md#r06-verificación-y-riesgo-residual).
- **Contienda extrema:** el p95 de 12 301,73 ms bajo barrera en 100 solicitudes se
  registra como antecedente de optimización para SPEC-009. RNF-009 se acredita
  con el p95 normal D4 de 360,76 ms y 0 % de errores inesperados.
- **Motivos administrativos de la DEMO:** la respuesta expresa «Autorizar el
  catálogo mínimo para la DEMO» antecede al [commit 21249a4](https://github.com/paulbellido0990/hra-citas-v2/commit/21249a43cd8588311696015eb26c9f382223ed8a).
  El commit registra el catálogo en especificación y contrato, incluida la
  restricción de `IDENTITY_ERROR`.
- **Mejoras futuras de usabilidad:** OBS-005-12, mostrar nombres de especialidades
  en lugar de UUID. OBS-005-13, selector de pacientes sintéticos autorizados.
  OBS-005-14, selector descriptivo de origen. OBS-005-15, mejora de presentación
  de la bandeja. Se registran como oportunidades de evolución sin modificar los
  criterios de aceptación ni el alcance ratificado.
