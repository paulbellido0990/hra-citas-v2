# Implementation Plan: Asistente Virtual Administrativo HRA (SPEC-012)

**Branch**: `012-ai-chatbot` | **Date**: 2026-12-10 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/012-ai-chatbot/spec.md` (Clarified + Post-Plan Audit Remediation `OBS-012-08`–`OBS-012-17`).

## Summary

Implementar el **Asistente Virtual Administrativo HRA (`SPEC-012`)** sobre la topología `React + TypeScript → NGINX (proxy_read_timeout 15s preservado) → 2 réplicas Express → FastAPI auxiliar (services/ai-assistant/ en ai_net) → [ai-egress-proxy opcional] → Gemini API` (modelo candidato `gemini-3.1-flash-lite`, SDK candidato `google-genai` con `HttpOptions(timeout=8_000)` en ms, `HttpRetryOptions(attempts=1)` y `AutomaticFunctionCallingConfig(disable=True)`). Express conserva autoridad exclusiva de autenticación (`hra_sid`/`__Host-hra_sid` + `x-csrf-token`), RBAC/MFA (reutilizando `diagnostics_read` de `SPEC-008` para métricas), reautorización tras I/O externo, transacciones ACID/idempotencia (`withHraWriteGate` de `SPEC-004`) y auditoría. Los visitantes anónimos acceden únicamente a `GET /api/v1/chatbot/faq` (sin bypass CSRF ni apertura de endpoints protegidos). Las cuotas (`5 req/actor/5 min`, `20 RPD` en `America/Los_Angeles`, RPM/TPM, `2` leases con estado `UNCERTAIN` y `quarantine_until = 60 s`) y borradores (`TTL = 300 s`, `sessionEpoch` anti-carrera) se coordinan atómicamente en PostgreSQL. El modo Gemini real permanece deshabilitado por defecto hasta cumplir el gate de activación y evaluación controlada `D4 §18.5` (`>= 13` jornadas para `245` casos a `<= 20/día`).

## Technical Context

**Language/Version**: TypeScript 5.x (Node.js 24 LTS) para `apps/api` y `apps/web`; Python 3.12 para `services/ai-assistant/`.

**Primary Dependencies**: Express, Prisma 7, Zod, Ajv 2020 (`apps/api`); React 19, Vite, Tailwind CSS (`apps/web`); FastAPI, Uvicorn, Pydantic v2, `google-genai` (fijado con versión exacta reproducible y hashes SHA-256 en `services/ai-assistant/requirements.lock` durante `T002`; la prueba de cota `<= 4096` sobre la representación definitiva se acredita en `T050` Gate B1 antes de habilitar `AI_ASSISTANT_MODE=gemini`). Sin base vectorial, sin frameworks de agentes, sin Ollama, sin WebSockets/streaming.

**Storage**: PostgreSQL 16 (migraciones aditivas reservadas `0025`/`0026`: `chatbot_session_epochs`, `chatbot_opaque_handles`, `chatbot_action_drafts`, `chatbot_quota_daily`, `chatbot_quota_dispatch_log`, `chatbot_concurrency_leases`, `chatbot_intent_metrics` y enums cerrados; cero tablas de historial permanente). Catálogo curado del prototipo en `faq-catalog.json`.

**Testing**: `pytest` + `ruff` (`services/ai-assistant/`), Vitest + Supertest + Ajv 2020 (`apps/api`: `UT-13`, `UT-15`, contratos reales, multi-réplica, `UNCERTAIN` leases, `sessionEpoch`, adversarias PII/prompt-injection y topología Docker), Playwright + `@axe-core/playwright` (`apps/web`: `E2E-11`, `E2E-12`, WCAG 2.2 AA en `1280/360/320 px`). Evaluación controlada `D4 §18.5` separada (`13` jornadas mínimas para `245` casos a `<= 20/día`).

**Target Platform**: Linux containers (Docker Compose con `edge_net`, `data_net`, `identity_net` sin egress y `ai_net` `internal: true`, más `ai-egress-proxy` solo en overlay `gemini` autorizado), CI en GitHub Actions `ubuntu-latest`.

**Project Type**: Web application (monolito modular Express + SPA React + servicio auxiliar FastAPI aislado).

**Performance Goals**: Deadlines monotónicos absolutos compatibles con NGINX `15 s` (`OBS-012-08`): SDK `google-genai` **`8,000 ms` (`8 s`)**, HTTP Express→FastAPI **`10,000 ms` (`10 s`)**, turno completo **`12,000 ms` (`12 s`)** (margen `3 s` para SQL/validación/fallback). Cero impacto en `/health`, `/ready` y núcleo con `ai-assistant` detenido.

**Constraints**: `$0.00` cargos adicionales; `0` reintentos externos; `1000` chars/mensaje; `6000` chars contexto (acota tanto el contexto conversacional efímero en memoria de la UI como el contexto textual dinámico reconstruido en servidor para el proveedor, sin aceptar `contextTurns` del navegador y sin sustituir el control de tokens); `4096` tokens entrada (control fail-closed implementado en `T009`/`T016` y cota real demostrable sobre la representación definitiva como requisito bloqueante de `T050` Gate B1 — sin llamadas auxiliares `countTokens`; Gemini real permanece deshabilitado si no se demuestra); `1024` tokens salida (`candidate_count=1`, `thinking_level=minimal`); `5 req/actor/5 min`; `20 RPD` (`America/Los_Angeles`); ventana rodante real 60 s RPM/TPM; `2` slots concurrencia con `dispatchStatus` autenticado y `UNCERTAIN` sin autoliberación; WCAG 2.2 AA; solo datos sintéticos y evaluadores adultos (18+).

**Scale/Scope**: 8 herramientas D4 §18.2 (6 declaradas al modelo; `confirm_appointment` y `cancel_my_appointment` nunca expuestas a Gemini), 6 endpoints Express + 2 endpoints internos FastAPI, 2 réplicas Express sin estado.

## Constitution Check

*GATE: Evaluado a nivel de **diseño documental** sobre `.specify/memory/constitution.md` v1.0.0. Ninguna garantía técnica se declara acreditada hasta su implementación y verificación reproducible.*

| Principio Constitucional | Diseño Documental | Estado de Acreditación | Evidencia de Diseño |
|---|---|---|---|
| **I. Alcance HRA, Datos Sintéticos y Asistencia Administrativa** | PASS (diseñado) | Pendiente Implement | Pre-filtro clínico local (`RF-052`); solo datos sintéticos; gate 18+ y prohibición clínica conforme a Gemini Terms. |
| **II. Monolito Modular, Autoridad Única y Evolución Progresiva** | PASS (diseñado) | Pendiente Implement | Express autoridad única (`hra_sid`/`__Host-hra_sid`, `x-csrf-token`, `withHraWriteGate`); `services/ai-assistant/` en `ai_net` sin PostgreSQL/Redis ni puertos públicos; `/ready` independiente. |
| **III. SDD e Incrementos Atómicos** | PASS (diseñado) | En curso (Post-Analyze) | Flujo nativo Spec Kit (`Specify → Clarify → Plan → Tasks → Analyze` completados; Implement pendiente de gate `SPEC-011`); commits atómicos documentales. |
| **IV. Seguridad por Diseño, Privacidad e Integridad Transaccional** | PASS (diseñado) | Pendiente Implement | HMAC `HRA_AI_INTERNAL_V1` + `65 s` cuarentena + `_evicted_max_ts`; secreto separado; puerta positiva de privacidad sin depender solo de regex; `chatbot_action_drafts` ACID (`TTL 300 s`, `sessionEpoch`); reautorización tras I/O externo; `no-store`. |
| **V. Simplicidad (YAGNI) y Cero Redundancia** | PASS (diseñado) | En curso (Post-Analyze) | Sin Ollama, sin base vectorial, sin frameworks de agentes, sin WebSockets/streaming; reutiliza `SPEC-004`/`005`/`006`/`008` y `AbuseProtectionStore`. |
| **VI. Calidad Verificable, WCAG 2.2 AA, CI/CD y Cumplimiento Académico** | PASS (diseñado) | Pendiente Implement | `UT-13`, `UT-15`, `E2E-11`, `E2E-12` y WCAG 2.2 AA deterministas con `stub` y `0` llamadas reales en CI; evaluación `D4 §18.5` separada (`>= 13` jornadas); revisión preventiva contra `CI-011-01/02/03`. |
| **VII. Criterios Estables y Revisión Proporcional al Riesgo** | PASS (diseñado) | En curso (Post-Analyze) | `SC-001`–`SC-012` y `AC-001`–`AC-024` preservados; controles estrictos en frontera IA, confirmación humana, concurrencia `UNCERTAIN` y cuotas. |

**Resultado del Gate de Diseño**: **PASS (0 violaciones constitucionales en diseño; acreditación técnica pendiente de Implement y Evaluación)**.

## Project Structure

### Documentation (this feature)

```text
specs/012-ai-chatbot/
├── spec.md                              # Especificación aclarada y armonizada (OBS-012-15/17)
├── plan.md                              # Este archivo (/speckit-plan)
├── research.md                          # Fuentes primarias Gemini + decisiones D-01..D-08
├── data-model.md                        # Migraciones reservadas 0025/0026 + enums y CHECKs cerrados
├── quickstart.md                        # Guía de validación determinista y protocolo D4 §18.5 (13 jornadas)
├── contracts/
│   ├── chatbot-openapi.yaml             # Contrato público Express (OpenAPI 3.1.0, 6 rutas, uniones cerradas)
│   └── internal-ai-adapter-contract.md  # Contrato interno Express <-> FastAPI (HRA_AI_INTERNAL_V1, 6 tools)
└── checklists/
    └── requirements.md                  # Checklist documental y compuerta real de madurez
```

### Source Code (repository root — planificado tras merge de `SPEC-011`)

```text
apps/api/
├── prisma/migrations/
│   ├── 0025_spec012_chatbot_enums/migration.sql          # Reservado tras 0023/0024 de SPEC-011
│   └── 0026_spec012_chatbot_governance/migration.sql     # Reservado (epochs, drafts, quotas, leases, metrics)
├── src/modules/chatbot/
│   ├── chatbot.routes.ts                 # 6 endpoints (GET faq público + 4 autenticados CSRF + 1 admin MFA/diagnostics_read)
│   ├── chatbot.service.ts                # Orquestación de turnos, deadline monotónico 12 s, fallback y clear
│   ├── chatbot-privacy-gate.ts           # Reconstrucción positiva reconstructedQuery, <= 6000 chars, cota tokens fail-closed, frontera clínica/anti-inyección
│   ├── chatbot-tools.executor.ts         # Despacho tipado a SPEC-002/003/004/005/006 con reautorización
│   ├── chatbot-epoch-handle.repository.ts # Serialización chatbot_session_epochs FOR UPDATE y handles opacos multi-réplica
│   ├── chatbot-draft.repository.ts       # Borradores ACID (TTL 300 s, sessionEpoch, purga en terminales)
│   ├── chatbot-confirmation.service.ts   # createCancellationDraft y confirmChatbotDraft en withHraWriteGate ACID
│   ├── chatbot-quota.repository.ts       # RPD (PT), ventana rodante 60 s RPM/TPM, 2 leases (AVAILABLE/IN_FLIGHT/UNCERTAIN)
│   ├── chatbot-metrics.service.ts        # Métricas anonimizadas RF-054 (usageEstimated separado)
│   ├── chatbot-purge.service.ts          # Purga programada/bajo demanda de handles, borradores terminales y logs > 24 h
│   ├── faq-catalog.service.ts            # Filtrado curado es y gate condicional quechua (humanReviewedByCompetentSpeaker)
│   ├── ai-adapter.client.ts              # Cliente HTTP HMAC (deadline absoluto firmado, timeout <= 10 s, redirect:error, 0 retries)
│   └── faq-catalog.json                  # Base curada del prototipo (es + piloto qu condicionado)
└── tests/
    ├── support/spec012-ai-lab.ts                         # Laboratorio aislado (2 Express + PG + FastAPI + relojes/barreras)
    ├── unit/chatbot-safety-and-drafts.unit.test.ts       # UT-13, anti-inyección, privacidad positiva, validaciones
    ├── unit/chatbot-locale-quechua.unit.test.ts          # Español principal y gate condicional quechua RF-055
    ├── contract/chatbot-openapi.contract.test.ts         # Ajv 2020 sobre respuestas HTTP reales + Retry-After + cliente
    ├── integration/chatbot-migrations.test.ts            # Instalación limpia, upgrade 0024->0026 y CHECKs PostgreSQL
    ├── integration/chatbot-us1-catalogs.test.ts          # US1: FAQ anónimo, especialidades y cupos autoritativos
    ├── integration/chatbot-us3-confirmations.test.ts     # US3: UT-15, titularidad, reautorización, borradores y confirmación ACID
    ├── integration/chatbot-us4-privacy.test.ts           # US4: captura outbound/logs, no-store, purga e invalidación
    ├── integration/chatbot-us5-quotas-resilience.test.ts # US5: 2 réplicas, Q3, UNCERTAIN leases, núcleo sin IA
    ├── integration/chatbot-us6-metrics.test.ts           # US6: MFA + diagnostics_read, <= 31 d, usageEstimated, sin PII
    └── topology/spec012-ai-topology.test.ts              # ai_net internal:true, NGINX 15s, núcleo sin IA

services/ai-assistant/
├── Dockerfile                           # Multi-stage no-root, 1 worker uvicorn
├── pyproject.toml
├── requirements.lock                    # Fijado con hashes SHA-256 (gate de versión google-genai)
├── app/
│   ├── config.py                        # Fail-closed; gemini deshabilitado por defecto
│   ├── internal_auth.py                 # HMAC-SHA256 + anti-replay + 65s cuarentena + _evicted_max_ts
│   ├── model_adapter.py                 # Interfaz reemplazable (StubAdapter, GeminiAdapter)
│   ├── stub_adapter.py                  # Motor stub determinista obligatorio para pruebas/CI
│   ├── gemini_adapter.py                # google-genai (timeout=8_000 ms, attempts=1, AFC disabled, thinking=minimal)
│   └── main.py                          # /internal/v1/health y /internal/v1/ai/turn (<= 16 KiB)
└── tests/
    ├── test_internal_auth_replay.py
    ├── test_stub_adapter.py
    └── test_gemini_mock_transport.py

apps/web/
├── src/features/chatbot/
│   ├── chatbot.api.ts                   # Cookies hra_sid/__Host-hra_sid, x-csrf-token, Idempotency-Key
│   ├── ChatbotWidget.tsx                # WCAG 2.2 AA, resumen borrador, confirmación humana, FAQ fallback
│   └── chatbot-privacy.ts               # Limpieza en memoria + BroadcastChannel multi-pestaña (sin PII en storage)
└── tests/e2e/
    └── spec012-ai-chatbot.spec.ts       # E2E-11, E2E-12, contingencia FAQ, logout/clear, WCAG 2.2 AA

docker/
├── docker-compose.deploy.yml            # Reconciliar tras SPEC-011: ai-assistant en ai_net (internal: true)
└── docker-compose.ai-gemini.yml         # Overlay opcional autorizado: ai-egress-proxy (allowlist única Gemini HTTPS)
```

**Structure Decision**: Monolito modular `apps/api` + SPA `apps/web` + servicio auxiliar aislado `services/ai-assistant/` en red `ai_net` (`internal: true`), separado de `services/dni-adapter/` e `identity_net`.

## Architectural Decisions & Residual Limits

### 1. Reconciliación Obligatoria con `SPEC-011` (Previo a Implement)
- `SPEC-011` (`011-dni-adapter`, `d51bb12`, CI #230 SUCCESS) debe fusionarse en `main` antes de implementar `SPEC-012`.
- Reconciliación explícita posterior al merge: migraciones `0025`/`0026` tras `0023`/`0024`; `OperationRegistry` y `report-metrics.integration.test.ts` (evitando `CI-011-03`, `115 + 6 = 121 <= 128` series); `validate-env.{sh,ps1}` y `spec010-deploy-config.unit.test.ts` (evitando `CI-011-02`); `.github/workflows/ci.yml` y `spec009-ci-scope.unit.test.ts` (evitando `CI-011-01`).

### 2. Límites Residuales Declarados Honestamente
- **Anti-replay inter-reinicio (`OBS-012-14`)**: sin persistencia en FastAPI, la protección tras reinicio depende de la cuarentena `65 s` y reloj de host sin retroceso `>= 5 s` (no se afirma inmunidad absoluta).
- **Concurrencia upstream (`OBS-012-09-R1`)**: solo `NOT_DISPATCHED` o `TERMINAL_PROVIDER_RESPONSE` autenticados liberan un lease; `DISPATCH_UNCERTAIN` (incl. HTTP `504` de FastAPI) bloquea el slot en `UNCERTAIN` con `quarantine_until = 60 s` como mínimo de espera sin autoliberación por tiempo, reinicio ni cambio de día; ante ausencia de prueba remota de Google, el slot permanece cerrado degradando a FAQ y la cuota diaria permanece descontada sin reembolso.
- **Términos de Gemini (`OBS-012-16`)**: restricción 18+ y prohibición clínica aplicables al proveedor; Free Tier usa datos para mejora de productos; no apto para despliegue hospitalario público ni PaaS gratuitos que no reproduzcan aislamiento (en ese caso usar `faq_fallback` o `stub` rotulado).
- **Evaluación real y quechua (`OBS-012-17`)**: `SC-007`–`SC-011` requieren al menos `13` jornadas controladas (`245` casos a `<= 20/día`) y no se acreditan con `stub`; `SC-012` (`RF-055`) requiere revisión humana competente de quechua ayacuchano.

## Complexity Tracking

> Sin violaciones constitucionales. Ninguna complejidad adicional no justificada fue introducida.
