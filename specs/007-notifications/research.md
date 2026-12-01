# Research: Notificaciones administrativas del HRA — Phase 0 bloqueada

**Fecha**: 2026-12-01 (America/Lima). **Estado**: ERROR por B-007-01; investigación parcial conservada, sin declarar resueltos todos los controles. No habilita Phase 1.

## Evidencia y método

Se consultaron la constitución v1.0.0, AGENTS.md, la skill Plan y la especificación SPEC-007 aprobada, así como artefactos pertinentes de SPEC-001/003/004/005/006, código, esquema Prisma, Compose, dependencias e infraestructura de pruebas/CI. Dos agentes de investigación examinaron concurrencia e integración sin editar archivos. Las rutas siguientes son existentes; las propuestas se distinguen de interfaces implementadas.

| Evidencia del repositorio                                             | Hallazgo comprobado por lectura                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/api/src/modules/patient-portal/notification-consent.service.ts` | optin-v1, VERIFIED_ACCOUNT_EMAIL, versión, historial, default false. updateOwn toma bloqueo de cuenta mediante autorización y después consentimiento FOR UPDATE. isAccountEligibleForFutureNotificationDelivery es una consulta booleana, no frontera de transporte. deliveryActive hoy es false.                                                            |
| `apps/api/src/modules/access-control/transactional-authz.ts`          | authorizeInTransaction bloquea cuentas actor/destino en orden UUID FOR UPDATE, luego sesión y RBAC; verifica permiso y MFA.                                                                                                                                                                                                                                  |
| `apps/api/src/modules/appointments/appointment-transaction.ts`        | runAppointmentTransaction: advisory de operación → cuentas/sesión/RBAC → singleton HRA → autorización de objeto/dominio → mutación, auditoría y recibo en una transacción; maxWait 15 s, timeout 20 s.                                                                                                                                                       |
| `apps/api/src/modules/appointments/booking.service.ts`                | confirmAppointment conserva cita, asignación, ocupación, ticket y evento CONFIRMED dentro de la transacción del llamador.                                                                                                                                                                                                                                    |
| `apps/api/src/modules/appointments/lifecycle.service.ts`              | changeOwnAppointment consolida RESCHEDULED/CANCELLED y asignaciones en su transacción.                                                                                                                                                                                                                                                                       |
| `apps/api/src/modules/appointments/appointment-impact.service.ts`     | registerAppointmentImpacts crea IMPACT_OPENED y evidencia en la transacción de cambio de agenda/recurso.                                                                                                                                                                                                                                                     |
| `apps/api/src/modules/appointments/appointment-impact-sweep.ts`       | sweepAppointmentImpacts toma HRA antes de procesar pacientes; detecta impactos de vencimiento, con effective_at original y recordedAt/detected_at posterior. No añadir bloqueos de cuentas después de HRA sin resolver inversión.                                                                                                                            |
| `apps/api/src/modules/referrals/referral-scheduling.service.ts`       | scheduleReferral persiste intento PENDING antes de la operación final; la transacción final reúne reserva, asociación, consumo de conformidad, evento, recibo y estado COMMITTED. inspectReferralScheduling verifica coherencia. reconcileAttempt puede acreditar NOT_COMMITTED; no es una reserva nueva ni un permiso para inventar asociaciones faltantes. |
| `apps/api/prisma/schema.prisma`                                       | AppointmentEvent.id, kind, fromAssignmentId/toAssignmentId, recordedAt y correlationId dan identidad fuente estable; PatientNotificationConsent y sus eventos son autoridad existente.                                                                                                                                                                       |
| `apps/api/src/shared/delivery/contact-delivery.ts`                    | Nodemailer y pg son conexiones independientes. ContactDeliveryMessage lleva TokenPurpose y verificationToken: no es contrato de aviso administrativo. Tiene validadores de destinatario sintético y host SMTP local. SyntheticOutbox actual sirve a autenticación.                                                                                           |
| `apps/api/src/shared/db/prisma.ts`, `apps/api/src/server.ts`          | Pool pg y PrismaPg separados del transporte. Sweep cada 30 s y drenaje ordenado existentes; no constituyen exclusión distribuida de avisos.                                                                                                                                                                                                                  |
| `docker/docker-compose.yml`, `.github/workflows/ci.yml`               | Mailpit v1.24 y PostgreSQL existentes; CI discrimina documentación/código. No hay gateway de correo con fencing de consentimiento.                                                                                                                                                                                                                           |

Fuentes primarias consultadas: [PostgreSQL 16, bloqueos explícitos](https://www.postgresql.org/docs/16/explicit-locking.html), [Nodemailer, SMTP](https://nodemailer.com/smtp), [Mailpit, API](https://mailpit.axllent.org/docs/api-v1/). PostgreSQL vincula sus bloqueos a transacción/sesión; Nodemailer comunica por SMTP y Mailpit permite consultar mensajes. La incompatibilidad descrita abajo es una inferencia de concurrencia del protocolo y del código, no una cita textual ni una prueba funcional ejecutada. Las opciones de documentación actual no se suponen disponibles en el Mailpit v1.24 instalado sin contrastar versión.

No se consultaron originales D4. Se preservan las citas del auditor y las correcciones ratificadas de COM-086/092 y OBS-007-01–04; no se reabren decisiones de Specify.

## B-007-01: inicio SMTP real y revocación consolidada

**Requisito que no se puede acreditar**: AC-010/SC-001 impide iniciar después de una revocación consolidada; el usuario prohíbe equiparar una autorización persistida con inicio real si queda una carrera. La autorización de Plan exige fallos, reinicios, múltiples procesos y liberación acotada de recursos, sin explicitar una exclusión de fallos independientes de la sesión PostgreSQL.

### Contraejemplo de la alternativa con bloqueos

1. Emisor W toma bloqueos y revalida cuenta, vínculo, consentimiento, contacto y pertinencia. Aún no comienza el envío SMTP.
2. W queda suspendido inmediatamente antes del primer acto real de envío; una marca PREPARED/START_AUTHORIZED ya persistida no significa que ese acto ocurrió.
3. La sesión PostgreSQL de W termina, por ejemplo por terminación de backend o detección de una partición. Se liberan sus bloqueos, mientras el proceso W y su capacidad de contactar SMTP pueden seguir vivos.
4. Otro proceso R adquiere los bloqueos y consolida la revocación.
5. W reanuda y comienza SMTP. Mailpit no valida un fencing token PostgreSQL que lo rechace. El inicio sucede después de la revocación consolidada.

Es una traza lógica revisada, no un experimento ejecutado. No requiere duplicación SMTP ni recepción final: basta un inicio posterior. Una comprobación adicional vuelve a dejar una separación comprobación→acción. Un callback de desconexión o cancelación local no constituye atomicidad con la transacción remota.

### Alternativas evaluadas

| Alternativa                                                                                   | Justificación y límite                                                                                                                                                          | Decisión                                                                     |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Autorizar/registrar STARTED y después enviar                                                  | La marca no demuestra inicio real, y el proceso puede pausarse entre ambos.                                                                                                     | Rechazada como cumplimiento de AC-010.                                       |
| Mantener bloqueo de cuenta/HRA durante inicio SMTP                                            | Serializa los dos órdenes mientras la sesión y sus bloqueos sobreviven. Una pérdida independiente abre la traza descrita. Mantener HRA durante red además retrasa citas ajenas. | Insuficiente para garantía completa; no aprobada.                            |
| Última consulta, watchdog o AbortSignal                                                       | Reduce probabilidad, pero existe separación entre verificación y envío; temporizadores no se ejecutan durante toda suspensión.                                                  | Mitigación, no prueba de seguridad.                                          |
| Lease/fencing solo en PostgreSQL                                                              | El emisor antiguo puede reanudar después de caducar y el SMTP actual no impone ese fencing.                                                                                     | Insuficiente.                                                                |
| Gate durable que impida consolidar revocación hasta reconocer inicio o cancelación del emisor | Tras crash/incertidumbre, liberar por plazo vuelve a permitir un emisor antiguo; no liberar puede impedir revocar indefinidamente.                                              | No cumple simultáneamente seguridad y liberación acotada demostradas.        |
| Outbox transaccional                                                                          | Resuelve captura y recuperabilidad, no coordina el acto externo con revocación.                                                                                                 | Candidata para ARQ-007-01, no solución de B-007-01.                          |
| Transporte con frontera coordinada/fencing real                                               | Debe impedir físicamente que un emisor obsoleto inicie después de revocar; no basta otra consulta del gateway. Requiere demostrar protocolo y revisar alcance.                  | No existe en el repositorio; requiere decisión y autorización, no se adopta. |
| Acotar explícitamente modelo de fallos o revisar criterio de inicio                           | Permitiría estudiar un diseño que declare con precisión sus garantías. Cambia una condición material si la aprobación exige inicio físico ante fallos independientes.           | Requiere ratificación humana; no se altera spec.md aquí.                     |

**Conclusión**: no se ha demostrado una solución compatible con todos los requisitos vigentes usando únicamente los mecanismos actuales. No se afirma que todo protocolo posible sea imposible: el bloqueo es la ausencia de una frontera coordinada justificable dentro del alcance aprobado. No se declara solucionado con un riesgo residual aceptado unilateralmente.

## Evaluación de ARQ-007-01 a ARQ-007-09

Los nueve controles se organizan según los frentes exigidos en la instrucción. Cuando una propuesta depende de B-007-01 permanece candidata, no decisión final ni contrato existente.

### ARQ-007-01 — Captura recuperable y elegibilidad histórica

- **Decisión**: preferir como candidata una captura transaccional PostgreSQL ligada al evento fuente; sin adopción definitiva hasta cerrar el gate.
- **Justificación**: evento e información histórica de elegibilidad deben consolidarse juntos; un envío posterior al commit sin registro durable puede perderse. No usar el estado actual para inferir consentimiento pasado.
- **Alternativas**: correo en la transacción mezcla red y dominio; promesa en memoria pierde trabajo; barrido posterior solo con consentimiento actual produce avisos retroactivos. Barrido de eventos históricos solo sería equivalente con evidencia histórica completa de cuenta, contacto y vínculo, hoy no demostrada para todos los cambios.
- **Riesgos/compromisos**: un fallo de la captura en la misma transacción puede impedir su commit; la independencia exigida es respecto del resultado del transporte, no licencia para perder intención. Para impactos, capturar cuenta tras HRA invierte bloqueos: debe diseñarse una captura histórica consistente sin esa inversión. Un snapshot MVCC por sí solo no prueba el orden de commits concurrentes.
- **Trazabilidad**: FR-002–004/007/011; AC-001–003/009–011/015; SC-001/003–005. Pendiente de diseño integral.

### ARQ-007-02 — Revocación, inicio y orden de bloqueos

- **Decisión**: **BLOQUEADO**, conforme a B-007-01; no redefinir inicio real.
- **Justificación**: orden comprobado advisory → cuentas UUID → sesiones/RBAC → HRA → dominio. Consentimiento bloquea cuenta antes de su fila. Impactos/sweep toman HRA sin cuentas; no añadir cuenta después. El booleano de elegibilidad actual no coordina transporte.
- **Alternativas/riesgos/compromisos**: tabla de B-007-01. Los timeouts de aplicación y transacción no son fencing; mantener el singleton HRA durante SMTP degrada citas de otros titulares. Una espera corta tampoco corrige seguridad tras pérdida de sesión.
- **Trazabilidad**: FR-004/006–010; AC-002/008/010/012–016; SC-001/003–006. Requiere decisión material antes de Phase 1.

### ARQ-007-03 — Identidad lógica y concurrencia

- **Decisión candidata**: identidad por AppointmentEvent.id + titular + tipo de aviso + assignmentId, con unicidad física y evidencia de replay. Recordatorio separado de la confirmación, una vez por asignación elegible.
- **Justificación**: UUID de evento/asignación existentes distinguen nuevo cambio legítimo de reintentos. La captura debe preservar instante original y cuenta destinataria, sin redirigir por un correo posterior.
- **Alternativas**: identidad por solo cita/fecha confunde cambios; clave de petición HTTP no identifica todos los impactos internos.
- **Riesgos/compromisos**: exclusión del procesamiento no equivale a exclusión del transporte tras pérdida del lock. No se fijan restricciones definitivas hasta ARQ-007-02.
- **Trazabilidad**: FR-003/006–007/014–015; AC-005–008/012/015; SC-002–005.

### ARQ-007-04 — Estados, reintentos y evidencia Mailpit

- **Decisión candidata**: distinguir pendiente, preparación autorizada sin inferir inicio físico, aceptación acreditada, rechazo transitorio/permanente, fallo final, supresión, expiración e incertidumbre. Conservar intentos e historia separadamente; ningún estado autoriza reenvío ciego.
- **Justificación**: máximo tres intentos; primer reintento >=1 minuto y segundo >=5 minutos después del fallo previo. Todos subordinados a vigencia y revalidación. Falta de evidencia impide un nuevo inicio.
- **Alternativas**: retry de todo error puede duplicar aceptaciones; equiparar mensaje ausente en Mailpit con rechazo no está justificado. Message-ID/correlación pueden aportar evidencia positiva si se acredita la correspondencia, no prueba negativa por ausencia.
- **Riesgos/compromisos**: timeout/desconexión tras posible envío permanecen inciertos. Aceptación SMTP no demuestra entrega al buzón o lectura. La evidencia de intento no puede fabricarse tras pérdida de la transacción que la contenía.
- **Trazabilidad**: FR-006–009; AC-012–015/020; SC-002/004–005/008. Máquina definitiva pendiente.

### ARQ-007-05 — Integración de los cinco eventos

- **Decisión candidata**: integrar captura en confirmAppointment, changeOwnAppointment, registerAppointmentImpacts y sweepAppointmentImpacts, siempre en la transacción fuente; programación referida solo habilita confirmación tras inspección coherente de cita/asociación/ticket.
- **Justificación**: eventos y asignaciones son fuentes existentes. scheduleReferral ya reúne consolidación final en su transacción; no introducir una reserva nueva en la recuperación. Inspect/reconcile no se sustituyen por inferencias desde el mensaje.
- **Alternativas**: hooks HTTP omiten impacto interno/sweep; enviar desde reserva antes de confirmar la asociación referida comunica un éxito no acreditado.
- **Riesgos/compromisos**: no reiniciar E al conciliar ni usar detected_at como si fuera automáticamente el instante original de un impacto vencido. Resolver tiempo original con la evidencia del evento/impacto, preservando el límite aprobado. Puerto de captura debe evitar dependencias circulares entre citas, referencias, consentimiento y transporte.
- **Trazabilidad**: FR-003–004/011/014–015; AC-001/003/005–008/015; SC-003–005.

### ARQ-007-06 — Seguridad, síntesis y permisos

- **Decisión candidata**: reutilizar autoridad de consentimiento, cuenta/vínculo, MFA y ámbitos existentes; permisos nuevos de consulta operativa y recuperación separados de auditoría, aún sin definir rutas definitivas. Correo genérico, sin cuerpo/destinatario completo en UI operativa o logs.
- **Justificación**: validador sintético y allowlist SMTP local existentes reutilizables; el adaptador de tokens no debe producir avisos administrativos ni compartir su payload con ellos.
- **Alternativas**: acceso por rol sin objeto amplía privilegios; ADMIN_SEGURIDAD no hereda recuperación. Endpoint SMTP arbitrario o dominio configurable real no cumple el entorno DEMO.
- **Riesgos/compromisos**: allowlist local no habilita relay externo; futura validación debe cubrir configuración de Mailpit sin reenvío. Errores normalizados, CSRF e idempotencia en recuperación y denegación uniforme ante objeto ajeno deberán contractualizarse tras resolver gate.
- **Trazabilidad**: FR-001–002/005/010; AC-001–004/009/016/020; SC-001–002/006/008.

### ARQ-007-07 — Tiempo y obsolescencia

- **Decisión conservada**: reloj inyectable con autoridad temporal PostgreSQL tras esperas; referencia America/Lima. Un recordatorio por asignación creada/cambiada >=24 h antes de T, inicio en [T−24 h,T−2 h). Inmediatos expiran min(E+24 h,T); cancelación usa T cancelado. Exactamente 24 h es elegible, T−2 h no.
- **Justificación**: decisiones ratificadas no se rediseñan; recordatorios anteriores invalidados por cambios/cancelaciones/afectaciones incompatibles. Nuevo consentimiento no revive supresiones; cambio de correo no redirige pendientes.
- **Alternativas**: ventanas aproximadas, reiniciar E al recuperar o reutilizar recordatorio anterior contradicen aceptación.
- **Riesgos/compromisos**: revalidación temporal no asegura atomicidad con inicio físico externo. Pruebas antes/en/después de límites son necesarias pero no sustituyen resolución de ARQ-007-02.
- **Trazabilidad**: FR-004/008/014–015; AC-001/005–008/010–015; SC-001/003–005.

### ARQ-007-08 — Procesamiento en monolito y recuperación

- **Decisión candidata**: PostgreSQL como cola durable dentro del monolito, selección concurrente acotada y sin mutex local como única exclusión. SKIP LOCKED es candidato para selección de trabajo, no autorización de transporte.
- **Justificación**: compatible con futuros procesos múltiples sin Redis, brokers ni nuevos servicios. Recuperar trabajo abandonado exige saber si hubo inicio; no basta caducar un lease y reintentar.
- **Alternativas**: timer en memoria como fuente única pierde trabajo; broker nuevo no resuelve por sí mismo el consentimiento ni está autorizado.
- **Riesgos/compromisos**: la exclusión de filas termina con la sesión; un emisor antiguo puede seguir vivo. Recuperación solo segura si aceptación descartada y B-007-01 resuelto. No se aprueba polling, batch o timeout como sustitución de la garantía.
- **Trazabilidad**: FR-003/006–009/011; AC-012–015; SC-002/004–005.

### ARQ-007-09 — Capacidad UI y validación trazable

- **Decisión candidata**: evolucionar conceptualmente deliveryActive de la capacidad real del mecanismo, sin afirmar recepción. Reusar controles del portal; vista operativa mínima accesible sin bandeja del paciente, reportes o exportaciones.
- **Justificación**: teclado, lector, foco y reflujo 320 CSS px; separar aceptación técnica de evaluación humana WCAG/SC-008.
- **Alternativas**: mostrar deliveryActive=true por disponer de consentimiento o crear una bandeja amplía/confunde alcance.
- **Riesgos/compromisos**: revisión humana de cinco participantes con identidades sintéticas sigue pendiente; no hay resultados fabricados. El contrato existente fija deliveryActive=false y requerirá evolución explícita futura, no mutación en Plan de SPEC-006.
- **Trazabilidad**: FR-002/009–015; AC-009–011/016–020; SC-001/005–009.

## Cobertura pendiente de diseño y pruebas futuras

Esta matriz registra cobertura a desarrollar tras levantar el bloqueo; no es tasks.md, ni una lista de pruebas ya ejecutadas, ni trazabilidad de un contrato inexistente.

| FR     | AC                         | SC                     | Verificación futura requerida                                                                                                      |
| ------ | -------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 | AC-001–004                 | SC-001–002             | Transporte DEMO aislado, dominio sintético y cinco mensajes sin contenido prohibido.                                               |
| FR-002 | AC-002/009–011             | SC-001/006             | Opt-in/versionado, ambos órdenes de revocación y ausencia de permisos de terceros.                                                 |
| FR-003 | AC-001–003/012/015         | SC-001/003–005         | Captura atómica, rollback y recuperación sin repetir cita; conciliación positiva/negativa/incierta/tardía.                         |
| FR-004 | AC-002–003/008/010–015     | SC-001/003–005         | Reloj controlado, cuenta/contacto/vínculo/pertinencia y pérdida de sesión antes del inicio real; B-007-01.                         |
| FR-005 | AC-004/016/020             | SC-002/006/008         | Inspección de asunto, cuerpo, enlaces, logs, errores y proyecciones operativas.                                                    |
| FR-006 | AC-012–015/020             | SC-002/004–005         | 100 evaluaciones equivalentes, intentos simultáneos y replays/eventos legítimos diferentes.                                        |
| FR-007 | AC-013–015                 | SC-004–005             | Reinicio y fallo antes/después de captura, inicio y aceptación; evidencia obligatoria.                                             |
| FR-008 | AC-008/013–015             | SC-003–005             | Máximo tres intentos, esperas 1/5 minutos, rechazo conocido y expiración.                                                          |
| FR-009 | AC-014–015/020             | SC-004–005/008         | Respuesta perdida, incertidumbre conservada y ausencia Mailpit sin inferencia negativa.                                            |
| FR-010 | AC-009/016                 | SC-001/006             | RBAC, MFA, objeto/ámbito, anti-enumeración, CSRF, auditoría y autorización antes de replay.                                        |
| FR-011 | AC-003/006–008/011/018/020 | SC-001/003–004/007–008 | Regresión SPEC-001–006; sin efectos de mensajería sobre cita, ticket, referencia o asistencia.                                     |
| FR-012 | AC-019–020                 | SC-009                 | E2E y revisión automatizada/humana WCAG 2.2 AA, teclado, lector y 320 CSS px.                                                      |
| FR-013 | AC-017–018                 | SC-007                 | RF-031 pendiente global sin inscripción, ofertas ni avisos de espera.                                                              |
| FR-014 | AC-001–004/006–008/016/020 | SC-002–003/006/008     | Cinco eventos, destinatario titular exclusivo y privacidad; SC-008: al menos cuatro de cinco participantes comprenden los límites. |
| FR-015 | AC-001/005–008/013–015     | SC-003–005/008         | Límites exactos y nuevas asignaciones, invalidación concurrente, cancelación con T original y conciliación sin reiniciar E.        |

La implementación futura requiere RED → GREEN con reloj y barreras de fallo controladas, integración PostgreSQL real, contratos y E2E, más regresión de las fronteras existentes. No se fijan comandos de suites nuevas aún inexistentes ni se ejecutan fases posteriores.

## Condición original para reanudar (resuelta como autorización de investigación)

La autorización posterior del usuario permite investigar una frontera coordinada sin debilitar garantías. Esa investigación se registra a continuación; no autoriza automáticamente adoptar una sustitución material del transporte. La condición vigente de reanudación es la ratificación concreta propuesta al final.

## Investigación autorizada de alternativas A/B/C — 2026-12-01

**Resultado**: B-007-01 continúa abierto. Se recomienda una modificación explícita y limitada de la semántica de transporte DEMO (alternativa B), pendiente de ratificación. No se adopta ni se modifica Specify. La investigación razonable concluye aquí; no se repiten los controles no afectados.

### Versiones y evidencia adicional

Se contrastaron package-lock.json y metadatos de paquetes locales: Nodemailer 10.6.1, pg 8.23.1; lockfile Prisma Client/PrismaPg 7.10.1, Express 5.3.0 y TypeScript 5.9.3. Compose declara postgres:16-alpine y axllent/mailpit:v1.24: son etiquetas, no evidencia de patch/digest ni de imágenes actualmente ejecutadas. No se iniciaron contenedores ni se modificaron dependencias.

El código instalado de Nodemailer se encuentra en `node_modules/nodemailer/dist/esm/smtp-transport/index.js`: send, AbortSignal, smtp.send y connection.connect son operaciones distintas del cliente PostgreSQL. `node_modules/nodemailer/dist/esm/stream-transport/index.js` genera un stream del mensaje, sin aceptación remota. Se corrigió la búsqueda inicial en la ruta lib/ antigua; no se presenta ese fallo de búsqueda como ausencia del componente.

Fuentes primarias adicionales: [Nodemailer, stream transport](https://nodemailer.com/transports/stream), [Mailpit, SMTP](https://mailpit.axllent.org/docs/configuration/smtp/), [Mailpit, opciones actuales](https://mailpit.axllent.org/docs/configuration/runtime-options/), [PostgreSQL 16, PREPARE TRANSACTION](https://www.postgresql.org/docs/16/sql-prepare-transaction.html), [PostgreSQL 16, cancelación](https://www.postgresql.org/docs/16/libpq-cancel.html) y [PostgreSQL 16, timeouts de sesión](https://www.postgresql.org/docs/16/runtime-config-client.html). La documentación Mailpit actual advierte diferencias con versiones antiguas; no se atribuyen sus opciones posteriores a v1.24. Dos intentos de consultar archivos históricos concretos de v1.24.0 no devolvieron contenido; no se afirma auditoría de ese código ni su equivalencia al tag desplegado. No hay en el adaptador/configuración del repositorio un protocolo PostgreSQL de fencing aplicado por el SMTP.

### Modelo de fallos explícito

Las propuestas se analizan con procesos Express correctos pero suspendibles y reiniciables, sesión PostgreSQL terminable independientemente, conectividad interrumpible, respuestas perdidas y clientes antiguos que pueden reanudar. No se supone que un timeout del cliente detenga un recurso remoto. PostgreSQL es una única autoridad transaccional recuperable con durabilidad normal; no se promete tolerar administradores maliciosos, corrupción de almacenamiento ni dos primarios divergentes. Estas condiciones no excluyen ninguno de los fallos ordinarios exigidos.

La seguridad se exige incluso si un proceso deja de avanzar. El progreso se analiza cuando PostgreSQL vuelve a estar disponible y su servidor puede ejecutar comandos/cancelaciones con planificación justa. Una caída del propio servidor puede impedir temporalmente revocar; no equivale a una revocación ya consolidada violada. No se exige disponibilidad absoluta durante esa caída.

### Propiedades separadas

- **Seguridad S1**: si revocación o inhabilitación consolidó antes del inicio efectivo protegido, no existe inicio autorizado posterior para esa versión. Un cliente antiguo no puede usar una autorización guardada para producir ese efecto.
- **Seguridad S2**: cuenta/contacto exacto/vínculo/consentimiento/pertinencia y plazo se comprueban en el recurso que impone la exclusión, sin copiar autoridad a memoria ni redirigir destinatarios.
- **Seguridad S3**: evidencia obligatoria y resultado material se preservan; respuesta perdida no genera otro efecto aceptado. Nunca se infiere recepción/lectura de aceptación.
- **Progreso P1**: con PostgreSQL disponible y operativo, un emisor muerto no impide indefinidamente consolidar revocación. La recuperación no depende de esperar que ese emisor vuelva.
- **Progreso P2**: trabajo elegible puede recuperarse dentro de su plazo, máximo tres intentos y esperas 1/5 minutos; no es obligación enviar si expiró o no puede descartarse aceptación. No se mantienen operaciones de citas pendientes de SMTP.

### A — Frontera coordinada con SMTP

**Evaluación**: gateway delante de Mailpit con SELECT→envío, token que solo valida el emisor, mutex local, callback de desconexión o lease no cambian el recurso que puede ejecutar SMTP. Un emisor pausado conserva esa capacidad. Auth/TLS prueban credenciales/canal, no serialización con consentimiento PostgreSQL. Ni el adaptador ni la configuración examinados ofrecen un participante transaccional de ese tipo.

**Autorización/inicio**: la autorización puede estar en PostgreSQL; el inicio real continúa en otro proceso/socket. La autoridad de orden no es única. Si se mueve la consulta al gateway, ese gateway se convierte en el emisor obsoleto del contraejemplo original.

**Cancelación**: solicitar o despachar cancelación no prueba que el efecto no ocurrió. Esperar confirmación puede conservar seguridad, pero el servidor que perdió al emisor no dispone de una liberación finita segura si este aún puede volver a enviar. Reintentar o liberar por timeout recupera progreso sacrificando S1.

**Decisión**: no adoptable con los componentes actuales. No se concluye que todo transporte coordinado imaginable sea imposible; se descarta esta composición sin fencing aplicado en la frontera efectiva. La sustitución por un recurso nuevo requiere una prueba propia, no otro chequeo remoto.

### B — Transporte DEMO transaccional como recurso final PostgreSQL

**Qué debe existir realmente**: un adaptador administrativo nuevo, separado de autenticación, que reciba un sobre dirigido exclusivamente al correo sintético verificado y materialice el correo completo RFC 822/MIME genérico con identidad estable, intento, correlación, integridad del contenido y recibo de aceptación. Su objeto persistido es el mensaje aceptado por el recurso final DEMO; no una intención de envío futuro ni una marca SENT. Generar bytes con Nodemailer solo compone el mensaje: no constituye aceptación. La SyntheticOutbox de tokens existente no se reutiliza como si ya cumpliera este contrato.

**Frontera propuesta, sujeta a ratificación**:

1. Intención previa recuperable no implica autorización ni transporte iniciado.
2. Express invoca una operación corta de admisión/materialización en PostgreSQL; la llegada de la solicitud no constituye inicio efectivo autorizado.
3. El recurso adquiere los bloqueos en el orden compatible, revalida elegibilidad y tiempo y comienza efectivamente la materialización del mensaje bajo esos bloqueos. Este es el inicio protegido propuesto, no una autorización persistida con una acción posterior aún ejecutable por Node. La futura instrumentación deberá distinguir ese comienzo de una mera comprobación y no confiar en un timestamp antiguo del cliente.
4. El commit del objeto de correo íntegro junto con su evidencia acredita aceptación durable; inicio y aceptación son hechos distintos y pueden terminar en rollback. No se afirma que el commit ocurra en el instante del inicio.
5. La inspección de ese objeto por herramientas del entorno de validación demuestra contenido/captura, no entrega en un buzón del titular, recepción ni lectura. No se añade una bandeja del paciente, consulta de cuerpos en UI operativa ni exportación del producto.
6. **No hay SMTP posterior para estos avisos**. Si se enviara después a Mailpit, retornaría exactamente B-007-01 en ese nuevo borde. Autenticación conserva su transporte actual intacto.

**Razón de seguridad condicional**: el único recurso que produce el efecto final es PostgreSQL. Revocación y admisión compiten por bloqueos comunes; revocación primero implica nueva lectura revocada y cero materialización autorizada; materialización primero retiene exclusión hasta commit/rollback, antes de que revocación pueda consolidar. Si se termina el backend antes del commit, ese backend no puede después consolidar la operación vieja. El cliente Node reanudado debe abrir otra transacción y revalidar; no conserva un socket SMTP de notificaciones como ruta alternativa. Con commit confirmado antes de revocar, el objeto aceptado ya existe y se conserva como evidencia histórica.

**Respuesta perdida**: si PostgreSQL puede haber aceptado, se mantiene incertidumbre del cliente hasta consultar autoritativamente la misma identidad. La consulta debe resolver la transacción anterior antes de usar ausencia como evidencia; no basta una lectura mientras la operación original sigue abierta. Si existe correo aceptado, recuperar recibo sin otra aceptación. Si se acredita aborto y ausencia estable, puede evaluarse un intento permitido. Con PostgreSQL inaccesible no se decide reenvío.

**Progreso condicional**: operación enteramente en servidor, sin red externa dentro del bloqueo. Un cliente que queda inactivo con transacción abierta requiere límites del lado servidor, incluidos statement_timeout, lock_timeout e idle_in_transaction_session_timeout según corresponda. Esos límites posibilitan abortar sesiones abandonadas; aquí no son demostración de seguridad: la seguridad proviene de que el backend abortado ya no puede consolidar el efecto final. No usar PREPARE TRANSACTION para mantener locks ni gates durables pendientes del cliente. No se promete progreso mientras PostgreSQL mismo esté congelado/inaccesible.

**Tiempo**: el reloj se evalúa en la operación real de admisión, después de adquirir bloqueos, con las ventanas aprobadas. Componer bytes o autorizar antes de la ventana no permite materializar después del límite. El diseño futuro debe instrumentar el comienzo real en el recurso y comprobar suspensión antes/después de esa frontera; un commit posterior al límite no se confunde automáticamente con inicio tardío. No se aprueba aún un esquema de timestamps que sustituya esa demostración.

**Materialidad**: conserva dirección VERIFIED_ACCOUNT_EMAIL, contenido de AC-004, consentimiento y distinciones de AC-020, pero cambia la observación del correo: captura final verificable sin entrega SMTP/Mailpit al titular. No se puede afirmar unilateralmente equivalencia funcional con «recibir correo» de US1/RF-056 o COM-085. Los originales D4 siguen ausentes. Un visor/buzón del paciente para compensarlo violaría la exclusión vigente. Por eso B es propuesta técnicamente razonable condicionada, no cierre aprobado del bloqueo.

### C — Otras composiciones acotadas

| Opción                                                                  | Seguridad y progreso                                                                                                                                                                              | Resultado                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PREPARE TRANSACTION y gate durable                                      | Puede conservar locks tras perder sesión; sin recurso SMTP participante no acredita inicio. Liberar tras fallo permite emisor antiguo; no liberar bloquea revocación.                             | No resuelve simultáneamente S1 y P1; añade coordinador innecesario.                                                                                                                                                                                  |
| SMTP sincrónico dentro del mismo backend PostgreSQL que posee los locks | Podría acoplar vida del emisor y autoridad si no quedan hijos/hilos capaces de enviar al abortar. Exige demostrar cancelación, terminación, fallos, evidencia y límites de red del ejecutor real. | No es imposible en abstracto, pero no existe aquí una extensión/runtime madura seleccionada ni prueba. Agrega red privilegiada en PostgreSQL y cambios de despliegue/superficie de confianza. No se adopta como elección ordinaria de reutilización. |
| COPY TO PROGRAM, proceso hijo o envío después del commit                | Un hijo puede conservar capacidad tras perder el backend; un envío posterior es nuevamente doble frontera.                                                                                        | Traslada el contraejemplo; no aprobado.                                                                                                                                                                                                              |
| Importar a Mailpit o relay tras captura B                               | El nuevo envío puede empezar después de revocar, aunque la captura previa sea correcta.                                                                                                           | Reabre B-007-01; excluido de la propuesta B.                                                                                                                                                                                                         |
| Solo registrar ACCEPTED o componer MIME en memoria                      | No demuestra un efecto final de transporte; puede perder el mensaje y equivale a una simulación de estado.                                                                                        | Rechazado expresamente.                                                                                                                                                                                                                              |

No se añaden brokers, servicios ni dependencias. No se prolonga investigación de implementaciones nuevas sin una elección de alcance: ninguna composición examinada con SMTP existente elimina el emisor obsoleto.

### Secuencias adversariales y evidencia futura

| Caso                                                               | A / C con SMTP independiente                                                    | B, solo si se ratifica el recurso final                                                         |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Revocación consolida antes de tomar locks                          | Necesita otra consulta; sigue expuesto a una pérdida posterior.                 | Operación lee versión revocada y rechaza materialización; verificar ausencia de objeto y causa. |
| Inicio protegido precede a revocación                              | Orden normal verificable mientras sobreviven locks.                             | Verificar barrera en inicio real; revocación espera commit/rollback y conserva orden.           |
| Pausa del cliente, terminación de backend, revocación, reanudación | Contraejemplo original conservado: puede iniciar SMTP después.                  | Transacción vieja es inválida; reconexión debe revalidar y no puede aceptar tras revocación.    |
| Emisor pausado con locks activos                                   | Mantener SMTP bajo lock demora revocación y puede afectar HRA.                  | El servidor puede abortar transacción abandonada; no queda emisor externo con capacidad final.  |
| Commit perdió respuesta y luego reinicio                           | Ausencia Mailpit no prueba no aceptación; incertidumbre sin reenvío.            | Recuperar resultado por identidad tras resolver transacción anterior; no aceptar dos veces.     |
| Pérdida de conectividad PostgreSQL                                 | Detectar desconexión no cancela atómicamente SMTP.                              | Sin acceso al único recurso no hay aceptación nueva; disponibilidad temporalmente reducida.     |
| Caída de PostgreSQL                                                | No se exige revocación disponible durante caída; emisor SMTP aún independiente. | Recuperación normal decide commits; antes de ella mantener incertidumbre.                       |
| Expiración durante espera o suspensión previa al inicio            | Chequeo antiguo no demuestra inicio dentro de ventana.                          | Revalidar al comienzo real de admisión tras locks; probar antes/en/después, sin rejuvenecer E.  |
| Dos réplicas e intención repetida                                  | Locks/leases no impiden emisor SMTP obsoleto.                                   | Unicidad y exclusión en recurso final; clientes reconectados revalidan.                         |

Todas estas secuencias son razonamiento de protocolo, no pruebas PostgreSQL/Mailpit ejecutadas. La prueba conceptual B es condicional al contrato de recurso propuesto; no acredita implementación, límites de rendimiento o comportamiento de una función aún no creada.

### Bloqueos e impacto sobre citas

El orden existente de mutaciones es advisory → cuentas en UUID → sesiones/RBAC → singleton HRA → dominio. La admisión B podría usar cuentas/vínculo antes de HRA y dominio/intención en una transacción breve sin SMTP, pero no se fija una secuencia final de objetos nuevos antes de ratificación. No tomar una intención y después esperar por cuenta/HRA si otra mutación pudiera hacerlo al revés.

Impactos y sweep ya tienen HRA: añadir locks de destinatarios después invertiría ese orden. Su futura captura debe reorganizarse por un protocolo justificado, o aportar evidencia histórica consistente sin bloqueo tardío. El historial de consentimiento no demuestra por sí mismo todos los cambios de contacto/vínculo al instante original. Esto sigue siendo trabajo ordinario de diseño pendiente, no garantía resuelta por B. La captura de evento sigue en la transacción fuente; aceptación del transporte B va en otra transacción. Fallos del transporte no revierten ni repiten cita, asociación, ticket o auditoría de origen.

### Revisión de los nueve controles afectados

| Control    | Resultado de esta continuación                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ARQ-007-01 | Outbox continúa candidata para evento/eligibilidad histórica recuperable; separada del objeto final de correo B. No se modifica autenticación.                     |
| ARQ-007-02 | B elimina condicionalmente al emisor externo obsoleto trasladando el efecto final al recurso PostgreSQL. Requiere ratificación material; B-007-01 sigue abierto.   |
| ARQ-007-03 | Identidad estable sigue válida; una eventual unicidad de captura B no significa entrega externa exactamente una vez.                                               |
| ARQ-007-04 | Separar intención, autorización, inicio real de materialización, aceptación durable y observación. Respuesta perdida queda incierta hasta evidencia autoritativa.  |
| ARQ-007-05 | Integraciones de los cinco eventos y E original siguen vigentes. La propuesta no repite reservas ni cambia conciliación.                                           |
| ARQ-007-06 | Destinatario exacto y privacidad siguen obligatorios; sin cuerpos/direcciones completas en UI operativa. Inspección de pruebas no es bandeja del paciente.         |
| ARQ-007-07 | Ventanas, revalidación y supresión sin cambios; instrumentación temporal real pendiente del diseño.                                                                |
| ARQ-007-08 | B admitiría futuros procesos sin estado mediante un recurso PostgreSQL único; no justifica relay ni leases como prueba de seguridad.                               |
| ARQ-007-09 | deliveryActive deberá describir captura DEMO, si se aprueba; nunca disponibilidad SMTP o recepción. WCAG y SC-008 siguen pendientes, sin fabricar pruebas humanas. |

### Comprobación de las nueve condiciones de aceptación arquitectónica

1. Cero inicios tras revocación: no demostrado para SMTP actual; argumento condicional para B, sin adopción.
2. Revalidación de cuenta/contacto/titularidad/pertinencia: exigida en recurso B; secuencias/contratos definitivos pendientes.
3. Evidencia obligatoria: B exige objeto íntegro y recibo atómicos; un flag no basta.
4. Emisor obsoleto: B no le deja otro recurso final de correo; SMTP independiente sí conserva esa capacidad.
5. Recuperación: B exige resolver resultado autoritativo antes de otro intento; no se infiere fracaso de ausencia temporal.
6. Revocación sin bloqueo indefinido: progreso B condicionado a servidor disponible y mecanismos server-side; no exige disponibilidad durante caída del propio PostgreSQL.
7. Independencia de citas/referencias: aceptación B separada de transacciones fuente; el diseño de captura todavía debe preservar su integridad.
8. Constitución y alcance académico: conceptualmente compatible sin nueva infraestructura, pero cambia semántica de correo y requiere decisión explícita.
9. Sin cambios materiales no ratificados: se conserva spec.md; B sigue propuesta. Por esta condición no se cierra Phase 0 ni B-007-01.

## Propuesta mínima concreta para ratificación humana — pendiente, no aplicada

**Recomendación**: ratificar B como transporte final de captura DEMO de SPEC-007, conservando la garantía estricta sobre su inicio real. Se recomienda esta modificación explícita de alcance antes que debilitar consentimiento o excluir silenciosamente fallos. No se recomienda continuar SMTP con un estado STARTED ficticio.

**Texto actual de alcance (FR-001)**:

> Limitar avisos al HRA, datos sintéticos y canal exclusivo VERIFIED_ACCOUNT_EMAIL, en transporte DEMO controlado sin destinatarios reales ni canales alternativos.

**Texto propuesto de alcance (FR-001, precisión y restricción de transporte)**:

> Limitar avisos al HRA, datos sintéticos y canal exclusivo VERIFIED_ACCOUNT_EMAIL. El transporte administrativo DEMO tiene como efecto final la captura transaccional durable del sobre verificado y del mensaje íntegro en PostgreSQL, con evidencia de aceptación. No utiliza SMTP, relay ni importación posterior a Mailpit para estos avisos. La inspección del artefacto corresponde al entorno de validación, sin bandeja del paciente ni exposición de contenido en la UI operativa. No se modifica el transporte de autenticación. La captura no acredita recepción o lectura del titular.

**Texto actual de US1**:

> Como paciente titular, quiero recibir un aviso de mi cita consolidada en mi correo sintético verificado, únicamente si he consentido, para conocer el resultado sin exponer información médica.

**Texto propuesto de US1**:

> Como paciente titular en el entorno DEMO, quiero que un aviso genérico de mi cita consolidada, dirigido exclusivamente a mi correo sintético verificado, pueda ser aceptado por el transporte transaccional de captura solo si he consentido. La validación académica comprueba ese correo íntegro en el recurso DEMO; los detalles de mi cita se consultan en el portal autenticado. Esta etapa no proporciona entrega SMTP ni buzón del paciente.

**Texto actual de AC-010**:

> Si revocación se consolida antes de autorizar el inicio de un intento, este se suprime. Si el inicio autorizado precede a revocación, queda acreditada la secuencia y se explica que un envío iniciado puede no ser recuperable. Autorización e inicio constituyen una frontera única observable: una comprobación antigua no habilita iniciar después de revocación consolidada. Cada nuevo intento revalida la autoridad vigente.

**Texto propuesto de AC-010**:

> En el transporte DEMO transaccional, si revocación se consolida antes del inicio efectivo de la operación de materialización del correo, el intento se suprime. El inicio efectivo ocurre en el recurso PostgreSQL que impone la exclusión y realiza esa materialización, tras revalidar cuenta, consentimiento/versionado, contacto exacto, vínculo, pertinencia y ventana vigente; no equivale a enviar una solicitud, guardar autorización, componer bytes ni marcar STARTED. Si ese inicio precede a revocación, queda acreditado el orden y la operación puede terminar aceptada o abortada. La aceptación solo se acredita al consolidar el correo íntegro y su evidencia. Una sesión terminada no puede consolidar la operación vieja: todo nuevo intento debe revalidar. No hay un envío SMTP posterior que eluda esta frontera.

**Texto actual de AC-020**:

> Los estados distinguen intención registrada, intento iniciado, aceptación por transporte, supresión, fallo e incertidumbre. Ni titular ni operador ven «recibido», «leído» o «entregado al buzón» solo por aceptación del transporte. Un aviso no reemplaza la consulta autenticada ni garantiza disponibilidad futura.

**Texto propuesto de AC-020**:

> Los estados distinguen intención registrada, autorización, inicio efectivo de materialización, aceptación durable del correo por el transporte DEMO, supresión, fallo e incertidumbre. La visualización del artefacto por herramientas de validación es un hecho separado; no equivale a entrega en un buzón del titular, recepción o lectura. Ni titular ni operador ven «recibido», «leído» o «entregado al buzón» por esa aceptación. Un aviso no reemplaza la consulta autenticada ni garantiza disponibilidad futura.

**SC-001**: conservar literalmente su garantía de cero intentos posteriores a inhabilitación consolidada, aplicada al recurso final ratificado. No se propone un permiso residual para emisores SMTP antiguos. FR-004 y FR-009 conservarían revalidación y distinción de estados, referidas a esa frontera. Una ratificación deberá autorizar la actualización coherente de estas referencias y del checklist Specify antes de cerrar Plan; este texto no la ejecuta.

**Impacto funcional**: se sustituye la demostración de correo por SMTP/Mailpit en notificaciones administrativas por captura final durable verificable. No se entrega el correo a un buzón del titular. Se conserva la dirección verificada como destinatario del sobre; no es canal alternativo ni nueva bandeja del producto. RF-056/COM-085 solo podrán considerarse cubiertos bajo esta modalidad si se ratifica expresamente esa interpretación DEMO; no se atribuye aprobación al auditor por inferencia ni lectura del original ausente.

**Riesgos y garantías conservadas**: requiere validación académica explícita de esa sustitución. Persisten el trabajo de diseño temporal/locks/eligibilidad histórica y las pruebas reales. Se conservan opt-in versionado/revocable, cuenta/contacto/vínculo, privacidad, cinco eventos, límites exactos, máximo tres intentos, incertidumbre sin reenvío ciego, no recepción/lectura, RF-031 pendiente y exclusiones SPEC-008–012. Mailpit/autenticación no cambian. No se tolera que SMTP vuelva a incorporarse como detalle de implementación.

**Pruebas necesarias tras ratificación**: RED → GREEN con PostgreSQL real para ambos órdenes revocación/inicio; backend terminado antes/durante materialización; pausa arbitraria de cliente con y sin locks; commit con respuesta perdida y reconciliación sin aceptación duplicada; inhabilitación y cambio de vínculo/contacto; reloj antes/en/después de límites; dos procesos y 100 evaluaciones; captura íntegra mínima con MIME/sobre correcto; fallo de evidencia; ninguna conexión SMTP administrativa, autenticación sin regresión; ninguna bandeja ni exposición de cuerpos en UI operativa; SC-008 humana con cinco participantes y WCAG 2.2 AA sin resultados fabricados. Los tests deberán observar inicio de la operación real y aceptación por separado, no fabricar un registro STARTED para dar por probada la frontera.

**Decisión requerida**: ratificar expresamente el conjunto B anterior (semántica de correo DEMO y textos propuestos) antes de actualizar spec.md y continuar Phase 1, o rechazarlo indicando que se mantiene entrega SMTP y se requiere otra ampliación arquitectónica explícita. No se solicita permiso para cada decisión técnica ordinaria.
