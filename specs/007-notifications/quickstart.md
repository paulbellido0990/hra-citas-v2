# Quickstart: SPEC-007 — guía de validación futura

**Estado**: guía de Phase 1. No hay implementación ni suites SPEC-007 ejecutadas en Plan. [research.md](research.md) define el protocolo y [data-model.md](data-model.md) sus invariantes; [contrato OpenAPI](contracts/notifications-openapi.json) es proyectado. No confundir check documental con cumplimiento funcional.

## Preparación y comandos

Prerrequisitos existentes: Node >=24, dependencias del lockfile, PostgreSQL 16 local aislado TEST y Mailpit de autenticación. Usar exclusivamente cuentas/direcciones HRA sintéticas, al menos dos pacientes y operadores con/sin MFA/ámbitos. No copiar secretos reales ni usar la base DEMO/manual del usuario. Seguir aislamiento de bases y fixtures vigente en apps/api/tests.

Durante Plan, estos comandos de documentación son ejecutables y no crean infraestructura:

```powershell
node node_modules/prettier/bin/prettier.cjs --check --ignore-path .git/info/exclude specs/007-notifications/plan.md specs/007-notifications/research.md specs/007-notifications/data-model.md specs/007-notifications/quickstart.md specs/007-notifications/contracts/notifications-openapi.json
git diff --check
```

Después de Implement, usar los comandos reales del workspace, con DATABASE_URL apuntando a TEST aislada y parámetros sintéticos existentes; no agregar scripts ficticios para dar por disponibles suites nuevas:

```powershell
npm.cmd ci
npm.cmd run db:generate
npm.cmd run db:migrate
npm.cmd run db:seed:synthetic
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd run test:e2e
```

No se ejecutaron estos comandos funcionales durante Plan. La base destino debe verificarse antes de migrar/sembrar; no resetear bases existentes. Las futuras pruebas de upgrade usan copias TEST pobladas, no modificación de migraciones históricas.

## Disciplina RED → GREEN

Para cada incremento del plan, crear primero el caso que falla por el comportamiento observable ausente, comprobar RED real, implementar el mínimo y comprobar GREEN; refactorizar solo después y repetir la regresión afectada. Usar Vitest/Supertest/Ajv con PostgreSQL real para locks/FKs/xid; mocks solo en pruebas puras. Las barreras de concurrencia se sincronizan por señales de fixture y observación de locks/estado, no sleeps que pretenden demostrar orden.

Unitarias: calculadora de ventanas, render MIME genérico, integridad digest, políticas de estados/certidumbre, límites 3/1min/5min y redacción. E2E: portal consentimiento y vista operativa sin cuerpo, con usuarios sintéticos autorizados. Las rutas nuevas solo se prueban cuando existan en Implement.

## A. Migraciones, captura fuente e historia

1. Clean 0001–0019, upgrade 0017→0019 y siembra doble: checksums 0001–0017 intactos, cero cuentas/ámbitos globales nuevos, roles y concesiones revocadas preservados.
2. Capturar evento fuente + snapshot elegible en una transacción. Fallar antes/después de snapshot/auditoría: si origen no consolida, cero intenciones/aceptaciones. Commit válido conserva outbox recuperable aunque consumidor reinicie antes de crear intención.
3. Sin opt-in al origen, cuenta inactiva, contacto no verificado, vínculo ausente/ajeno o época revocada: decisión ineligible y cero aceptación. Otorgamiento posterior no cambia ese snapshot ni crea campaña retroactiva.
4. Reprogramación/cancelación/impacto directo/sweep usan UUID y E originales de sus eventos. Para sweep distinguir effective_at de recordedAt de la detección consolidada, sin atribuir al snapshot un estado histórico no observado ni resetear E en replay.
5. Programación referida PENDING/incoherente/NOT_COMMITTED nunca confirma; estado coherente de cita, asociación y ticket habilita evaluación. Conciliación tardía conserva E/T y puede expirar. Recuperación nunca vuelve a reservar.

Resultado esperado: FR-002–004/007/011/014–015; AC-001–003/006–008/009–011/015; SC-001/003–005. Evidencias: IDs técnicos internos, correlaciones y decisiones seguras, no cuerpos en logs.

## B. Revocación e inicio en ambos órdenes, incluyendo backend terminado

- Writer EXCLUSIVE primero, commit revocado, luego R SHARED: cero inicio materializador. R preparando sin materializar no es inicio; si un writer ya está en cola, finalizar/abortar R acotadamente para que pueda consolidar.
- R alcanza escritura real bajo SHARED; detener después del comando y antes de commit: revocación no consolida todavía. R commit/rollback, luego writer: orden demostrable y SC-001 intacto.
- Pausar cliente antes del comando, terminar su backend PostgreSQL desde conexión TEST autorizada, consolidar revocación y reanudar cliente: xid viejo no puede materializar. Reconexión no reutiliza slot/nonce ni omite revalidación.
- Repetir con suspensión de cliente que deja R idle-in-transaction y con pérdida de conectividad: aborto servidor libera recurso, no un lease local. Con PostgreSQL incapaz de operar se conserva indisponibilidad/incertidumbre; no fabricar aceptación ni revocación consolidada.
- Inactivar cuenta, cambiar rol/verificación o vínculo durante carrera: mismos órdenes de barrera. Verificar que auth/password/MFA/session-only no cambian de transporte.

Medir contención de barrera/HRA y confirmar que no hay SMTP bajo locks. Trazabilidad: FR-004/006–010; AC-002/008/010/012–016; SC-001/003–006. Cerrar B-007-01 en diseño no constituye haber pasado estos casos.

## C. Presupuesto, inicio desconocido y resultado incierto (OBS-007-05)

- P confirma ordinal y pierde respuesta: recuperar misma preparación; nunca cuarto slot ni una preparación duplicada por ACK perdido.
- R muere antes de P commit; P confirma después: conservar slot consumido, started_at null/UNKNOWN si falta evidencia. No inferir inicio de prepared_at.
- Error durante comando y después de escritura antes de commit: R superior aborta, slot durable sobrevive; no savepoints/auto-retry. Otro xid no reutiliza slot. Una segunda llamada dentro de R exitosa recupera objeto sin otro comienzo.
- Tres R abortadas: budget_used=3 y ningún cuarto inicio, aunque confirmed_starts pueda ser cero. La UI muestra presupuesto/certezas, no «tres correos enviados».
- Commit con respuesta perdida: esperar resultado terminal con fence/estado autoritativos; captura existente recupera recibo sin repetir. Lectura negativa mientras R vive no autoriza otro slot; resultado viejo desconocido conserva UNCERTAIN hasta evidencia/expiración.
- Aceptación descartada y causa transitoria: nuevo slot después de 1 o 5 minutos desde fallo conocido; si su momento no consta, desde observed_failure_at. Rechazo permanente no reintenta. Falla de evidencia obligatoria impide materializar.

Trazabilidad: FR-006–009; AC-012–015/020; SC-002/004–005/008. Verificar que auditoría P usa actor null y no adquiere FK de cuenta/HRA después de intención. Probar también dos P concurrentes y agotamiento por contención sin devolver presupuesto.

## D. Tiempo efectivo e invalidación (OBS-007-07)

Usar reloj controlable en pruebas puras y proveedor temporal interno exclusivo de fixtures TEST para el comando recurso. Producción siempre usa clock_timestamp del servidor; no hay parámetro HTTP de reloj ni SQL suministrado por cliente. Las pruebas reales deben demostrar que la muestra se toma dentro de la ejecución materializadora, después de locks.

Matriz antes/en/después de T−24 h y T−2 h; asignación creada exactamente con 24 h es elegible, menos de 24 h no. Inmediatos expiran min(E+24 h,T), cancelación usa T cancelado. Pausar **antes del comando** y avanzar reloj debe impedir inicio vencido. Pausar **después de la escritura real antes de commit** permite acreditar inicio anterior y aceptación posterior sin falsificar hora de commit.

Reprogramaciones sucesivas invalidan todos los recordatorios anteriores y evalúan cada asignación nueva; afectaciones incompatibles/cancelación impiden asistencia; reactivación sola no revive recordatorios. Cambio de email no redirige; revoke+grant nuevo no reactiva pendientes de época anterior. Trazabilidad: FR-004/008/014–015; AC-001/005–008/010–015; SC-001/003–005.

## E. Concurrencia y orden sin inversión (OBS-007-06)

Dos procesos y 100 evaluaciones del mismo snapshot/asignación: una intención lógica, un slot activo, ninguna aceptación duplicada ni comienzos simultáneos. Nuevo evento legítimo conserva identidad distinta. Probar fuente→consentimiento y consentimiento→fuente, booking→sweep y sweep→booking, incluyendo FKs implícitos: outbox no toma cuenta destinataria después de HRA.

Colocar writer EXCLUSIVE en cola mientras R espera P: P no readquiere SHARED ni espera filas de R. Recuperador falla try-lock de recurso y libera barrera inmediatamente, antes de cuentas/HRA. Probar que los lectores anidados no vuelven a tomar la barrera y que el modo se decide en entrada. Medir y registrar deadlocks, tiempos y resultados reales; no aprobar por ausencia casual de deadlock en una sola carrera.

## F. Contratos, privacidad y ausencia de SMTP

Validar los cinco operationId y esquemas del contrato proyectado, headers de CSRF/idempotencia, version conflict, paginación/cursor alterado y respuestas 401/403/404/409/429/503. Permiso de leer no permite recuperar; auditoría de seguridad no concede ninguno. Scope ausente/revocado o ID ajeno retorna el mismo 404 seguro tras autorización gruesa; reautorizar antes del replay.

Inspeccionar mensaje completo/sobre/digest únicamente por fixture TEST autorizada: tipo genérico, rótulo DEMO y link genérico al portal, sin horarios, especialidades, IDs de expediente, DNI, credenciales o clínica. Interceptar conexiones: **cero SMTP administrativo**, incluso con SMTP no disponible, mientras registro/verificación/recuperación SPEC-001 mantienen el adaptador y comportamiento existentes. No endpoint de MIME ni cuerpo en UI/log/error. El propio artefacto contiene el destinatario sintético por necesidad de correo, no lo replica en evidencia operativa.

Ejecutar regresión pertinente SPEC-001–006 y luego las suites completas vigentes si no hubo fallos nuevos que exijan corregir. No reparar riesgos heredados fuera de alcance.

## G. Revisión humana y fronteras académicas (OBS-007-08)

- WCAG 2.2 AA automatizada y humana: teclado, lector, foco visible/no oculto, anuncios de estados, contraste, texto y reflujo 320 CSS px. Registrar resultados reales, no inferirlos de un componente existente.
- SC-008: cinco participantes con identidades de prueba sintéticas. Mostrar captura DEMO, aceptación, visualización y el portal; preguntar si hubo entrega SMTP/recepción/lectura y si el aviso reserva cupo. Meta al menos cuatro respuestas correctas; registrar protocolo y resultados reales sin datos personales, sin atribuir aprobación institucional.
- deliveryActive distingue capacidad DEMO habilitada/deshabilitada y consentimiento; ningún mensaje dice «recibido/leído». No bandeja paciente, reportes o exportaciones. RF-031 sigue pendiente fuera de SPEC-007, sin etapa futura inventada.

SC-009 se verifica aquí; SC-007 por ausencia de capacidades de espera y su trazabilidad. Ningún resultado humano se fabricó durante Plan.

## Resultado exigido al validar implementación

Conservar evidencia mínima de RED y GREEN, bases aisladas, versión/correlación de escenario, órdenes de carrera y resultados de contrato/E2E/humano. Un criterio funcional solo se marca satisfecho después de ejecutar su prueba y comprobar el resultado; este documento únicamente especifica cómo hacerlo.
