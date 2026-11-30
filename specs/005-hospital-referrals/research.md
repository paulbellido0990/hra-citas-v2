# Research — SPEC-005

## R01. Autoridad y frontera

**Decisión.** Incremento React/Express en el monolito. PostgreSQL conserva estados y evidencias. El HRA receptor ejecuta recepción y corrección. El origen pertenece a un conjunto de prueba descriptivo.

**Justificación.** D3 v0.5.0 y COM-059–070, D4 delimitación institucional y anexos A, B y C, U-COM-001/C01–02 y PRC-010–012 fundamentan la interpretación receptora. SPEC-001 aporta cuenta, vínculo, MFA, RBAC, abuso y auditoría. SPEC-002 aporta HRA único y catálogos. SPEC-003 aporta oferta y cupo estable. SPEC-004, FR-006, admite referido únicamente cuando exista una referencia aceptada del titular con destino HRA y asociación autorizada.

**Alternativas.** La bandeja emisora heredada se cubre mediante filtro autorizado en la bandeja HRA. Un portal externo, intercambio clínico y servicios paralelos exceden la frontera. Los DOCX originales, el registro de discrepancias y las fichas se consultaron en el repositorio histórico.

## R02. Identidad, corrección y privacidad

**Decisión.** Identidad interna UUID, origen estable controlado y folio sintético canónico. Aplicar trim y mayúsculas ASCII al folio y conservar la forma canónica. La unicidad es global por remitente y folio en la DEMO, incluso entre versiones o estados distintos. El vínculo al paciente utiliza el registro sintético existente. Fijar paciente, folio, remitente y destino. Corregir fecha, servicio y referencia administrativa sintética de procedencia dentro de las entradas permitidas y conservar cada revisión.

**Justificación.** AC-002/004/006, U-COM-001 y PEND-PRC-014/015. Un error constatado en identidad bloquea el reenvío. Los controles prueban pertenencia a conjuntos sintéticos y procedencia acotada. Rechazar adjuntos y entradas ajenas al formato o al conjunto controlado. Las respuestas propias contienen identificación de trámite, estado y programación, con remisión al resumen/ticket propio y sin motivo, actor ni identificadores laborales.

**Alternativas.** Deducción por nombre, detección infalible de datos reales y reemplazo de identidad son incompatibles. Idempotencia identifica un intento repetido y la restricción de negocio detecta un alta distinta de la misma combinación.

## R03. Reserva referida y conformidad compatible

**Decisión.** Mantener la conformidad expresa y de un solo uso de SPEC-004 P01 y la expiración inicial de 15 min. Reutilizar la política y servicio de `assistance.service.ts`, la verificación actual de vínculo/ámbito, los permisos de asistencia y el destinatario empleado. Un trayecto separado emite una conformidad para BOOK REFERRED ligada a la referencia y su versión, titular, empleado HRA y cupo exacto. El contexto de lectura devuelve solo lo indispensable al destinatario. Revocación y consumo compiten dentro de la misma autoridad. En la recuperación de un resultado confirmado se admite conformidad consumida únicamente para la misma operación y sus autorizaciones vigentes. Expirar o revocar antes de consolidar impide un nuevo éxito.

**Justificación.** SPEC-004 FR-002, FR-006, P01, H02 y `appointments.routes.ts`. La aceptación de la referencia acredita condición administrativa. La conformidad acredita la instrucción del titular. `confirmAppointment` conserva las comprobaciones de oferta, ocupación, titular, límites de coincidencia, ticket e historia. La condición REFERRED procede de la referencia aceptada y verificada bajo lock, sin extender el recorrido ordinario ni confundir elegibilidad con pago o SIS. Revalidar servicio solicitado activo y correspondencia exacta con la especialidad de la oferta.

**Alternativas.** Tratar la aceptación como consentimiento, construir un segundo motor o habilitar REFERRED en la reserva normal eliminaría barreras existentes. No es preciso cambiar el negocio ratificado para conservar la conformidad. En implementación, ampliar de forma delimitada el enum y las proyecciones de cita, así como la variante de consentimiento de **afectaciones** para citas REFERRED. Conservar condiciones H02, objeto, asignación, versión, motivo, delimitación temporal y no auto-resolución. Los esquemas de BOOK histórico siguen admitiendo solo SIS y PARTICULAR. Comprobar consumidores de enums y OpenAPI estrictos en SPEC-004 antes de exponer el valor nuevo. No editar contratos históricos durante Plan.

## R04. Consolidación y recuperación AC-016

**Decisión.** Una intención mínima durable registra operación, actor, objeto, huella de intento y estado PENDING antes de iniciar la reserva. La admisión de intención usa una transacción corta con el orden común. El ejecutor revalida la intención, permiso, conformidad, referencia y oferta. En una transacción compartida crea cita, asignación, ocupación, ticket y vínculo, consume la conformidad y registra el evento, auditoría y recibo. Actualiza la intención a COMMITTED dentro de esta transacción. No expone CONFIRMED antes de verificar el resultado consolidado.

| Hecho comprobado | Recuperación autorizada |
| --- | --- |
| Igual solicitud y resultado COMMITTED | Verificar identidad, vínculo y recibo. Devolver el resultado original con las reglas de replay vigentes. |
| Espera, conexión caída o COMMIT sin respuesta | Mantener PENDING. Si no se logra adquirir la coordinación o leer el resultado, mostrar estado pendiente de comprobación. No admitir otra identidad de reserva. |
| PENDING con ejecutor ausente y transacción anterior concluida | Adquirir de nuevo los locks de esa misma operación y referencia. La ausencia de recibo, vínculo y efectos del intento, leídos en la base autoritativa bajo los locks, acredita falta de consolidación solo por el invariante atómico. Al recuperar un intento abandonado, se consolida NOT_COMMITTED bajo la misma coordinación y el ejecutor original ya no puede confirmar con ese intento. Solo después se admite una nueva acción expresa con otro intento válido. |
| Reversión conocida y comprobada | Registrar NOT_COMMITTED sin conservar un vínculo ficticio. Liberar la exclusión solo después de consolidar ese resultado y mantener historial. |
| Resultados persistidos incompatibles | Bloquear nueva programación y cierre. Conservar cita, ticket y evidencia existentes. Conciliación autorizada verifica identidad y recupera el vínculo únicamente si la evidencia coincide. Si los hechos faltan, permanece la incidencia visible. |

**Justificación.** Reutiliza el bloqueo de idempotencia y autorización de `appointment-transaction.ts` sin anidar otra transacción. La intención no concede autorización ni crea capacidad. La recuperación del recibo valida actor original, referencia, conformidad y huella. La consulta de estado es de solo lectura. Una acción explícita de conciliación por otro operador con ámbito vigente puede comprobar o resolver el resultado original bajo el mismo cerrojo del intento. Devuelve solo su estado mínimo y carece de autoridad para reservar con la conformidad de otro empleado. La operación no se declara fallida por timeout ni por lectura de réplica. Ningún duplicado por TTL genérico.

**Alternativas.** Transacciones separadas para cita y asociación generan un fallo parcial evitable. Un recibo que aparezca solo al final sin estado durable de admisión deja sin cobertura la pérdida de respuesta antes de poder identificar el intento. No se añade cola ni reconciliador distribuido.

## R05. Concurrencia, paginación y compatibilidad SQL

**Decisión.** Reusar el orden advisory de idempotencia → cuentas ordenadas por UUID → singleton HRA existente → referencia → conformidad/intención → filas de cita, asignación y ocupación. Toda ruta que cruza citas y referencias toma HRA antes de referencia. Aplicar el reloj y la revalidación tras esperas relevantes. Los comandos sobre una fila de referencia nunca adquieren cuenta o HRA después de bloquearla. Las lecturas de ámbito filtran antes de paginar, incluso en conteos. Cursor opaco ligado a actor, ámbito, filtros y orden `receivedAt DESC, id DESC`, con desempate único. Probar 100 000 filas sintéticas con latencias observadas y plan de consulta.

**Justificación.** `authorizeInTransaction`, `lockSchedulingEstablishment`, `runAppointmentTransaction`, disponibilidad y ciclo de vida actuales. PostgreSQL permite imponer unicidad condicionada con un índice parcial, pero el predicado no puede depender del estado en otra tabla. El enlace inmutable reside en la cita. Los estados ATTENDED y NO_SHOW conservan exclusividad para excluir reemplazos que no provengan de cancelación confirmada. [Bloqueos explícitos de PostgreSQL](https://www.postgresql.org/docs/16/explicit-locking.html) · [Índices parciales](https://www.postgresql.org/docs/16/indexes-partial.html)

**Alternativas.** Un filtro en memoria, un lock local por proceso o contadores de cupos paralelos constituyen garantías insuficientes. La capa de citas conserva sus restricciones actuales.

## R06. Verificación y riesgo residual

**Decisión.** Mantener OpenAPI 3.1.1, validación AJV existente y regresión sobre las 63 operaciones previas. Aplicar perfil normal de D4 §§13.2–13.3 por separado de la contienda con barrera. La revisión humana cubre teclado y lector en escritorio y 360 CSS px. A 320 CSS px se verifica específicamente el reflujo, conforme a AC-021, NFR-005 y SC-007.

**Justificación.** D4 RNF-009/010/012/023–025. RNF-009 acreditó p95 110,66 ms y 0 % de errores inesperados para el trayecto previo local. La nueva ruta exige medición propia, sin asumir equivalencia.

**Riesgo residual.** La línea base de SPEC-004 registra tres entradas altas de un aviso Prisma → @prisma/config → Effect 3.20.0. El aviso afecta disponibilidad por procesamiento de entradas no confiables en el esquema señalado. La evaluación anterior ubicó `prisma/config` en CLI y no identificó una ruta HTTP directa al esquema. La exposición transitiva conserva incertidumbre. Mantener entradas de mantenimiento controladas y revisar compatibilidad con la versión corregida antes de ampliar exposición. No cambiar dependencias ni considerar cerrado el aviso. [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)

**Alternativas.** No forzar una degradación mayor de Prisma. Se mantiene la regresión y el control previo frente a cambios de runtime.

Las menciones a decisiones pendientes en las notas del checklist corresponden al resultado de Specify. Clarify terminó con 16/16 y el diseño conserva ese resultado.
