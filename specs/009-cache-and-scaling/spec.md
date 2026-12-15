# Feature Specification: SPEC-009 — Shared Cache, Performance and Scaling

**Feature Branch**: `009-cache-and-scaling`

**Created**: 2026-12-02 (America/Lima)

**Status**: Clarify post-Analyze completado con ratificación expresa del 03/12/2026 (Lima). A1 refina únicamente la tolerancia global de Q1; Q2/Q3 y los restantes objetivos se conservan. Preparada para remediar Plan cuando se autorice; NO-GO para Implement hasta remediación y revisión posteriores, sin acreditar capacidad.

**Input**: SPEC-009 sobre base integrada `67021c71087c928bdde98060acc15947a4ddfd34`, SPEC-001–008, 378 API + 47 Chromium como antecedente, Constitución v1.0.0 y Spec Kit 1.4.5.dev0. Specify publicado en `3e258d04fc705950b35a7369fcbd307a0ecb6aff`. El propietario autoriza exclusivamente Clarify y ratifica capacidad/recuperación mediante su instrucción adjunta. Objetivo mínimo transversal: 2000 usuarios concurrentes; acreditación directa aquí e integral con NGINX en SPEC-010. Sin ejecutar Plan, fases posteriores, carga ni cambios ejecutables.

La instrucción «RATIFICACIÓN Y REMEDIACIÓN CONTROLADA — CLARIFY» autoriza esta actualización exclusivamente documental desde `ed69fdab6793280c3c330b1e2c6ce23e00caffb3`, su commit/publicación en la rama vigente y verificación CI. Las direcciones técnicas ratificadas se registran como límites para la futura remediación de Plan, sin modificar todavía sus artefactos ni las 113 tareas pendientes.

## Clarifications

### Session 2026-12-02

- Q: ¿Qué criterios adicionales de capacidad, calidad, caché y recuperación completan Q2 sin sustituir el perfil maestro A? → A: El propietario los ratifica directamente en la instrucción «SPEC-009 — Clarification and Capacity Acceptance Criteria», sin nuevas preguntas: progresión 100/500/1000/1500/2000 y al menos 30 minutos efectivos a 2000 activos con Q1; p95 por operación frecuente ≤ 500 ms en B/C, consulta propia ≤ 800 ms y cada mutación exitosa ≤ 2000 ms en C; errores técnicos y saturación inesperada combinados < 1 % de intentos legítimos y cero iteraciones descartadas, con resultados completos y conciliación durable. En G, aciertos válidos ≥ 90 % sobre el conjunto elegible precalentado previamente definido y reducción SQL comparable sin ocultar fallos. En H, abandono de cada operación fallida Redis ≤ 1 s, degradación ≤ 2 s desde primera detección observable, caída ≥ 5 min, recuperación ≤ 30 s desde estabilidad/accesibilidad y readiness ≤ 5 s. Ratifica estrés exploratorio de 3000 sin los umbrales de C y comparación directa de una/dos instancias con demanda/datos iguales y presupuesto global declarado. Se mantienen Q1, Q3, perfil A y garantías de integridad/seguridad; los puntos observables y denominadores se concretan abajo.

### Session 2026-12-03

- Q: ¿Cómo se acepta la mezcla efectiva de cada corrida C sin alterar Q1 ni excluir ciclos incompletos? → A: Ratificación directa A1 del propietario: objetivo 70/20/10 con tolerancia inclusiva máxima de ±0,5 puntos porcentuales por categoría sobre la distribución global de cada corrida, mediante las igualdades acotadas enteras del apartado Perfiles de aceptación. Mantener el macrociclo exacto 21/6/3, tres repeticiones, al menos 2000 activos, ventana efectiva ≥ 1800 s y pausas 1–3 s; predeclarar inicio/corte y conservar todos los intentos de la cohorte. Sin compensación entre corridas, barreras artificiales ni corrección retrospectiva. FR-019–021; AC-021/022/024; SC-005/009.

- Q: ¿Cómo cuentan los fallos observados y su conciliación para la aceptación de C? → A: Ratificación directa A2: separar resultado operacional, estado/completitud HTTP, resultado durable conciliado y clasificación de aceptación. L conserva los intentos legítimos emitidos; T incluye fallos técnicos, timeouts, interrupciones, respuestas incompletas, incertidumbres, negativas incorrectas y respuestas semántica o duraderamente inválidas; S incluye rechazos inesperados por saturación sin depender del código HTTP. T/S son disjuntos y la conciliación favorable no elimina el fallo observado. Diferenciar seguridad deliberada, fixture y servicio; mantener tasa estricta < 1 %, cero descartes y tolerancia cero de integridad/acceso. FR-008/018–021; AC-009/021/022/024; SC-003/005/009/011.

- Q: ¿Qué finalización y custodia se exigen cuando falla una aceptación o queda conciliación pendiente? → A: Stop y la finalización segura son independientes de ACCEPT. Conservar únicamente recursos/evidencia mínimos necesarios, con custodio, identidad, motivo y condición de disposición; no borrar evidencia durable pendiente. No ampliar unilateralmente los siete días de retención: escalar antes de su vencimiento para disposición expresa del propietario. No declarar cierre completo con custodia incompatible. FR-019/022; AC-024; SC-009/012.

- Q: ¿Qué dirección técnica queda ratificada para la futura remediación de Plan y con qué límites? → A: El propietario ratifica I1 fixture temprano de dos procesos Express reales; I2 guard durable PostgreSQL global de cuatro permisos y exclusividad por sesión; I3 coalescencia SQL local y Redis solo para publicaciones auxiliares; I4 finalización independiente de ACCEPT; U1 matriz exhaustiva de admisión/compatibilidad HTTP; I5 preflight intensivo antes de preparación masiva; U2 consolidación inmutable de 0021; A3 negociación determinista de Accept. Las condiciones de adquisición, identidad, cleanup, recuperación, recursos y migraciones quedan registradas en Alcance y dependencias. Son restricciones expresas para Plan, no diseño ejecutado ni autorización de otra fase. FR-003/005–009/012/015/018/019/022/023; AC-002/003/009/011/014–016/019/022–024; SC-002/007–012.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Consultar catálogos institucionales confiables (Priority: P1)

Como paciente o personal autorizado del HRA, quiero consultar catálogos vigentes con agilidad y recibir información equivalente independientemente de la instancia que atienda mi solicitud.

**Why this priority**: Las lecturas repetidas deben aliviar la carga conservando significado, permisos y vigencia.

**Independent Test**: Comparar el mismo catálogo y estado con caché ausente, fría y caliente; modificar y desactivar una especialidad y consultar desde ambas instancias.

**Acceptance Scenarios**:

1. **AC-001.** **Given** un catálogo sintético y acceso autorizado, **When** se consulta con y sin caché sobre el mismo estado, **Then** coinciden registros, campos, filtros, orden y paginación; solo pueden variar metadatos declarados de observación y rendimiento.
2. **AC-002.** **Given** una modificación confirmada, **When** comienza una consulta posterior en cualquiera de las instancias, **Then** recibe el catálogo vigente; una lectura anterior en vuelo no repuebla la caché con el estado previo. Un rollback no se publica como cambio confirmado.
3. **AC-003.** **Given** una entrada vencida, inexistente o inválida, **When** se consulta, **Then** se recupera el estado vigente con reutilización acotada; expiraciones simultáneas y consultas inexistentes no provocan crecimiento ilimitado de trabajo o almacenamiento.
4. **AC-004.** **Given** una sesión revocada, permiso retirado o cuenta ajena, **When** intenta consultar información protegida precalentada, **Then** conserva las negativas y privacidad del servicio sin caché y no recibe datos de otro usuario.

---

### User Story 2 - Consultar oferta vigente y reservar con seguridad (Priority: P1)

Como paciente o personal autorizado, quiero consultar agendas y disponibilidad informativa vigentes y obtener una reserva solo si sigue siendo válida al confirmarla.

**Why this priority**: La velocidad no puede crear cupos ficticios ni alterar citas, referencias o derechos de acceso.

**Independent Test**: Publicar oferta sintética, consultar, reservar, cancelar y bloquear; ordenar carreras entre lectura, cambio y repoblación y cotejar el estado durable.

**Acceptance Scenarios**:

1. **AC-005.** **Given** oferta publicada y elegible, **When** se consulta por fecha, médico y especialidad, **Then** con y sin caché coinciden cupos, filtros, total, orden y navegación sobre el mismo estado; se conserva el momento de observación.
2. **AC-006.** **Given** reserva, cancelación, cambio de agenda, excepción, desactivación de recurso o vencimiento temporal, **When** comienza una consulta después del cambio confirmado o pérdida de vigencia, **Then** refleja la oferta vigente en ambas instancias. Un lector anterior no reinstala su versión obsoleta y conserva identificado su momento de observación.
3. **AC-007.** **Given** un cupo mostrado previamente, **When** se intenta reservar después de retirarlo, ocuparlo o perder autorización, **Then** se rechaza según la causa vigente; la disponibilidad informativa nunca confirma por sí sola la reserva.
4. **AC-008.** **Given** al menos 100 solicitudes elegibles concurrentes por un cupo y, separadamente, reservas de cupos independientes, **When** se procesan desde una o dos instancias, **Then** el cupo único tiene una confirmación y las demás solicitudes reciben conflicto de cupo; los cupos independientes conservan sus resultados válidos. Cero duplicidades, pérdidas de confirmaciones o accesos indebidos. Medir cada escenario por separado.
5. **AC-009.** **Given** reprogramaciones, cancelaciones y referencias confirmadas, **When** se reintentan bajo carga y tras cambios de permisos, **Then** se conservan idempotencia durable, conciliación de referencias, evidencia de notificaciones, auditoría correlacionada y corte autorizado de reportes/exportaciones.

---

### User Story 3 - Continuar trámites durante fallos y ráfagas (Priority: P1)

Como usuario del HRA, quiero completar operaciones esenciales cuando falle la caché y recibir respuesta comprensible ante saturación sin perder un trámite confirmado.

**Why this priority**: Un auxiliar indisponible no debe comprometer integridad ni transferir demanda ilimitada a la persistencia.

**Independent Test**: Interrumpir y recuperar caché en TEST durante consultas y reservas; aplicar ráfagas y abuso separados del tráfico legítimo y comprobar recuperación.

**Acceptance Scenarios**:

1. **AC-010.** **Given** caché lenta o caída y capacidad de persistencia disponible, **When** se consulta o reserva, **Then** cada operación fallida contra Redis se abandona en ≤ 1 s y la degradación controlada está operativa en ambas instancias en ≤ 2 s desde la primera detección observable, según los puntos del perfil H. Continúan operaciones esenciales desde la fuente vigente dentro de capacidad admitida sin fallar una reserva exclusivamente por una entrada incorrecta.
2. **AC-011.** **Given** demanda superior a límites declarados o dependencia indisponible, **When** se excede capacidad admitida, **Then** hay rechazo explícito y espera acotada, sin colas/conexiones ilimitadas ni pérdida de confirmaciones. En H la protección ante sobrecarga se evalúa aparte de continuidad admitida; en C la unión de fallos técnicos y rechazos inesperados por saturación debe ser < 1 % de intentos legítimos y nunca cuenta como éxito.
3. **AC-012.** **Given** peticiones abusivas del mismo usuario/ruta alternadas entre instancias, **When** alcanzan el límite vigente, **Then** reciben 429 coherentemente, sin eludir el control cambiando de instancia; distinguir abuso, saturación y negativa de seguridad.
4. **AC-013.** **Given** caída controlada de Redis de al menos 5 min con cambios durante caída o invalidación fallida, **When** vuelve a estar estable y accesible, **Then** ambas instancias recuperan servicio normal de caché en ≤ 30 s desde ese punto observable, sin resucitar datos previos. Se distinguen continuidad admitida y sobrecarga, así como detección, degradación y recuperación; readiness responde en ≤ 5 s y health mantiene significado independiente.

---

### User Story 4 - Continuar trámites con dos instancias (Priority: P1)

Como paciente o personal del HRA, quiero continuar mi sesión y trámites aunque solicitudes sucesivas sean atendidas por instancias distintas.

**Why this priority**: La preparación horizontal debe preservar autorización y efectos sin afinidad de sesión.

**Independent Test**: Enviar directamente consultas y operaciones alternadas a una y dos instancias; ejecutar revocaciones, reintentos y ciclos auxiliares concurrentes.

**Acceptance Scenarios**:

1. **AC-014.** **Given** una sesión vigente, **When** sus solicitudes alternan entre instancias, **Then** conserva acceso equivalente; revocar sesión, rol, MFA o concesión produce las negativas vigentes en ambas, incluidos reintentos.
2. **AC-015.** **Given** dos instancias con trabajo auxiliar concurrente, **When** procesan conciliación y notificaciones sintéticas autorizadas, **Then** no duplican efectos y conservan garantías y evidencia durable de SPEC-007. La prueba no habilita notificaciones operativas ni el laboratorio humano retirado.
3. **AC-016.** **Given** datos, perfil y demanda total iguales, **When** se compara una instancia con dos por acceso directo y sesiones/operaciones alternadas, **Then** se documentan equivalencia, latencias, throughput y recursos declarados, incluido presupuesto global PostgreSQL y conexiones auxiliares. No se duplica silenciosamente ese presupuesto, no se presupone duplicar throughput y no se acredita distribución por balanceador.

---

### User Story 5 - Recorrer listados extensos sin impedir otros trámites (Priority: P2)

Como personal autorizado, quiero recorrer listados voluminosos sin omisiones ni datos ajenos mientras otros usuarios continúan sus trámites.

**Why this priority**: Optimizar consultas debe conservar filtros y límites y sustentarse en evidencia.

**Independent Test**: Recorrer 100000 referencias sintéticas con filtros y cursores existentes, cotejar un conjunto fijo con oráculo independiente y comparar consultas y esperas bajo actividad concurrente.

**Acceptance Scenarios**:

1. **AC-017.** **Given** 100000 registros y un conjunto fijo autorizado, **When** se recorren todas sus páginas, **Then** cada registro esperado aparece una vez, en orden contractual y sin datos ajenos. Cursores inválidos o cruzados conservan sus rechazos; no se promete instantánea entre páginas si el contrato no la ofrece.
2. **AC-018.** **Given** un candidato de optimización y datos comparables, **When** se evalúa el cambio, **Then** conserva resultados e integridad y presenta planes de consulta, cantidad de consultas, latencias y recursos antes/después. Un bloqueo del código no se declara cuello demostrado sin medir sus esperas y contribución al tiempo.
3. **AC-019.** **Given** dos instancias, trabajo auxiliar y caché caída, **When** aumenta la carga, **Then** consumo y espera permanecen dentro de presupuestos globales que Plan fijará antes de probar, incluidos pools, conexiones auxiliares, memoria, concurrencia y colas. H separa continuidad admitida de rechazo por sobrecarga; su degradación/recuperación cumple ≤ 2 s/≤ 30 s en los puntos declarados y libera el trabajo pendiente sin desactivar controles.

---

### User Story 6 - Evaluar capacidad con evidencia autorizada (Priority: P2)

Como responsable autorizado de operación y evaluación, quiero conocer rendimiento y limitaciones reales para decidir si la preparación permite avanzar a la acreditación integral.

**Why this priority**: Usuarios configurados o mejoras aisladas no demuestran capacidad del servicio.

**Independent Test**: En una fase posterior, ejecutar perfiles A–H con datos sintéticos, contrastar resultados y contadores independientes y revisar evidencia autorizada sin datos sensibles.

**Acceptance Scenarios**:

1. **AC-020.** **Given** el perfil maestro A, **When** se mide sin caché/con ella en condiciones comparables, **Then** catálogos mantienen p95 < 800 ms, reservas p95 < 1500 ms y errores inesperados < 1 %. C conserva sus umbrales propios y D su contienda separada; ninguno reemplaza A. Informar conflictos, rechazos y errores sin ocultarlos en selección de éxitos.
2. **AC-021.** **Given** progresión 100/500/1000/1500/2000, **When** se mide C durante al menos 30 min efectivos a 2000 usuarios activos excluyendo calentamiento/descenso, **Then** cada usuario tiene sesión autorizada propia y actividad útil con Q1 70/20/10, tolerancia global por categoría de ±0,5 puntos porcentuales inclusivos por corrida según A1, macrociclo exacto 21/6/3 y pausas 1–3 s. Cada operación representativa frecuente cumple p95 ≤ 500 ms, cada consulta propia ≤ 800 ms y cada tipo de reserva/reprogramación/cancelación exitosa ≤ 2000 ms. Se reportan también latencias de todos los intentos, errores técnicos y saturación inesperada combinados < 1 % de intentos legítimos, cero iteraciones descartadas y éxitos reconciliados en todas las categorías.
3. **AC-022.** **Given** perfiles A–H y estrés exploratorio 3000, **When** se registran mediciones, **Then** cada operación informa p50/p95/p99 y resultados de todos sus intentos, además de latencias de éxitos cuando aplique, throughput, solicitudes en vuelo, usuarios activos/sesiones efectivas, clasificaciones excluyentes, iteraciones descartadas, CPU/RAM del servicio y generador, conexiones/esperas PostgreSQL incluidas auxiliares, SQL, aciertos/fallos/invalidaciones y recuperación, integridad y efectos duplicados. Separar las cuatro dimensiones de A2; una conciliación favorable no elimina el fallo observado ni retira un intento legítimo del denominador. Sin muestra se indica no aplicable; resultados inciertos/interrupciones no desaparecen del conteo. No excluir fallos, expiraciones o invalidaciones del denominador elegible de G.
4. **AC-023.** **Given** observabilidad disponible, **When** se consulta autorizadamente, **Then** declara instancia, periodo, corte y cobertura sin secretos ni datos privados; no concede diagnóstico a cuentas sin permiso. Los percentiles globales no se obtienen promediando percentiles por instancia.
5. **AC-024.** **Given** un informe de capacidad, **When** se revisa, **Then** declara hardware, recursos, datos suficientes, demanda y mezcla observada, pausas, duración, configuración, revisión y capacidad/consumo del generador con conciliación independiente de estado durable. Generador limitante, oferta/cuentas agotadas, perfil alterado o iteraciones descartadas invalidan acreditar 2000; no se reducen criterios a la computadora local. Rechazos rápidos, conflictos artificiales, usuarios ociosos o solo consultas calientes no acreditan atención útil. Distinguir capacidad directa SPEC-009, integral SPEC-010 y degradación segura exploratoria a 3000. Stop/finalización segura no dependen de aprobar ACCEPT; evidencia pendiente se conserva bajo la custodia mínima definida abajo, sin cierre completo incompatible con los criterios ratificados.

### Edge Cases

- Entrada vencida, corrupta o de versión anterior; resultado vacío válido frente a consulta inexistente.
- Escritura que gana la carrera contra una lectura; lector anterior que repuebla después de invalidar.
- Cambio confirmado con invalidación fallida, caída y recuperación con entradas anteriores; pérdida temporal de elegibilidad sin escritura.
- Rollback de modificación o commit incierto: conciliar evidencia durable antes de afirmar pérdida o repetir efectos.
- Excepciones superpuestas, desactivación de recursos y levantamiento parcial sin rehabilitar oferta inválida.
- Reintento desde otra instancia, misma clave con intención distinta y revocación concurrente de sesión, MFA o concesión.
- Expiración simultánea, ráfagas legítimas y cardinalidad alta de filtros/cursores: acotar trabajo sin ocultar rechazo como éxito.
- Agotamiento de cupos sintéticos, generador saturado o sesiones ociosas: ejecución inválida para demostrar capacidad.
- Cambios entre páginas según el contrato, sin inventar estabilidad histórica; última página y cursores cruzados.
- Conexiones dedicadas fuera del pool, workers por réplica y cierre con trabajo pendiente.
- Ventana vacía, reinicio, contadores saturados o desconexión: distinguir censura, interrupción y fallo.
- Auxiliar disponible y persistencia caída: health no equivale a readiness y una copia no permite confirmar cambios.
- Inicio/corte de C con ciclos incompletos y respuestas posteriores: conservar cohorte, evaluar tolerancias enteras por corrida y no compensar resultados entre las tres repeticiones.
- Aceptación fallida, interrupción o commit incierto durante cierre: Stop independiente, conciliación y custodia mínima; conflicto de retención se escala antes de siete días.

## Requirements *(mandatory)*

### Functional Requirements

| ID | Clase | Obligación verificable | Aceptación |
| --- | --- | --- | --- |
| FR-001 | Nueva | Delimitar consultas elegibles a catálogos institucionales, agendas publicadas y disponibilidad informativa sin datos del paciente. Cada inclusión declara semántica, permisos y vigencia; las restantes conservan tratamiento previo. Sin caché indiscriminada. | AC-001/004/005/023 |
| FR-002 | Nueva | Conservar igualdad semántica con la fuente vigente para el mismo estado: contenido, filtros, total cuando exista, orden y paginación, distinguiendo metadatos de observación. | AC-001/005/017 |
| FR-003 | Nueva | Reflejar cambios confirmados en consultas iniciadas después de confirmarlos en ambas instancias; impedir repoblación obsoleta por lectores anteriores, publicación de rollback o rehabilitación tras invalidación fallida. Q3 ratificada. | AC-002/006/013 |
| FR-004 | Nueva | Aplicar expiración/renovación acotadas; nunca presentar entradas vencidas o inválidas como vigentes. Respetar pérdida temporal de elegibilidad. Antigüedad permitida respeta FR-003 y vigencia de negocio; configuración concreta corresponde a Plan. | AC-003/006/007 |
| FR-005 | Nueva | Acotar almacenamiento/cardinalidad y trabajo ante expiraciones/ráfagas; Plan justificará cotas verificables de entradas, memoria, espera, concurrencia y colas antes de probar. Validar eficiencia en G con aciertos válidos ≥ 90 % y reducción SQL comparable, sin ocultar expiraciones/invalidaciones ni comprometer frescura. | AC-003/011/019/022 |
| FR-006 | Nueva | Continuar operaciones esenciales desde la fuente de verdad dentro de capacidad admitida, limitar sobrecarga y recuperar sin obsolescencia. En H abandonar cada operación fallida Redis ≤ 1 s, habilitar degradación ≤ 2 s desde detección y recuperar servicio normal ≤ 30 s desde estabilidad/accesibilidad, con caída controlada ≥ 5 min. | AC-010/011/013 |
| FR-007 | Conservar | Una copia no concede acceso: revalidar sesión, RBAC, MFA, titularidad y concesiones según contratos previos, incluidas revocaciones y reintentos entre instancias. | AC-004/007/014/023 |
| FR-008 | Conservar | Confirmar reservas mediante validación transaccional vigente; preservar unicidad, idempotencia durable y conciliación de commits inciertos sin duplicar ni perder confirmaciones. | AC-007/008/009 |
| FR-009 | Conservar/ampliar validación | Preservar reprogramaciones/cancelaciones, conciliación de referencias, evidencia de notificaciones, auditoría correlacionada y cortes de reportes/CSV bajo carga y dos instancias. | AC-009/015/023 |
| FR-010 | Ampliar validación | Separar contienda de 100 o más solicitudes por un cupo de reservas independientes. Exigir mediciones antes de cambiar bloqueos y mantener restricciones transaccionales. | AC-008/018 |
| FR-011 | Ampliar validación | Conservar RF-065 con control coherente por usuario/ruta entre instancias y 429 ante abuso. Evaluar el mecanismo compartido existente sin exigir trasladarlo a caché. | AC-012/014 |
| FR-012 | Nueva | Plan justificará y fijará presupuesto global de conexiones, memoria, concurrencia y colas para instancias, pools y consumidores auxiliares antes de probar; mantener admisión/espera acotadas y recuperación sin eludir autorización. Comparar instancias con demanda total/datos/perfil iguales sin ampliar silenciosamente presupuesto PostgreSQL. | AC-011/016/019 |
| FR-013 | Ampliar validación | Conservar paginación y permisos sobre 100000 filas; verificar completitud, unicidad, orden y filtros en conjunto fijo sin ampliar contratos de instantánea. | AC-017 |
| FR-014 | Ampliar | Justificar optimización de consultas/índices con planes EXPLAIN, integridad y comparación antes/después, sin introducir cambios carentes de beneficio medido o necesidad demostrada. | AC-018 |
| FR-015 | Nueva | Mantener equivalencia funcional de una/dos instancias sin afinidad; comprobar coordinación necesaria, revocaciones y ausencia de efectos duplicados. | AC-014/015/016 |
| FR-016 | Conservar/ampliar validación | Preservar garantías durables de workers y conciliación en dos instancias, sin activar envíos operativos, colas nuevas o notificaciones reales. | AC-009/015 |
| FR-017 | Conservar | Mantener health/readiness y controles vigentes, con cada respuesta readiness ≤ 5 s desde recepción hasta finalización; health independiente de disponibilidad transaccional. Una copia no acredita confirmar transacciones con persistencia caída. | AC-010/011/013/023 |
| FR-018 | Ampliar | Producir observabilidad autorizada por operación/instancia con ventana/corte; medir AC-022 y distinguir resultado operacional observado, estado/completitud HTTP, resultado durable conciliado y clasificación de aceptación según A2. Conservar éxitos, conflictos legítimos, negativas de seguridad, abuso, saturación, fallos técnicos, incertidumbres e interrupciones sin doble conteo, latencias de todos los intentos y denominadores definidos abajo; una conciliación favorable no borra el fallo observado. | AC-022/023 |
| FR-019 | Nueva | Exigir perfiles reproducibles A–H y estrés exploratorio 3000; comparar sin caché/fría/caliente con revisión, datos, recursos y demanda comparables. Declarar límites del servicio/generador, mediciones y validez; reconciliar resultados independientemente sin rebajar criterios por infraestructura local. | AC-018/020/022/024 |
| FR-020 | Nueva | Acreditar directamente cada una de las tres corridas C con al menos 2000 usuarios concurrentes activos/sesiones propias, progresión y ≥ 30 min efectivos, Q1 con tolerancia global por categoría de ±0,5 puntos porcentuales inclusivos según A1 y umbrales ratificados por operación; unión de fallos técnicos/saturación inesperada < 1 % de intentos legítimos y cero iteraciones descartadas. No compensar corridas ni confundir VU con solicitudes/s o rechazos con éxitos. | AC-021/024 |
| FR-021 | Conservar | Preservar A: catálogos p95 < 800 ms, reservas < 1500 ms, errores inesperados < 1 % y protocolo maestro; D mantiene contienda aparte. En B/C consultas frecuentes p95 ≤ 500 ms; en C consultas propias ≤ 800 ms y cada mutación exitosa ≤ 2000 ms. Informar todos los intentos; C no sustituye A ni rige automáticamente estrés 3000. | AC-008/020/021 |
| FR-022 | Conservar | Usar solo TEST sintético aislado. Verificar destino, identidad y propietario antes de migraciones, semillas, pruebas o procesos secundarios. Redis TEST exclusivo y limpieza de recursos propios. Stop/finalización segura independientes de ACCEPT; preservar evidencia durable pendiente con custodia mínima y política de siete días definida abajo, sin eliminación destructiva ni cierre completo incompatible. Excluir base personal, ocho TEST residuales y laboratorio humano retirado. | AC-010/015/024 |
| FR-023 | Conservar | Excluir de caché de este incremento credenciales, tokens, sellos, contactos, referencias privadas y datos personales. Sin secretos, permisos nuevos implícitos ni ampliación del dominio HRA; preservar accesibilidad vigente. | AC-004/009/023 |

Las clases describen el trabajo, no su ejecución. «Conservar» exige regresión y «ampliar validación» evidencia adicional. Plan determinará y justificará mecanismos y presupuestos técnicos de FR-005/012 dentro de las restricciones expresamente ratificadas en Alcance y dependencias; esta especificación no desarrolla algoritmos, claves, bibliotecas ni TTL concretos.

### Perfiles de aceptación

| Perfil | Población y propósito | Salida |
| --- | --- | --- |
| A — Línea base maestra | D4 §13.2: 10 VU durante 3 min. Reserva conserva protocolo histórico: 30 s a 1 VU, separación 5 s, 3 min a 10 VU y pausas 1,25 s, oferta suficiente, sin barrera/reintentos. Catálogos se miden aparte declarando su ritmo. | Sin/con caché comparables; catálogos p95 < 800 ms, reserva p95 < 1500 ms, errores inesperados < 1 % de D4 §13.3 y cero conflictos por agotamiento artificial en reserva normal. |
| B — Navegación | Catálogos/disponibilidad y filtros representativos HRA; no sustituye carga mixta. | p95 ≤ 500 ms por operación representativa frecuente; informar todos los intentos y su resultado. |
| C — Mixto objetivo | Tres corridas individuales; progresión 100/500/1000/1500/2000 y ≥ 30 min efectivos a al menos 2000 activos, sin calentamiento/descenso; sesiones propias autorizadas, Q1 70/20/10 con tolerancia global de ±0,5 puntos porcentuales inclusivos por categoría según A1, macrociclo exacto 21/6/3 y pausas 1–3 s, demanda efectiva y datos/oferta suficientes. | Cada operación frecuente p95 ≤ 500 ms, consulta propia ≤ 800 ms y cada tipo de mutación exitosa ≤ 2000 ms. Fallos técnicos/saturación inesperada combinados < 1 % de intentos legítimos, cero descartes y éxitos útiles en todas las categorías; latencias de todos los intentos aparte de éxitos. |
| D — Contienda | 100+ solicitudes válidas elegibles por un cupo, sincronización observable sin reintentos que alteren conteo inicial. | Una confirmación, resto conflicto de cupo, cero duplicidades. Medir esperas/latencias aparte; idempotencia con reintentos se prueba separadamente. |
| E — Cupos independientes | Usuarios válidos, destinos distintos y oferta suficiente. | Cero duplicidades/pérdidas/accesos indebidos; medir confirmaciones, latencias y esperas sin asumir cuello del establecimiento. |
| F — Una/dos instancias | Acceso directo con datos, perfil y demanda total iguales; sesiones/operaciones alternadas sin afinidad. Recursos y presupuesto global PostgreSQL explícitos, incluidas conexiones auxiliares. | RNF-011: equivalencia, latencias, throughput y recursos. Sin duplicar conexiones silenciosamente, suponer doble throughput ni acreditar balanceador. |
| G — Fría/caliente | Conjunto elegible y perfil representativo definidos antes de medir, mismos datos/consultas y estados controlados; fases fría, precalentada, invalidaciones y degradación informadas aparte. | En fase precalentada, aciertos válidos ≥ 90 %, igualdad/frescura Q3, cero entradas vencidas vigentes/repoblación obsoleta y reducción SQL demostrada frente a línea base comparable; fallos, expiraciones e invalidaciones no se excluyen artificialmente. |
| H — Caída/recuperación | Redis indisponible durante ≥ 5 min; incluir lentitud y cambios de negocio. Separar continuidad con capacidad admitida de protección ante sobrecarga. | Operación fallida Redis ≤ 1 s, degradación ≤ 2 s desde primera detección observable y recuperación normal ≤ 30 s desde estabilidad/accesibilidad; readiness ≤ 5 s, health independiente y cero corrupción, duplicados, pérdidas u obsolescencia. |

En C se reporta mezcla real total, por instancia y operación. La tolerancia A1 se aplica únicamente a la distribución global efectiva de cada corrida individual, no a porcentajes por instancia ni a un promedio de las tres corridas. El macrociclo individual conserva exactamente 30 solicitudes: 21 frecuentes, seis propias y tres mutaciones dependientes reserva → reprogramación → cancelación. El protocolo posterior declarará reparto dentro de categorías, permisos, duración de sesiones y autenticación inicial/renovaciones con datos suficientes para no disminuir demanda por agotamiento. Cada categoría tendrá actividad observada; usuarios ociosos o pausas fuera de 1–3 s no acreditan el mínimo. Configurar VU no demuestra sesiones útiles, solicitudes en vuelo o capacidad. Si generador, datos o infraestructura limitan la ejecución, informar capacidad no acreditada.

**A1 — Mezcla y cohorte ratificadas.** Predeclarar inicio y corte de una ventana efectiva de al menos 1800 segundos, manteniendo al menos 2000 usuarios activos. F, P y M son todos los conteos de emisiones de negocio frecuentes, propias y de mutación dentro de esa ventana, incluidos intentos fallidos y ciclos incompletos. Para N = F + P + M positivo, exigir simultáneamente `abs(200F − 140N) ≤ N`, `abs(200P − 40N) ≤ N` y `abs(200M − 20N) ≤ N`, sin decidir mediante porcentajes redondeados. Equivalen a 69,5 %–70,5 %, 19,5 %–20,5 % y 9,5 %–10,5 %, con límites inclusivos. N mide mezcla de emisiones; L, definido abajo, mide intentos legítimos para la tasa de aceptación, sin confundir sus propósitos.

La pertenencia a la cohorte depende de la emisión dentro de la ventana, no de la finalización: respuestas posteriores al corte, timeouts e incertidumbres permanecen en ella. Conservar todas las emisiones de ciclos incompletos y conciliar las mutaciones iniciadas antes del corte. No modificar el macrociclo, reducir actividad, introducir esperas en barreras artificiales, excluir o renormalizar muestras ni compensar una corrida fallida con otra. Si cualquiera de las tres categorías excede su tolerancia, conservar y registrar la corrida completa como inválida para acreditar C, sin corregir retrospectivamente inicio, corte o mezcla.

**Q2 resuelta por ratificación expresa:** los perfiles B/C/G/H y estrés de 3000 son criterios aprobados de aceptación futura; no son resultados de pruebas. A y D mantienen sus obligaciones propias.

**Estrés exploratorio 3000:** ejecutar con 3000 usuarios activos para identificar saturación, latencias, memoria/conexiones, rechazos y recuperación al retirar sobrecarga, preservando integridad/seguridad. No exige los umbrales de C ni permite declarar capacidad de 3000 si solo demuestra degradación segura.


**Conteos y latencias de C — A2 ratificada.** Un intento es una solicitud de negocio emitida, registrada una sola vez incluso si hay reintentos internos. Un reintento emitido como nueva solicitud se informa como otro intento, vinculado a la misma operación durable; no duplica confirmaciones. El denominador L incluye todos los intentos legítimos emitidos de la cohorte efectiva con cuenta/sesión/permisos e intención válidos, incluidos fallos técnicos, saturación, interrupciones y resultados inciertos. Las pruebas deliberadas de abuso o acceso no autorizado se etiquetan y reportan aparte, sin mezclarlas con C ni ocultarlas. Distinguir defectos del fixture de defectos del servicio: no retirar retrospectivamente intentos legítimos afectados por defectos del servicio ni por una negativa incorrecta. Un fixture inválido que impida cumplir actividad/sesiones invalida la corrida; no permite manipular L para acreditar capacidad.

Cada intento conserva cuatro dimensiones separadas: resultado operacional observado, estado y completitud HTTP, resultado durable conciliado y clasificación de aceptación. El resultado operacional distingue éxito de negocio, conflicto legítimo, negativa de seguridad, abuso, saturación, fallo técnico, timeout, interrupción, respuesta incompleta e incertidumbre; la clasificación de aceptación no se deduce únicamente del código HTTP. La conciliación actualiza el resultado durable y conserva la observación original: una confirmación favorable posterior no elimina un fallo ya observado.

En los intentos de L, T incluye fallos técnicos, timeouts, interrupciones, respuestas incompletas, incertidumbres, negativas incorrectas y respuestas semántica o duraderamente inválidas. S incluye rechazos inesperados por saturación de intentos legítimos, independientemente de su código HTTP; si un rechazo se clasifica en S, no se cuenta también en T. T y S son disjuntos y cada intento contribuye como máximo una vez al numerador. La tasa de C conserva 100 × |T ∪ S| / L < 1 %; informar además cada causa y operación. Un conflicto legítimo no es éxito ni fallo técnico por sí mismo; una negativa incorrecta a un actor legítimo pertenece a T y no se reclasifica como abuso. Resolver incertidumbres antes de aceptar integridad no reduce retrospectivamente T. Se mantienen cero iteraciones descartadas y tolerancia cero para duplicaciones, pérdidas y accesos indebidos, aun cuando la tasa sea inferior al 1 %. Cada categoría y cada operación representativa del perfil debe tener éxitos útiles; se excluye la contienda artificial de D, que no puede inflar L ni aparentar capacidad.

Las latencias se miden desde emisión de la solicitud hasta recepción completa de respuesta, por operación y resultado, sin agrupar rutas para esconder una lenta. En C, los percentiles de consultas frecuentes/propias cubren todos sus intentos legítimos con respuesta, y los ≤ 2000 ms se aplican por separado a éxitos de reserva, reprogramación y cancelación; se publican también percentiles de todos los intentos de cada mutación. Timeouts, interrupciones y falta de respuesta conservan duración observada/censura y conteos explícitos, sin desaparecer de la tasa o declararse muestras rápidas exitosas. Los umbrales se evalúan en los ≥ 30 min efectivos; progresión, calentamiento y descenso se reportan aparte. Cero iteraciones descartadas es condición adicional independiente de la tasa, sin añadirlas otra vez como solicitudes que nunca se emitieron.

**Denominador de G y comparación SQL.** Antes de medir se fija el conjunto de consultas elegibles y la fase precalentada representativa, incluyendo demanda de expiración/invalidación. Cada consulta lógica elegible emitida cuenta una vez en E, aunque origine varios comandos auxiliares; A cuenta únicamente respuestas válidas servidas desde caché vigente. Hit ratio = 100 × A / E ≥ 90 % en esa fase. Miss, vencimiento, invalidación que cause recarga, error o fallback siguen en E y no son hit; un evento de invalidación se informa aparte sin contarlo otra vez como consulta. La carga inicial fría se mide separada por protocolo, nunca se recorta a posteriori un tramo fallido de la fase caliente. Un resultado vacío válido puede ser hit; una entrada inválida/obsoleta no. Comparar cantidad SQL total y por consulta elegible frente a línea base sin caché con iguales datos, demanda y duración, declarando también consultas de autorización y trabajo auxiliar; debe demostrarse reducción, sin porcentaje inventado ni ocultar costo trasladado. Hit ratio no sustituye frescura, acceso o rendimiento global.

**Puntos observables de H.** Para cada operación Redis fallida, t0 es el inicio de su espera/ejecución y t1 el abandono efectivo que libera al flujo, incluyendo esperas y reintentos internos de esa operación; t1 − t0 ≤ 1 s. tD es la primera detección de fallo registrada en cualquiera de las instancias; tG es el momento en que ambas acreditan rutas esenciales de degradación/protección operativas mediante solicitudes observables, y tG − tD ≤ 2 s. Cada operación fallida sigue respetando su límite; no se encadenan reintentos ilimitados para eludirlo.

La caída se mide desde que se comprueba el auxiliar inaccesible por inyección controlada hasta que termina esa indisponibilidad, durante ≥ 5 min. tS es el inicio comprobado de accesibilidad estable mediante una sonda independiente durante toda la recuperación; si vuelve a fallar, ese tramo no acredita estabilidad y se informa la recaída. tR es el momento en que ambas instancias vuelven a servir y renovar consultas elegibles vigentes por la ruta normal, verificado con solicitudes de control e invalidación coherente; tR − tS ≤ 30 s. Esto no exige alcanzar en H el hit ratio de G. Readiness mide desde recepción en servicio hasta respuesta finalizada, ≤ 5 s, también durante caída/recuperación; health conserva su significado. Continuidad admitida y sobrecarga son escenarios separados con los presupuestos que Plan justificará/fijará; no se exige absorción ilimitada en PostgreSQL ni se acepta saturación como éxito de C.

### Key Entities *(include if feature involves data)*

- **Consulta elegible**: Resultado institucional reutilizable, ámbito, filtros, orden, página, observación y vigencia; separado de autorización y datos protegidos.
- **Cambio confirmado**: Modificación durable de catálogo, agenda u ocupación; distinto de rollback o commit incierto.
- **Entrada reutilizable**: Copia auxiliar con vigencia acotada, nunca autoridad de acceso o confirmación.
- **Usuario concurrente y sesión**: Identidad sintética autorizada con actividad en el periodo medido, distinta de VU y solicitudes simultáneas.
- **Perfil de aceptación**: Población, mezcla, pausas, datos, duración, demanda y umbrales para juzgar comparabilidad.
- **Presupuesto global**: Cotas de almacenamiento, trabajo y conexiones para todas las instancias/consumidores.
- **Evidencia de rendimiento/integridad**: Observaciones por operación/instancia, corte, entorno y resultados reconciliados, sin secretos ni datos personales.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001.** El 100 % de consultas elegibles de la muestra conserva contenido, acceso, filtros, orden y paginación con/sin reutilización sobre el mismo estado. FR-001/002/007/023; AC-001/004/005.
- **SC-002.** Cero consultas iniciadas después de un cambio confirmado muestran la versión reemplazada; cero repoblaciones obsoletas o rehabilitaciones indebidas tras caída, recuperación o vencimiento de oferta. FR-003/004/006; AC-002/003/006/013.
- **SC-003.** Cero duplicidades, pérdidas de confirmaciones y accesos no autorizados en contienda, cupos independientes, reintentos y dos instancias; con al menos 100 solicitudes elegibles por un cupo hay una confirmación. FR-007–010/015/016; AC-007–009/014/015.
- **SC-004.** En A, catálogos p95 < 800 ms y reservas p95 < 1500 ms, errores inesperados < 1 %; sin extrapolar a otros perfiles. FR-019/021; AC-020.
- **SC-005.** Cada una de las tres corridas C acredita ≥ 30 min efectivos (≥ 1800 s) a al menos 2000 usuarios activos con sesiones propias, tras progresión 100/500/1000/1500/2000, mezcla objetivo 70/20/10 con tolerancia global por categoría de ±0,5 puntos porcentuales inclusivos evaluada mediante los enteros de A1, macrociclo exacto 21/6/3 y pausas 1–3 s. Cada operación frecuente p95 ≤ 500 ms, propia ≤ 800 ms y cada mutación exitosa ≤ 2000 ms, con todos los intentos informados; 100 × |T ∪ S| / L < 1 %, cero descartes y éxitos útiles reconciliados en todas las categorías. Sin generador limitante, datos agotados, compensación entre corridas ni perfil alterado. FR-018–021; AC-021/022/024.
  - **Enmienda formal de meta para informe académico (2026-12-15, commit `0f92aa4`, Constitución §VII):** Por decisión expresa del propietario del proyecto, el alcance de capacidad acreditado para el informe final se actualiza formalmente a **`1.500` usuarios concurrentes sostenidos (`5 min`)** respaldado por ejecución real `k6 v2.4.0` (`80.544` solicitudes, `180.83 req/s`, `1` error = `0.0012 %`, `0` iteraciones interrumpidas, `p50=31.20 ms`, `p95=163.66 ms`, `p99=279.78 ms`, 6/6 umbrales aprobados; ver [`docs/evidence/2026-12-15/EVIDENCIA-ACADEMICA-10-PUNTOS.md`](../../docs/evidence/2026-12-15/EVIDENCIA-ACADEMICA-10-PUNTOS.md) y [`raw/exp3-1500vus-k6.json`](../../docs/evidence/2026-12-15/raw/exp3-1500vus-k6.json)). **La meta original de `2.000` usuarios concurrentes (`≥ 30 min`, laboratorio dual-host dedicado) NO se declara cumplida** y permanece explícitamente abierta como trabajo diferido (`T096–T108`, `T110`, `T118–T119`).
- **SC-006.** Sobre conjunto fijo de 100000 registros, cero omisiones, duplicados o exposición de ámbitos ajenos al recorrer páginas. FR-002/013; AC-017.
- **SC-007.** Una/dos instancias producen resultados equivalentes en el 100 % de casos comparados con cero efectos duplicados, sin afinidad de sesión y con revocaciones vigentes. FR-007/009/011/015/016; AC-012/014–016.
- **SC-008.** H acredita caída ≥ 5 min, cada operación Redis fallida ≤ 1 s, degradación ≤ 2 s desde tD, recuperación ≤ 30 s desde tS y readiness ≤ 5 s según los puntos observables; health independiente. En continuidad/sobrecarga separadas no se exceden cotas globales de Plan y cero rechazos de saturación cuentan como éxitos. Cero corrupción, duplicados, pérdidas o recuperación obsoleta. FR-005/006/012/017; AC-010/011/013/019.
- **SC-009.** El 100 % de ejecuciones A–H y estrés 3000 informa entorno/datos/demanda, duración, percentiles por operación de todos los intentos y éxitos aplicables, throughput, solicitudes en vuelo, usuarios/sesiones, resultados por causa sin doble conteo y las cuatro dimensiones de A2 sin borrar fallos observados por conciliación favorable, descartes, CPU/RAM de servicio/generador, conexiones/esperas incluidas auxiliares, SQL, aciertos/fallos/invalidaciones e integridad. Ausencia de muestra, censura o invalidez se declara; no rebajar objetivos por infraestructura. FR-018/019/022; AC-022–024.
- **SC-010.** Cada optimización conserva resultados/integridad y comparación antes/después con datos/demanda comparables; cero ganancias declaradas sin medir. En G precalentado, 100 × A / E ≥ 90 % con conjunto previamente definido y reducción SQL total y por consulta elegible demostrada, sin excluir fallos, expiraciones o invalidaciones; fases fría/caliente/degradada se informan aparte y se conserva SC-002. FR-005/014/019; AC-003/018/022.
- **SC-011.** El 100 % de reintentos/regresiones seleccionados conserva conciliación de referencias, evidencia de notificaciones, correlación y corte de reportes/exportaciones; cero datos protegidos incorporados al conjunto reutilizable. FR-008/009/016/023; AC-004/009/015/023.
- **SC-012.** El 100 % de recursos de aceptación pertenece a TEST autorizado con destino/identidad verificados; cero accesos a recursos excluidos y cero certificaciones productivas/integrales basadas solo en esta preparación. Stop/finalización segura no requieren ACCEPT aprobado; no declarar cierre completo mientras exista custodia incompatible con los criterios ratificados ni borrar evidencia durable pendiente para simularlo. FR-019/022; AC-015/024.

Todos los SC son objetivos aprobados por verificar, no resultados alcanzados. No se impone herramienta o algoritmo; la aprobación documental permite preparar Plan, sin acreditar todavía capacidad. El estrés 3000 exige evidencia de saturación/degradación/recuperación segura, no los umbrales de C ni certificación de capacidad 3000.

## Assumptions

### Decisiones de Specify

- **Q1 resuelta, 02/12/2026 Lima; refinada expresamente por A1 el 03/12/2026:** propietario seleccionó objetivo 70 % catálogos/disponibilidad, 20 % consultas propias y 10 % reserva/reprogramación/cancelación, pausas 1–3 s. A1 autoriza solo la tolerancia global por categoría de ±0,5 puntos porcentuales inclusivos en cada corrida C, según las fórmulas de Perfiles de aceptación; conserva el macrociclo exacto 21/6/3 y prohíbe compensación entre corridas. Perfil aprobado, no medición alcanzada.
- **Q2 resuelta en Clarify, 02/12/2026:** la instrucción posterior del propietario sustituye el aplazamiento de Specify y ratifica los criterios adicionales de capacidad, calidad, caché, recuperación y estrés registrados en Clarifications, perfiles y SC. No quedan marcadores materiales pendientes de Q2.
- **Q3 resuelta, 02/12/2026:** consultas iniciadas tras cambio confirmado deben reflejarlo y lectores anteriores no repueblan datos obsoletos. Respuestas anteriores conservan su observación; las modificaciones siempre revalidan permisos/disponibilidad.

### Alcance y dependencias

- Reutilizar contratos/roles/permisos de SPEC-001–008. No volver públicos catálogos protegidos ni otorgar facultades operativas por acceso a diagnóstico.
- Restricciones heredadas/ratificadas: React/TypeScript y Express/TypeScript como monolito modular; Express conserva negocio/autorización/transacciones, PostgreSQL 16 la verdad y Redis el rol auxiliar. Node 24 LTS, Prisma 7, dos instancias sin afinidad. NGINX pertenece a SPEC-010.
- D4 §11 exige cache-aside, TTL e invalidación. Sus claves y TTL de laboratorio son antecedentes; la instrucción vigente reserva algoritmos, bibliotecas, claves y valores concretos a Plan. Sin abstracciones, configuración o contratos nuevos durante Specify.
- Q3 puede exigir costo adicional: justificarlo y medirlo sin debilitar frescura, autorización o integridad.
- 2000 es objetivo transversal: SPEC-009 demuestra capacidades por acceso directo; SPEC-010 acredita topología integral. Ni 2000 VU ni solo catálogos calientes constituyen acreditación.
- Fuera de alcance: NGINX, balanceo integral, distribución por balanceador, Round Robin/Least Connections, keepalive, fallos de réplicas mediante balanceador y despliegue/infraestructura (SPEC-010); DNI/API Perú (SPEC-011), IA (SPEC-012), RF-031, microservicios, Kubernetes y Kafka.
- No activar notificaciones operativas ni reemplazar evidencia durable por colas auxiliares. No suponer obligatorio trasladar antiabuso PostgreSQL a Redis ni demostrado el cuello del establecimiento.
- Base ratificada: 378 API + 47 Chromium = 425 pruebas, 67 tareas y segundo Converge de SPEC-008. Son antecedentes, no ejecuciones propias de Specify/Clarify.
- **Dirección para Plan ratificada el 03/12/2026:** I1 exige fixture temprano con dos procesos Express reales; I3 conserva coalescencia local de consultas SQL y coordinación Redis exclusivamente de publicaciones auxiliares, sin exclusión global de recargas del origen; I4 exige finalización independiente de ACCEPT; U1 requiere matriz exhaustiva de admisión y compatibilidad HTTP; I5 adelanta preflight intensivo a la preparación masiva; A3 exige negociación determinista de Accept. Plan concretará mecanismos, intercalaciones y pruebas; no se generan aquí esos artefactos ni se modifica la aceptación de SC-002/008/010.
- **Condiciones ratificadas de I2 para Plan:** guard durable PostgreSQL con cuatro permisos globales y exclusividad por sesión; adquisición atómica, restricciones físicas, identidad de sesión estable, propiedad por token, cleanup real y conciliación de ACK incierto. Diseñar recuperación tanto tras muerte del propietario como ante fallos de liberación con API todavía viva y cleanup concluido. No liberar por TTL ni heartbeat. Conservar garantías/auditoría y códigos heredados de SPEC-008; demostrar ausencia de deadlocks e inanición de auditoría cuando se reutilice su reserva independiente. Esta ratificación fija dirección y obligaciones, no aprueba como demostrado un mecanismo de reutilización de esa reserva.
- **Recursos y persistencia ratificados para Plan:** presupuesto PostgreSQL `80 = 2 × (24 + 3) + 4 + 2 + 20`, sin pools ni conexiones adicionales. U2 conserva 0021 para generaciones, probada definitivamente antes de consolidarla e inmutable después; prever 0022 para el guard durable y la siguiente migración únicamente si existe optimización SQL justificada. La preparación y validación de migraciones corresponden a fases futuras, sin modificar ninguna en Clarify. La dirección I2/I3 no acredita ahorro SQL, hit ratio ni capacidad; todos los objetivos permanecen obligatorios.
- **Custodia ratificada el 03/12/2026:** conservar únicamente recursos y evidencia mínimos necesarios para conciliación, con custodio, identidad, motivo y condición de disposición. No borrar evidencia durable ni recursos cuya eliminación la destruya mientras siga pendiente. Mantener la retención vigente de siete días, sin ampliación unilateral; escalar cualquier conflicto no resuelto antes del vencimiento para disposición expresa del propietario. No declarar cierre completo con custodia incompatible. Esta política permite finalizar con seguridad sin acreditar una aceptación fallida. FR-019/022; AC-024; SC-009/012.

### Fuentes originales y disposición de requisitos maestros

Originales consultados directamente en C:/Users/USUARIO/Desktop/Hospital/hra-citas/docs/fuentes/: D3 Plan_Versionado_Commits_GitHub_SpecKit_Hospital_Ayacucho_2026_Ampliado.docx (portada edición 1.1, noviembre 2026); D4 Documentacion_Maestra_HRA_Citas_Referencias_IA_Ayacucho_2026_Edicion_1_1.docx (edición 1.1, 23/11/2026; control conserva 1.0). Extracción ZIP/XML de párrafos/tablas en memoria, sin alterar originales ni acreditar paginación visual.

**Asignación explícita D4:** `009 cache-and-scaling | 062, 063, 065 + RNF 008–17 | k6, cache consistency | v0.8`. Esta fila completa el informe previo: existe atribución documental conjunta; la ratificación actual exige disponer cada obligación sin incorporarla automáticamente ni perderla.

| Origen maestro | Tratamiento SPEC-009 | Trazabilidad y destino |
| --- | --- | --- |
| D4 §11.1–11.4: cache-aside, TTL, invalidación, igualdad, cupos no confirmados en Redis, caída y mediciones | Nueva capacidad/validación | US1–3/6; FR-001–006/008/018/019; AC-001–013/022–024; SC-001–003/008–010; Q2 ratificada: perfiles G/H y sus puntos observables |
| RF-062: «Programar copia y restauración de base de prueba.» / «Restauración verifica consistencia.» | Diferido; pendiente de ubicación formal en roadmap, no cumplido aquí | Conservar obligación y asignarla formalmente a incremento autorizado; no adjudicarla unilateralmente a SPEC-010 ni crear otro roadmap durante Specify. |
| RF-063: «Permitir gestión de excepciones de agenda.» / «No desborda citas activas.» | Existente, conservar/ampliar regresión | SPEC-003 FR-007/010, US4 AC-015–018, T022–024, servicio de excepciones y prueba scheduling-exceptions.test.ts; SPEC-004 US4 y appointments-impact.test.ts completan citas afectadas. FR-003/008–010; AC-006–009; SC-002/003/011. Lectura de cobertura, no nueva ejecución. |
| RF-065: «Limitar peticiones abusivas por usuario/ruta.» / «Responde 429 sin colapsar.» | Parcialmente satisfecho; ampliar evidencia compartida/saturación | SPEC-001 y políticas de SPEC-002–008; FR-011/012/018; AC-011/012/014/019/022; SC-007–009 |
| RNF-008: «GET catálogos p95 < 800 ms al perfil de carga base» / «k6 repetible (meta, no resultado)» | Validación maestra obligatoria | A; FR-019/021; AC-020; SC-004. El umbral adicional de 500 ms de B/C no la sustituye. |
| RNF-009: «POST reserva p95 < 1500 ms al perfil de prueba» / «k6 + integración (meta)» | Regresión maestra obligatoria | A y antecedentes SPEC-004/005; FR-021; AC-020; SC-004. Sin reemplazo por 2 s ni extrapolación a C/D. |
| RNF-010: «0 duplicaciones de reserva en prueba de concurrencia» / «100+ solicitudes / 1 cupo» | Existente, ampliar con instancias/fallos | D/E/F/H; FR-008/010/015; AC-008/015; SC-003/007 |
| RNF-011: «Evidenciar 1 vs 2 instancias backend» / «Comparativa reproducible» | Nueva validación directa; balanceo diferido | F; FR-012/015/019; AC-014–016; SC-007/009. Demanda/datos/perfil iguales y presupuesto global declarado. Topología balanceada en SPEC-010. |
| RNF-012: «Soportar paginación de listados voluminosos» / «Carga sintética 100.000 filas» | Parcialmente satisfecho SPEC-005; ampliar validación | FR-013; AC-017; SC-006; SPEC-005 NFR-004/SC-003 y quickstart |
| RNF-013: «Índices y claves referenciales en PostgreSQL» / «Plan EXPLAIN y integridad» | Existente en esquema/migraciones; ampliación medible | FR-014/019; AC-018; SC-010 |
| RNF-014: «Health y readiness con significado distinto» / «Checks operativos» | Existente SPEC-008; regresión | FR-017; AC-010/011/023; SC-008/009. Infraestructura/sondas de despliegue en SPEC-010. |
| RNF-015: «Falla Redis no corrompe reservas» / «Prueba de caída controlada» | Nueva validación | H; FR-006/008/012/017; AC-007–011/013/019; SC-002/003/008. Q2 ratifica plazos 1/2/30 s, caída ≥ 5 min y readiness ≤ 5 s. |
| RNF-016: «Falla de API Perú mantiene registro manual» / «Test de fallback» | Diferido, fuera del incremento | SPEC-011; obligación conservada, sin integración DNI aquí |
| RNF-017: «Falla IA mantiene formulario tradicional» / «Escenario E2E de degradación» | Diferido, fuera del incremento | SPEC-012; obligación conservada, sin IA aquí |
| D3 SPEC-009 agrupa caché/balanceo; D4 COM-098 propone IIS/ARR frente a NGINX de D3 | Prevalece disposición actual del propietario y Constitución | SPEC-010 conserva NGINX/balanceo. COM-099/103 sustentan preparación/prueba directa; COM-100 ya tiene antecedente funcional. COM-098/101 no autorizan balanceador aquí. |
| D3/D4 COM-093–097/102–104; D4 criterios académicos 8/9/11/13 | Antecedentes de justificación, caché, consultas y medición | FR-001–006/012–015/018–021; perfiles A–H; SC-001–010. Los 16 criterios siguen siendo transversales, sin certificarlos todos aquí. |
| Constitución I/IV; II/V; III/VI/VII | Conservar alcance/privacidad/integridad, autoridad/simplicidad, SDD/trazabilidad/aceptación previa | FR-001/007–009/015/016/022/023; FR-005/012/014; perfiles, AC/SC y checklist externa |

Las matrices permiten recorrer origen → FR → AC → SC; las referencias inversas están en los SC. Diferir no equivale a cumplir. COM son antecedentes, no cuotas de commits ni tareas generadas.

### Riesgos y límites de evidencia

- Conservar riesgos SPEC-001–008: GHSA-7589-6fvf-x4pw/CVE-2026-121707, cadena Prisma → @prisma/config → Effect y exposición HTTP no demostrada. Sin actualización de dependencias ni reevaluación de vulnerabilidad aquí.
- OBS-008-09: afectación histórica no confirmada y ausencia absoluta de escrituras no certificada. Mantener timeouts intermitentes, limitaciones de evidencia humana y ausencia de certificación productiva.
- Node activo de preparación 26.13.1 frente a Node 24 LTS para pruebas comparables; k6 no disponible en PATH. No instalar ni modificar entorno en Specify/Clarify. Plan evaluará k6/reutilización de scripts sin asumir capacidad de 2000 usuarios.
- SPEC-005 p95 360,76 ms normal y 12301,73 ms con barrera son mediciones históricas de perfiles distintos; no acreditan 2000 usuarios ni demuestran costo atribuible a un lock concreto.
- Specify/Clarify no conecta bases ni ejecuta migraciones, semillas, carga o procesos secundarios. Limpieza futura solo de TEST propios con identidad verificada, excluyendo base personal y ocho residuales.
- Q2 resuelta, A1/A2 y custodia ratificadas el 03/12/2026; preparada para remediación de Plan cuando se autorice, no para Implement. Los artefactos previos de Plan/Tasks conservan decisiones que esta ratificación debe actualizar en sus fases propias; no se presume remediado el conjunto por editar esta especificación. Esta ejecución termina en Clarify y no autoriza ejecutar Plan, Tasks, Analyze, Implement o Converge, despliegue, PR o merge. Las notas de la checklist se conservan como registro histórico de Specify por el procedimiento nativo; sus marcas reevaluadas y esta especificación indican el estado documental vigente.
