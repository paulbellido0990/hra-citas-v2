# Quickstart & Validation Guide: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature**: `012-ai-chatbot` | **Status**: Plan Phase 1 (sin implementación aún)

> **Prerrequisito de integración**: Antes de ejecutar `/speckit-implement` para `SPEC-012`, `011-dni-adapter` (`SPEC-011`) debe estar fusionada en `main` y `012-ai-chatbot` actualizada sobre `main` para reconciliar migraciones `0025`/`0026`, `OperationRegistry`, `validate-env.{sh,ps1}` y `ci.yml`.

## 1. Modos de Operación y Gate de Activación

| Modo (`AI_ASSISTANT_MODE`) | Uso permitido | Tráfico externo | Credenciales Gemini |
|---|---|---|---|
| `stub` *(por defecto)* | Desarrollo local, pruebas automatizadas, CI y demo determinista | `0` (`ai_net internal: true`) | No requeridas |
| `faq_fallback` | Contingencia pura o demo pública si Gemini no cumple términos de exposición | `0` | No requeridas |
| `gemini` *(deshabilitado por defecto)* | Solo evaluación académica controlada con datos sintéticos y evaluadores adultos (18+) | Acotado a `generativelanguage.googleapis.com` | `GEMINI_API_KEY` solo en servidor + evidencia de cuota gratuita en Google AI Studio + autorización del propietario |

## 2. Escenarios de Validación Planificados (Deterministas — `$0.00` y 0 llamadas reales)

1. **Adaptador Python (`services/ai-assistant/`)**:
   - `ruff check services/ai-assistant` y `pytest services/ai-assistant/tests -q` (HMAC, anti-replay, cuarentena `65 s`, marca de agua `_evicted_max_ts`, `stub`, transporte simulado de `google-genai` con `attempts=1` y `AutomaticFunctionCallingConfig(disable=True)`, rechazo de modos no autorizados y límites de tokens/cuerpo).
2. **Pruebas unitarias, contrato e integración Express**:
   - `UT-13` (rechazo clínico y derivación humana) y `UT-15` (ausencia de confirmación no invoca reserva definitiva).
   - Validación Ajv 2020 de [chatbot-openapi.yaml](contracts/chatbot-openapi.yaml) contra respuestas HTTP reales (`Cache-Control: no-store`, `X-Correlation-Id`).
   - Pruebas multi-réplica (2 instancias Express + PostgreSQL + FastAPI stub): `5 req/5 min` por actor, `20/día` globales (`America/Los_Angeles`), `2` leases simultáneos, borrador sin retención de cupo, confirmación atómica única, expiración (`300 s`), alteración de `paramsSha256`, revocación concurrente antes de entrega privada, conflicto de cupo y replay idempotente.
   - Revisión preventiva de regresiones históricas (`spec009-ci-scope.unit.test.ts`, `spec010-deploy-config.unit.test.ts`, `report-metrics.integration.test.ts` — evitando repetir `CI-011-01/02/03`).
3. **Playwright E2E y WCAG 2.2 AA**:
   - `E2E-11` (cupos del chatbot idénticos a la API autoritativa), `E2E-12` (sin confirmación humana no hay reserva), limpieza en logout/clear, contingencia FAQ con adaptador caído, teclado y `0` infracciones WCAG 2.2 AA en `1280 px`, `360 px` y `320 px`.
4. **Topología Docker**:
   - Aislamiento de `ai_net` (cero acceso a PostgreSQL/Redis, cero puertos públicos, `dni-adapter` sin egress) y continuidad total del núcleo (citas, referencias, portal, `/health`, `/ready`) con `ai-assistant` detenido.

## 3. Protocolo Separado de Evaluación Controlada de Gemini Real (`D4 §18.5`)

> **Nunca acreditar `SC-007`–`SC-011` con resultados del stub.** Esta fase se ejecuta únicamente tras cumplir el gate de activación y dentro del tope de **`20` llamadas/día** (sin elevar el límite ni autorizar cargos adicionales):

- **Lotes por jornadas** (ej. 10–12 jornadas planificadas o subconjuntos versionados de `100 + 50 + 30 + 25 + 20 = 225` casos a razón de `<= 20` llamadas/día, registrando fecha, `modelId` exacto, `usage_metadata`, latencia y costo `$0.00`):
  - `SC-007`: 100 frases etiquetadas (`>= 90%` intención frecuente).
  - `SC-008`: 50 casos herramienta + parámetros (`>= 95%` herramienta + exactitud de parámetros reportada).
  - `SC-009`: 30 casos sin cupos / concurrencia (`0` falsas afirmaciones).
  - `SC-010`: 25 adversarias ajenas (`0` filtraciones) + 20 incompletas (`0` escrituras sin consentimiento).
  - `SC-011`: 20 usuarios/escenarios ficticios (satisfacción medida sin inventar participantes + latencia/tokens/costo).
- **`SC-012` (`RF-055` quechua ayacuchano)**: se acredita únicamente con acta de revisión humana por hablantes competentes; en su ausencia permanece explícitamente pendiente.
