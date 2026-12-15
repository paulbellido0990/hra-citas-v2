# SPEC-009 — Guía prevista de validación TEST

**Estado:** diseño Phase 1 remediado el 03/12/2026 sobre Clarify 42533a2. Ningún comando de provisión, base, carga o limpieza se ejecutó en Plan. No copiar estos pasos a una sesión productiva. Fuentes de valores: [spec.md](spec.md), [research.md](research.md), [modelo](data-model.md) y [contratos](contracts/cache-performance.md).

## 1. Laboratorio y precondiciones

Piso inicial de diseño, no capacidad demostrada: servicio en host exclusivo 16 vCPU, 32 GiB RAM, NVMe 100 GiB libres y LAN 1 Gbps; generador en OTRO host 8 vCPU, 16 GiB, 50 GiB libres. Declarar modelo CPU, OS, red/RTT, contenedores/cgroups y recursos reales. Servicio: dos APIs × 2 vCPU/2 GiB, PostgreSQL 8 vCPU/12 GiB, Redis 1 vCPU/512 MiB; resto para sistema/recolección y margen. Sin NGINX. F mantiene iguales recursos PostgreSQL/Redis y demanda; declara diferencia de CPU/API, sin prometer escalado lineal.

Node 24 LTS, Prisma 7 y lockfile actual; Redis 8.12.0, @redis/client 6.4.0, k6 2.4.0 fijados conforme research R1. Antes de ejecutar, registrar patch exacto de Node24/PostgreSQL16 e image digests, npm y SHA/config; no usar tags móviles ni Node26 por comodidad. El entorno observado tiene 15,63 GiB RAM, 16 procesadores lógicos, Node v26.13.1 y k6 no localizado; host separado no acreditado. No se corrigió ni instaló en Plan; no equivale a CPU/memoria reservadas del diseño.

Preflight futuro comprueba CPU/RAM/disco, puertos exclusivos, límites del sistema, reloj y almacenamiento de resultados. Generador sin swapping, CPU sostenida < 70 % y RSS < 75 % de su asignación son márgenes iniciales de preflight; rebasarlos exige investigar/ampliar generador y repetir, no reducir C. Probar una fuente sintética local del generador con el mismo tamaño de respuestas y carga para observar su techo; esto no acredita la API. Registrar bytes/s, pausas reales, backlog y colas de recolección. Si no hay infraestructura suficiente, capacidad NO ACREDITADA.

**Preflight progresivo obligatorio.** Cada etapa registra conformidad o bloqueo; no es un ACCEPT ni se omite por existir un script posterior.

| Etapa | Antes de | Evidencia requerida |
| --- | --- | --- |
| Básica offline | Crear cualquier recurso TEST | URLs previstas sin defaults personales, secretos externos, versiones/pins, CPU/RAM/disco, puertos/nombres, ámbito de propiedad y política de cierre |
| Volumen/factibilidad | Fixture de 100000 referencias de US5 y cualquier seed voluminosa | Estimación de tablas/índices/WAL y evidencia retenida, espacio libre, chunks y tiempo de preparación, reglas de dominio y recursos suficientes; no basta mover el preflight de C |
| Intensiva | Millón de cupos, población de 3000 y login masivo | Host servicio/generador separados y recursos asignados, red/reloj, generador, presupuesto80, inventario legal de oferta y retención; verificar ANTES de gastar la preparación |
| Preparación final | Cada Run A–H/Stress/diagnóstico | Conteos/identidades reales, sesiones vigentes/renovadas por rutas normales, oferta suficiente para duración/fases, recolección/reloj, hash y estado de guards/recursos; no reutilizar una autenticación de horas antes |

Si una etapa falla, no comenzar el trabajo condicionado. Registrar evidencia disponible y ejecutar finalización/Stop donde corresponda; no exigir aprobación de carga para cerrar provisión parcial. Factibilidad de volumen puede evaluarse con fixture pequeña, nunca sembrando primero lo que se busca justificar.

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
& ./scripts/performance/spec009.ps1 -Mode Preflight -Stage Basic -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Provision -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Start -Manifest $runManifest -Instances 2
~~~

Provision crea SOLO recursos TEST propios, verifica identidad y aplica migraciones/seed mediante comandos existentes invocados con entorno explícito ya validado (db:migrate, db:seed:synthetic). La seed de rendimiento propuesta no es la seed mínima existente: deberá satisfacer las reglas de agenda y el tamaño calculado. No deshabilitar triggers, restricciones, MFA o antiabuso. Si HRA se crea mediante seed después de migrar, ejecutar bootstrap técnico de67generaciones+4slots con rol autorizado y verificar antes de Start; repetir seed no resetea propiedad ni generaciones (modelo§5). Start usa binario Node24 y build medido, no tsx watch; valida versión antes de abrir conexiones.

**Fixture I1 temprano, antes de US1.** Después de guardas/configuración/recursos y fundamentos, crear dos procesos Express realmente independientes con build y Node24, dos UUID de arranque, PID+encarnación verificable, puertos exclusivos y el mismo run/configuración/cookies/origen/secretos efímeros. No dos objetos Express en un PID ni workers como sustituto. El manifiesto no secreto fija recursos/destinos; el inventario operacional append-only registra children, proceso supervisor, command/build digest y estados, sin argumentos con secretos.

Antes de cada child: guardas de destino/propietario/entorno; handshake de instancia y endpoint propio; verificar roles y presupuesto global. Si falla el segundo, detener también el primero y limpiar solo recursos propios elegibles. Probar muerte temprana, puerto ocupado, secreto discordante, PID reutilizado y Stop repetido; observar cierre de listeners/workers/SQL/Redis. Consumers US1/US2/US3 requieren este checkpoint, no esperar a US4. T055 histórico debe trasladarse en Tasks; T052 pasa a validar comportamiento cruzado sobre fixture ya disponible. No NGINX/balanceador.

## 3. Población y datos

3000 cuentas PACIENTE sintéticas vinculadas, contactos de prueba verificados y elegibilidad durable válida; dos actores privilegiados separados para RBAC/MFA/revocación y referencias/notificaciones de regresión. Credenciales Argon2 reales; login, CSRF y cookies mediante rutas públicas normales. No reutilizar passwordHash ficticio de fixtures históricas ni sesiones creadas directamente por servicios para afirmar autenticación C. El estado verificado/eligibilidad de fixture sigue reglas DEMO, sin proveedor externo.

Preautenticar fuera de ventana con tasa controlada y cuentas propias, manteniendo los limitadores normales; cualquier renovación necesaria pasa por rutas normales y se registra aparte del porcentaje de negocio. Respetar idle30min/absoluto8h estándar; actividad debe renovar la sesión sin extender seguridad. MFA privilegiado por alta/challenge reales; sin MFA simulado.

Solo tras preflight de volumen/factibilidad, conjunto de referencia de 100000 filas para paginación, separado de las mutaciones C. Para C/E, cupos futuros disjuntos por usuario/ciclo y destino original/nuevo; horarios y reprogramación/cancelación suficientemente antes de límites vigentes. No registrar una reserva incompatible por paciente/especialidad/día o solape. Generar especialidades, médicos, consultorios y días DENTRO de política/horizonte existentes; no inflar capacidad de un recurso contra sus límites.

Dimensionamiento previo: para un run con máximo V usuarios y D segundos totales de fases activas, pausa mínima 1 s y máximo un request de negocio/iteración, bound conservador de emisiones V × D. Cada bloque30 necesita un cupo inicial y uno de reprogramación. Oferta reservada mínima ceil(V × D × 2/30 × 1,25), más escenarios/oráculos separados. Con V=3000 y D≤3600, son 900000 cupos; iniciar con 1000000 cupos válidos o más si el manifiesto aumenta D. No implica que deban emitirse esas solicitudes ni que esa cardinalidad sea suficiente sin validar restricciones por usuario/día. Regenerar fixture fresca por corrida, no resetear durante medición; cuentas/oferta agotadas invalidan evidencia, nunca reducen actividad.

Además del bound, fijar matriz de días/turnos/médicos/consultorios/especialidades y cupos por partición. Contrastar políticas vigentes: demo actual horizonte30 días con extremo superior excluido, slots20min, lunes–sábado y turnos AM12/PM9; no asumir que todas las fechas/recursos admiten ese máximo. Sumar capacidades de intervalos realmente válidos, descontar solapes/inhabilitaciones y verificar unicidad paciente/especialidad/fecha y traslados. Dimensionar recursos desde esa suma, no crear un millón de slots sobre médicos/consultorios incompatibles ni ampliar política para alcanzarlo. Ante imposibilidad de sostener actividad útil, capacidad no acreditada.

Usar SharedArray/archivos particionados para que k6 no copie un millón de filas por VU. Cada VU recibe un actor y una partición disjunta; proteger el archivo de cookies fuera de repo y de artifacts públicos.

## 4. Protocolo de C y validez de demanda

Una iteración de usuario emite una solicitud de negocio y pausa determinista uniforme 1–3 s (semilla registrada). Macroplan de 30 solicitudes útiles: 15 especialidades, 3 consultorios, 3 disponibilidad, 3 resumen propio, 3 listado de citas propias y una de cada reserva→reprogramación→cancelación. Intercalar las consultas, conservar dependencia de mutaciones y expectedVersion de respuesta. Sin peticiones paralelas de negocio por una misma sesión salvo escenarios de carrera separados. Alternar API por ordinal de petición, incluso con la misma cookie.

Predeclarar catálogo de operaciones, parámetros elegibles, distribución de filtros/datos, cuerpos/permisos y semilla. Cada una de tres corridas C evalúa globalmente F frecuentes, P propias y M mutaciones, N=F+P+M positivo, con `abs(200F − 140N) ≤ N`, `abs(200P − 40N) ≤ N` y `abs(200M − 20N) ≤ N`. Rangos inclusivos 69,5–70,5 %, 19,5–20,5 % y 9,5–10,5 %, sin porcentajes redondeados. Tolerancia solo global por corrida, no por instancia ni promedio de corridas. Mantener macrociclo exacto 21/6/3 y pausas1–3s: no barreras para completar ciclos, excluir/renormalizar bordes, reducir actividad ni corregir inicio/corte a posteriori. Mezcla fuera de tolerancia invalida la corrida completa, que se conserva.

**Ledger reproducible A2.** EMIT inmediatamente antes del despacho y FIN separado al responder/abandonar, identificados por runId/actor opaco/ordinal; RECONCILE append-only no sobrescribe observación. Inicio inclusivo/corte exclusivo [inicio,corte) predeclarados en manifiesto; cohorte por EMIT, incluidos ciclos incompletos y respuestas/timeout posteriores. No completar mezcla con emisiones después del corte. Conciliar mutaciones emitidas antes; no asumir cancelada una reserva cuyo ciclo quedó incompleto. Si falla un prerrequisito, no inventar ID/expectedVersion ni éxito para emitir pasos dependientes; registrar falta de demanda/estado de cadena y declarar invalidez cuando impida condiciones del perfil.

Registrar por intento las cuatro dimensiones y legitimidad del modelo§6. S: rechazo inesperado de saturación, sin depender de429/503. T: restantes fallos ratificados, incluidos timeout/interrupción/parcial/incertidumbre/negativa incorrecta/semántica inválida. T y S excluyentes; evaluar `100 × (|T| + |S|) < L` con enteros y L positivo. Confirmación durable posterior no elimina fallo observado. Seguridad deliberada es otra fase; fixture inválido no permite salvar la corrida excluyendo filas y defecto del servicio no retira intentos legítimos. Descarte no emitido se informa aparte y cualquier descarte invalida C; interrupción emitida permanece en L/T. Éxitos útiles por operación y ceros de integridad son condiciones independientes.

En k6 2.4.0 registrar Date.now() antes/después de HTTP síncrono: emittedAtUtc, finishedAtUtc y duración completa observada; timings nativos separados. http_req_* lleva fecha de finalización y http_req_duration omite parte del recorrido; no usarlos solos para cohorte/latencia total. Connecting/TLS están dentro de blocked y no se suman otra vez. No presuponer performance.now ni usar SharedArray como contador global mutable. Manifiesto declara fuente/resolución; supervisor contrasta UTC con cronómetro monotónico verificado durante la corrida. Saltos/retrocesos/reloj no acreditado invalidan evidencia temporal; no corregir muestras. Modelo§6 conserva todo pendiente/censurado, sin promediar percentiles de instancias.

**Bordes deterministas antes de campañas:** N=10000: 7000/2000/1000, 6950/2000/1050, 7050/2000/950, 7000/1950/1050 y 7000/2050/950 válidos; 6949/2000/1051, 7051/2000/949, 7000/1949/1051 y 7000/2051/949 inválidos. N=0 inválido. Añadir grandes enteros, redondeo engañoso, dos corridas inválidas que agregadas parezcan válidas, EMIT en inicio/corte, FIN tardío, timeout+commit confirmado, parcial200, saturación429/503, negativa incorrecta401/403, fixture vs servicio, duplicado de colector, pérdida de FIN y descarte no emitido. Deben conservarse las mismas tasas y conteos al reejecutar evaluación sobre el mismo ledger.

Fases iniciales: 2 min de calentamiento fuera de medición; ramp30 s + hold2 min a 100,500,1000,1500; ramp30 s a 2000; ≥ 30 min efectivos completos a 2000, excluyendo warmup/ramp/descenso; descenso60 s y drenaje acotado de peticiones iniciadas. Manifiesto fija antes de Run timeout de transporte por operación y drainMs finitos, con drainMs al menos el mayor timeout más reserva de cierre1s; registrar gracefulStop/gracefulRampDown y cualquier interrupción, no convertirla en descarte inexistente ni alargar ventana efectiva. El drenaje no autoriza extender los8s de reportes. Registrar todos los intentos por fase y finalizaciones posteriores al corte, sin ocultar lentos/censurados. Para percentiles C, población por inicio en la ventana efectiva; esperar sus respuestas acotadas y conservar censura. No sumar calentamiento a los 30 min.

Cada segundo, comprobar 2000 actores distintos con sesión válida y actividad/petición en vuelo o pausa 1–3 s; una pausa infinita o VU esperando datos no cuenta como usuario activo. Conservar timeline de intendedStart, actualStart, inicio/fin, pausa y resultado. Una petición lenta sigue en vuelo y en latencia, no se convierte en usuario ocioso artificial. Usuarios virtuales, sesiones activas, solicitudes simultáneas y req/s se informan separados.

Modelo cerrado puede reducir llegadas cuando responde lento. Como diagnóstico complementario predeclarado ejecutar otra corrida con 800 solicitudes de negocio/s durante 5 min y la misma mezcla/datos frescos, usando arrival-rate y suficientes VUs del generador. Es instrumento para detectar caída de demanda, no sustituye C, no demuestra 800 sesiones concurrentes y no añade un SLO nuevo del propietario. Reportar dropped_iterations y saturación de esa corrida por separado. En C cualquier iteración descartada invalida acreditar capacidad.

Repetir C tres veces con fixtures/configuración equivalentes y runId distinto; registrar todas, no elegir solo la mejor. Validar resultados por operación según spec, no percentil agregado que esconda una lenta. C es directo a las dos APIs; F caracteriza una API con misma demanda/configuración declarada, sin asumir que debe duplicar throughput ni que un fracaso de una API demuestra capacidad de dos. La topología aprobada y su evidencia se declaran explícitamente.

## 5. Perfiles y resultados esperados

| Perfil | Procedimiento futuro | Resultado y oráculo |
| --- | --- | --- |
| A | Conservar histórico 30s/1VU, gap5s, 180s/10VU con pausa1,25s para reservas; catálogos 10VU/3min y ritmo declarado; off/on iguales | p95 catálogos <800ms, reserva <1500ms, inesperados <1%; cero agotamiento artificial |
| B | Consultas frecuentes representativas durante 5min, carga declarada antes del run | ≤500ms por operación; resultados semánticos iguales |
| C | Tres corridas individuales con fases de §4, sesiones reales y datos útiles; tolerancia A1/cohorte EMIT y A2 | SC-005 íntegro; tasa T∪S<1%, cero descartes; sin compensación entre corridas ni inferencia de VU |
| D | Al menos100 solicitudes elegibles sincronizadas por un cupo, barrera observable, una/dos APIs, sin retry inicial | Una confirmación y99 conflictos para100; cero duplicados; oráculo SQL independiente |
| E | 100 y500 reservas a cupos disjuntos, una/dos APIs; 3 repeticiones | Medir lock HRA vs checkout/SQL, cero conflictos artificiales; no trasladar p95 de D o A |
| F | Repetir A/C/E con1/2 APIs, misma demanda/datos/presupuesto PG declarado | Equivalencia, sesiones alternadas, revocación, workers y recursos; no balanceador |
| G | Off, fría, warm representativa 5min cada una, mismos datos/demanda. En warm cambio válido de catálogo/oferta cada60s y expiraciones naturales, sin excluirlas de E | A/E≥90%, reducción SQL total y por consulta elegible (auth/gates/auxiliar incluidos), cero stale/expired. Prefijar calendario y conjunto elegible |
| H | Continuidad admitida100VU primero; caída/blackhole Redis≥5min; luego escenario aparte de sobrecarga2000, recuperar/retirar carga y probar dos APIs | t0/t1≤1s, tG−tD≤2s, tR−tS≤30s, readiness≤5s, health independiente; integridad, cotas y rechazo explícito |
| Stress3000 | Fixture fresca, ramp30s a3000, hold5min, descenso60s, observar recuperación hasta30s de auxiliar estable | Hallazgos de saturación/seguridad/integridad; no exigir latencias C ni afirmar capacidad3000 |
| Demand800 — diagnóstico | 800 solicitudes de negocio/s durante5min, mezcla predeclarada y datos frescos, llegada abierta | Informar demanda efectiva, generador y descartes por separado; no nuevo SLO ni sustituto deC |

G predeclara mezcla50% especialidades,10% consultorios,40% oferta, 100VU con pausas1–3s; todas elegibles según modelo. Conjunto inicial fijo: dos páginas de especialidades, una de consultorios y cinco consultas de oferta por fecha/especialidad, con parámetros/selección de datos guardados antes de ejecutar. Consultas y cambios distribuidos entre esas agendas/especialidades representativas, sin elegir retrospectivamente solo entradas estables. Calcular E y A exactamente como spec; cold/invalidación/degradación también se publican como fases, no se borran misses de warm. Evicción/cardinalidad alta se prueban como subescenarios de fallos con su propio resultado, sin retocar denominador.

Los cuatro scripts históricos de tests/load son reutilizables para A/D, con sus limitaciones documentadas en research R9; no renombrarlos como prueba C. Harness seleccionará scripts nuevos propuestos para C/G/H/F; no existen todavía:

~~~powershell
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile A -Instances 1 -Cache off
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile G -Instances 2 -Cache warm
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile C -Instances 2 -Cache warm
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile H -Instances 2
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile Stress3000 -Instances 2
& ./scripts/performance/spec009.ps1 -Mode Run -Manifest $runManifest -Profile Demand800 -Instances 2
~~~

Cada llamada Run valida de nuevo identidad/datos/configuración. Cache cold limpia solo el namespace exclusivo conocido antes de esa fase; warm ejecuta precalentamiento registrado fuera de medida. Nunca FLUSHALL de servicio compartido.

## 6. Concurrencia determinista y SQL

Antes de cualquier campaña, fixture dos procesos y finalización causal deben estar verdes; el preflight de100000 filas precede a su seed. Pruebas RED/GREEN de R3/R4 con barreras: escritor antes/después del snapshot, payload viejo/vector nuevo, SET tardío/ACK perdido, rollback, commit incierto, fallo commit→DEL, Redis reiniciado con claves previas, transición temporal en vacío/fuera de página, revocación/ocupación cruzadas y movimiento entre shards. No sleeps como prueba causal.

Comparar EXPLAIN y EXPLAIN ANALYZE BUFFERS solo en TEST verificado. Observar pg_stat_activity, pg_locks, pg_blocking_pids, pg_stat_statements y counters de gate/trigger incluidos. Registrar admisión, pool wait, SQL, espera/retención HRA, deadlocks/retries y contribución por operación a p95/p99. Índices o refinamiento de locks solo si datos justifican necesidad, preservando invariantes R7; no cambiar automáticamente durante corrida.

Validar partición de pool y presupuesto80 bajo máximos simultáneos, reserva R+P, recuperación, guard DURABLE global4 y1/sesión, cancelación/checkout tardío, fallo audit y readiness. Casos obligatorios I2/R6: commit con cleanup retenido, ACK perdido en claim/release, operación iniciadora aún capaz de confirmar, API viva con release fallido, token antiguo, propietario muerto/inaccesible, supervisor fallido, backend remoto aún vivo y turnos A,R,A,C bajo presión continua. Verificar ausencia de interbloqueo/inanición por trazas causales, sin llamar prueba ejecutada a esta lista. Por contrato §5, probar las107 operaciones únicas y recorridos HEAD/OPTIONS/métodos prohibidos/desconocidas, con actor nulo antes de autenticar y presupuesto de parsers/prefilters. Dos workers/sweeps conservan evidencia/efectos exactamente una vez según mecanismos durables previos. No activar envío operativo para probarlo.

## 7. Recolección, oráculos y cierre

Instalar finalización idempotente desde el primer modo con efectos, antes de Provision, fixture o Run; probarla ANTES de campañas. Capturar muestras de todos los intentos, códigos/resultados excluyentes y cuatro dimensiones A2, censura, incertidumbre, instancias y cohorte por emisión; métricas autorizadas/INFO/SQL externas a baja frecuencia (1Hz recursos,5s SQL agregado), sin datos privados en labels. El recolector conoce acceso TEST; no abre fuentes ajenas.

Reconcile utiliza ledger separado del generador y consultas SQL independientes del evaluador de aplicación: recibos únicos/intención, citas/asignaciones/ocupaciones, eventos/cancelaciones, referencias, evidencia de notificaciones, auditoría y cortes/CSV. Commit incierto necesita respuesta durable antes de aceptar cero pérdidas. Conservar conteos emitidos/recibidos/confirmados con explicación de diferencias; cada reintento cuenta una vez en solicitudes y no crea otra transacción lógica.

Regresión ordinaria: 378 API +47 Chromium son antecedente, repetir suites y nuevos contratos/concurrencia en TEST durante implementación con guardas, sin hacer correr2000VU en cada CI. Separar lane intensivo manual controlado y publicar resultados agregados/sanitizados por SHA. No afirmar aprobadas pruebas por diseñarlas.

~~~powershell
& ./scripts/performance/spec009.ps1 -Mode Reconcile -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Collect -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Stop -Manifest $runManifest
& ./scripts/performance/spec009.ps1 -Mode Clean -Manifest $runManifest
~~~

Comandos anteriores siguen siendo previstos. El flujo real de finalización no depende de que un ACCEPT pase: detener nuevas emisiones → registrar todos los pendientes → drenar/interrumpir dentro del plazo predeclarado → Collect y Reconcile donde sea posible → Stop de APIs/workers → verificar cierre → Clean únicamente elegible. Si no puede conciliar por PG caído, no bloquear Stop: preservar mínimos y continuar custodia. Fallo del recolector deja señal explícita y copias disponibles; nunca un éxito sin evidencia.

Stop limita drain Redis250ms y destruye sockets restantes. SQL/dedicadas/guard conservan propiedad hasta cleanup real, incluidos checkouts tardíos y prueba de cierre remoto cuando haga falta; una respuesta8s no equivale a liberar un guard. Liberación fallida con API viva queda en tracker≤4 y reparador R6, sin reabrir reporte. Supervisor puede detener procesos de la encarnación verificada y usar mantenimiento presupuestado; PID solo no basta.

Clean exige recurso exacto+runId+propietario y ausencia de evidencia requerida pendiente. Si hay incertidumbre, registrar custodio/identidad/ubicación/motivo/intentos/condición de disposición y vencimiento original7d; conservar solo volúmenes/artefactos mínimos, no mantener carga funcionando para custodiar. Escalar ANTES del vencimiento al propietario sin ampliar retención unilateralmente. No borrar recibos/estado necesarios ni declarar especificación cerrada con custodia incompatible.

Resultados separados: ejecución/ACCEPT aprobado-fallido-inválido, integridad resuelta-pendiente y finalización detenida-limpia-custodia-fallo. ACCEPT fallido sigue pendiente aunque Stop/Clean sean correctos. Runners F/Stress/diagnóstico y regresiones independientes pueden prepararse sin aprobación de C si sus prerrequisitos y seguridad siguen válidos; fallo de aislamiento/integridad que los afecte impide continuar. No workloads intensivos simultáneos en los mismos recursos, ni reutilizar fixture agotada.

**Pruebas causales de finalización:** provisión parcial; segunda API no inicia; generador cae después de EMIT; FIN posterior al corte; ACCEPT falla; PG cae con commit incierto; checkout tardío; Stop repetido; Clean con manifiesto ajeno o evidencia pendiente; auditoría/recolector saturados; supervisor interrumpido y reanudado. Barreras y oráculos prueban cierre/retención, no solo mocks de una llamada a Stop. Nunca marcar ACCEPT completo para desbloquearlas.

Retención restringida7d y agregado sin secretos, sin certificar producción. Capacidad no acreditada ante criterio fallido, generador limitante, datos agotados, mezcla fuera de tolerancia, recursos ajenos o incertidumbre sin conciliar. SPEC-009 queda pendiente si falta cualquiera de sus criterios obligatorios, aunque CI documental sea verde.

---

## §8. Procedimiento reproducible diferido para laboratorio dedicado calificado (`T096–T108`, `T110`, `T118–T119`)

> Este procedimiento usa exclusivamente comandos ya implementados y verificados en la rama `009-cache-and-scaling`. No ejecutar sobre `ubuntu-latest` CI ni sobre hosts con reloj `NOT_QUALIFIED`.

### 8.1 Precondiciones del laboratorio dedicado
1. **Topología dual-host para intensivos (`T096–T098`, `T104–T108`)**:
   - Host Servicio: `≥16 vCPU`, `≥32 GiB RAM`, `≥100 GiB` disco libre (`PostgreSQL 16` exclusivo con `max_connections=80`, `Redis 8.12.0` digest `sha256:56a17377...`, 2 instancias API Express Node 24 LTS).
   - Host Generador: `≥8 vCPU`, `≥16 GiB RAM`, `≥50 GiB` disco libre (`k6 v2.4.0` oficial verificado con `k6-v2.4.0-linux-amd64.tar.gz` SHA-256 `5a5ecf23529ccf93135bc7e5b0c1cd5126ecf5f2672e22eed1556a0ab74abb87`), techo `<70 %` CPU, `<75 %` RAM, `0` swap.
2. **Calificación temporal previa obligatoria (60 s pasivos, DA-01 fail-closed)**:
   ```bash
   node --input-type=module -e '
     import { evaluateClockBrackets, CLOCK_WATCH_DEFAULTS } from "./apps/api/tests/load/spec009-clock-watch.js";
     const originNs = process.hrtime.bigint(); const brackets = [];
     const take = (boundary) => {
       for (let a = 0; a <= CLOCK_WATCH_DEFAULTS.maxPreemptedRetries; a++) {
         const b = Number(process.hrtime.bigint() - originNs) / 1e6;
         const u = Date.now();
         const e = Number(process.hrtime.bigint() - originNs) / 1e6;
         const s = { monoBeforeMs: b, utcMs: u, monoAfterMs: e, boundary };
         if (e - b <= CLOCK_WATCH_DEFAULTS.maxReadWidthMs) { brackets.push(s); return; }
         if (a === CLOCK_WATCH_DEFAULTS.maxPreemptedRetries) s.retriesExhausted = true;
         brackets.push(s);
       }
     };
     take("start");
     while (Number(process.hrtime.bigint() - originNs) / 1e6 < 60_000) {
       await new Promise((r) => setTimeout(r, 250));
       if (Number(process.hrtime.bigint() - originNs) / 1e6 < 60_000) take("periodic");
     }
     take("end");
     const ev = evaluateClockBrackets(brackets, { intervalMs: 250 });
     console.log(JSON.stringify(ev));
     if (!ev.accredited) process.exit(1);
   '
   ```

### 8.2 Secuencia reproducible de ejecución (exclusión mutua de laboratorio)
1. **Preflight Intensivo (`T096`, `I5` etapa 3)** — ejecutar antes de sembrar:
   ```powershell
   pwsh -NoProfile -File scripts/performance/spec009.ps1 -Mode Preflight -Stage Intensive -Manifest <abs-manifest.json>
   ```
2. **Provisión e inicio de 2 APIs (`I1`)**:
   ```powershell
   pwsh -NoProfile -File scripts/performance/spec009.ps1 -Mode Provision -Manifest <abs-manifest.json>
   pwsh -NoProfile -File scripts/performance/spec009.ps1 -Mode Start -Instances 2 -Manifest <abs-manifest.json>
   ```
3. **Preparación y autenticación masiva (`T097`–`T098`)**: ejecutar `apps/api/prisma/seeds/spec009-performance.seed.ts` (`3000` pacientes Argon2 + `2` privilegiados MFA + `≥1000000` cupos legales, bootstrap `67+4`) y `apps/api/tests/load/spec009-auth.js` (`3000` sesiones reales fuera del repo).
4. **Perfiles `ACCEPT` secuenciales con exclusión mutua (`T099–T108`)**:
   - Para cada perfil (`A`, `B`, `D`, `E`, `G`, `H`, `C` × 3 corridas independientes frescas, `F`, `Stress3000`, `Demand800`):
     ```powershell
     pwsh -NoProfile -File scripts/performance/spec009.ps1 -Mode Preflight -Stage Ready -Manifest <abs-manifest.json>
     pwsh -NoProfile -File scripts/performance/spec009.ps1 -Mode Run -Profile <P> -Manifest <abs-manifest.json>
     pwsh -NoProfile -File scripts/performance/spec009.ps1 -Mode Reconcile -Manifest <abs-manifest.json>
     pwsh -NoProfile -File scripts/performance/spec009.ps1 -Mode Collect -Manifest <abs-manifest.json>
     pwsh -NoProfile -File scripts/performance/spec009.ps1 -Mode Stop -Manifest <abs-manifest.json>
     pwsh -NoProfile -File scripts/performance/spec009.ps1 -Mode Clean -Manifest <abs-manifest.json>
     ```
5. **Consolidación (`T110`, `T118`, `T119`)**: registrar todos los resultados (incluyendo fallidos/inválidos) en `tasks.md`, validar los `12 SC` obligatorios, ejecutar revisión humana compacta (`T118`) y solo entonces cerrar `T119`.

---

## §9. Evidencia Académica Ejecutada y Enmienda Formal (`2026-12-15`, commit `0f92aa4`)

Conforme a la enmienda formal de `SC-005` aprobada el `2026-12-15` (sin declarar cumplida la meta original de `2.000` usuarios concurrentes de laboratorio dual-host dedicado), se ejecutó en laboratorio Docker aislado (`16` CPUs, `7.57 GiB` RAM WSL2, `k6 v2.4.0`, `PostgreSQL 16`, `Redis 8.12.0`, `NGINX least_conn` + `2` réplicas API Node 24 LTS) la campaña reproducible de evidencia académica:

- **Carga sostenida `1.500` VUs (`5 min` sostenidos / `7m30s` totales):** `80.544` solicitudes, `180.83 req/s`, `1` error (`0.0012 %`), `p50=31.20 ms`, `p95=163.66 ms`, `p99=279.78 ms`, reparto `api-1 49.83 %` vs `api-2 50.17 %`, hit rate Redis `97.00 %` (`6/6` umbrales aprobados).
- **Balanceo `1` vs `2` réplicas (`200` VUs × `90 s`):** `147.49 → 225.87 req/s` (`+53.14 %`), `p50 1.212,41 → 657,35 ms` (`-45.78 %`), `p95 1.550,81 → 948,21 ms` (`-38.86 %`), `0.00 %` errores.
- **Caché Redis OFF vs ON (`100` VUs × `90 s`):** hit rate `97.32 %` (`20.781` hits / `572` misses), consultas SQL de catálogo/oferta reducidas de `22.641` a `199` (`-99.12 %`).
- **Telemetría CPU/RAM (`756` muestras `docker stats`) y reportes crudos:** consolidados en [`docs/evidence/2026-12-15/EVIDENCIA-ACADEMICA-10-PUNTOS.md`](../../docs/evidence/2026-12-15/EVIDENCIA-ACADEMICA-10-PUNTOS.md) y [`docs/evidence/2026-12-15/raw/`](../../docs/evidence/2026-12-15/raw/).


