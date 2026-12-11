# Quickstart & Validation Guide: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature**: `012-ai-chatbot` | **Status**: Specify, Clarify, Plan, Tasks y Analyze ejecutados (`AN-012-01`–`AN-012-08` cerrados; Implementación y acreditaciones pendientes)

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
