# SPEC-009 — Contratos de caché y rendimiento

**Estado:** diseño futuro, no rutas implementadas. [Spec](../spec.md) fija aceptación; [research R1–R10](../research.md) decide mecanismos; [modelo](../data-model.md) define datos. No modificar los OpenAPI de SPEC-001–008 en Plan.

## 1. Compatibilidad HTTP

Las tres consultas elegibles conservan URI, método, permisos, esquemas JSON cerrados, cursores, códigos de error, correlación y no-store. No ETag/cache pública, no headers con claves/vector ni permiso implícito. Hit/miss no cambia la forma del DTO.

La caída de Redis sola no genera error cuando hay capacidad de la fuente primaria. Si una ruta GET elegible no admite trabajo por presupuesto, responder 503 SERVICE_UNAVAILABLE con el envelope de error común (code, message, correlationId) y Retry-After: 1, sin datos internos; aceptar código adicional en el contrato heredado solo en implementación con pruebas de compatibilidad. No sustituir por 429 de abuso ni convertir error en 200 vacío. Las operaciones críticas mantienen sus códigos existentes y revalidación; una saturación previa a empezar debe ser explícita y no confirmar nada. Una vez enviado COMMIT no afirmar rollback por timeout: conciliar recibo.

Reportes mantienen su contrato de admisión: agregado 429 REPORT_BUSY, catálogo de filtros 503, exportación según SPEC-008. Readiness conserva 200/503 y deadline HTTP ≤ 5 s; health no depende del auxiliar. RF-065 conserva 429 de abuso y store PostgreSQL.

## 2. Diagnóstico negociado en ruta existente

GET /api/v1/admin/observability/metrics:

| Solicitud | Respuesta |
| --- | --- |
| Sin Accept específico, Accept application/json o wildcard | Exactamente la representación cerrada actual de SPEC-008, sin nuevos campos |
| Accept application/vnd.hra.performance.v1+json | Suplemento v1 con Content-Type coincidente, Vary: Accept y no-store |
| Parámetros query no vacíos | Mantener 400 actual |
| Sesión inválida, MFA faltante, diagnostics_read ausente/revocado | Mismas negativas y auditoría vigentes, sin snapshot |
| Media no soportada sin wildcard/json permitido | 406 con envelope común; sin fuga de diagnóstico |

Grant diagnostics_read y rol elegible se revalidan transaccionalmente junto a evidencia OBSERVABILITY_QUERIED; auditoría antes de entregar. La representación anterior sigue inalterada. La nueva representación justifica ampliar el contrato en implementación, sin introducir endpoint adicional.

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
| PG_POOL_MAX | 24/API; ajuste 16–32 con partición válida y fórmula global recalculada |
| PG_DEDICATED_MAX | 3/API; par resource+prepare y recuperación |
| PG_MAX_CONNECTIONS | 80 inicial; rechazar configuración que exceda suma + 20 margen |
| PG_CHECKOUT_MS | 1000; readiness 4000 interno/5000 HTTP, reportes 8000 total y 1000 cierre |
| HTTP_ACTIVE_MAX / HTTP_WAIT_MAX / HTTP_WAIT_MS | 256 / 128 / 100 por API |
| CACHE_ENTRY_BYTES / CACHE_KEY_MAX | 65536 / 4096 incluyendo locks |
| REDIS_MAXMEMORY / CONTAINER_MEMORY | 256 MiB / 512 MiB |
| REDIS_DATA_CLIENTS / PROBE_CLIENTS / MAXCLIENTS | 4 / 1 por API, global servidor 32 |
| REDIS_COMMAND_DEADLINE_MS / REQUEST_BUDGET_MS | 750 / 850; nunca superar H |
| REDIS_CONNECT_MS / PROBE_INTERVAL_MS | 250 / 250 |
| REDIS_OFFLINE_QUEUE / IN_REQUEST_RETRY | false / 0 |
| REDIS_QUEUE_MAX / ADMITTED_PER_CONNECTION | 64 / 16 |
| REFRESH_ACTIVE / REFRESH_QUEUE | 8 / 16 por API, cola se descarta al llenar |
| COALESCE_KEYS / WAITERS_PER_KEY / WAIT_MS | 128 / 32 / 100 |
| CATALOG_TTL_MAX / OFFER_TTL_MAX / EMPTY_TTL_MAX | 1800 / 5 / 5 segundos; jitter solo negativo ≤ 10 % |
| REDIS_REFILL_LOCK_MS | 1500, token aleatorio y compare-delete, sin renovación |
| SHUTDOWN_REDIS_DRAIN_MS | 250 y luego destroy; cierre PG espera cleanup durable según contratos |

validUntil manda sobre TTL; una entrada temporalmente inválida nunca se sirve aunque queden segundos de TTL. Partición pool inicial 17+1+4+1+1 = 24. Cambiar pool exige partición nueva explícita y pruebas de reserva, no aceptar automáticamente escalado de cada cupo. Cambios de diseño fuera del envelope numérico requieren actualizar artefactos/revisión antes de ejecutarlos.

Validar dos APIs con los mismos CSRF_SECRET, MFA_ENCRYPTION_KEY, REPORT_SEAL_KEY y configuración de cookies/origen coherente, suministrados solo en entorno efímero. No seleccionar valor por defecto de DATABASE_URL ni importar .env personal en procesos secundarios. Antes de cualquier conexión, validar manifiesto/identidad/propietario y NODE_ENV=test; no basta nombre parecido a TEST.

## 4. Contrato del harness de laboratorio previsto

CLI futura scripts/performance/spec009.ps1, no creada ni ejecutada por Plan:

- -Mode Preflight|Provision|Start|Run|Reconcile|Collect|Stop|Clean y -Manifest con ruta absoluta.
- -Profile A|B|C|D|E|F|G|H|Stress3000; -Instances 1|2; -Cache off|cold|warm cuando corresponda.
- Validar manifestVersion 1, runId UUID, SHA/configuración, hardware, propietario esperado, puertos/volúmenes/containers exactos, PostgreSQL/Redis exclusivos, datos/actores suficientes y credenciales fuera de repo.
- Preflight es offline para entorno/identidad declarada; verificación real de propietario/destino en Provision antes de migrar/sembrar y repetida en cada proceso secundario, usando solo recursos creados por ese run. Ninguna conexión personal o a TEST residuales.
- Run rechaza manifiesto mutable, perfil alterado, presupuesto inválido o fixture agotable. Registra todos los intentos, no solo éxitos.
- Reconcile no acepta resultado incierto sin resolver; compara ledger, recibos, eventos, ocupaciones, asignaciones, referencias, notificaciones y auditoría.
- Clean requiere coincidencia exacta runId+identidad+propietario y borra solo recursos creados en manifiesto. No wildcard/drop global, FLUSHALL compartido, clean -fd ni reactivación del laboratorio humano.

El manifest registra valores no secretos y rutas a archivos de sesión/credenciales TEST restringidos; esos archivos no se versionan, no se pasan como CLI visible ni se suben como artifacts sin sanitizar.
