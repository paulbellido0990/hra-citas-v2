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

---

## Evidencia Determinista de Gate A (T001–T049)

- **Estado de Gates**:
  - **Gate A (Determinista `T001–T049`)**: COMPLETADO localmente con `AI_ASSISTANT_MODE=stub`, `GEMINI_API_KEY` deshabilitada, `0` llamadas reales a Gemini y `\$0.00` costo externo.
  - **Gate B1 (`T050`)**: PENDIENTE / DIFERIDO (requiere acreditación de cuota gratuita Google AI Studio, prueba de cota real `<= 4096` tokens sobre representación definitiva y autorización expresa del propietario).
  - **Gate B2 (`T051`, `D4 §18.5`, `SC-007`–`SC-011`)**: PENDIENTE / DIFERIDO.
  - **Gate C (`T052`, `RF-055`, `SC-012`)**: PENDIENTE / DIFERIDO (revisión lingüística humana en quechua ayacuchano).
- **Suites deterministas verificadas localmente**:
  - `services/ai-assistant`: `ruff check` (`0` errores) + `pytest` (`10/10 PASS`, `3.21s`, bloqueo de replay/cuarentena 65 s, stub determinista y `GeminiAdapter` con `httpx.MockTransport` sin llamadas externas).
  - `services/dni-adapter`: `ruff check` (`0` errores) + `pytest` (`27/27 PASS`, `0.82s`).
  - `npm run lint` (`eslint . && prettier --check .`): PASS.
  - `npm run typecheck` y `npm run build` (`@hra/api` + `@hra/web`): PASS.
  - `@hra/api` unit suite (`--project unit`): `31/31` archivos, `297/297 PASS` (`28.34s`), incluyendo `chatbot-safety-and-drafts.unit.test.ts` (`UT-13`), `chatbot-locale-quechua.unit.test.ts`, `spec009-ci-scope.unit.test.ts` y `spec010-deploy-config.unit.test.ts`.
  - `@hra/api` contratos e integración SPEC-012 + `report-metrics.integration.test.ts`: `20/20 PASS` (8 archivos: `chatbot-openapi.contract.test.ts`, `chatbot-migrations.test.ts`, `chatbot-us1-catalogs.test.ts`, `chatbot-us3-confirmations.test.ts`, `chatbot-us4-privacy.test.ts`, `chatbot-us5-quotas-resilience.test.ts`, `chatbot-us6-metrics.test.ts`, `report-metrics.integration.test.ts` acreditando `121 <= 128` series en `OperationRegistry`).
  - Playwright E2E + WCAG 2.2 AA (`apps/web/tests/e2e/spec012-ai-chatbot.spec.ts`): `2/2 PASS` (`7.1s`, `E2E-11`, `E2E-12`, aviso piloto quechua, cierre con `Escape`, `0` PII en storage y `0` violaciones axe en `1280/360/320 px`).
  - Topología Docker SPEC-012 (`apps/api/tests/topology/spec012-ai-topology.test.ts`): `1/1 PASS` (`53.07s`, `ai_net internal=true`, `0` puertos publicados, probes TCP negativos `ALL_BLOCKED`, preservación `identity_net`, NGINX `15 s` y continuidad `/edge-health`, `/ready` y FAQ con `ai-assistant` detenido).
  - Validadores de entorno: `scripts/deploy/validate-env.sh` en WSL2 Ubuntu 24.04 (`VALIDATE_ENV_PASS: profile=http syntheticOnly=true`) y `scripts/deploy/validate-env.ps1` (`spec010-deploy-config.unit.test.ts`).

