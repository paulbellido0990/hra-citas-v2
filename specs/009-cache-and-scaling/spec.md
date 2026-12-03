# Feature Specification: SPEC-009 — Shared Cache, Performance and Scaling

**Feature Branch**: `009-cache-and-scaling`

**Created**: 2026-12-02 (America/Lima)

**Status**: Draft. Specify con Q1/Q3 resueltas; Q2 difiere la ratificación de criterios adicionales a Clarify. No listo para Plan.

**Input**: Ratificación del informe de preparación y autorización exclusiva de Specify. Base integrada `67021c71087c928bdde98060acc15947a4ddfd34`, SPEC-001–008, antecedente de regresión de 378 API + 47 Chromium, Constitución v1.0.0 y Spec Kit 1.4.5.dev0. Objetivo mínimo transversal de 2000 usuarios concurrentes: validación directa aquí, acreditación integral con balanceador e infraestructura en SPEC-010. Sin ejecutar fases posteriores, carga o cambios ejecutables.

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

1. **AC-010.** **Given** caché lenta o caída y capacidad de persistencia disponible, **When** se consulta o reserva, **Then** continúan operaciones esenciales desde la fuente vigente con degradación observable, sin fallar una reserva exclusivamente por una entrada incorrecta.
2. **AC-011.** **Given** demanda superior a los límites declarados o dependencia indisponible, **When** se excede la capacidad admitida, **Then** hay rechazo explícito y espera acotada, sin colas o conexiones ilimitadas. El rechazo no es éxito funcional y no se pierde una operación confirmada.
3. **AC-012.** **Given** peticiones abusivas del mismo usuario/ruta alternadas entre instancias, **When** alcanzan el límite vigente, **Then** reciben 429 coherentemente, sin eludir el control cambiando de instancia; distinguir abuso, saturación y negativa de seguridad.
4. **AC-013.** **Given** cambios durante caída o invalidación fallida, **When** se recupera la caché, **Then** consultas posteriores no resucitan datos previos y vuelve la atención admitida; la evidencia distingue caída, degradación y recuperación.

---

### User Story 4 - Continuar trámites con dos instancias (Priority: P1)

Como paciente o personal del HRA, quiero continuar mi sesión y trámites aunque solicitudes sucesivas sean atendidas por instancias distintas.

**Why this priority**: La preparación horizontal debe preservar autorización y efectos sin afinidad de sesión.

**Independent Test**: Enviar directamente consultas y operaciones alternadas a una y dos instancias; ejecutar revocaciones, reintentos y ciclos auxiliares concurrentes.

**Acceptance Scenarios**:

1. **AC-014.** **Given** una sesión vigente, **When** sus solicitudes alternan entre instancias, **Then** conserva acceso equivalente; revocar sesión, rol, MFA o concesión produce las negativas vigentes en ambas, incluidos reintentos.
2. **AC-015.** **Given** dos instancias con trabajo auxiliar concurrente, **When** procesan conciliación y notificaciones sintéticas autorizadas, **Then** no duplican efectos y conservan garantías y evidencia durable de SPEC-007. La prueba no habilita notificaciones operativas ni el laboratorio humano retirado.
3. **AC-016.** **Given** datos y demanda total iguales, **When** se compara una instancia con dos por acceso directo, **Then** se documentan equivalencia, latencias, throughput, errores y consumo global, sin duplicar silenciosamente el presupuesto de conexiones ni acreditar distribución por balanceador.

---

### User Story 5 - Recorrer listados extensos sin impedir otros trámites (Priority: P2)

Como personal autorizado, quiero recorrer listados voluminosos sin omisiones ni datos ajenos mientras otros usuarios continúan sus trámites.

**Why this priority**: Optimizar consultas debe conservar filtros y límites y sustentarse en evidencia.

**Independent Test**: Recorrer 100000 referencias sintéticas con filtros y cursores existentes, cotejar un conjunto fijo con oráculo independiente y comparar consultas y esperas bajo actividad concurrente.

**Acceptance Scenarios**:

1. **AC-017.** **Given** 100000 registros y un conjunto fijo autorizado, **When** se recorren todas sus páginas, **Then** cada registro esperado aparece una vez, en orden contractual y sin datos ajenos. Cursores inválidos o cruzados conservan sus rechazos; no se promete instantánea entre páginas si el contrato no la ofrece.
2. **AC-018.** **Given** un candidato de optimización y datos comparables, **When** se evalúa el cambio, **Then** conserva resultados e integridad y presenta planes de consulta, cantidad de consultas, latencias y recursos antes/después. Un bloqueo del código no se declara cuello demostrado sin medir sus esperas y contribución al tiempo.
3. **AC-019.** **Given** dos instancias, trabajo auxiliar y caché caída, **When** aumenta la carga, **Then** el consumo permanece dentro de presupuestos globales declarados antes de probar, incluyendo pools y conexiones dedicadas; al retirar sobrecarga se liberan esperas y vuelve la atención admitida sin desactivar controles.

---

### User Story 6 - Evaluar capacidad con evidencia autorizada (Priority: P2)

Como responsable autorizado de operación y evaluación, quiero conocer rendimiento y limitaciones reales para decidir si la preparación permite avanzar a la acreditación integral.

**Why this priority**: Usuarios configurados o mejoras aisladas no demuestran capacidad del servicio.

**Independent Test**: En una fase posterior, ejecutar perfiles A–H con datos sintéticos, contrastar resultados y contadores independientes y revisar evidencia autorizada sin datos sensibles.

**Acceptance Scenarios**:

1. **AC-020.** **Given** el perfil maestro A, **When** se mide sin caché y con ella en condiciones comparables, **Then** catálogos mantienen p95 < 800 ms y reservas p95 < 1500 ms; se conservan conflictos esperados separados de fallos y no se sustituyen umbrales por los de otros perfiles.
2. **AC-021.** **Given** el perfil C de 2000 usuarios concurrentes, **When** se prepare su aceptación, **Then** cada usuario tiene sesión propia y actividad verificable con mezcla 70/20/10 y pausas 1–3 s. Distinguir VU, sesiones activas, solicitudes en vuelo y solicitudes por segundo; no declarar aprobado mientras duración y umbrales sigan pendientes Q2.
3. **AC-022.** **Given** perfiles A–H, **When** se registran mediciones, **Then** cada operación informa p50/p95/p99, throughput, errores técnicos, negativas de seguridad, abuso y saturación separados, iteraciones descartadas, CPU/memoria, conexiones/esperas y consultas de persistencia, aciertos/fallos de caché, degradación, consistencia y efectos duplicados. Sin muestra se indica no aplicable; interrupciones y resultados inciertos se contabilizan aparte.
4. **AC-023.** **Given** observabilidad disponible, **When** se consulta autorizadamente, **Then** declara instancia, periodo, corte y cobertura sin secretos ni datos privados; no concede diagnóstico a cuentas sin permiso. Los percentiles globales no se obtienen promediando percentiles por instancia.
5. **AC-024.** **Given** un informe de capacidad, **When** se revisa, **Then** declara hardware, recursos, datos, mezcla observada, pausas, duración, configuración, revisión de código y capacidad del generador. Usuarios ociosos, pausas artificialmente largas, saturaciones o solo consultas precalentadas no acreditan el mínimo; distingue SPEC-009 directa de SPEC-010 integral.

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

## Requirements *(mandatory)*

### Functional Requirements

| ID | Clase | Obligación verificable | Aceptación |
| --- | --- | --- | --- |
| FR-001 | Nueva | Delimitar consultas elegibles a catálogos institucionales, agendas publicadas y disponibilidad informativa sin datos del paciente. Cada inclusión declara semántica, permisos y vigencia; las restantes conservan tratamiento previo. Sin caché indiscriminada. | AC-001/004/005/023 |
| FR-002 | Nueva | Conservar igualdad semántica con la fuente vigente para el mismo estado: contenido, filtros, total cuando exista, orden y paginación, distinguiendo metadatos de observación. | AC-001/005/017 |
| FR-003 | Nueva | Reflejar cambios confirmados en consultas iniciadas después de confirmarlos en ambas instancias; impedir repoblación obsoleta por lectores anteriores, publicación de rollback o rehabilitación tras invalidación fallida. Q3 ratificada. | AC-002/006/013 |
| FR-004 | Nueva | Aplicar expiración/renovación acotadas; nunca presentar entradas vencidas o inválidas como vigentes. Respetar pérdida temporal de elegibilidad. Antigüedad permitida respeta FR-003 y vigencia de negocio; configuración concreta corresponde a Plan. | AC-003/006/007 |
| FR-005 | Nueva | Acotar almacenamiento/cardinalidad frente a filtros y resultados inexistentes y trabajo concurrente ante expiraciones/ráfagas. Declarar cotas verificables de entradas, memoria, espera y concurrencia antes de aceptar pruebas, sin crecimiento ilimitado ante solicitudes arbitrarias. | AC-003/011/019 |
| FR-006 | Nueva | Continuar operaciones esenciales desde la fuente de verdad al fallar caché dentro de capacidad admitida, limitar sobrecarga transferida y recuperar sin datos obsoletos, con degradación observable. | AC-010/011/013 |
| FR-007 | Conservar | Una copia no concede acceso: revalidar sesión, RBAC, MFA, titularidad y concesiones según contratos previos, incluidas revocaciones y reintentos entre instancias. | AC-004/007/014/023 |
| FR-008 | Conservar | Confirmar reservas mediante validación transaccional vigente; preservar unicidad, idempotencia durable y conciliación de commits inciertos sin duplicar ni perder confirmaciones. | AC-007/008/009 |
| FR-009 | Conservar/ampliar validación | Preservar reprogramaciones/cancelaciones, conciliación de referencias, evidencia de notificaciones, auditoría correlacionada y cortes de reportes/CSV bajo carga y dos instancias. | AC-009/015/023 |
| FR-010 | Ampliar validación | Separar contienda de 100 o más solicitudes por un cupo de reservas independientes. Exigir mediciones antes de cambiar bloqueos y mantener restricciones transaccionales. | AC-008/018 |
| FR-011 | Ampliar validación | Conservar RF-065 con control coherente por usuario/ruta entre instancias y 429 ante abuso. Evaluar el mecanismo compartido existente sin exigir trasladarlo a caché. | AC-012/014 |
| FR-012 | Nueva | Declarar presupuesto global de recursos/conexiones para instancias, pools y consumidores auxiliares; mantener admisión y espera acotadas y recuperación sin eludir autorización. | AC-011/016/019 |
| FR-013 | Ampliar validación | Conservar paginación y permisos sobre 100000 filas; verificar completitud, unicidad, orden y filtros en conjunto fijo sin ampliar contratos de instantánea. | AC-017 |
| FR-014 | Ampliar | Justificar optimización de consultas/índices con planes EXPLAIN, integridad y comparación antes/después, sin introducir cambios carentes de beneficio medido o necesidad demostrada. | AC-018 |
| FR-015 | Nueva | Mantener equivalencia funcional de una/dos instancias sin afinidad; comprobar coordinación necesaria, revocaciones y ausencia de efectos duplicados. | AC-014/015/016 |
| FR-016 | Conservar/ampliar validación | Preservar garantías durables de workers y conciliación en dos instancias, sin activar envíos operativos, colas nuevas o notificaciones reales. | AC-009/015 |
| FR-017 | Conservar | Mantener distinción health/readiness, tiempos y controles vigentes; una copia no acredita capacidad de confirmar transacciones con persistencia caída. | AC-010/011/023 |
| FR-018 | Ampliar | Producir observabilidad autorizada por operación/instancia con ventana y corte; medir AC-022 y separar éxito, conflicto, negativa de seguridad, abuso, saturación, error técnico y resultado incierto. | AC-022/023 |
| FR-019 | Nueva | Exigir perfiles reproducibles A–H y comparación sin caché/fría/caliente con revisión, datos, recursos y demanda comparables; declarar diferencias y límites del generador, reconciliando resultados independientemente. | AC-018/020/022/024 |
| FR-020 | Nueva | Acreditar directamente al menos 2000 usuarios concurrentes mediante sesiones y actividad del perfil C ratificado; no equiparar VU con solicitudes/s ni contar saturación como atención exitosa. Aprobación de capacidad condicionada a Q2. | AC-021/024 |
| FR-021 | Conservar | Preservar umbrales maestros en sus perfiles A/D; no reemplazar reserva < 1500 ms por 2 s ni imponerla automáticamente a contienda o carga mixta C. | AC-008/020/021 |
| FR-022 | Conservar | Usar solo TEST sintético aislado. Verificar destino, identidad y propietario antes de migraciones, semillas, pruebas o procesos secundarios. Redis TEST exclusivo y limpieza de recursos propios. Excluir base personal, ocho TEST residuales y laboratorio humano retirado. | AC-010/015/024 |
| FR-023 | Conservar | Excluir de caché de este incremento credenciales, tokens, sellos, contactos, referencias privadas y datos personales. Sin secretos, permisos nuevos implícitos ni ampliación del dominio HRA; preservar accesibilidad vigente. | AC-004/009/023 |

Las clases describen el trabajo, no su ejecución. «Conservar» exige regresión y «ampliar validación» evidencia adicional. Plan determinará y justificará presupuestos técnicos de FR-005/012; esta especificación no prescribe algoritmos, claves, bibliotecas ni TTL concretos.

### Perfiles de aceptación y decisiones pendientes

| Perfil | Población y propósito | Salida |
| --- | --- | --- |
| A — Línea base maestra | D4 §13.2: 10 VU durante 3 min. Reserva conserva protocolo histórico: 30 s a 1 VU, separación 5 s, 3 min a 10 VU y pausas 1,25 s, oferta suficiente, sin barrera/reintentos. Catálogos se miden aparte declarando su ritmo. | Sin/con caché comparables; catálogos p95 < 800 ms, reserva p95 < 1500 ms, errores inesperados < 1 % de D4 §13.3 y cero conflictos por agotamiento artificial en reserva normal. |
| B — Navegación | Catálogos/oferta y filtros representativos HRA; no sustituye carga mixta. | Medir por operación; p95 ≤ 500 ms sigue siendo propuesta Q2. |
| C — Mixto objetivo | Mínimo 2000 usuarios concurrentes con sesión propia/actividad. Q1: 70 % catálogos/disponibilidad, 20 % consultas propias, 10 % reserva/reprogramación/cancelación; pausas 1–3 s. | Mezcla observada sobre solicitudes de negocio, sin contar autenticación/sondas en esos porcentajes; duración y criterios adicionales pendientes Q2. |
| D — Contienda | 100+ solicitudes válidas elegibles por un cupo, sincronización observable sin reintentos que alteren conteo inicial. | Una confirmación, resto conflicto de cupo, cero duplicidades. Medir esperas/latencias aparte; idempotencia con reintentos se prueba separadamente. |
| E — Cupos independientes | Usuarios válidos, destinos distintos y oferta suficiente. | Cero duplicidades/pérdidas/accesos indebidos; medir confirmaciones, latencias y esperas sin asumir cuello del establecimiento. |
| F — Una/dos instancias | Acceso directo con datos y demanda total iguales; sesiones/reintentos alternados. | RNF-011: equivalencia y comparación de rendimiento/recursos; sin acreditar distribución balanceada. |
| G — Fría/caliente | Mismas consultas elegibles y datos; controlar estado inicial, expiración, invalidación y repoblación concurrente. | Igualdad y frescura Q3; medir latencia, consultas, memoria y aciertos. Hit ratio ≥ 90 % precalentado sigue siendo propuesta Q2. |
| H — Caída/recuperación | Caché indisponible/lenta durante consultas/cambios; separar capacidad admitida de sobrecarga. | Degradación acotada, integridad y recuperación sin obsolescencia; diferenciar caída de caché y de persistencia. |

En C se reporta mezcla real total, por instancia y operación. El protocolo posterior declarará reparto dentro de categorías, permisos, duración de sesiones y autenticación inicial/renovaciones con datos suficientes para no disminuir demanda por agotamiento. Cada categoría tendrá actividad observada; usuarios ociosos o pausas fuera de 1–3 s no acreditan el mínimo. Configurar VU no demuestra sesiones útiles, solicitudes en vuelo o capacidad. Si generador, datos o infraestructura limitan la ejecución, informar capacidad no acreditada.

**Q2 pendiente por decisión expresa:** [NEEDS CLARIFICATION: Ratificar o ajustar progresión 100/500/1000/1500/2000, 30 minutos sostenidos a 2000, consultas frecuentes p95 ≤ 500 ms, fallos técnicos < 1 % en carga objetivo, hit ratio ≥ 90 % en consultas elegibles precalentadas y estrés exploratorio a 3000; completar el umbral de reservas de C y límites temporales de degradación/recuperación H sin sustituir los umbrales maestros A.]

Esos valores siguen siendo propuestas, no requisitos aprobados ni resultados. El mínimo de 2000 y Q1/Q3 sí están ratificados. 3000 es estrés exploratorio propuesto, sin exigir aprobar capacidad a esa carga. No se inventan cifras de rendimiento sostenido o recuperación para cerrar la checklist.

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
- **SC-005.** Atención directa con al menos 2000 usuarios concurrentes activos y sesiones propias, mezcla 70/20/10 y pausas 1–3 s, distinguiendo solicitudes/s, en vuelo y rechazos. Duración/rendimiento sostenido incompletos por Q2: capacidad no aprobable hasta resolverla. FR-020; AC-021/024.
- **SC-006.** Sobre conjunto fijo de 100000 registros, cero omisiones, duplicados o exposición de ámbitos ajenos al recorrer páginas. FR-002/013; AC-017.
- **SC-007.** Una/dos instancias producen resultados equivalentes en el 100 % de casos comparados con cero efectos duplicados, sin afinidad de sesión y con revocaciones vigentes. FR-007/009/011/015/016; AC-012/014–016.
- **SC-008.** En ráfagas/pérdida del auxiliar no se exceden cotas globales declaradas y cero rechazos por saturación cuentan como éxito. Aceptación temporal de degradación/recuperación pendiente Q2. FR-005/006/012/017; AC-010/011/013/019.
- **SC-009.** El 100 % de ejecuciones A–H informa entorno, datos, demanda real, duración, percentiles por operación, throughput, errores por causa, descartes, recursos y límites del generador; ausencia de muestra o invalidez se declara. FR-018/019/022; AC-022–024.
- **SC-010.** Cada optimización conserva resultados/integridad y comparación antes/después con datos/demanda comparables; cero ganancias declaradas sin medir. FR-014/019; AC-018.
- **SC-011.** El 100 % de reintentos/regresiones seleccionados conserva conciliación de referencias, evidencia de notificaciones, correlación y corte de reportes/exportaciones; cero datos protegidos incorporados al conjunto reutilizable. FR-008/009/016/023; AC-004/009/015/023.
- **SC-012.** El 100 % de recursos de aceptación pertenece a TEST autorizado con destino/identidad verificados; cero accesos a recursos excluidos y cero certificaciones productivas/integrales basadas solo en esta preparación. FR-019/022; AC-015/024.

SC-005 y la aceptación temporal de SC-008 quedan condicionados a Q2. Son objetivos por verificar, no resultados alcanzados; no imponen herramientas o algoritmos.

## Assumptions

### Decisiones de Specify

- **Q1 resuelta, 02/12/2026 Lima:** propietario seleccionó 70 % catálogos/disponibilidad, 20 % consultas propias y 10 % reserva/reprogramación/cancelación, pausas 1–3 s. Perfil, no medición.
- **Q2 diferida expresamente, 02/12/2026:** «Conservar todos estos valores como propuestas para Clarify; Specify queda como borrador». No se ejecutó la skill Clarify ni se ratificaron cifras por inferencia. Umbrales de reserva en C y recuperación H también requieren concretarse antes de Plan.
- **Q3 resuelta, 02/12/2026:** consultas iniciadas tras cambio confirmado deben reflejarlo y lectores anteriores no repueblan datos obsoletos. Respuestas anteriores conservan su observación; las modificaciones siempre revalidan permisos/disponibilidad.

### Alcance y dependencias

- Reutilizar contratos/roles/permisos de SPEC-001–008. No volver públicos catálogos protegidos ni otorgar facultades operativas por acceso a diagnóstico.
- Restricciones heredadas/ratificadas: React/TypeScript y Express/TypeScript como monolito modular; Express conserva negocio/autorización/transacciones, PostgreSQL 16 la verdad y Redis el rol auxiliar. Node 24 LTS, Prisma 7, dos instancias sin afinidad. NGINX pertenece a SPEC-010.
- D4 §11 exige cache-aside, TTL e invalidación. Sus claves y TTL de laboratorio son antecedentes; la instrucción vigente reserva algoritmos, bibliotecas, claves y valores concretos a Plan. Sin abstracciones, configuración o contratos nuevos durante Specify.
- Q3 puede exigir costo adicional: justificarlo y medirlo sin debilitar frescura, autorización o integridad.
- 2000 es objetivo transversal: SPEC-009 demuestra capacidades por acceso directo; SPEC-010 acredita topología integral. Ni 2000 VU ni solo catálogos calientes constituyen acreditación.
- Fuera de alcance: NGINX, balanceo integral, distribución por balanceador, Round Robin/Least Connections, keepalive, fallos de réplicas mediante balanceador y despliegue/infraestructura (SPEC-010); DNI/API Perú (SPEC-011), IA (SPEC-012), RF-031, microservicios, Kubernetes y Kafka.
- No activar notificaciones operativas ni reemplazar evidencia durable por colas auxiliares. No suponer obligatorio trasladar antiabuso PostgreSQL a Redis ni demostrado el cuello del establecimiento.
- Base ratificada: 378 API + 47 Chromium = 425 pruebas, 67 tareas y segundo Converge de SPEC-008. Son antecedentes, no ejecuciones propias de Specify.

### Fuentes originales y disposición de requisitos maestros

Originales consultados directamente en C:/Users/USUARIO/Desktop/Hospital/hra-citas/docs/fuentes/: D3 Plan_Versionado_Commits_GitHub_SpecKit_Hospital_Ayacucho_2026_Ampliado.docx (portada edición 1.1, noviembre 2026); D4 Documentacion_Maestra_HRA_Citas_Referencias_IA_Ayacucho_2026_Edicion_1_1.docx (edición 1.1, 23/11/2026; control conserva 1.0). Extracción ZIP/XML de párrafos/tablas en memoria, sin alterar originales ni acreditar paginación visual.

**Asignación explícita D4:** `009 cache-and-scaling | 062, 063, 065 + RNF 008–17 | k6, cache consistency | v0.8`. Esta fila completa el informe previo: existe atribución documental conjunta; la ratificación actual exige disponer cada obligación sin incorporarla automáticamente ni perderla.

| Origen maestro | Tratamiento SPEC-009 | Trazabilidad y destino |
| --- | --- | --- |
| D4 §11.1–11.4: cache-aside, TTL, invalidación, igualdad, cupos no confirmados en Redis, caída y mediciones | Nueva capacidad/validación | US1–3/6; FR-001–006/008/018/019; AC-001–013/022–024; SC-001–003/008–010 |
| RF-062: «Programar copia y restauración de base de prueba.» / «Restauración verifica consistencia.» | Diferido; pendiente de ubicación formal en roadmap, no cumplido aquí | Conservar obligación y asignarla formalmente a incremento autorizado; no adjudicarla unilateralmente a SPEC-010 ni crear otro roadmap durante Specify. |
| RF-063: «Permitir gestión de excepciones de agenda.» / «No desborda citas activas.» | Existente, conservar/ampliar regresión | SPEC-003 FR-007/010, US4 AC-015–018, T022–024, servicio de excepciones y prueba scheduling-exceptions.test.ts; SPEC-004 US4 y appointments-impact.test.ts completan citas afectadas. FR-003/008–010; AC-006–009; SC-002/003/011. Lectura de cobertura, no nueva ejecución. |
| RF-065: «Limitar peticiones abusivas por usuario/ruta.» / «Responde 429 sin colapsar.» | Parcialmente satisfecho; ampliar evidencia compartida/saturación | SPEC-001 y políticas de SPEC-002–008; FR-011/012/018; AC-011/012/014/019/022; SC-007–009 |
| RNF-008: «GET catálogos p95 < 800 ms al perfil de carga base» / «k6 repetible (meta, no resultado)» | Validación maestra obligatoria | A; FR-019/021; AC-020; SC-004. 500 ms no la sustituye. |
| RNF-009: «POST reserva p95 < 1500 ms al perfil de prueba» / «k6 + integración (meta)» | Regresión maestra obligatoria | A y antecedentes SPEC-004/005; FR-021; AC-020; SC-004. Sin reemplazo por 2 s ni extrapolación a C/D. |
| RNF-010: «0 duplicaciones de reserva en prueba de concurrencia» / «100+ solicitudes / 1 cupo» | Existente, ampliar con instancias/fallos | D/E/F/H; FR-008/010/015; AC-008/015; SC-003/007 |
| RNF-011: «Evidenciar 1 vs 2 instancias backend» / «Comparativa reproducible» | Nueva validación directa; balanceo diferido | F; FR-015/019; AC-014–016; SC-007/009. Topología balanceada en SPEC-010. |
| RNF-012: «Soportar paginación de listados voluminosos» / «Carga sintética 100.000 filas» | Parcialmente satisfecho SPEC-005; ampliar validación | FR-013; AC-017; SC-006; SPEC-005 NFR-004/SC-003 y quickstart |
| RNF-013: «Índices y claves referenciales en PostgreSQL» / «Plan EXPLAIN y integridad» | Existente en esquema/migraciones; ampliación medible | FR-014/019; AC-018; SC-010 |
| RNF-014: «Health y readiness con significado distinto» / «Checks operativos» | Existente SPEC-008; regresión | FR-017; AC-010/011/023; SC-008/009. Infraestructura/sondas de despliegue en SPEC-010. |
| RNF-015: «Falla Redis no corrompe reservas» / «Prueba de caída controlada» | Nueva validación | H; FR-006/008/012; AC-007–011/013/019; SC-002/003/008 |
| RNF-016: «Falla de API Perú mantiene registro manual» / «Test de fallback» | Diferido, fuera del incremento | SPEC-011; obligación conservada, sin integración DNI aquí |
| RNF-017: «Falla IA mantiene formulario tradicional» / «Escenario E2E de degradación» | Diferido, fuera del incremento | SPEC-012; obligación conservada, sin IA aquí |
| D3 SPEC-009 agrupa caché/balanceo; D4 COM-098 propone IIS/ARR frente a NGINX de D3 | Prevalece disposición actual del propietario y Constitución | SPEC-010 conserva NGINX/balanceo. COM-099/103 sustentan preparación/prueba directa; COM-100 ya tiene antecedente funcional. COM-098/101 no autorizan balanceador aquí. |
| D3/D4 COM-093–097/102–104; D4 criterios académicos 8/9/11/13 | Antecedentes de justificación, caché, consultas y medición | FR-001–006/012–015/018–021; perfiles A–H; SC-001–010. Los 16 criterios siguen siendo transversales, sin certificarlos todos aquí. |
| Constitución I/IV; II/V; III/VI/VII | Conservar alcance/privacidad/integridad, autoridad/simplicidad, SDD/trazabilidad/aceptación previa | FR-001/007–009/015/016/022/023; FR-005/012/014; perfiles, AC/SC y checklist externa |

Las matrices permiten recorrer origen → FR → AC → SC; las referencias inversas están en los SC. Diferir no equivale a cumplir. COM son antecedentes, no cuotas de commits ni tareas generadas.

### Riesgos y límites de evidencia

- Conservar riesgos SPEC-001–008: GHSA-7589-6fvf-x4pw/CVE-2026-121707, cadena Prisma → @prisma/config → Effect y exposición HTTP no demostrada. Sin actualización de dependencias ni reevaluación de vulnerabilidad aquí.
- OBS-008-09: afectación histórica no confirmada y ausencia absoluta de escrituras no certificada. Mantener timeouts intermitentes, limitaciones de evidencia humana y ausencia de certificación productiva.
- Node activo de preparación 26.13.1 frente a Node 24 LTS para pruebas comparables; k6 no disponible en PATH. No instalar ni modificar entorno en Specify. Plan evaluará k6/reutilización de scripts sin asumir capacidad de 2000 usuarios.
- SPEC-005 p95 360,76 ms normal y 12301,73 ms con barrera son mediciones históricas de perfiles distintos; no acreditan 2000 usuarios ni demuestran costo atribuible a un lock concreto.
- Specify no conecta bases ni ejecuta migraciones, semillas, carga o procesos secundarios. Limpieza futura solo de TEST propios con identidad verificada, excluyendo base personal y ocho residuales.
- Q2 impide cerrar aceptación sostenida y tiempos de degradación/recuperación. Borrador preparado para Clarify; no autoriza Plan, implementación, despliegue, PR o merge.
