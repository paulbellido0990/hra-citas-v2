# Implementation Plan: Reserva segura y ciclo de vida de citas del HRA

**Branch**: `004-appointment-booking` | **Date**: 2026-11-29 | **Spec**: [SPEC-004](spec.md)

## Summary

Extender el monolito con citas sobre los cupos estables del HRA. La misma
elegibilidad de SPEC-003 rige la consulta y la confirmación. PostgreSQL decide
ocupación, límites, historial, ticket e idempotencia. Admisión actúa mediante
permiso vigente y evidencia emitida desde la cuenta titular.

## Technical Context

- Node.js 24, TypeScript, Express, React, Prisma y PostgreSQL 16; utilizar las
  versiones fijadas por el repositorio. OpenAPI 3.1.1.
- Vitest, Supertest, PostgreSQL TEST, Playwright, axe-core y k6 externo fijado
  con versión o digest en el registro reproducible. Sin dependencia de producto.
- Objetivo obligatorio de corrección: una confirmación, 99 conflictos, cero
  efectos adicionales en la carrera de SC-002. Medir latencias y contención.
  D4 §§13.2–13.3 y RNF-009 mantienen p95 < 1500 ms y errores inesperados
  < 1 % en el perfil normal documentado. La línea base de 10 VU durante
  3 min usa cupos suficientes y se mide por separado de la carrera P05.
  Véase [la evidencia reproducible](quickstart.md#rnf-009--línea-base-de-reserva-sin-barrera).
- HRA único, datos sintéticos y MFA administrativo. Citas de prueba en los
  entornos locales y de CI; SPEC-005/006/007/011 y cobros quedan fuera.

## Constitution Check

| Principio | Puerta antes y después del diseño |
| --- | --- |
| I | DEMO sintética, HRA único, atención administrativa y exclusiones explícitas. |
| II | Express decide; PostgreSQL conserva la única autoridad y la coordinación durable. |
| III | Spec, plan, modelo, contrato y tareas separados; entregas por historia con evidencia. |
| IV | Autorización por objeto antes de replay, MFA, transacciones, restricciones físicas y minimización. |
| V | Reutilización de sesión, catálogos, elegibilidad, auditoría, idempotencia y pruebas; k6 aislado. |
| VI | Regresiones sobre PostgreSQL real, 49 operaciones previas y accesibilidad automatizada y humana. |
| VII | Conservación de AC-001–026 y SC-001–008. Verificación mediante los recorridos y métricas del quickstart. |

La revisión de diseño conserva las siete puertas. La implementación deberá
acreditar pruebas y riesgos de seguridad de forma independiente.

## Project Structure

- `apps/api/src/modules/appointments/` para acceso, operaciones, proyecciones y conciliación.
- `apps/api/src/modules/medical-schedules/` y `apps/api/src/modules/catalogs/` para
  la elegibilidad compartida y los puntos de afectación.
- `apps/api/prisma/schema.prisma` y migraciones aditivas posteriores a
  `0004_scheduling_audit_actions`; extensiones compatibles a RBAC y bitácora.
- `apps/api/tests/{unit,integration,contract,load}/` para fixtures, dominio,
  SQL físico, HTTP, carreras y k6 externo.
- `apps/web/src/features/appointments/` y `apps/web/tests/e2e/` para pacientes y
  Admisión, reutilizando shell y cliente HTTP. Ninguna ruta clínica nueva.

## Phase 0 — Investigación

[research.md](research.md) registra el fundamento de P01–P05, el orden de
bloqueos y la estrategia de implantación sobre las cuatro migraciones existentes.

## Phase 1 — Diseño y contratos

### Autoridad, elegibilidad y transacción

1. Validar transporte, sesión y protección CSRF. Exigir la clave en cada
   escritura. Conservar la coordinación de idempotencia existente y ampliarla
   solo donde se necesite autorización por objeto previa a la primera
   respuesta o a un replay. Separar identidad de la intención y versión
   esperada. El resultado histórico de un replay no renueva un ticket.
2. Orden total de escrituras: reclamo idempotente → cuentas actor/titular en UUID
   ascendente → sesión del actor y roles/permisos → fila única HRA de SPEC-003
   → registros vinculados y elegibilidad → citas/afectaciones/autorizaciones
   → agenda y cupos origen/destino en orden estable por clase y UUID. El
   actor/titular y el conjunto completo de claves se determinan por lectura
   provisional y se revalidan bloqueados. Ante cambio del conjunto, salir sin
   adquirir claves de una clase anterior. Usar el orden vigente de cuenta y
   sesión en SPEC-001; toda escritura compartida de SPEC-002/003 adquiere la
   misma fila HRA antes del dominio. El barrido temporal no toca filas de
   cuenta, sesión, roles ni idempotencia; atribuye al sistema.
3. Tras la última espera relevante, usar reloj de PostgreSQL y revalidar
   sesión, ámbito, vínculo, modalidad, versión y comienzo/fin. Leer vigencia
   `[desde,hasta)`; comparar fechas de negocio en America/Lima.
4. Extraer de SPEC-003 una relación de cupos elegibles sin modificar sus
   criterios. La misma relación se utiliza para oferta pública y bloqueo de
   confirmación. Añadir la exclusión por ocupación activa de SPEC-004 a filas
   y totales en una consulta. La detección de afectación reutiliza el
   predicado intrínseco, sin excluir el cupo por su propia ocupación y sin
   limitarse a la paginación pública.
5. Confirmar ocupación, cita, asignación, ticket, autorización consumida cuando
   corresponda, auditoría y recibo idempotente al mismo tiempo. Registrar
   denegación y fallo posrollback sin secretos. Un resultado incierto se
   resuelve por la misma intención; el cliente no genera una clave nueva.
   Reprogramar sustituye ocupación y ticket vigentes dentro de la misma
   transacción. Cancelar o mover no elimina supresiones de SPEC-003. Los
   fallos conservan origen y conformidad no consumida.
6. En lectura, aplicar titularidad en la selección y antes de devolver
   resultados. En asistencia, consultar solo el contexto otorgado por el
   titular. Respuesta ajena o inexistente uniforme. El código de ticket
   jamás es una credencial ni autoriza recuperar un historial. Admisión solo
   puede registrar resultados sobre agendas asignadas por un fixture TEST.

El recibo exitoso de SPEC-004 se conserva con su historia en `BookingReceipt`.
Reutilizar la toma de exclusión y normalización del middleware existente sin
heredar la reejecución tras borrar el recibo de TTL genérico. Consultar el
recibo durable bajo el mismo reclamo antes de ejecutar el dominio. El replay
revalida sesión, permiso, vínculo y autoridad sobre el resultado original.
No vuelve a exigir que el destino histórico esté libre o que coincida la
versión previa. Un permiso asistido ya consumido y vinculado al mismo éxito
puede sustentar ese replay incluso después de su vigencia de primer uso.
Jamás autoriza otra operación ni se renueva al reiterar.

### Caducidad y cambios de agenda

Los cambios de catálogo, programación o política registran de forma
transaccional la pérdida de elegibilidad causada por el cambio. La salida
temporal de vigencia se evalúa inmediatamente en la oferta. Un barrido local
limitado, coordinado por la misma fila HRA, registra las citas afectadas que
seguían confirmadas y con inicio futuro al ocurrir un vacío de vigencia.
Reprocesa el historial desde el último avance durable y deduplica por cita y
hecho causal. Renuevo sin hueco se evalúa por compatibilidad, sin evento falso
de caducidad. Si el periodo termina con hueco y se renueva antes de detectar,
el historial conserva el hecho efectivo. Mantener cursor y auditabilidad
después de reinicio; un lote fallido no avanza. El detalle de una cita exige
también evaluación vigente y advierte si aún falta conciliar una afectación.
No se mueven citas, consumen consentimientos ni generan mensajes externos en
el barrido. Resolver la incidencia en un trámite autorizado. Ver [modelo](data-model.md).

Para cambios administrativos, tomar las asignaciones ocupadas relevantes
antes del cambio y comparar después por UUID mediante ausencia de la relación
elegible. Una agenda retirada o revisión reemplazada puede desaparecer del
conjunto, y esa ausencia cuenta como pérdida de elegibilidad. La propia
ocupación de la cita nunca se usa como causa de inelegibilidad. Para el reloj,
inicializar el cursor al habilitar el módulo sobre la base sin citas. Procesar
en orden (instante de límite, UUID de revisión, UUID de cita), conservando la
continuación dentro de un mismo límite. Cada cita debe haber estado
confirmada con inicio estrictamente futuro al iniciar el vacío de vigencia.
La revisión de historia se hace incluso si la cita fue movida posteriormente.

### H01–H04 — Precisiones de implementación

- H01. Separar la relación de condiciones intrínsecas de la ventana temporal
  de oferta. Para resultado administrativo, comprobar publicación,
  asignación original, recursos, cobertura y causas de afectación aplicables
  al intervalo. Evaluar la política de atención al inicio o antes si la cita
  aún es futura. El horizonte de captación, `startsAt > now` y la ocupación
  propia no son filtros de resultado. El reloj de la escritura impone
  por separado `now >= startsAt` para atención y `now >= endsAt` para ausencia.
- H02. Introducir `appointment:resolve_impact` exclusivamente para Admisión.
  Conformidad `IMPACT_RESOLVE` con asignación original, versión y conjunto
  ordenado no vacío de incidencias. Verificar que coincide exactamente con
  las incidencias abiertas de la asignación y que no hay causas vigentes ni
  fronteras temporales por conciliar. Excluir la ocupación propia y no
  liberar supresiones de oferta al resolver. Una sola transacción consume
  la autorización, actualiza afectaciones y versión, expide el evento, el
  recibo y la auditoría. Conserva cita, asignación, ocupación y ticket. En
  el inicio o después se deniega. El replay usa el mismo control de objeto.
- H03. Añadir listado paginado de trabajo para resultados, limitado por
  `OutcomeScope` y `appointment:record_outcome`, MFA y agenda del cupo actual.
  Los trámites de reserva o resolución se obtienen solo por autorización
  destinada al empleado mediante la interfaz, sin ampliar el listado general.
  El listado reduce datos y no sustituye la revalidación transaccional.
- H04. El middleware real toma el advisory lock antes de `authorize`. La
  autorización bloquea cuentas ordenadas, sesión y grants antes del singleton
  HRA. Catálogos y programación adquieren este singleton antes de tocar el
  dominio y solo revalidan filas previamente bloqueadas. Las citas respetan
  el mismo orden y no adquieren una cuenta tardíamente. Probar ambas
  intercalaciones, revocación previa de permiso y sesión durante esperas,
  expiración del reloj y rollback con dos identidades y conexiones reales.

### Contrato y verificación

El [contrato](contracts/appointments-openapi.yaml) agrega reserva propia,
asistida, emisión y retirada de autorización, consulta propia, cambios y
resultados. La consulta de oferta conserva el contrato de SPEC-003; su
semántica filtra ocupación. Ampliar el enum de auditoría de SPEC-001 sin
alterar sus 18 operaciones, las 14 de SPEC-002 ni las 17 de SPEC-003.
La UI muestra contexto mínimo y alternativas, con etiquetas y feedback
accesibles. [Quickstart](quickstart.md) define el oráculo HTTP/SQL,
la regresión integral y la revisión manual del escenario F.

## Complexity Tracking

La coordinación adicional se limita a restricciones de PostgreSQL y un
barrido dentro del API con estado durable compartido. No se añade un
servicio. Medir la contención del bloqueo HRA y mantener transacciones breves.
