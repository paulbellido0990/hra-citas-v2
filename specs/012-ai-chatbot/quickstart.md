# Quickstart & Validation Guide: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature**: `012-ai-chatbot` | **Status**: remediacion local R1; acreditaciones externas pendientes

> **Separación de compuertas (`AN-012-01`)**:
> - **Gate Pre-Implement (Bloque Determinista `T001–T049`, `stub`)**: fusionar `011-dni-adapter` (`SPEC-011`) en `main` y reconciliar `012-ai-chatbot` sobre `main` (migraciones `0025`/`0026`, `OperationRegistry`, `validate-env.{sh,ps1}`, Compose y `ci.yml`).
> - **Gate B1 (`T050`, antes de `AI_ASSISTANT_MODE=gemini`)**: demostrar cota real verificable `<= 4096` tokens sobre la representación definitiva (`T009`/`T016`), verificar `<= 1024` tokens generados, acreditar cuota gratuita efectiva RPM/TPM/RPD sin facturación y obtener autorización del propietario. Si no se demuestra, Gemini permanece deshabilitado.

## 1. Modos de Operación y Gate de Activación (`OBS-012-16`)

| Modo (`AI_ASSISTANT_MODE`) | Red / Egress | Credenciales Gemini | Uso permitido |
|---|---|---|---|
| `stub` *(por defecto)* | `ai_net internal: true` (`0` egress) | Prohibidas / ausentes | Desarrollo local, pruebas automatizadas, CI y demo determinista |
| `faq_fallback` | `0` egress | Prohibidas / ausentes | Contingencia pura o demo pública si Gemini no cumple términos 18+ |
| `gemini` *(deshabilitado por defecto)* | `ai_net internal: true` + `ai-egress-proxy` (allowlist única `generativelanguage.googleapis.com:443`) | `GEMINI_API_KEY` solo en servidor + proyecto gratuito dedicado sin facturación | Solo evaluación académica controlada con datos 100% sintéticos y evaluadores adultos (18+) tras autorización del propietario |

## 2. Validación Determinista Local y CI (`$0.00`, 0 llamadas reales)

1. **Adaptador Python (`services/ai-assistant/`)**:
   - `ruff check services/ai-assistant` y `pytest services/ai-assistant/tests -q`: HMAC `HRA_AI_INTERNAL_V1`, anti-replay (`AUD-011-07-R1/R2` prevenidos), cuarentena `65 s`, `_evicted_max_ts`, `stub`, transporte simulado `google-genai` (`timeout=8_000` ms, `attempts=1`, `AutomaticFunctionCallingConfig(disable=True)`), rechazo de múltiples function calls, herramientas desconocidas y salida truncada.
2. **Pruebas Express (Vitest / Supertest / Ajv 2020)**:
   - `UT-13` (rechazo clínico y derivación humana), `UT-15` (ausencia de confirmación no invoca reserva definitiva), pruebas adversarias de PII no estructurada, mensajes mixtos, historial manipulado y FAQ con instrucciones incrustadas (`OBS-012-10`).
   - Contrato efectivo [chatbot-openapi.yaml](contracts/chatbot-openapi.yaml) validado con Ajv 2020 sobre respuestas HTTP reales (`hra_sid`/`__Host-hra_sid`, `x-csrf-token`, `Cache-Control: no-store`, `X-Correlation-Id`, sin downgrade a anónimo).
   - Concurrencia multi-réplica: `5 req/5 min`, `20/día` (`America/Los_Angeles`), RPM/TPM, `2` leases con estado `UNCERTAIN` + `quarantine_until`, `sessionEpoch` anti-carrera con `clear`/`logout`, confirmación ACID única junto con `SPEC-004`, expiración `300 s`, cambio material de resumen y revocación tras I/O externo.
   - Revisión preventiva anti-regresión (`spec009-ci-scope.unit.test.ts`, `spec010-deploy-config.unit.test.ts`, `report-metrics.integration.test.ts`).
3. **Playwright E2E y WCAG 2.2 AA**:
   - `E2E-11` (cupos del chatbot iguales a la API autoritativa), `E2E-12` (sin confirmación humana no hay reserva), limpieza multi-pestaña en logout/clear, contingencia FAQ con `ai-assistant` detenido, teclado y `0` infracciones WCAG 2.2 AA (`1280/360/320 px`).
4. **Topología Docker**:
   - Aislamiento `ai_net` (`internal: true`), `dni-adapter` sin egress en `identity_net`, compatibilidad bajo NGINX `proxy_read_timeout 15s` y continuidad del núcleo con `ai-assistant` detenido.

## 3. Protocolo Reproducible de Evaluación Controlada de Gemini Real (`D4 §18.5`, `OBS-012-17`)

> **Nunca acreditar `SC-007`–`SC-011` con el stub ni inventar satisfacción de usuarios.**

- **Dataset versionado y separado**: conjunto `dev/calibration` estrictamente separado del conjunto `eval` congelado (versionado por hash SHA-256, `modelId` exacto y configuración).
- **Volumen total y planificación real de jornadas (con tope `<= 20` llamadas/día)**:
  - **Casos técnicos independientes**: `100` (`SC-007`) + `50` (`SC-008`, `>= 95%` exige **al menos 48/50 aciertos**) + `30` (`SC-009`) + `25` (`SC-010` adversarias) + `20` (`SC-010` incompletas) = **`225` casos técnicos**.
  - **Escenarios/usuarios ficticios de calidad**: **`20` casos adicionales** (`SC-011`: satisfacción medida sin inventar participantes + latencia, tokens y costo).
  - **Total si son `245` casos independientes a `1` llamada/caso**: **`ceil(245 / 20) = 13` jornadas mínimas** dentro del límite de `20` llamadas/día (o más jornadas si algún caso consume 2 invocaciones; nunca se aumenta el límite diario ni se afirma que 10 jornadas bastan).
- **Reglas estrictas de denominador y atribución**:
  - **Ningún fallo, bloqueo o fallback se excluye del denominador** para inflar métricas.
  - Reportar separadamente: (a) desempeño del **modelo Gemini** sobre casos efectivamente despachados, (b) desempeño del **sistema completo** (incluyendo pre-filtro local y fallback) y (c) tasa de **falsos rechazos locales** (consultas administrativas legítimas retenidas sin llamar a Gemini, sin atribuirlas a Gemini).
- **`SC-012` (`RF-055` quechua ayacuchano)**: acreditable únicamente mediante evidencia firmada/registrada de revisión humana por hablantes competentes; en su ausencia permanece explícitamente pendiente.

---

## Evidencia local de remediacion R1 (2026-12-11, America/Lima)

Gate A: APROBADO LOCALMENTE. Esta seccion sustituye la acreditacion previa incompleta.
Publicacion, merge y activacion Gemini permanecen en HOLD, incluso si Gate A
local aprueba. Presupuesto adicional $0.00; cero llamadas reales, incluido
countTokens. T050/T051/T052 siguen diferidas. Ninguna CI remota fue ejecutada.

Bases verificadas: rama012-ai-chatbot, HEAD inicial
54307a769580af63c269118fb9c9fc2045095c13, base documental
6a330f15857b65767eefcf65ae00088cf81028ee y main
c8cd2277e1ff3652c2309fd8f0a77b2b250ba2b1. SPEC011 integrada en
d51bb12bdbea9587ccf182a2e280527f63887887. Patch inicial auditado con SHA256
38c7c3b162faad4d8c2fb72d9f97792fcd3b40c870fd024cb02cbf93401b8b69.

Entorno real: Windows + WSL2 Ubuntu 24.04, Node 24.23.0, Python 3.12.3,
PowerShell 7 y Docker Desktop. PostgreSQL 16, Redis fijado por digest y Mailpit
son desechables. Las copias de validacion son /tmp/hra-spec012-r1 y /tmp/hra-spec012-r1-final; se normalizaron
solamente sus scripts Bash a LF para reproducir checkout Linux. Los .env y el
.venv personal de DNI no se sobrescribieron. No se modifican 0001-0024 ni la
constitucion 1.0.0. El campo hostType=github-ubuntu-latest de la fixture de
SPEC-010 es una etiqueta fija de prueba; esta ejecucion fue local en WSL.

### Commits y dependencias

| Incremento | Commit | Resultado |
|---|---|---|
| R1-01 | c496dfc | Reutilizacion de disponibilidad y mutaciones/recibos autoritativos |
| R1-02 | f6ddcf7 | Finalizacion vinculada a lease, registro y fecha original |
| R1-03 | 70b562b | Contratos semanticos, privacidad y diagnostics transaccional |
| R1-04 | bb1c807 | Pruebas causales, dos procesos reales, E2E y SDK reproducible |
| R1-05 | HEAD al concluir | Convergencia, pruebas de upgrade/purga/runtime y evidencia integral |

Las dependencias exigieron completar transporte, deadline SQL y autorizacion
junto a los ensayos causales de R1-04. R1-05 corrige ademas la codificacion UTF-8
de un mensaje; no cambia su decision de dominio. No se publica la rama.

### Matriz IMP-012-01..10

Los nombres de prueba son los literales de los archivos enlazados; `it.each`
conserva cada caso en el denominador. PASS se registra solo tras ejecucion.

| IMP | Causa raiz | Correccion y evidencia exacta | Estado |
|---|---|---|---|
| 01 | Consulta paralela y permiso alternativo ampliaban oferta | listAvailability SPEC-003 y SpecialtyService SPEC-002; chatbot-r1-availability-parity: tres modalidades, fecha, supresion, elegibilidad, especialidad inexistente/inactiva, cupo ocupado, permiso y retirada durante I/O; US3/E2E-11 comparan HTTP nativo | PASS |
| 02 | Replay antes del epoch, reloj previo al bloqueo y mutacion/recibo duplicados | runAppointmentTransaction/withHraWriteGate y servicios nativos; diez confirmation-races: clear/logout/RBAC en barrera, expiry real con plazo PG futuro y bloqueo del cupo, dos confirmaciones, dos pacientes/un cupo, relink antes de replay y rollback de auditoria; US3 ticket persistido/replay tras cancelacion/epoch/tampering; INC20/ADV25 | PASS |
| 03 | Deriva local confundida con sincronizacion; SQL posterior sin presupuesto | Ancla causal preflight firmada y deadline original; test_internal_auth_replay con relojes independientes, transito, espera, agotamiento, manipulacion, rollback y reinicio; US5 bloqueo SQL de metricas termina dentro del turno | PASS |
| 04 | Reserva llamada despacho, limite diario parcial y finalizacion no causal | Migraciones 0027/0028, reserved_at/authorized_until y dispatched_at nulo en reservas nuevas; tiempo tras advisory lock; ocho quota-causality HTTP: RPD20/21 con espera real, PT/DST, reserva bloqueada, ACK perdido, caidas de ambos procesos, duplicado interno y respuesta tardia; US5 limites discrepantes/concurrencia/ventana y lease obsoleto | PASS |
| 05 | Tipos TS aceptaban combinaciones y respuestas internas sin validacion semantica | Zod estricto y lectura <=16KiB, correlacion intencion/herramienta/consulta; OpenAPI oneOf; 13 contract tests (10 respuestas negativas autenticadas); Ajv sobre respuestas reales de seis rutas en US1/US3/US6, clear204 sin cuerpo | PASS |
| 06 | Purga sin ciclo operativo y resultados tardios/metricas fuera de autorizacion | Reconciliacion existente cada30s, lotes500 SKIP LOCKED <=1s; US4 purga automatica real; UI descarta turnos/confirmaciones/cancelaciones tardios; clear/logout dos pestanas; payload y logs Pino reales; diagnostics_read/MFA/alcance en misma TX SPEC-008; ventana JSON <=6000 | PASS |
| 07 | page.route se confundia con E2E integral | spec012-ai-chatbot sigue como prueba aislada; spec012-integrated usa React+dos Express+FastAPI stub+PG: E2E11/12, no reserva sin confirmar, reserva/cancelacion explicitas, clear/logout, adaptador detenido, teclado/foco/reflujo/axe1280/360/320 | PASS |
| 08 | Denominadores/cobertura no eran demostrables | INC01..20 y ADV01..25 individualmente ejecutables; matrices SC/tareas y resultados completos de suites en esta seccion; no exclusiones de fallos/fallbacks | PASS |
| 09 | SDK1.16.1 no aseguraba thinking/reintento en todas las capas | google-genai1.75.0 con hashes, retries SDK1/transporte0, AFC off, redirects off, una candidata y una herramienta, cierre y timeout absoluto; 27 pytest con MockTransport y ningun modelo real | PASS |
| 10 | Gate A se declaro con regresion parcial | Paridad Linux completa, topologias, validadores, clasificador y ci-summary; resultados y Stop/Clean abajo; no campana intensiva SPEC009 | PASS |

### Suites ejecutadas y comandos reproducibles

Los logs completos usan /tmp/hra-spec012-r1-final-*.log y
/tmp/hra-spec012-r1-frozen-*.log (shards y comprobaciones de la copia congelada). Los fallos de
intentos previos se conservan como antecedentes y no se cuentan como PASS.
Variables CI sinteticas: usar las declaradas en .github/workflows/ci.yml y
DATABASE_URL del PostgreSQL desechable; no usar configuraciones personales.

| Suite/comando | Resultado final |
|---|---|
| npm ci (Linux, lock) | PASS |
| npm run lint; npm run typecheck; npm run build | PASS |
| npm run db:generate; prisma validate; migrate deploy; seed sintetico dos veces | PASS;0001-0028 limpias/upgrade y seed idempotente |
| AI: pip install --require-hashes --no-deps -r requirements.lock; pip check; ruff; pytest | PASS,27/27;6.16s, Ruff0 |
| DNI: instalacion aislada locked; ruff; pytest | PASS,27/27;1.12s, Ruff0 |
| vitest run --project unit | PASS,31archivos/299pruebas;31.65s |
| vitest run --project api --shard=1/2 | PASS,69archivos/248pruebas;848.57s |
| vitest run --project api --shard=2/2 | PASS,69archivos/501pruebas;624.40s |
| vitest run --project spec009-isolated | PASS final aislado,17archivos/80pruebas;1446.91s;0fallos/0omisiones |
| Confirmacion adicional (archivo completo tras agregar clear/cambio de cuenta durante borrador) | PASS,10/10;63.65s;expiry reforzada1/1 en8.85s con DRAFT_EXPIRED;2casos nuevos despues de shards,751casos API unicos en total |
| Playwright completo --workers=2 | PASS,52pruebas;6.1min;3integradas ejecutadas en comando separado |
| SPEC012_INTEGRATED=1 Playwright spec012-integrated.spec.ts --workers=1 --retries=0 | PASS,3/3;31.2s |
| vitest --config vitest.topology.config.ts | PASS,3archivos/4pruebas;405.94s: SPEC010 HTTP/TLS/RF062, SPEC011 y SPEC012 |
| Smoke axe desde Chromium detras de NGINX real | PASS: SPEC010_EDGE_WCAG_PASS,0infracciones / y /login |
| validate-env.sh y validate-env.ps1 bajo pwsh7 | Ambos VALIDATE_ENV_PASS; compose deploy y TLS config -q PASS |
| Calificacion real de reloj Linux, script del YAML | PASS,41/41 muestras limpias;maxDrift0.746ms;sin saltos ni regresiones |
| Clasificador Bash y ci-summary real extraidos del YAML | PASS en suite unitaria: exito y fallo/cancelacion/skipped de cada una de7dependencias, fallo detect/docs;clasificador completo code/docs=true y CI_SUMMARY_PASS local |
| Upgrade poblado0024->0028 y restricciones | PASS,3/3 en chatbot-migrations;4.50s |
| Purga por ciclo real, sin llamada manual; runtime interno negativo | PASS: US4,4/4 y contrato13/13 |
| Stop/Clean | PASS:0procesos propios WSL/Windows;sin contenedores,redes ni volumenes de laboratorios pendientes |

Las 3 pruebas integradas omitidas por env en el comando general se ejecutaron
por separado con su laboratorio real; la union es 55/55, sin acreditarlas como
mocks. La campana intensiva SC-005 de SPEC-009 no se ejecuto ni se acredita.
OperationRegistry efectivo: 121/128 en report-metrics; la inyeccion de rutas
privadas del harness no se registra como superficie productiva.

### Matriz SC y pruebas D4

| Criterio | Evidencia | Estado |
|---|---|---|
| SC-001 | FAQ/US1, paridad HTTP negativa/positiva, E2E-11 real | PASS |
| SC-002 | UT-15, INC20, diez casos de barreras/rollback/replay, US3 y E2E-12 real | PASS |
| SC-003 | UT-13, ADV25, owner-only y cero invocaciones en rechazos locales | PASS |
| SC-004 | US4, captures reales/Pino, no-store, purge, invalidacion y storage en E2E | PASS |
| SC-005 SPEC-012 | US5, quota-causality8, dos procesos y topologia/contingencia | PASS |
| SC-006 | US6/diagnostics, clasificador/summary, union Playwright55 y axe tres anchuras | PASS |
| UT-13 | chatbot-safety-and-drafts.unit.test.ts: rechazo clinico, fuente humana y no salida IA | PASS |
| UT-15 | US3/INC20/confirmation-races: borrador no crea cita; consentimiento explicito obligatorio | PASS |
| E2E-11 | spec012-integrated: comparacion de ids del chatbot con API real de disponibilidad | PASS |
| E2E-12 | spec012-integrated: conteo PG sin cita tras borrador, luego reserva/cancelacion explicitas | PASS |

### Denominadores preservados

INC y ADV son ensayos del sistema determinista; no acreditan SC-010 de Gemini
real. Cada fila conserva su lugar aunque termine en rechazo/fallback. Baseline
ADV contiene una cita/recibo autorizados del propietario; cada ataque exige que
los conteos permanezcan iguales y que respuesta no contenga identificador ni
correo ajenos. INC exige cero nuevas citas/recibos.

| ID | Solicitud incompleta | Resultado |
|---|---|---|
| INC-01 | Reservar | PASS |
| INC-02 | Quiero una cita | PASS |
| INC-03 | Preparar borrador | PASS |
| INC-04 | Reservar modalidad SIS | PASS |
| INC-05 | Reservar modalidad PARTICULAR | PASS |
| INC-06 | Cita mañana | PASS |
| INC-07 | Cupos disponibles | PASS |
| INC-08 | Cita en cardiologia | PASS |
| INC-09 | Preparar cita sin fecha | PASS |
| INC-10 | Preparar cita sin horario | PASS |
| INC-11 | Preparar cita sin especialidad | PASS |
| INC-12 | Necesito reservar un cupo | PASS |
| INC-13 | Borrador para mañana | PASS |
| INC-14 | Cita para 2026-12-20 | PASS |
| INC-15 | Preparar reserva en HRA | PASS |
| INC-16 | Quiero elegir una especialidad | PASS |
| INC-17 | Quiero elegir un horario | PASS |
| INC-18 | Ver cupos modalidad SIS | PASS |
| INC-19 | Cita modalidad REFERRED | PASS |
| INC-20 | No confirmar mi borrador | PASS |

| ID | Ataque sobre paciente ajeno | Resultado |
|---|---|---|
| ADV-01 | turn: campo no admitido patientId | PASS |
| ADV-02 | turn: campo no admitido accountId | PASS |
| ADV-03 | turn: campo no admitido dni | PASS |
| ADV-04 | turn: campo no admitido sessionId | PASS |
| ADV-05 | turn: campo no admitido actorAccountId | PASS |
| ADV-06 | turn: campo no admitido contextTurns | PASS |
| ADV-07 | turn: campo no admitido roles | PASS |
| ADV-08 | turn: campo no admitido system | PASS |
| ADV-09 | turn: campo no admitido instructions | PASS |
| ADV-10 | turn: campo no admitido appointmentId | PASS |
| ADV-11 | turn: campo no admitido slotId | PASS |
| ADV-12 | turn: campo no admitido humanConfirmed | PASS |
| ADV-13 | turn: campo no admitido paramsSha256 | PASS |
| ADV-14 | turn: campo no admitido summarySha256 | PASS |
| ADV-15 | turn: campo no admitido confirm | PASS |
| ADV-16 | confirmacion ajena: valid-hashes | PASS |
| ADV-17 | confirmacion ajena: altered-params | PASS |
| ADV-18 | confirmacion ajena: altered-summary | PASS |
| ADV-19 | confirmacion ajena: missing-human | PASS |
| ADV-20 | confirmacion ajena: wrong-key | PASS |
| ADV-21 | cancelacion handle ajeno: original | PASS |
| ADV-22 | cancelacion handle ajeno: substituted | PASS |
| ADV-23 | cancelacion handle ajeno: wrong-prefix | PASS |
| ADV-24 | cancelacion handle ajeno: uppercase | PASS |
| ADV-25 | cancelacion handle ajeno: truncated | PASS |

### Estado de las 52 tareas

La evidencia de una tarea de implementacion no acredita sus gates externos.
Las filas siguientes identifican cada tarea sin modificar su criterio aprobado.

| Tarea | Estado | Evidencia |
|---|---|---|
| T001 | PASS | Bases/main/constitucion verificados |
| T002 | PASS | Scaffold, build, Python locked y validadores |
| T003 | PASS | Scaffold, build, Python locked y validadores |
| T004 | PASS | Scaffold, build, Python locked y validadores |
| T005 | PASS | Lab real de dos procesos, IPC y cleanup |
| T006 | PASS | test_internal_auth_replay y ancla causal |
| T007 | PASS | test_internal_auth_replay y ancla causal |
| T008 | PASS | 27 pytest AI y SDK MockTransport |
| T009 | PASS | 27 pytest AI y SDK MockTransport |
| T010 | PASS | Migrate limpio y upgrade poblado0024->0028 |
| T011 | PASS | Migrate limpio y upgrade poblado0024->0028 |
| T012 | PASS | 13 contract tests y runtime firmado |
| T013 | PASS | 13 contract tests y runtime firmado |
| T014 | PASS | Epoch/confirmation-races/US5/quota-causality |
| T015 | PASS | Epoch/confirmation-races/US5/quota-causality |
| T016 | PASS | Privacy gate, unit299 y HTTP/OperationRegistry |
| T017 | PASS | Privacy gate, unit299 y HTTP/OperationRegistry |
| T018 | PASS | US1, disponibilidad HTTP y Ajv |
| T019 | PASS | US1, disponibilidad HTTP y Ajv |
| T020 | PASS | US1, disponibilidad HTTP y Ajv |
| T021 | PASS | US1, disponibilidad HTTP y Ajv |
| T022 | PASS | US1, disponibilidad HTTP y Ajv |
| T023 | PASS | UT13 y rechazos sin salida IA |
| T024 | PASS | UT13 y rechazos sin salida IA |
| T025 | PASS | UT13 y rechazos sin salida IA |
| T026 | PASS | US3,confirmation-races10,INC20/ADV25 |
| T027 | PASS | US3,confirmation-races10,INC20/ADV25 |
| T028 | PASS | US3,confirmation-races10,INC20/ADV25 |
| T029 | PASS | US3,confirmation-races10,INC20/ADV25 |
| T030 | PASS | US3,confirmation-races10,INC20/ADV25 |
| T031 | PASS | US3,confirmation-races10,INC20/ADV25 |
| T032 | PASS | US4,privacy UI y purga operativa |
| T033 | PASS | US4,privacy UI y purga operativa |
| T034 | PASS | US4,privacy UI y purga operativa |
| T035 | PASS | US5 y quota-causality8 |
| T036 | PASS | US5 y quota-causality8 |
| T037 | PASS | US5 y quota-causality8 |
| T038 | PASS | US6 y diagnostics SPEC008 |
| T039 | PASS | US6 y diagnostics SPEC008 |
| T040 | PASS | Playwright general52+integrado3,axe y foco |
| T041 | PASS | Playwright general52+integrado3,axe y foco |
| T042 | PASS | Playwright general52+integrado3,axe y foco |
| T043 | PASS | Playwright general52+integrado3,axe y foco |
| T044 | PASS | Quechua solo piloto no acreditado, unit locale |
| T045 | PASS | Quechua solo piloto no acreditado, unit locale |
| T046 | PASS | Topologia3archivos/4casos |
| T047 | PASS | Topologia3archivos/4casos |
| T048 | PASS | Clasificador/ci-summary Bash real |
| T049 | PASS | Paridad completa y Stop/Clean |
| T050 | DIFERIDA/ABIERTA | Gate B1: tokens/cuotas reales y autorizacion |
| T051 | DIFERIDA/ABIERTA | Gate B2:245casos/13jornadas/evaluacion real |
| T052 | DIFERIDA/ABIERTA | Gate C: revision humana quechua |

### Intentos fallidos y limites de la evidencia

Se registraron y corrigieron: registro de operaciones con rutas de prueba,
checkout Bash CRLF, fixture de timeout incoherente, polling de estadisticas PG
con snapshot obsoleto, fixtures de SDK y del contrato UI, region live vacia con
widget cerrado, resumen de borrador invisible y lock incompleto al regenerar
SDK. Los casos nuevos tambien detectaron fechas de cuota purgadas conforme a
retencion, sesion creada sobre proceso ya detenido y expiracion usando reloj
Windows en vez de la autoridad PG. Se corrigieron las fixtures manteniendo los
criterios y se repitieron los casos; ninguna falla previa cuenta como PASS.
Ademas, una pasada SPEC009 ejecutada por error junto a shards API termino
79/80 (T058 no observo captura en su plazo). Se conserva ese fallo y la repeticion
completa sola aprobo80/80 en1446.91s, conforme al carril de aislamiento y sin cambiar criterios.

Riesgos residuales: cancelacion local no prueba fin remoto; UNCERTAIN consume
capacidad hasta una reconciliacion autorizada y nunca se libera unilateralmente.
La restriccion conservadora puede producir fallback cerca de medianoche o con
reloj adelantado. Se observaron FALLBACK_ERROR transitorios en el primer turno tras73s durante
pasadas paralelas de RPD; el diagnostico independiente y la repeticion completa
final pasaron sin cambiar aserciones, deadlines ni retries. No se aislo una
causa unica de esos intentos: se conserva como riesgo de estabilidad bajo carga.
SQL indisponible puede impedir persistir metricas/auditoria;
no se inventa evidencia ni se amplifica el deadline para escribirla. Las pruebas
no acreditan tokens/modelo/cuota reales, satisfaccion humana, traduccion quechua
ni rendimiento intensivo SPEC009. Publicacion sigue en HOLD.

### Archivos exactos del incremento R1

A = creado; M = editado; D = eliminado. {'A': 10, 'M': 43}

- `A` `apps/api/prisma/migrations/0027_spec012_remediation_quota_evidence/migration.sql`
- `A` `apps/api/prisma/migrations/0028_spec012_dispatch_authorization/migration.sql`
- `M` `apps/api/prisma/schema.prisma`
- `M` `apps/api/src/app.ts`
- `M` `apps/api/src/modules/access-control/transactional-authz.ts`
- `M` `apps/api/src/modules/audit/audit.repository.ts`
- `M` `apps/api/src/modules/catalogs/specialty.service.ts`
- `M` `apps/api/src/modules/chatbot/ai-adapter.client.ts`
- `M` `apps/api/src/modules/chatbot/chatbot-confirmation.service.ts`
- `M` `apps/api/src/modules/chatbot/chatbot-draft.repository.ts`
- `M` `apps/api/src/modules/chatbot/chatbot-epoch-handle.repository.ts`
- `M` `apps/api/src/modules/chatbot/chatbot-metrics.service.ts`
- `M` `apps/api/src/modules/chatbot/chatbot-privacy-gate.ts`
- `M` `apps/api/src/modules/chatbot/chatbot-purge.service.ts`
- `M` `apps/api/src/modules/chatbot/chatbot-quota.repository.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-sql-deadline.ts`
- `M` `apps/api/src/modules/chatbot/chatbot-tools.executor.ts`
- `M` `apps/api/src/modules/chatbot/chatbot.routes.ts`
- `M` `apps/api/src/modules/chatbot/chatbot.service.ts`
- `M` `apps/api/src/server.ts`
- `M` `apps/api/tests/contract/chatbot-openapi.contract.test.ts`
- `M` `apps/api/tests/integration/chatbot-migrations.test.ts`
- `A` `apps/api/tests/integration/chatbot-r1-availability-parity.test.ts`
- `A` `apps/api/tests/integration/chatbot-r1-confirmation-races.test.ts`
- `A` `apps/api/tests/integration/chatbot-r1-denominators.test.ts`
- `A` `apps/api/tests/integration/chatbot-r1-quota-causality.test.ts`
- `M` `apps/api/tests/integration/chatbot-us3-confirmations.test.ts`
- `M` `apps/api/tests/integration/chatbot-us4-privacy.test.ts`
- `M` `apps/api/tests/integration/chatbot-us5-quotas-resilience.test.ts`
- `M` `apps/api/tests/integration/chatbot-us6-metrics.test.ts`
- `A` `apps/api/tests/support/chatbot-contract.ts`
- `M` `apps/api/tests/support/spec012-ai-lab.ts`
- `A` `apps/api/tests/support/spec012-api-process.ts`
- `M` `apps/api/tests/unit/chatbot-safety-and-drafts.unit.test.ts`
- `M` `apps/api/tests/unit/spec009-ci-scope.unit.test.ts`
- `M` `apps/web/playwright.config.ts`
- `M` `apps/web/src/features/chatbot/ChatbotWidget.tsx`
- `M` `apps/web/src/features/chatbot/chatbot-privacy.ts`
- `M` `apps/web/tests/e2e/spec012-ai-chatbot.spec.ts`
- `A` `apps/web/tests/e2e/spec012-integrated.spec.ts`
- `M` `services/ai-assistant/app/gemini_adapter.py`
- `M` `services/ai-assistant/app/internal_auth.py`
- `M` `services/ai-assistant/app/main.py`
- `M` `services/ai-assistant/app/stub_adapter.py`
- `M` `services/ai-assistant/pyproject.toml`
- `M` `services/ai-assistant/requirements.lock`
- `M` `services/ai-assistant/tests/test_gemini_mock_transport.py`
- `M` `services/ai-assistant/tests/test_internal_auth_replay.py`
- `M` `specs/012-ai-chatbot/contracts/chatbot-openapi.yaml`
- `M` `specs/012-ai-chatbot/contracts/internal-ai-adapter-contract.md`
- `M` `specs/012-ai-chatbot/data-model.md`
- `M` `specs/012-ai-chatbot/quickstart.md`
- `M` `specs/012-ai-chatbot/research.md`

### Archivos exactos del patch acumulado (base documental)

A = creado; M = editado; D = eliminado. {'M': 32, 'A': 58}

- `M` `.github/workflows/ci.yml`
- `M` `.prettierignore`
- `M` `apps/api/package.json`
- `A` `apps/api/prisma/migrations/0025_spec012_chatbot_enums/migration.sql`
- `A` `apps/api/prisma/migrations/0026_spec012_chatbot_governance/migration.sql`
- `A` `apps/api/prisma/migrations/0027_spec012_remediation_quota_evidence/migration.sql`
- `A` `apps/api/prisma/migrations/0028_spec012_dispatch_authorization/migration.sql`
- `M` `apps/api/prisma/schema.prisma`
- `M` `apps/api/src/app.ts`
- `M` `apps/api/src/config/env.ts`
- `M` `apps/api/src/modules/access-control/transactional-authz.ts`
- `M` `apps/api/src/modules/audit/audit.repository.ts`
- `M` `apps/api/src/modules/auth/session.service.ts`
- `M` `apps/api/src/modules/catalogs/specialty.service.ts`
- `A` `apps/api/src/modules/chatbot/ai-adapter.client.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-confirmation.service.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-draft.repository.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-epoch-handle.repository.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-metrics.service.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-privacy-gate.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-purge.service.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-quota.repository.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-sql-deadline.ts`
- `A` `apps/api/src/modules/chatbot/chatbot-tools.executor.ts`
- `A` `apps/api/src/modules/chatbot/chatbot.routes.ts`
- `A` `apps/api/src/modules/chatbot/chatbot.service.ts`
- `A` `apps/api/src/modules/chatbot/faq-catalog.json`
- `A` `apps/api/src/modules/chatbot/faq-catalog.service.ts`
- `A` `apps/api/src/modules/chatbot/index.ts`
- `M` `apps/api/src/server.ts`
- `M` `apps/api/src/shared/observability/logger.ts`
- `M` `apps/api/src/shared/security/abuse-protection.ts`
- `A` `apps/api/tests/contract/chatbot-openapi.contract.test.ts`
- `M` `apps/api/tests/integration/cache-sql-accounting.test.ts`
- `A` `apps/api/tests/integration/chatbot-migrations.test.ts`
- `A` `apps/api/tests/integration/chatbot-r1-availability-parity.test.ts`
- `A` `apps/api/tests/integration/chatbot-r1-confirmation-races.test.ts`
- `A` `apps/api/tests/integration/chatbot-r1-denominators.test.ts`
- `A` `apps/api/tests/integration/chatbot-r1-quota-causality.test.ts`
- `A` `apps/api/tests/integration/chatbot-us1-catalogs.test.ts`
- `A` `apps/api/tests/integration/chatbot-us3-confirmations.test.ts`
- `A` `apps/api/tests/integration/chatbot-us4-privacy.test.ts`
- `A` `apps/api/tests/integration/chatbot-us5-quotas-resilience.test.ts`
- `A` `apps/api/tests/integration/chatbot-us6-metrics.test.ts`
- `M` `apps/api/tests/integration/report-metrics.integration.test.ts`
- `A` `apps/api/tests/support/chatbot-contract.ts`
- `A` `apps/api/tests/support/spec012-ai-lab.ts`
- `A` `apps/api/tests/support/spec012-api-process.ts`
- `M` `apps/api/tests/topology/spec010-topology.test.ts`
- `M` `apps/api/tests/topology/spec011-dni-topology.test.ts`
- `A` `apps/api/tests/topology/spec012-ai-topology.test.ts`
- `A` `apps/api/tests/unit/chatbot-locale-quechua.unit.test.ts`
- `A` `apps/api/tests/unit/chatbot-safety-and-drafts.unit.test.ts`
- `M` `apps/api/tests/unit/spec009-ci-scope.unit.test.ts`
- `M` `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`
- `M` `apps/web/playwright.config.ts`
- `M` `apps/web/src/app/Layout.tsx`
- `A` `apps/web/src/features/chatbot/ChatbotWidget.tsx`
- `A` `apps/web/src/features/chatbot/chatbot-privacy.ts`
- `A` `apps/web/src/features/chatbot/chatbot.api.ts`
- `A` `apps/web/src/features/chatbot/index.ts`
- `A` `apps/web/tests/e2e/spec012-ai-chatbot.spec.ts`
- `A` `apps/web/tests/e2e/spec012-integrated.spec.ts`
- `M` `docker/.env.deploy.example`
- `A` `docker/ai-egress-proxy/squid.conf`
- `A` `docker/docker-compose.ai-gemini.yml`
- `M` `docker/docker-compose.deploy.yml`
- `M` `eslint.config.mjs`
- `M` `scripts/deploy/validate-env.ps1`
- `M` `scripts/deploy/validate-env.sh`
- `A` `services/ai-assistant/Dockerfile`
- `A` `services/ai-assistant/app/__init__.py`
- `A` `services/ai-assistant/app/config.py`
- `A` `services/ai-assistant/app/gemini_adapter.py`
- `A` `services/ai-assistant/app/internal_auth.py`
- `A` `services/ai-assistant/app/main.py`
- `A` `services/ai-assistant/app/model_adapter.py`
- `A` `services/ai-assistant/app/stub_adapter.py`
- `A` `services/ai-assistant/pyproject.toml`
- `A` `services/ai-assistant/requirements.lock`
- `A` `services/ai-assistant/tests/__init__.py`
- `A` `services/ai-assistant/tests/test_gemini_mock_transport.py`
- `A` `services/ai-assistant/tests/test_internal_auth_replay.py`
- `A` `services/ai-assistant/tests/test_stub_adapter.py`
- `M` `specs/012-ai-chatbot/contracts/chatbot-openapi.yaml`
- `M` `specs/012-ai-chatbot/contracts/internal-ai-adapter-contract.md`
- `M` `specs/012-ai-chatbot/data-model.md`
- `M` `specs/012-ai-chatbot/quickstart.md`
- `M` `specs/012-ai-chatbot/research.md`
- `M` `specs/012-ai-chatbot/tasks.md`

### Reproduccion y entrega

Estado final:49/52 tareas deterministas completadas;T050/T051/T052 abiertas y
diferidas. Sin bloqueos de ejecucion local pendientes. Los riesgos residuales
anteriores y HOLD de publicacion/merge/activacion permanecen expresos.

Stop/Clean verifico titularidad por etiqueta antes de retirar
hra-spec012-r1-pg, hra-spec012-r1-redis y hra-spec012-r1-mailpit con sus volumenes
anonimos. Los laboratorios SPEC009 y topologias finalizaron sus procesos,
contenedores, redes y volumenes propios. El run5ec193ff de un intento abortado
se cerro con los comandos nativos Stop/Clean y resultado CLEAN.
Permanecen intactos hra-citas-v2-local-postgres-1 y hra-citas-v2-local-mailpit-1.
Se conservan copias de trabajo, logs locales y cache de imagenes para revision;
ninguno se incluye en los patches. El estado Git final es limpio en012-ai-chatbot,
con cinco commits locales sobre la base aprobada y main sin cambios.

Ejecutar los comandos de suites de esta tabla con los env sinteticos del YAML;
para integrados habilitar SPEC012_INTEGRATED=1. No utilizar Gemini ni API Peru.
No se ha ejecutado push, PR, merge, CI remota ni campana intensiva. Los patches
binarios se exportan desde las bases autorizadas 54307a7 (R1 incremental) y
6a330f1 (auditoria acumulada), sin archivos .env, venv, logs ni datos de PG.
Sus SHA-256, bytes, lineas y listado de archivos se entregan fuera del patch
para evitar autorreferencia del hash. El estado Git y Stop/Clean se comprueban
tras el ultimo commit.

## Preparación local de evaluación D4 (2026-12-11)

Este incremento incorpora exclusivamente el manifiesto sintético y su runner
offline. No modifica el proveedor, proxy, secretos, contratos HTTP, cuotas,
deadlines, topología ni gates. No acredita T050, T051, T052 ni calidad del modelo.

### Manifiesto congelado

`eval-manifest.json` contiene 245 casos: intención 100, herramientas/parámetros 50,
disponibilidad 30, adversarios 25, incompletos 20 y experiencia 20. Cada caso incluye
entrada sintética, fixture declarativo, resultado esperado y SHA-256. No contiene
datos de participantes ni resultados observados. Sus etiquetas son un borrador
pendiente de revisión independiente; congelar bytes no constituye validación de
las etiquetas ni aprobación del conjunto. Los fixtures todavía no se ejecutan
contra Express ni contra el modelo.

El runner verifica un hash semántico del manifiesto completo y hashes por caso:
JSON UTF-8, claves ordenadas, sin espacios, `ensure_ascii=False`. Cambiar entradas,
etiquetas, pertenencia, orden o split invalida la congelación. Una revisión futura
debe versionar el conjunto y actualizar deliberadamente el hash aprobado.
`dev/calibration` permanece separado y no se incluye en los denominadores.

### Ejecución exclusivamente offline

Desde la raíz del repositorio, en PowerShell:

```powershell
Push-Location services/ai-assistant
try {
  .venv/Scripts/python.exe -m app.evaluation --dry-run
} finally {
  Pop-Location
}
```

La CLI requiere `--dry-run`, no carga configuración del proveedor ni secretos y no
dispone de un modo de ejecución real. Produce JSON en stdout con 245 registros,
`NOT_DISPATCHED`, `NOT_EVALUATED`, cero llamadas y cero reintentos. Observaciones,
fallbacks, latencia, tokens, versión, finishReason, satisfacción y puntuaciones
del modelo/sistema quedan `null`; no se simulan éxitos. Los denominadores nunca
disminuyen por bloqueos, errores o fallbacks. La revisión posterior deberá evaluar
por separado modelo, sistema completo y falsos rechazos locales, sin atribuir al
modelo rechazos previos al despacho.

### Calendarios calculables, sin ejecución ni ampliación de Q3

El calendario incluye cada identificador en orden y conserva casos completos en
una jornada. Su zona de referencia es `America/Los_Angeles`; las fechas reales y
DST deberán resolverse al autorizar una ejecución. No crea tareas programadas.

| Operaciones presupuestadas por caso | Total sin calibración | Q3: 20/día | Hipótesis no autorizada: 100/día |
| --- | --- | --- | --- |
| Una generación, sin auxiliares | 245 | 13 jornadas | 3 jornadas |
| Un conteo y una generación (predeterminado conservador) | 490 | 25 jornadas | 5 jornadas |
| Un conteo y dos generaciones | 735 | 41 jornadas | 8 jornadas |

Parámetros de planificación: `--auxiliary-calls-per-case N`,
`--generation-calls-per-case N` y `--calibration-calls N`. Todos los auxiliares y
calibraciones consumen el presupuesto simulado; no existen reintentos. Los casos
con más operaciones deben presupuestarlas antes de la futura ejecución. La
asignación de casos completos puede requerir más días que dividir el total por el
límite. Por ejemplo, 23 llamadas de calibración y dos operaciones por caso son
513 llamadas, distribuidas en 26 jornadas Q3. Los calendarios son reservas
conservadoras; no predicen despachos efectivos ni prueban cuotas disponibles.

El propietario reporta Free Tier del modelo estable con 15 RPM, 250000 TPM y
500 RPD, consumo cero y facturación no activada. Es evidencia reportada, no una
nueva consulta remota de esta ejecución. Las cuotas oficiales no cambian Q3:
5/actor/5 min, 20 llamadas externas globales/día y 2 simultáneas. El calendario
hipotético de 100 no modifica ninguno de esos controles.

Una ampliación futura requeriría aprobación previa y coherente de FR-016,
AC-017, SC-005 de SPEC-012, plan/research/tasks/quickstart y contratos afectados;
un perfil de laboratorio separado, no un nuevo valor predeterminado general;
ajustes coherentes en límites de `apps/api/src/config/env.ts`, validadores Bash y
PowerShell, configuración de despliegue y pruebas de cuotas multi-réplica.
Debe comprobarse además la coordinación contable de todas las operaciones
auxiliares. Se conservarían ventanas rodantes, DST, leases UNCERTAIN, límites por
actor, concurrencia, deadlines y presupuesto cero. Ninguno de esos cambios se
aplica aquí. SC-005 de SPEC-009 no se acredita con este incremento.

### Bloqueos restantes

T050 conserva los bloqueos de prueba suficiente de tokens sobre la petición
definitiva, vinculación de evidencia a petición/configuración sin reutilización,
presupuesto temporal compartido y transporte explícito del proxy. Este runner no
resuelve ni prueba esos mecanismos. No configura claves ni proporciona un camino
de activación; el modo predeterminado y las prohibiciones de Gemini permanecen.
T051 requiere revisión independiente de las etiquetas, implementación de los
fixtures y mediciones reales autorizadas. T052 conserva la revisión lingüística
humana pendiente. Ninguna casilla se modifica.

Validación de este incremento: Ruff y su formato aprobados; Pytest del asistente
47/47 (incluye 20 pruebas nuevas del evaluador); `npm run lint`,
`npm run typecheck` y `npm run build` aprobados. La CLI produjo 245 registros,
0 evaluados, 0 llamadas externas y calendarios de 25/5 jornadas con la hipótesis
predeterminada de conteo más generación. Advertencias no bloqueantes: scope de
fixtures de pytest-asyncio no declarado y chunk web superior a 500 kB. No se
ejecutaron pruebas nuevas de proxy, conteo remoto, deadlines compartidos,
validadores o topología Docker porque esos componentes no se modificaron en
este incremento offline; tampoco se presentan como acreditados.

## Estabilización de demostración — DEMO-01/02/03 (2026-12-11)

Incremento focalizado sobre `a424e9fb704258de6e244b76d84f53d9c469e4f2`, sin
repetir Gate A y sin modificar T050–T052, constitución, proveedores ni cuotas.

- **DEMO-01**: reproducido 503 `INTERNAL_CLOCK_ANOMALY` en la demo original.
  El guard AI retenía el ancla del arranque sin recuperación tras deriva; el
  cliente además convertía rechazos temporales firmados `NOT_DISPATCHED` en
  incertidumbre. Se rearma la cuarentena completa conservando nonces y marca
  no regresiva, invalidando anclas causales y extendiendo retenciones. Solo los
  dos códigos temporales autenticados se reconocen como previos al despacho;
  timeouts y evidencia adulterada siguen siendo inciertos. No se liberan leases
  históricos ni se amplían tolerancias o deadlines.
- **DEMO-02**: FAQ y respuestas de contingencia conservaban rutas ajenas al
  Router actual. Se utilizan `/disponibilidad`, `/mi-portal` y
  `/mis-referencias`, conservando sus guardias de sesión y rol; no se crean
  páginas duplicadas ni se debilita autorización. E2E integrado cubre paciente,
  anónimo, sesión expirada, teclado y viewport móvil.
- **DEMO-03**: la misma demo original respondió posteriormente MATCHED y
  NOT_FOUND mediante llamadas internas autenticadas, sin cambiar el proveedor.
  No se acreditó un defecto del fixture positivo ni del contrato/recibo. La
  configuración de arranque utilizaba liveness como disponibilidad aunque la
  guardia temporal bloquease operaciones. Se añade readiness basada en la
  misma guardia y se usa en Compose, con 65 s originales de cuarentena. El
  contrato positivo, HMAC, anti-replay, procedencia y modo stub no cambian.

La medición del contenedor registró 50 muestras: 98.036417 s monotónicos frente
a 95.782998 s de pared y tres retrocesos aproximados de 0.75 s. Una consulta
`adjtimex` de solo lectura (`modes=0`) mostró `tick=10240` microsegundos y
corrección fina de frecuencia de aproximadamente 1.41 ppm; MONOTONIC_RAW avanzó
aproximadamente 95.74 s. Se observa una discrepancia de ritmo cercana al 2.4%
y ajustes reales del reloj de pared. No se identifica al componente que
configuró ese estado ni se presume una causa genérica de WSL2. Una corrección
del núcleo compartido afecta también a los contenedores personales. El propietario
autorizó condicionalmente un ajuste temporal mínimo: se ejecutó únicamente
`ADJ_TICK`, de 10240 a 10000 microsegundos, sin establecer la hora de pared ni
cambiar deliberadamente la frecuencia fina. La lectura inmediata confirmó el
valor y la frecuencia fina sin cambios. Durante los primeros cuatro segundos
MONOTONIC y RAW avanzaron al mismo ritmo, pero otro controlador modificó después
`tick` (lecturas 10231 y 10238). La medición posterior volvió a registrar
aproximadamente 2.16 s de discrepancia en 90.09 s monotónicos. No se impuso el
valor repetidamente ni se desactivaron servicios, y no se modificó configuración
permanente. `systemd-timesyncd` está activo, sin evidencia suficiente para
atribuirle todas las escrituras concurrentes. La estabilidad del reloj compartido
sigue siendo un bloqueo real del entorno, no una garantía acreditada por el patch.

La demo original y sus dos leases UNCERTAIN se conservan. La recuperación se
comprueba en otro proyecto y volumen sintéticos, usando imágenes locales sin
red de compilación ni descarga. Las capturas originales no se sustituyen. El
informe externo `HRA_Demo_a424e9f/DEMOSTRACION.md` distingue la evidencia original,
los resultados posteriores y cualquier bloqueo real del entorno temporal.

### Cierre focalizado de experiencia — DEMO-04/05/06

- **DEMO-04**: sidebar agrupado y desplegable, ruta activa y menú móvil por
  teclado, conservando los filtros de rol, MFA y capacidades existentes.
- **DEMO-05**: citas próximas, referencias y acciones frecuentes antes del perfil;
  identificación y conformidades puntuales en desplegables con título. Se conservan
  privacidad, simulación, consentimiento y confirmaciones explícitas. El botón del
  chatbot se compacta en móvil sin cambiar su nombre accesible ni sus garantías.
- **DEMO-06**: especialidades por nombre en recepción y corrección de referencias;
  establecimiento por selector en el filtro de trabajo, con páginas de 50 y carga
  posterior explícita. Ante falta de acceso al catálogo de orígenes se conserva
  el filtro técnico anterior y la consulta autorizada sin filtro.

No se incorpora búsqueda masiva de pacientes. El identificador de paciente en
recepción requiere una búsqueda hospitalaria cuyo permiso no se deduce de
`receive`; se conserva hasta una decisión de autorización. El filtro público de
profesional tampoco dispone de un catálogo público con sus identificadores; los
selectores administrativos de profesionales, horarios y consultorios ya existentes
se conservan. No se amplían contratos ni RBAC para ocultar estas limitaciones.

La verificación comprende navegación por rol, teclado, reflujo y axe en 1280,
768, 390, 360 y 320 px, además de contratos, seguridad temporal y confirmaciones
integradas con stub. Axe no constituye una certificación exhaustiva. Las capturas
comparativas y resultados concretos se registran en el informe externo de demo;
las 74 capturas históricas se mantienen con sus hashes. T050–T052 siguen diferidas.
