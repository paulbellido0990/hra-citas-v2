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

## Condición para reanudar

Es necesaria una resolución humana explícita de B-007-01: delimitar el modelo de fallos/criterio de inicio admitido, o autorizar investigar un transporte con frontera coordinada demostrable. Si implica cambiar aceptación, deberá formalizarse antes de continuar el diseño. No se exige autorización para elecciones técnicas ordinarias ya resueltas; el obstáculo es una garantía material no demostrada.
