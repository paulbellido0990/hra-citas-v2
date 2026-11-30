# Data Model — SPEC-005

Diseño futuro. PostgreSQL conserva la autoridad. Las rutas, campos de transporte y permisos de consumo se detallan en [el contrato](contracts/referrals-openapi.yaml). Los nombres SSOT de cita y oferta se heredan de SPEC-003/004. En tablas nuevas, timestamps son `timestamptz`, claves estables UUID y fechas de emisión `date`. Campos requeridos salvo nulabilidad explícita.

## Referencia, origen y revisión

| Campo | Dominio y restricción |
| --- | --- |
| `ReferralOrigin.id`, `code`, `label` | UUID estable, código sintético único y rótulo acotado. Conjunto controlado de prueba. Sin cuenta, rol, agenda, cupo ni permisos derivados. |
| `Referral.id`, `originId`, `folio` | UUID PK y FK restrictiva al origen. Folio de prueba de 1–40 caracteres alfanuméricos ASCII y guion, trim y mayúsculas. Unicidad física `(origin_id, folio)`, sin predicado de estado. Conservar origen y folio una vez registrados. |
| `Referral.establishmentId`, `patientId` | FKs restrictivas a HRA único y registro hospitalario sintético. Inmutables. Validar ámbito, procedencia sintética y titular activo/vinculado en cada acción que lo requiera. Clave candidata `(id, patientId)` para el vínculo de cita. |
| `Referral.originLabelAtReceipt`, `receivedAt` | Rótulo histórico y fecha de recepción inmutables. Orden total de bandeja por `receivedAt DESC, id DESC`. |
| `Referral.state`, `version`, `currentRevisionId` | Estado cerrado al conjunto RECEIVED, IN_REVIEW, OBSERVED, ACCEPTED, REJECTED, CLOSED. `version` entero positivo, comienza en 1 y avanza en eventos laborales que cambian expediente, incluidas correcciones, decisión, retorno y cierre. Revisión vigente FK a revisión del mismo expediente. |
| `Referral.identityError` | Marca protegida derivada de observación administrativa de identidad errónea, no reversible por corrección ordinaria. Bloquea reenvío como corregido y conserva atribución. |
| `ReferralRevision.id`, `referralId`, `ordinal`, `recordedBy`, `recordedAt` | Identidad y autor de cada versión documental. UNIQUE por referencia y ordinal. Inmutable y sin borrado. La versión optimista del expediente y el ordinal de revisión tienen propósitos distintos. |
| `ReferralRevision.issueDate`, `requestedSpecialtyId`, `sourceRef`, `sourceReceivedAt`, `correctionReason` | Fecha de emisión, servicio de catálogo HRA, referencia de procedencia de un conjunto sintético de prueba y fecha de recepción de la fuente. Razón administrativa estructurada, nula solo en la primera revisión. La corrección puede cambiar estos datos descriptivos, preservando valores previos. Sin adjuntos, diagnósticos, nombres de terceros ni texto libre clínico. |
| `ReferralEvent.id`, `referralId`, `sequence`, `revisionId`, `actorAccountId`, `fromState`, `toState`, `action`, `reasonCode`, `occurredAt`, `correlationId` | Historial inmutable y orden único por referencia. `fromState` nulo solo al recibir. Razón obligatoria en observación, corrección, aceptación, rechazo y cierre. Eventos de vínculo o resultado pertenecen al HRA y guardan solo identificadores y metadatos permitidos. La bitácora de seguridad existente registra éxito en la transacción y denegación o fallo después del rollback. |
| `ReferralScope.accountId`, `establishmentId`, `action`, `revokedAt` | Concesión operativa individual HRA por acción mediante aprovisionamiento sintético autorizado. Clave por cuenta/institución/acción. Sin UI ni API de administración de concesiones. Requiere también rol, permiso RBAC, sesión vigente y MFA según la acción. La revocación sigue el lock de cuenta. |

Preparadores: persona que registró la recepción y persona(s) que materializaron la revisión evaluada. La revisión y sus eventos permiten identificar a todos los preparadores de esa versión, incluyendo cuando una corrección se compone de varias acciones previas al reenvío. La idempotencia no elimina la comparación de actores ni otorga decisiones. Una revisión nueva no borra los preparadores de revisiones anteriores.

## Asociación, conformidad e intención

| Campo | Dominio y restricción |
| --- | --- |
| `Appointment.referralId` | FK inmutable y única referencia por fila (nula para SIS y PARTICULAR), compuesta con `patientId` para exigir mismo titular. `REFERRED` exige enlace, canal ASSISTED y ausencia de términos de particular. El vínculo canónico es el propio registro de cita, conservado después de cancelación o reprogramación. |
| `AssistanceGrant.referralId`, `referralVersion` | Extensión aditiva del grant BOOK REFERRED. Exigir referencia aceptada congruente, versión, titular, destinatario y cupo exacto. Uso único, revocable hasta consumir, expiración 15 min con reloj autoritativo, sin revelar credenciales. Variantes de afectación referida conservan los vínculos y restricciones ya exigidos por SPEC-004. |
| `ReferralSchedulingAttempt.id`, `referralId`, `actorAccountId`, `grantId`, `requestedVersion`, `keyDigest`, `intentDigest`, `status`, `openedAt`, `resolvedAt`, `appointmentId` | Intento durable con estados PENDING, COMMITTED y NOT_COMMITTED. UUID y selector semántico protegido por actor/operación/huella de clave. Huellas calculadas con primitivas existentes. Solo un PENDING por referencia, protegido con índice único parcial. Identidad e intención inmutables. `resolvedAt` nulo en PENDING. `appointmentId` obligatorio solo en COMMITTED, con FK compuesta que verifica la asociación. La resolución es terminal, el ejecutor verifica PENDING bajo lock antes de actuar. |
| `ReferralReceipt.actorAccountId`, `operation`, `keyDigest`, `intentDigest`, `targetId`, `resultStatus`, `resultProjection`, `recordedAt` | Recibo durable de cambios sensibles de referencias. Índice único actor/operación/huella de clave. El trayecto de programación usa el recibo de citas escrito por la transacción compartida y el intento durable, sin un segundo recibo de reserva. Resultado mínimo autorizado, sin tokens ni valores originales de idempotencia. |
| `ReferralReturn.id`, `referralId`, `appointmentId`, `outcome`, `recordedBy`, `recordedAt` | Un retorno por expediente dentro de la secuencia aprobada, con cita vinculada y resultado ATTENDED o NO_SHOW comprobado a partir del resultado registrado de SPEC-004. Sin edición ni borrado. El cierre posterior conserva su propio evento, autor, fecha y motivo. |

Índice único parcial en `appointments(referral_id)` para `referral_id IS NOT NULL AND state <> 'CANCELLED'`. Además de impedir dos citas activas, impide reemplazar ATTENDED o NO_SHOW. No es un índice de oferta ni modifica las restricciones de ocupación de SPEC-004. El índice tolera varias citas canceladas históricas. Una cita afectada sigue CONFIRMED y satisface el predicado. El catálogo de especialidad se valida al reservar o reprogramar, y se revalidan referencia y relación en reprogramación propia/asistida referida sin modificar las reglas de SIS y PARTICULAR.

**Incidencia de consistencia derivada.** La proyección laboral y las guardas de programación, retorno y cierre derivan la incompatibilidad de los vínculos, estados y evidencias de origen bajo la coordinación de [R04](research.md#r04-consolidación-y-recuperación-ac-016). La derivación compara también las citas referidas con intentos y recibos, y distingue cambios válidos registrados en historia. No se añade estado al intento ni una bandera paralela. COMMITTED y NOT_COMMITTED son terminales. Si la evidencia discrepa, la incidencia bloquea sin vencer por tiempo y conserva la cita, su vínculo inmutable, el ticket y el recibo. Solo evidencia verificable puede acreditar una representación conciliada.

## Transiciones y invariantes SQL

| Origen | Operación | Destino y evidencia |
| --- | --- | --- |
| Sin expediente | Recibir | RECEIVED y revisión 1. |
| RECEIVED | Iniciar revisión explícita | IN_REVIEW por persona distinta del preparador. |
| IN_REVIEW | Observar | OBSERVED con motivo, autor y revisión. |
| OBSERVED | Corregir | OBSERVED con nueva revisión y procedencia. Inmutabilidad del titular y clave de negocio. |
| OBSERVED | Reenviar | IN_REVIEW con revisión corregida válida, sin error de identidad. |
| IN_REVIEW | Decidir | ACCEPTED o REJECTED con motivo y segregación. |
| ACCEPTED | Programar, conciliar o registrar retorno | ACCEPTED. La reserva exige conformidad, oferta válida, vínculo e historia. Retorno requiere resultado registrado, asociación verificada y ausencia de programación o asociación pendiente. |
| ACCEPTED | Cerrar | CLOSED con retorno previo, resultado verificado, motivo y ninguna operación en conciliación. |
| REJECTED o CLOSED | Leer con autorización | Estado terminal sin escrituras ordinarias. |

Toda mutación valida versión, autorización, estado, historial y dominio bajo los locks de [R05](research.md#r05-concurrencia-paginación-y-compatibilidad-sql). Aplicar CHECK de forma, FKs compuestas restrictivas, índices de ámbito y unicidad. Usar guardas de inmutabilidad y validación transaccional de invariantes que crucen filas, con constraint triggers diferibles cuando la consistencia se materialice al final. PostgreSQL no valida otras tablas con CHECK. Impedir que un éxito sobreviva a fallo de auditoría, impedir cierre/retorno frente a intento PENDING y aplicar política de ausencia de cascadas. Los cambios de cita no cambian por sí solos la fase de referencia. Registro y cierre verifican la cita terminal vigente y su evento, sin inferir estado por hora. Índices de bandeja sobre HRA y par de orden, ampliados por estado u origen según plan representativo. Consultar el estado propio por paciente y ámbito, con cursor ligado a criterios y proyección propia.

Migraciones posteriores a 0010 y compatibles con base poblada. Agregar y confirmar valores nuevos de enum antes de referenciarlos en restricciones o conversiones de otra migración. Conservar checksums de 0001–0010, filas actuales y formas SIS/PARTICULAR. Ampliar restricciones históricas mediante una migración nueva para REFERRED y metadatos de auditoría. Verificar upgrade y base limpia, y que un fallo transaccional no deje forma intermedia publicada.
