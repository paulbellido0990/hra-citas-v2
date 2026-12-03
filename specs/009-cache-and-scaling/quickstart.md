# SPEC-009 — Guía prevista de validación TEST

**Estado:** diseño Phase 1. Ningún comando de provisión, base, carga o limpieza se ejecutó en Plan. No copiar estos pasos a una sesión productiva. Fuentes de valores: [spec.md](spec.md), [research.md](research.md), [modelo](data-model.md) y [contratos](contracts/cache-performance.md).

## 1. Laboratorio y precondiciones

Piso inicial de diseño, no capacidad demostrada: servicio en host exclusivo 16 vCPU, 32 GiB RAM, NVMe 100 GiB libres y LAN 1 Gbps; generador en OTRO host 8 vCPU, 16 GiB, 50 GiB libres. Declarar modelo CPU, OS, red/RTT, contenedores/cgroups y recursos reales. Servicio: dos APIs × 2 vCPU/2 GiB, PostgreSQL 8 vCPU/12 GiB, Redis 1 vCPU/512 MiB; resto para sistema/recolección y margen. Sin NGINX. F mantiene iguales recursos PostgreSQL/Redis y demanda; declara diferencia de CPU/API, sin prometer escalado lineal.

Node 24 LTS, Prisma 7 y lockfile actual; Redis 8.12.0, @redis/client 6.4.0, k6 2.4.0 fijados conforme research R1. Antes de ejecutar, registrar patch exacto de Node24/PostgreSQL16 e image digests, npm y SHA/config; no usar tags móviles ni Node26 por comodidad. El entorno inspeccionado tiene Node26 y k6 fuera de PATH: no se corrigió ni instaló en Plan.

Preflight futuro comprueba CPU/RAM/disco, puertos exclusivos, límites del sistema, reloj y almacenamiento de resultados. Generador sin swapping, CPU sostenida < 70 % y RSS < 75 % de su asignación son márgenes iniciales de preflight; rebasarlos exige investigar/ampliar generador y repetir, no reducir C. Probar una fuente sintética local del generador con el mismo tamaño de respuestas y carga para observar su techo; esto no acredita la API. Registrar bytes/s, pausas reales, backlog y colas de recolección. Si no hay infraestructura suficiente, capacidad NO ACREDITADA.

## 2. Aislamiento y arranque seguro

No usar docker/docker-compose.yml actual para carga: su default apunta a la base personal. Un harness futuro crea PostgreSQL y Redis exclusivos, nombres/puertos/volúmenes aleatorios y propietarios solo de ese run. No enumerar ni tocar la base personal o las ocho TEST residuales. No reutilizar puertos/contenedores del laboratorio humano retirado.

El manifiesto v1 se guarda fuera del repo con SHA y runId; contiene identidades esperadas, propietario, puertos, archivos secretos separados y configuración NO secreta. DATABASE_URL explícita, NODE_ENV=test y Redis DB0 exclusivo. Antes de migrar, sembrar, arrancar cada API, oráculo o proceso secundario se cotejan URL exacta, identidad y propietario con recursos creados por ese run. Reutilizar patrones verifyCreatedTestDatabase, reforzados para servidor exclusivo; no basta prefijo de nombre. No cargar .env local/personal implícitamente.

Valores de research R5/R6 son iniciales. Secretos compartidos por APIs solo en entorno efímero; auth/origen/cookies coherentes. Registrar identidades y permisos sin imprimir URLs con password.

**Comandos existentes de inspección offline** (no prueban producto):

~~~powershell
node --version
npm --version
git rev-parse HEAD
~~~

**Comandos previstos, todavía inexistentes/no comprobados.** El futuro harness scripts/performance/spec009.ps1 implementará contrato y guardas antes de ser usado. Cada comando siguiente es un objetivo de implementación, no instrucción para ejecutar ahora:

~~~powershell
$runManifest = 'C:/hra-test-runs/<runId>/manifest.json'
& ./scripts/performance/spec009.ps1 -Mode Preflight -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Provision -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Start -Manifest $runManifest -Instances 2
~~~

Provision crea SOLO recursos TEST propios, verifica identidad y aplica migraciones/seed mediante comandos existentes invocados con entorno explícito ya validado (db:migrate, db:seed:synthetic). La seed de rendimiento propuesta no es la seed mínima existente: deberá satisfacer las reglas de agenda y el tamaño calculado. No deshabilitar triggers, restricciones, MFA o antiabuso. Start usa binario Node24 y build medido, no tsx watch; valida versión antes de abrir conexiones.

## 3. Población y datos

3000 cuentas PACIENTE sintéticas vinculadas, contactos de prueba verificados y elegibilidad durable válida; dos actores privilegiados separados para RBAC/MFA/revocación y referencias/notificaciones de regresión. Credenciales Argon2 reales; login, CSRF y cookies mediante rutas públicas normales. No reutilizar passwordHash ficticio de fixtures históricas ni sesiones creadas directamente por servicios para afirmar autenticación C. El estado verificado/eligibilidad de fixture sigue reglas DEMO, sin proveedor externo.

Preautenticar fuera de ventana con tasa controlada y cuentas propias, manteniendo los limitadores normales; cualquier renovación necesaria pasa por rutas normales y se registra aparte del porcentaje de negocio. Respetar idle30min/absoluto8h estándar; actividad debe renovar la sesión sin extender seguridad. MFA privilegiado por alta/challenge reales; sin MFA simulado.

Conjunto de referencia de 100000 filas para paginación, separado de las mutaciones C. Para C/E, cupos futuros disjuntos por usuario/ciclo y destino original/nuevo; horarios y reprogramación/cancelación suficientemente antes de límites vigentes. No registrar una reserva incompatible por paciente/especialidad/día o solape. Generar especialidades, médicos, consultorios y días DENTRO de política/horizonte existentes; no inflar capacidad de un recurso contra sus límites.

Dimensionamiento previo: para un run con máximo V usuarios y D segundos totales de fases activas, pausa mínima 1 s y máximo un request de negocio/iteración, bound conservador de emisiones V × D. Cada bloque30 necesita un cupo inicial y uno de reprogramación. Oferta reservada mínima ceil(V × D × 2/30 × 1,25), más escenarios/oráculos separados. Con V=3000 y D≤3600, son 900000 cupos; iniciar con 1000000 cupos válidos o más si el manifiesto aumenta D. No implica que deban emitirse esas solicitudes ni que esa cardinalidad sea suficiente sin validar restricciones por usuario/día. Regenerar fixture fresca por corrida, no resetear durante medición; cuentas/oferta agotadas invalidan evidencia, nunca reducen actividad.

Usar SharedArray/archivos particionados para que k6 no copie un millón de filas por VU. Cada VU recibe un actor y una partición disjunta; proteger el archivo de cookies fuera de repo y de artifacts públicos.

## 4. Protocolo de C y validez de demanda

Una iteración de usuario emite una solicitud de negocio y pausa determinista uniforme 1–3 s (semilla registrada). Macroplan de 30 solicitudes útiles: 15 especialidades, 3 consultorios, 3 disponibilidad, 3 resumen propio, 3 listado de citas propias y una de cada reserva→reprogramación→cancelación. Intercalar las consultas, conservar dependencia de mutaciones y expectedVersion de respuesta. Sin peticiones paralelas de negocio por una misma sesión salvo escenarios de carrera separados. Alternar API por ordinal de petición, incluso con la misma cookie.

Predeclarar catálogo de operaciones, parámetros elegibles, distribución de filtros/datos, cuerpos y permisos en manifiesto. Reportar conteos exactos/porcentaje observado y solicitudes en bordes de macroplan; no descartar, renormalizar, prolongar pausas o corregir retrospectivamente mezcla para pasar. La corrida solo acredita si cumple Q1 real; cualquier desvío exige corregir generador antes de otra ejecución. Cada categoría y cada tipo de mutación necesita éxitos reales con confirmación durable.

Fases iniciales: 2 min de calentamiento fuera de medición; ramp30 s + hold2 min a 100,500,1000,1500; ramp30 s a 2000; ≥ 30 min efectivos completos a 2000, excluyendo warmup/ramp/descenso; descenso60 s y drenaje acotado de peticiones iniciadas. Registrar todos los intentos por fase y finalizaciones posteriores al corte, sin ocultar lentos/censurados. Para percentiles C, población por inicio en la ventana efectiva; esperar sus respuestas acotadas y conservar censura. No sumar calentamiento a los 30 min.

Cada segundo, comprobar 2000 actores distintos con sesión válida y actividad/petición en vuelo o pausa 1–3 s; una pausa infinita o VU esperando datos no cuenta como usuario activo. Conservar timeline de intendedStart, actualStart, inicio/fin, pausa y resultado. Una petición lenta sigue en vuelo y en latencia, no se convierte en usuario ocioso artificial. Usuarios virtuales, sesiones activas, solicitudes simultáneas y req/s se informan separados.

Modelo cerrado puede reducir llegadas cuando responde lento. Como diagnóstico complementario predeclarado ejecutar otra corrida con 800 solicitudes de negocio/s durante 5 min y la misma mezcla/datos frescos, usando arrival-rate y suficientes VUs del generador. Es instrumento para detectar caída de demanda, no sustituye C, no demuestra 800 sesiones concurrentes y no añade un SLO nuevo del propietario. Reportar dropped_iterations y saturación de esa corrida por separado. En C cualquier iteración descartada invalida acreditar capacidad.

Repetir C tres veces con fixtures/configuración equivalentes y runId distinto; registrar todas, no elegir solo la mejor. Validar resultados por operación según spec, no percentil agregado que esconda una lenta. C es directo a las dos APIs; F caracteriza una API con misma demanda/configuración declarada, sin asumir que debe duplicar throughput ni que un fracaso de una API demuestra capacidad de dos. La topología aprobada y su evidencia se declaran explícitamente.

## 5. Perfiles y resultados esperados

| Perfil | Procedimiento futuro | Resultado y oráculo |
| --- | --- | --- |
| A | Conservar histórico 30s/1VU, gap5s, 180s/10VU con pausa1,25s para reservas; catálogos 10VU/3min y ritmo declarado; off/on iguales | p95 catálogos <800ms, reserva <1500ms, inesperados <1%; cero agotamiento artificial |
| B | Consultas frecuentes representativas durante 5min, carga declarada antes del run | ≤500ms por operación; resultados semánticos iguales |
| C | Fases de §4, sesiones reales, datos útiles | SC-005 íntegro; tasa unión de fallos/saturación <1%, cero descartes; no concluir de VU configurados |
| D | Al menos100 solicitudes elegibles sincronizadas por un cupo, barrera observable, una/dos APIs, sin retry inicial | Una confirmación y99 conflictos para100; cero duplicados; oráculo SQL independiente |
| E | 100 y500 reservas a cupos disjuntos, una/dos APIs; 3 repeticiones | Medir lock HRA vs checkout/SQL, cero conflictos artificiales; no trasladar p95 de D o A |
| F | Repetir A/C/E con1/2 APIs, misma demanda/datos/presupuesto PG declarado | Equivalencia, sesiones alternadas, revocación, workers y recursos; no balanceador |
| G | Off, fría, warm representativa 5min cada una, mismos datos/demanda. En warm cambio válido de catálogo/oferta cada60s y expiraciones naturales, sin excluirlas de E | A/E≥90%, reducción SQL total y por consulta elegible (auth/gates/auxiliar incluidos), cero stale/expired. Prefijar calendario y conjunto elegible |
| H | Continuidad admitida100VU primero; caída/blackhole Redis≥5min; luego escenario aparte de sobrecarga2000, recuperar/retirar carga y probar dos APIs | t0/t1≤1s, tG−tD≤2s, tR−tS≤30s, readiness≤5s, health independiente; integridad, cotas y rechazo explícito |
| Stress3000 | Fixture fresca, ramp30s a3000, hold5min, descenso60s, observar recuperación hasta30s de auxiliar estable | Hallazgos de saturación/seguridad/integridad; no exigir latencias C ni afirmar capacidad3000 |

G predeclara mezcla50% especialidades,10% consultorios,40% oferta, 100VU con pausas1–3s; todas elegibles según modelo. Conjunto inicial fijo: dos páginas de especialidades, una de consultorios y cinco consultas de oferta por fecha/especialidad, con parámetros/selección de datos guardados antes de ejecutar. Consultas y cambios distribuidos entre esas agendas/especialidades representativas, sin elegir retrospectivamente solo entradas estables. Calcular E y A exactamente como spec; cold/invalidación/degradación también se publican como fases, no se borran misses de warm. Evicción/cardinalidad alta se prueban como subescenarios de fallos con su propio resultado, sin retocar denominador.

Los cuatro scripts históricos de tests/load son reutilizables para A/D, con sus limitaciones documentadas en research R9; no renombrarlos como prueba C. Harness seleccionará scripts nuevos propuestos para C/G/H/F; no existen todavía:

~~~powershell
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile A -Instances 1 -Cache off
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile G -Instances 2 -Cache warm
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile C -Instances 2 -Cache warm
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile H -Instances 2
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile Stress3000 -Instances 2
~~~

Cada llamada Run valida de nuevo identidad/datos/configuración. Cache cold limpia solo el namespace exclusivo conocido antes de esa fase; warm ejecuta precalentamiento registrado fuera de medida. Nunca FLUSHALL de servicio compartido.

## 6. Concurrencia determinista y SQL

Antes de carga, pruebas RED/GREEN de R3/R4 con barreras: escritor antes/después del snapshot, payload viejo/vector nuevo, SET tardío/ACK perdido, rollback, commit incierto, fallo commit→DEL, Redis reiniciado con claves previas, transición temporal en vacío/fuera de página, revocación/ocupación cruzadas y movimiento entre shards. No sleeps como prueba causal.

Comparar EXPLAIN y EXPLAIN ANALYZE BUFFERS solo en TEST verificado. Observar pg_stat_activity, pg_locks, pg_blocking_pids, pg_stat_statements y counters de gate/trigger incluidos. Registrar admisión, pool wait, SQL, espera/retención HRA, deadlocks/retries y contribución por operación a p95/p99. Índices o refinamiento de locks solo si datos justifican necesidad, preservando invariantes R7; no cambiar automáticamente durante corrida.

Validar la partición de pool bajo máximos simultáneos, reserva R+P, recuperación, reportes global4 y1/sesión, cancelación de checkout, fallo audit y readiness. Dos workers/sweeps conservan evidencia/efectos exactamente una vez según mecanismos durables previos. No activar envío operativo para probarlo.

## 7. Recolección, oráculos y cierre

Capturar muestras de todos los intentos, códigos/resultados excluyentes, censura, incertidumbre, instancias y ventana; métricas autorizadas/INFO/SQL externas a baja frecuencia (1Hz recursos,5s SQL agregado), sin datos privados en labels. El recolector conoce acceso TEST; no abre fuentes ajenas.

Reconcile utiliza ledger separado del generador y consultas SQL independientes del evaluador de aplicación: recibos únicos/intención, citas/asignaciones/ocupaciones, eventos/cancelaciones, referencias, evidencia de notificaciones, auditoría y cortes/CSV. Commit incierto necesita respuesta durable antes de aceptar cero pérdidas. Conservar conteos emitidos/recibidos/confirmados con explicación de diferencias; cada reintento cuenta una vez en solicitudes y no crea otra transacción lógica.

Regresión ordinaria: 378 API +47 Chromium son antecedente, repetir suites y nuevos contratos/concurrencia en TEST durante implementación con guardas, sin hacer correr2000VU en cada CI. Separar lane intensivo manual controlado y publicar resultados agregados/sanitizados por SHA. No afirmar aprobadas pruebas por diseñarlas.

~~~powershell
& ./scripts/performance/spec009.ps1 -Mode Reconcile -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Collect -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Stop -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Clean -Manifest $runManifest
~~~

Comandos anteriores siguen siendo previstos. Stop cierra APIs/trabajo, limita drain Redis250ms y destruye sockets pendientes; PG cierra según limpieza durable antes de liberar permisos. Clean valida recurso exacto+runId+propietario y solo retira lo creado. Retención de artefactos restringidos7d y agregado sin secretos. No certificar producción. Capacidad no acreditada ante criterio fallido, generador limitante, datos agotados, mezcla alterada, recursos ajenos o resultados inciertos sin conciliar.
