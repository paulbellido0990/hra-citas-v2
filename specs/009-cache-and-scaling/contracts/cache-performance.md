# SPEC-009 — Contratos de caché y rendimiento

**Estado:** negociación `A3` y suplemento acotado implementados conforme a `performance.schema.json` (conservado intacto, `F-007`) y formalizados en `specs/008-reports-audit/contracts/reports-openapi.json`; [Spec](../spec.md) fija aceptación; [research R1–R10](../research.md) decide mecanismos; [modelo](../data-model.md) define datos.

## 1. Compatibilidad HTTP

Las tres consultas elegibles conservan URI, método, permisos, esquemas JSON cerrados, cursores, códigos de error, correlación y no-store. No ETag/cache pública, no headers con claves/vector ni permiso implícito. Hit/miss no cambia la forma del DTO.

La caída de Redis sola no genera error cuando hay capacidad de la fuente primaria. Si una ruta GET elegible no admite trabajo por presupuesto, responder 503 SERVICE_UNAVAILABLE con el envelope de error común (code, message, correlationId) y Retry-After: 1, sin datos internos; aceptar código adicional en el contrato heredado solo en implementación con pruebas de compatibilidad. No sustituir por 429 de abuso ni convertir error en 200 vacío. Las operaciones críticas mantienen sus códigos existentes y revalidación; una saturación previa a empezar debe ser explícita y no confirmar nada. Una vez enviado COMMIT no afirmar rollback por timeout: conciliar recibo.

Reportes mantienen su contrato de admisión: agregado 429 REPORT_BUSY, catálogo de filtros 503, exportación según SPEC-008. Readiness conserva 200/503 y deadline HTTP ≤ 5 s; health no depende del auxiliar. RF-065 conserva 429 de abuso y store PostgreSQL.

## 2. Diagnóstico negociado en ruta existente

GET /api/v1/admin/observability/metrics mantiene JSON legado cerrado; añade solo `application/vnd.hra.performance.v1+json` en la misma ruta. Sesión/MFA/diagnostics_read y rol elegible se revalidan transaccionalmente antes de decidir la nueva negociación y antes de snapshot/auditoría de éxito OBSERVABILITY_QUERIED. Query no vacía conserva el 400 actual. Las negativas de seguridad preceden a errores nuevos de Accept y no entregan snapshot. Fallos de negociación siguen la auditoría no exitosa vigente; no inventar éxito.

**A3 — Algoritmo de negociación.** Combinar líneas Accept repetidas mediante coma, conservando orden recibido según RFC9110 §5.2/5.3. Sin header seleccionar JSON; presente vacío no acepta representación (406). Tipo/subtipo y nombres de parámetros sin distinción de mayúsculas; valores se comparan según su semántica (charset UTF-8 normalizado, otros valores no se normalizan arbitrariamente). Candidatos reales JSON/vendor con charset UTF-8 emitido. Wildcards válidos `*/*` y `type/*`; `application/*+json` es medio no soportado, no wildcard.

Calidad por defecto 1; analizar q como entero 0–1000 mediante gramática HTTP de hasta tres decimales, sin redondeo. q=0 excluye. Para cada candidato, seleccionar primero el rango coincidente más específico: tipo/subtipo > type/* > */*, y dentro del mismo tipo más parámetros compatibles. Un rango con parámetros incompatibles no coincide. Entre rangos canónicos duplicados igualmente específicos usar q MÍNIMO: una exclusión explícita no se rehabilita por otra copia; el resultado no depende del orden de duplicados. Seleccionar representación por calidad efectiva mayor, luego especificidad mayor y finalmente JSON legado. q repetido en un rango o sintaxis/calidad inválida → 400 VALIDATION_ERROR; válido sin candidato de q positivo → 406 con envelope común.

El mínimo de duplicados, la política de 400 y el desempate final JSON son decisiones de servidor de este diseño; la gramática, calidad por rango más específico y exclusión vienen de [RFC9110 §12.4.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-12.4.2) y [§12.5.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.1). No atribuir esos desempates particulares al RFC. Añadir `Vary: Accept` sin sobrescribir Vary de CORS; ambas representaciones y errores de negociación llevan no-store. Content-Type coincide con candidato y charset real; el cuerpo legado no gana campos.

| Accept o condición | Resultado determinista futuro |
| --- | --- |
| Ausente, */* o application/* | JSON legado |
| application/json explícito | JSON legado |
| Vendor exacto | Suplemento |
| Vendor;q=0.9, application/json;q=0.8 | Suplemento |
| application/*;q=1, vendor;q=0.8 | JSON |
| Vendor;q=1, */*;q=1 | Vendor por especificidad |
| JSON y vendor con igual q/especificidad | JSON |
| application/json;q=0, */*;q=1 | Vendor; JSON específico q=0 sigue excluido |
| Vendor;q=0, */*;q=1 | JSON |
| application/json;q=0, application/json;q=1 en ambos órdenes | 406 si no hay otro candidato |
| application/json;profile=x, */*;q=0 | 406 por parámetro incompatible y resto excluido |
| Vendor;charset=utf-8;q=0.7, application/json;q=0.7 | Vendor por parámetro compatible más específico |
| Presente vacío, solo text/html o application/*+json | 406 |
| q=1.001, q=0.1234, q=.5, q negativo/NaN o repetido | 400 VALIDATION_ERROR tras autorización |
| Headers repetidos válidos | Mismo resultado que lista combinada, sin rehabilitar q=0 |
| Sesión/MFA/grant inválidos o revocados | Negativa vigente, sin snapshot ni sustitución por 400/406 |

En la tabla vendor representa el media type completo, no un alias aceptado por HTTP. Pruebas también de casing, parámetros, comillas válidas/rotas, Vary acumulado, no-store, ausencia de campos nuevos y revocación antes de entregar. No nuevo endpoint. performance.schema.json se conserva: A2 detallada pertenece al ledger, no obliga a ampliar el suplemento.

Esquema cerrado del suplemento (tipos de diseño; JSON Schema mecanizable en performance.schema.json):

- schemaVersion: 1; instance: UUID opaco de arranque.
- windowStart/windowEnd/cut: ISO UTC; cut pertenece a ventana fija de 5 min; reset explícito al reiniciar.
- cache: tres objetos con family fija specialties/rooms/offer, exactamente uno por familia. Contadores enteros no negativos: eligible, validHit, miss, expired, invalidation, fallback, redisError, corrupt, publishDropped; no suponer suma entre causas internas y resultados finales. redisLatency contiene count, totalMs y maxMs de comandos observados, con tiempo monotónico incluido abandono; las muestras de laboratorio permiten sus percentiles sin inventarlos a partir de un promedio.
- operations: hasta 32 operation IDs estáticos; completed, success, conflict, securityDenied, abuse, overloadRejected, technicalFailure, uncertain, interrupted. Un resultado por intento observado; aplicación y ledger del generador declaran distintas fronteras y se reconcilian, nunca se suman duplicados.
- resources: poolTotal, poolIdle, poolWaiting, dedicated, redisClients, inFlight, admissionWaiting, refreshInFlight, refreshQueued.
- state: NORMAL, DEGRADED, RECOVERING o CLOSED; counterSaturated boolean. No confundirlo con overloadRejected.
- Sin parámetros, accountId, slots, cache keys, vectores, URL entrante, tokens, nombres ni secretos.

Cardinalidad máxima 32 operaciones, 3 familias, una instancia/ventana; respuesta ≤ 256 KiB, estado de memoria auxiliar ≤ 4 MiB. Los percentiles exactos de aceptación se calculan con muestras del laboratorio (no se agregan campos ambiguos p99 al viejo contrato). Los contadores del suplemento son locales, no un total compartido persistente.

## 3. Configuración técnica y validación

Contrato de configuración interno cargado al arranque; los secretos vienen de entorno del recurso TEST, nunca se imprimen ni se guardan en el manifiesto público.

| Campo | Inicial / límites aceptables antes de cada run |
| --- | --- |
| CACHE_MODE | off o shared; off conserva misma autorización y datos pero omite Redis |
| CACHE_NAMESPACE | hra:spec009:{UUID run}:v1; recurso exclusivo DB 0 |
| REDIS_URL | redis/rediss hacia identidad TEST autorizada; no endpoint personal; AUTH externo |
| PG_POOL_MAX | 24/API; partición fija 17+1+4+1+1, sin ampliar el presupuesto ratificado |
| PG_DEDICATED_MAX | 3/API; par resource+prepare y recuperación |
| PG_MAX_CONNECTIONS | 80; validar 2×(24+3)+4+2+20, sin conexión/pool adicional |
| PG_CHECKOUT_MS | 1000; readiness 4000 interno/5000 HTTP, reportes 8000 total y 1000 cierre |
| HTTP_ACTIVE_MAX / HTTP_WAIT_MAX / HTTP_WAIT_MS | 256 / 128 / 100 por API |
| CACHE_ENTRY_BYTES / CACHE_KEY_MAX | 65536 / 4096 incluyendo locks |
| REDIS_MAXMEMORY / CONTAINER_MEMORY | 256 MiB / 512 MiB |
| REDIS_DATA_CLIENTS / PROBE_CLIENTS / MAXCLIENTS | 4 / 1 por API, global servidor 32 |
| REDIS_COMMAND_DEADLINE_MS / REQUEST_BUDGET_MS | 750 / 850; auxiliar 1250 ms absolutos desde encolado, no añadido a foreground |
| REDIS_CONNECT_MS / PROBE_INTERVAL_MS | 250 / 250 |
| REDIS_OFFLINE_QUEUE / IN_REQUEST_RETRY | false / 0 |
| REDIS_QUEUE_MAX / ADMITTED_PER_CONNECTION | 64 / 16 |
| REFRESH_ACTIVE / REFRESH_QUEUE | 8 / 16 por API, cola se descarta al llenar |
| COALESCE_KEYS / WAITERS_PER_KEY / WAIT_MS | 128 / 32 / 100 |
| CATALOG_TTL_MAX / OFFER_TTL_MAX / EMPTY_TTL_MAX | 1800 / 5 / 5 segundos; jitter solo negativo ≤ 10 % |
| REDIS_REFILL_LOCK_MS | 1500, lock de PUBLICACIÓN auxiliar con token/compare-delete, sin renovación; nombre técnico no implica un lector SQL global |
| SHUTDOWN_REDIS_DRAIN_MS | 250 y luego destroy; cierre PG espera cleanup durable según contratos |

validUntil manda sobre TTL; una entrada temporalmente inválida nunca se sirve aunque queden segundos de TTL. Partición pool inicial 17+1+4+1+1 = 24. No cambiar pool/clases o techo 80 durante una corrida; una modificación de presupuesto exige ratificación previa, no escalado automático de cada cupo. Cambios de diseño fuera del envelope numérico requieren actualizar artefactos/revisión antes de ejecutarlos.

Validar dos APIs con los mismos CSRF_SECRET, MFA_ENCRYPTION_KEY, REPORT_SEAL_KEY y configuración de cookies/origen coherente, suministrados solo en entorno efímero. No seleccionar valor por defecto de DATABASE_URL ni importar .env personal en procesos secundarios. Antes de cualquier conexión, validar manifiesto/identidad/propietario y NODE_ENV=test; no basta nombre parecido a TEST.

## 4. Contrato del harness de laboratorio previsto

CLI futura scripts/performance/spec009.ps1, no creada ni ejecutada por Plan; todos los modos con efectos incorporan finalización idempotente antes de iniciarlos:

- -Mode Preflight|Provision|Start|Run|Reconcile|Collect|Stop|Clean y -Manifest con ruta absoluta.
- -Profile A|B|C|D|E|F|G|H|Stress3000|Demand800; Demand800 identifica el diagnóstico complementario, no otro SLO/perfil C. -Instances 1|2; -Cache off|cold|warm cuando corresponda.
- En -Mode Preflight, -Stage Basic|Volume|Intensive|Ready identifica la comprobación progresiva; registrar evidencia operacional sin mutar el manifiesto medido. Opciones aquí son contrato futuro, no comandos disponibles.
- Validar manifestVersion 1, runId UUID, SHA/configuración, hardware, propietario esperado, puertos/volúmenes/containers exactos, PostgreSQL/Redis exclusivos, datos/actores suficientes y credenciales fuera de repo.
- Preflight progresivo: básico offline antes de crear recursos; factibilidad/volumen antes de 100000 filas; intensivo de servicio/generador antes de semillas masivas/autenticación de miles; preparación final antes de cada Run. Verificar propietario/destino en Provision y cada child solo sobre recursos creados por el run. Ver quickstart §1–3; ninguna conexión personal/residual.
- Run rechaza manifiesto mutable, perfil alterado, presupuesto inválido o fixture agotable. Registra todos los intentos, no solo éxitos.
- Reconcile no acepta resultado incierto sin resolver; compara ledger, recibos, eventos, ocupaciones, asignaciones, referencias, notificaciones y auditoría.
- Stop y finalización se ejecutan aunque ACCEPT falle o falte infraestructura. Clean requiere coincidencia exacta runId+identidad+propietario y elegibilidad: no destruye evidencia durable ni recursos necesarios para conciliación pendiente. Custodia mínima/retención siete días y escalado antes del vencimiento en data-model §6 y quickstart §7. Sin wildcard/drop global, FLUSHALL compartido, clean -fd ni laboratorio humano.

El manifest registra valores no secretos y rutas a archivos de sesión/credenciales TEST restringidos; esos archivos no se versionan, no se pasan como CLI visible ni se suben como artifacts sin sanitizar.

## 5. Matriz exhaustiva de admisión HTTP (U1)

Inventario recalculado desde ocho contratos y contrastado estáticamente con app.ts, routers y sus helpers/tablas: 109 entradas, 107 operaciones únicas, 105 bajo /api/v1 y health/ready raíz. Dos duplicados exclusivamente GET/PUT consentimiento en 006/007, conservados en ambos contratos. Se comprobaron paths YAML entre comillas de SPEC-004. Distribución de entradas 001:18, 002:14, 003:17, 004:14, 005:22, 006:8, 007:5, 008:11. No se ejecutó la app ni se modificó un OpenAPI heredado.

**Punto G del gate.** En app.ts, después de correlación/logger/Helmet/CORS, cookie parser, no-store y startReportRequest (actual línea318), ANTES de installReportExportBodyParser , express.json  y auditoría de malformed JSON (331–333), que ya puede abrir SQL; también antes del contexto activo de sesión/prefilter (360–370). Montar en /api/v1 cubre todo consumidor temprano. El deadline8s ya existe para agregados/filtros GET/HEAD y exportPOST; no reiniciarlo tras cola/gate. RA no tiene por antecedente ese contexto ni ocupa el guard de ejecución.

El rechazo G solo determina capacidad, no autoriza ni autentica. Actor=null; no confiar en cookie/body para atribuir auditoría. Solo correlación, headers, métricas/código de operación estáticos y auditoría no exitosa aplicable pueden preceder a su respuesta; no renovación de sesión, mutación de dominio, consulta de reporte ni envío operativo. Si se necesita auditoría de rechazo, usa la reserva independiente y plazo acotado R6, sin reconexión foreground; falta de persistencia se declara, no inventa éxito. No prometer auditoría persistida con PG caído. Una decisión de seguridad ya evaluada en un flujo admitido conserva su código y evidencia; 429 de abuso nunca se etiqueta como capacidad ni una saturación como abuso.

Cada operación hereda TODOS los campos de su perfil: punto, status/code, headers/envelope, auditoría/efectos y prueba. URI completa en la tabla. OpenAPI operationId no es el descriptor uppercase del registry de métricas: mantener mapping estático, HEAD usa descriptor GET. El suplemento ≤32 operaciones declara su cobertura, sin confundirla con este inventario ni crear labels dinámicos; el ledger conserva las operaciones medidas.

| Perfil | Admisión/rechazo | Headers/envelope | Auditoría y efectos | Verificaci?n requerida |
| --- | --- | --- | --- | --- |
| N | G o presupuesto de trabajo antes de checkout: 503 SERVICE_UNAVAILABLE | application/json cerrado code/message/correlationId; X-Correlation-Id, no-store, Retry-After:1 | Actor nulo en G; conservar protocolo no exitoso de ruta cuando corresponda, sin ejecutar negocio para auditar. Capacidad no es abuso | admission[operationId]: saturar G/checkout, verificar contrato/headers/cero efectos; gate compartido y contrato del dominio |
| R | G/persistencia 503 REPORT_UNAVAILABLE; guard durable lleno o sesión ocupada 429 REPORT_BUSY | Envelope común/no-store/correlación; Retry-After:1 de admisión | REPORT_QUERIED o REPORT_EXPORTED no exitoso, actor nulo antes de autenticar; éxito exige auditoría transaccional vigente. Deadline8s conserva recepción | admission[operationId] + report-global-admission: slot/sesión, cleanup, deadline y auditoría |
| RF | G/persistencia/guard de filtros 503 REPORT_UNAVAILABLE, no 429 REPORT_BUSY | Envelope/no-store/correlación; Retry-After:1 del gate temprano; conservar headers heredados del resto | REPORT_QUERIED con FILTER_OPTIONS según protocolo previo; ningún resultado parcial | admission[operationId] y factory de filtros, sin reemplazar su código |
| RA | G/persistencia de prefijos protegidos: 503 REPORT_UNAVAILABLE; autorización/clase propia | Envelope/no-store/correlación; Retry-After:1 del gate | Capabilities conserva REPORT_QUERIED, metrics OBSERVABILITY_QUERIED y catálogo su auditoría vigente; no snapshot/success sin permiso/evidencia. No guard global4 por ser administrativo | admission[operationId], revocación y compatibilidad JSON/negociación |
| H | Fuera de G, health sin checkout ni Redis | Contrato 200 previo | Sin nueva auditoría de dominio | Regresión independencia de dependencias |
| Q | Fuera de G, reserva readiness propia, 200/503 previos | Contrato previo/no-store, HTTP≤5s | No toma capacidad foreground/audit | Regresión reserva y deadline bajo saturación |

SPEC-008 describe su Error503 como SERVICE_UNAVAILABLE, pero el código real usa REPORT_UNAVAILABLE (report-transaction.ts y reports.routes.ts); su schema code:string lo admite. Esta matriz conserva el código real y exige formalización futura; no modifica ahora el contrato ni confunde guard429 con falla503.

| Contrato canónico | Método | URI | operationId | Perfil |
| --- | --- | --- | --- | --- |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | GET | `/api/v1/auth/csrf-token` | getCsrfToken | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/register` | registerAccount | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/verify-contact` | verifyContact | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/verify-contact/resend` | resendContactVerification | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/login` | login | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/logout` | logout | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | GET | `/api/v1/auth/me` | getCurrentAccount | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/mfa/enroll/start` | startMfaEnrollment | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/mfa/enroll/confirm` | confirmMfaEnrollment | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/mfa/verify` | verifyMfa | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/recovery/request` | requestPasswordRecovery | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/auth/recovery/confirm` | confirmPasswordRecovery | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | GET | `/api/v1/hospital-records/{recordId}` | getHospitalRecordSummary | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/admin/hospital-record-links` | linkAccountToHospitalRecord | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | PUT | `/api/v1/admin/accounts/{accountId}/roles` | updateAccountRoles | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | PATCH | `/api/v1/admin/accounts/{accountId}/status` | updateAccountStatus | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | POST | `/api/v1/admin/accounts/{accountId}/mfa-reset` | resetAccountMfa | N |
| [001](../../001-auth-roles/contracts/auth-openapi.yaml) | GET | `/api/v1/admin/audit-logs` | queryAuditLogs | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | GET | `/api/v1/establishment` | getHraEstablishment | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | PUT | `/api/v1/admin/establishment` | updateHraEstablishment | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | GET | `/api/v1/catalogs/specialties` | listActiveSpecialties | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | GET | `/api/v1/catalogs/consultation-rooms` | listActiveConsultationRooms | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | GET | `/api/v1/admin/specialties` | listAdminSpecialties | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | POST | `/api/v1/admin/specialties` | createSpecialty | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | PATCH | `/api/v1/admin/specialties/{specialtyId}` | updateSpecialty | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | POST | `/api/v1/admin/specialties/{specialtyId}/deactivate` | deactivateSpecialty | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | POST | `/api/v1/admin/specialties/{specialtyId}/reactivate` | reactivateSpecialty | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | GET | `/api/v1/admin/consultation-rooms` | listAdminConsultationRooms | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | POST | `/api/v1/admin/consultation-rooms` | createConsultationRoom | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | PATCH | `/api/v1/admin/consultation-rooms/{roomId}` | updateConsultationRoom | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | POST | `/api/v1/admin/consultation-rooms/{roomId}/deactivate` | deactivateConsultationRoom | N |
| [002](../../002-hra-catalogs/contracts/catalogs-openapi.yaml) | POST | `/api/v1/admin/consultation-rooms/{roomId}/reactivate` | reactivateConsultationRoom | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | GET | `/api/v1/scheduling/availability` | listAvailability | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | GET | `/api/v1/admin/scheduling/policy` | getSchedulingPolicy | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | PUT | `/api/v1/admin/scheduling/policy` | updateSchedulingPolicy | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | GET | `/api/v1/admin/scheduling/physicians` | listPhysicians | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | POST | `/api/v1/admin/scheduling/physicians` | createPhysician | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | PATCH | `/api/v1/admin/scheduling/physicians/{physicianId}` | updatePhysician | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | PUT | `/api/v1/admin/scheduling/physicians/{physicianId}/availability` | setPhysicianAvailability | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | GET | `/api/v1/admin/scheduling/schedules` | listSchedules | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | POST | `/api/v1/admin/scheduling/schedules` | createSchedule | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | PATCH | `/api/v1/admin/scheduling/schedules/{scheduleId}` | editSchedule | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | POST | `/api/v1/admin/scheduling/schedules/{scheduleId}/publish` | publishSchedule | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | POST | `/api/v1/admin/scheduling/schedules/{scheduleId}/withdraw` | withdrawSchedule | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | POST | `/api/v1/admin/scheduling/schedules/{scheduleId}/resume` | resumeSchedule | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | GET | `/api/v1/admin/scheduling/exceptions` | listScheduleExceptions | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | POST | `/api/v1/admin/scheduling/exceptions` | createScheduleException | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | POST | `/api/v1/admin/scheduling/exceptions/{exceptionId}/end` | endScheduleException | N |
| [003](../../003-medical-schedules/contracts/schedules-openapi.yaml) | GET | `/api/v1/admin/scheduling/audit/{eventId}` | getSchedulingAuditDetail | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | GET | `/api/v1/appointments` | listOwnAppointments | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | POST | `/api/v1/appointments` | confirmOwnAppointment | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | GET | `/api/v1/appointments/{appointmentId}` | getOwnAppointment | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | GET | `/api/v1/appointments/{appointmentId}/tickets/{ticketId}` | getOwnTicket | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | POST | `/api/v1/appointments/{appointmentId}/cancel` | cancelOwnAppointment | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | POST | `/api/v1/appointments/{appointmentId}/reschedule` | rescheduleOwnAppointment | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | POST | `/api/v1/appointments/assistance-grants` | createOwnAssistanceGrant | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | POST | `/api/v1/appointments/assistance-grants/{grantId}/revoke` | revokeOwnAssistanceGrant | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | GET | `/api/v1/admin/appointments/assistance-grants/{grantId}` | getAssignedAssistanceContext | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | POST | `/api/v1/admin/appointments` | confirmAssistedAppointment | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | GET | `/api/v1/admin/appointments` | listAdmissionAppointments | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | POST | `/api/v1/admin/appointments/{appointmentId}/impact-reschedule` | rescheduleImpactedAppointment | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | POST | `/api/v1/admin/appointments/{appointmentId}/outcome` | recordAppointmentOutcome | N |
| [004](../../004-appointment-booking/contracts/appointments-openapi.yaml) | POST | `/api/v1/admin/appointments/{appointmentId}/resolve-impact` | resolveOriginalAppointmentImpact | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/referrals` | listOwnReferrals | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/referrals/{referralId}` | getOwnReferral | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/referrals/{referralId}/scheduling-options` | listOwnReferredSchedulingOptions | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/referrals/{referralId}/scheduling-grants` | createOwnReferredSchedulingGrant | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/referrals/{referralId}/scheduling-grants/{grantId}/revoke` | revokeOwnReferredSchedulingGrant | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/admin/referrals/origins` | listSyntheticReferralOrigins | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/admin/referrals` | listReceivedReferrals | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals` | receiveSyntheticReferral | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/admin/referrals/assigned-scheduling-grants` | listAssignedReferredSchedulingGrants | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/admin/referrals/{referralId}` | getReceivedReferral | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/admin/referrals/{referralId}/history` | listReferralHistory | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals/{referralId}/start-review` | startReferralReview | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals/{referralId}/observe` | observeReferral | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals/{referralId}/correct` | correctObservedReferral | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals/{referralId}/resubmit` | resubmitObservedReferral | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals/{referralId}/decide` | decideReferral | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals/{referralId}/close` | closeReferral | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/admin/referrals/{referralId}/scheduling-context` | getAssignedReferredSchedulingContext | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals/{referralId}/schedule` | scheduleReferredAppointment | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | GET | `/api/v1/admin/referrals/{referralId}/scheduling-attempts/{attemptId}` | getReferredSchedulingAttempt | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals/{referralId}/scheduling-attempts/{attemptId}/reconcile` | reconcileReferredSchedulingAttempt | N |
| [005](../../005-hospital-referrals/contracts/referrals-openapi.yaml) | POST | `/api/v1/admin/referrals/{referralId}/return` | recordSyntheticReferralReturn | N |
| [006](../../006-patient-portal/contracts/patient-portal-openapi.yaml) | GET | `/api/v1/patient-portal/summary` | getPatientPortalSummary | N |
| [006](../../006-patient-portal/contracts/patient-portal-openapi.yaml)<br>[007](../../007-notifications/contracts/notifications-openapi.json) | GET | `/api/v1/patient-portal/notification-consent` | getOwnNotificationConsent | N |
| [006](../../006-patient-portal/contracts/patient-portal-openapi.yaml)<br>[007](../../007-notifications/contracts/notifications-openapi.json) | PUT | `/api/v1/patient-portal/notification-consent` | updateOwnNotificationConsent | N |
| [006](../../006-patient-portal/contracts/patient-portal-openapi.yaml) | POST | `/api/v1/admin/hospital-records` | createSyntheticHospitalRecord | N |
| [006](../../006-patient-portal/contracts/patient-portal-openapi.yaml) | POST | `/api/v1/admin/hospital-records/lookup` | lookupSyntheticHospitalRecord | N |
| [006](../../006-patient-portal/contracts/patient-portal-openapi.yaml) | GET | `/api/v1/admin/hospital-records/{recordId}` | getAdminHospitalRecord | N |
| [006](../../006-patient-portal/contracts/patient-portal-openapi.yaml) | PATCH | `/api/v1/admin/hospital-records/{recordId}` | correctSyntheticHospitalRecord | N |
| [006](../../006-patient-portal/contracts/patient-portal-openapi.yaml) | GET | `/api/v1/admin/hospital-records/{recordId}/corrections` | listHospitalRecordCorrections | N |
| [007](../../007-notifications/contracts/notifications-openapi.json) | GET | `/api/v1/admin/notifications` | listAdministrativeNotifications | N |
| [007](../../007-notifications/contracts/notifications-openapi.json) | GET | `/api/v1/admin/notifications/{notificationId}` | getAdministrativeNotification | N |
| [007](../../007-notifications/contracts/notifications-openapi.json) | POST | `/api/v1/admin/notifications/{notificationId}/recover` | requestAdministrativeNotificationRecovery | N |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | GET | `/health` | health | H |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | GET | `/ready` | ready | Q |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | GET | `/api/v1/admin/reports/capabilities` | reportsCapabilities | RA |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | GET | `/api/v1/admin/reports/{family}/filters/{dimension}` | reportFilterOptions | RF |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | GET | `/api/v1/admin/reports/appointments` | reportAppointments | R |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | GET | `/api/v1/admin/reports/referrals` | reportReferrals | R |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | POST | `/api/v1/admin/reports/{family}/export` | reportExport | R |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | GET | `/api/v1/admin/accounts/{accountId}/report-scopes` | reportScopes | N |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | PUT | `/api/v1/admin/accounts/{accountId}/report-scopes/{action}` | setReportScope | N |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | GET | `/api/v1/admin/audit-logs/actions` | auditActionCatalog | RA |
| [008](../../008-reports-audit/contracts/reports-openapi.json) | GET | `/api/v1/admin/observability/metrics` | observabilityMetrics | RA |

### Recorridos adicionales, sin inventar operationId

| Caso real | Recorrido y resultado requerido |
| --- | --- |
| HEAD implícito | Hereda G, autorización, estado/headers GET y descriptor de métricas, sin cuerpo; no endpoint ni ID nuevo. Probar HEAD autorizado, denegado y saturado. |
| OPTIONS atendido por CORS | Termina antes de G sin SQL. Probar origen permitido y preflight completo. |
| OPTIONS que continúa | Origen ausente/no permitido puede continuar a G/contexto y PG antes de OPTIONS automático o fallback. No eximir todo OPTIONS; probar cookie válida/inválida y presupuesto. |
| POST/DELETE /api/v1/admin/establishment; DELETE /api/v1/admin/specialties/:id y /admin/consultation-rooms/:id | Prohibiciones implementadas con 403 FORBIDDEN y AUTHORIZATION_DENIED, no 405; conservar con capacidad. G previo puede rechazar503; documentar precedencia y probar que no ejecuta negocio ni atribuye actor sin validar. |
| Mutadores /api/v1/admin/audit-logs y /admin/audit-logs/:entryId | router.all en audit.routes permite atravesar sesión/SQL y deniega métodos no seguros con403 FORBIDDEN, AUTHORIZATION_DENIED/AUDIT_MUTATION_DENIED; fuera de OpenAPI no significa fuera de presupuesto. Probar sin CSRF, con cookie y saturación, sin alterar su rechazo vigente con capacidad. |
| URI desconocida /api/v1 | Puede consultar sesión antes del404; G y dispatcher cubren ese PG. Con capacidad conserva NOT_FOUND; bajo saturación503 temprano, nunca SQL ilimitado ni label dinámico por URI. |

La matriz no permite sustituir códigos de validación, acceso, conflicto, abuso o commit incierto ya producidos por otro503 tardío. Contratos RED parametrizados por operationId + casos adicionales, counters de ausencia de efectos antes del gate y pruebas de actor nulo, parsers/auditoría/CSRF/deadline. Lo heredado que ya pasa se registra como baseline; RED solo por garantía nueva ausente. Antes del GREEN ejecutable deberán actualizarse los ocho contratos afectados y sus pruebas en el incremento autorizado; este Plan solo define la matriz.
