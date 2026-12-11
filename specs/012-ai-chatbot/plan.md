# Implementation Plan: Asistente Virtual Administrativo HRA (SPEC-012)

**Branch**: `012-ai-chatbot` | **Date**: 2026-12-10 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/012-ai-chatbot/spec.md` (Clarified: 7 US, 19 FR, 8 NFR, 24 AC, 12 SC, 8 herramientas D4 §18.2, 0 aclaraciones pendientes).

## Summary

Implementar el **Asistente Virtual Administrativo HRA (`SPEC-012`)** sobre la topología `React + TypeScript → NGINX → 2 réplicas Express → FastAPI auxiliar (services/ai-assistant/) → Gemini API` (modelo candidato `gemini-3.1-flash-lite`, SDK candidato `google-genai`, adaptador reemplazable, motor **stub determinista** obligatorio por defecto para desarrollo/pruebas/CI y **contingencia FAQ curadas + formularios tradicionales**). Express conserva la autoridad exclusiva de autenticación, RBAC, MFA, CSRF, propiedad, reautorización tras I/O externo, transacciones ACID/idempotencia (`SPEC-004`/`005`/`006`) y auditoría; FastAPI opera aislado en red `ai_net` sin acceso a PostgreSQL/Redis ni cookies de usuario. Las acciones confirmables (`confirm_appointment`, `cancel_my_appointment`) se ejecutan exclusivamente mediante confirmación humana inequívoca en UI respaldada por borradores temporales en PostgreSQL (`TTL = 300 s`, sin retener cupo). El control económico (`Q3`: `5 req/actor/5 min`, `20 llamadas reales/día`, `2 simultáneas`, `0 reintentos`, `$0.00` adicionales) se coordina atómicamente en PostgreSQL, manteniendo el modo Gemini real deshabilitado por defecto hasta acreditar cuota gratuita y cumplimiento de términos en Google AI Studio.

## Technical Context

**Language/Version**: TypeScript 5.x (Node.js 24 LTS) para `apps/api` y `apps/web`; Python 3.12 para el servicio auxiliar `services/ai-assistant/`.

**Primary Dependencies**: Express, Prisma 7, Zod, Ajv 2020 (`apps/api`); React 19, Vite, Tailwind CSS (`apps/web`); FastAPI, Uvicorn, Pydantic v2, `google-genai` (fijado con hashes SHA-256 en `requirements.lock` durante implementación) (`services/ai-assistant/`). Sin base vectorial, sin frameworks de agentes, sin Ollama, sin WebSockets/streaming.

**Storage**: PostgreSQL 16 como única fuente de verdad transaccional (migraciones aditivas reservadas `0025`/`0026`: `chatbot_action_drafts`, `chatbot_quota_daily`, `chatbot_concurrency_leases`, `chatbot_intent_metrics` y enums de auditoría; cero tablas de historial permanente de mensajes). Catálogo de FAQ curadas versionado en servidor (`faq-catalog.json`).

**Testing**: `pytest` + `ruff` (`services/ai-assistant/`), Vitest + Supertest + Ajv 2020 (`apps/api`, incluyendo `UT-13`, `UT-15`, concurrencia multi-réplica y topología Docker), Playwright + `@axe-core/playwright` (`apps/web`, incluyendo `E2E-11`, `E2E-12` y WCAG 2.2 AA en `1280/360/320 px`). Evaluación cuantitativa controlada de Gemini real (`D4 §18.5`: `SC-007`–`SC-011`) planificada por separado en jornadas dentro de `<= 20 req/día`.

**Target Platform**: Linux containers (Docker Compose con NGINX + 2 réplicas Express + PostgreSQL + Redis + `ai-assistant` en `ai_net` aislada), CI en GitHub Actions `ubuntu-latest`.

**Project Type**: Web application (monolito modular Express + SPA React + servicio auxiliar FastAPI aislado).

**Performance Goals**: Respuesta ágil en modo `stub` y contingencia FAQ (`< 500 ms` local); timeout SDK `google-genai` **`20 s`**, timeout HTTP Express→FastAPI **`25 s`**, timeout total de turno **`28 s`**, lease de concurrencia **`35 s`**. Cero impacto en `/health`, `/ready` y flujos del núcleo con `ai-assistant` detenido.

**Constraints**: Cero datos personales/clínicos reales; cero cargos adicionales (`$0.00`); `0` reintentos automáticos externos; `AutomaticFunctionCallingConfig(disable=True)`; `HttpRetryOptions(attempts=1)`; `1000` chars/mensaje, `6000` chars contexto dinámico, `4096` tokens entrada, `1024` tokens salida (incl. `thoughts_token_count`); `5 req/actor/5 min`, `20` llamadas Gemini/día (`America/Los_Angeles`), `2` simultáneas globales; WCAG 2.2 AA.

**Scale/Scope**: 8 herramientas conceptuales de D4 §18.2, 5 endpoints públicos Express + 2 endpoints internos FastAPI, 2 réplicas Express sin estado, prototipo académico sintético con evaluadores adultos (18+).

## Constitution Check

*GATE: Evaluado pre-diseño y re-evaluado post-diseño sobre `.specify/memory/constitution.md` v1.0.0.*

| Principio Constitucional | Evaluación Pre-Diseño | Evaluación Post-Diseño | Evidencia en Plan / Artefactos |
|---|---|---|---|
| **I. Alcance HRA, Datos Sintéticos y Asistencia Administrativa** | PASS | PASS | Frontera clínica determinista previa al modelo (`RF-052`); solo datos sintéticos; gate de activación Gemini prohíbe uso clínico real y menores (<18) conforme a Gemini Terms. |
| **II. Monolito Modular, Autoridad Única y Evolución Progresiva** | PASS | PASS | Express es la única autoridad (auth, RBAC, MFA, CSRF, ACID, idempotencia). `services/ai-assistant/` en `ai_net` sin PostgreSQL/Redis ni puertos públicos; `/ready` de Express independiente de IA. |
| **III. SDD e Incrementos Atómicos** | PASS | PASS | Flujo nativo Spec Kit (`Specify → Clarify → Plan`); sin `tasks.md` ni código en esta fase; commits atómicos documentales. |
| **IV. Seguridad por Diseño, Privacidad e Integridad Transaccional** | PASS | PASS | HMAC-SHA256 + anti-replay + cuarentena `65 s` + marca de agua `_evicted_max_ts`; `AI_ASSISTANT_INTERNAL_SECRET` separado; `GEMINI_API_KEY` solo en servidor; confirmación humana ACID en `chatbot_action_drafts` (`TTL 300 s`); reautorización tras I/O externo; puerta saliente de 4 capas sin depender solo de regex; `no-store`. |
| **V. Simplicidad (YAGNI) y Cero Redundancia** | PASS | PASS | Sin Ollama, sin base vectorial, sin frameworks de agentes, sin WebSockets/streaming; reutiliza `SPEC-004`/`005`/`006` y `AbuseProtectionStore` existentes; fuente única en `specs/012-ai-chatbot/`. |
| **VI. Calidad Verificable, WCAG 2.2 AA, CI/CD y Cumplimiento Académico** | PASS | PASS | `UT-13`, `UT-15`, `E2E-11`, `E2E-12` y WCAG 2.2 AA deterministas con `stub` y `0` llamadas reales en CI; evaluación cuantitativa `D4 §18.5` separada y reproducible; revisión preventiva contra `CI-011-01/02/03`. |
| **VII. Criterios Estables y Revisión Proporcional al Riesgo** | PASS | PASS | Criterios `SC-001`–`SC-012` y `AC-001`–`AC-024` intactos; máxima profundidad de control en frontera Express/FastAPI/Gemini, confirmación humana y cuotas. |

**Resultado del Gate**: **PASS (0 violaciones constitucionales)**.

## Project Structure

### Documentation (this feature)

```text
specs/012-ai-chatbot/
├── spec.md                              # Especificación aclarada (7 US, 19 FR, 24 AC, 12 SC)
├── plan.md                              # Este archivo (/speckit-plan)
├── research.md                          # Fuentes primarias Gemini + decisiones D-01..D-07
├── data-model.md                        # Migraciones reservadas 0025/0026 + entidades efímeras
├── quickstart.md                        # Guía de validación determinista y protocolo D4 §18.5
├── contracts/
│   ├── chatbot-openapi.yaml             # Contrato público Express (OpenAPI 3.1.0)
│   └── internal-ai-adapter-contract.md  # Contrato interno Express <-> FastAPI (HRA_AI_INTERNAL_V1)
└── checklists/
    └── requirements.md                  # Checklist documental y compuerta de acreditación
```

### Source Code (repository root — planificado para fases Tasks/Implement tras merge de SPEC-011)

```text
apps/api/
├── prisma/migrations/
│   ├── 0025_spec012_chatbot_enums/migration.sql          # Reservado (tras 0023/0024 de SPEC-011)
│   └── 0026_spec012_chatbot_governance/migration.sql     # Reservado (drafts, quotas, leases, metrics)
├── src/modules/chatbot/
│   ├── chatbot.routes.ts                # 5 endpoints públicos/admin + CSRF + no-store + correlación
│   ├── chatbot.service.ts               # Orquestador: pre-filtro clínico/privacidad, cuotas, herramientas, fallback
│   ├── chatbot-tools.executor.ts        # Despacho tipado a SPEC-002/003/004/005/006 con reautorización
│   ├── chatbot-draft.repository.ts      # Borradores temporales ACID (TTL 300 s, consumo único)
│   ├── chatbot-quota.repository.ts      # Cuota diaria PT (<=20/día) + 2 leases de concurrencia + métricas
│   ├── ai-adapter.client.ts             # Cliente HTTP firmado HMAC (25 s timeout, redirect:error, 0 retries)
│   └── faq-catalog.json                 # Base curada del prototipo (es + piloto qu condicionado)
└── tests/
    ├── unit/chatbot-safety-and-drafts.unit.test.ts       # UT-13, UT-15, pre-filtro, privacidad, validación
    ├── contract/chatbot-openapi.contract.test.ts         # Ajv 2020 sobre respuestas HTTP reales
    ├── integration/chatbot-multireplica-and-acid.test.ts # 2 réplicas, cuotas Q3, confirmación ACID, revocación
    └── topology/spec012-ai-topology.test.ts              # Aislamiento ai_net, continuidad con IA detenida

services/ai-assistant/                   # Servicio auxiliar Python/FastAPI (aislado de dni-adapter)
├── Dockerfile                           # Multi-stage no-root, 1 worker uvicorn
├── pyproject.toml
├── requirements.lock                    # Dependencias fijadas con SHA-256 (incl. google-genai)
├── app/
│   ├── config.py                        # Fail-closed; gemini deshabilitado por defecto hasta gate
│   ├── internal_auth.py                 # HMAC-SHA256 + anti-replay + 65s cuarentena + _evicted_max_ts
│   ├── model_adapter.py                 # Interfaz reemplazable (StubAdapter, GeminiAdapter)
│   ├── stub_adapter.py                  # Motor stub determinista obligatorio para pruebas/CI
│   ├── gemini_adapter.py                # google-genai (attempts=1, AFC disabled, thinking=minimal)
│   └── main.py                          # /internal/v1/health y /internal/v1/ai/turn (<= 16 KiB)
└── tests/
    ├── test_internal_auth_replay.py
    ├── test_stub_adapter.py
    └── test_gemini_mock_transport.py    # Transporte simulado, 0 llamadas reales

apps/web/
├── src/features/chatbot/
│   ├── chatbot.api.ts                   # Cliente HTTP tipado (cookies seguras, CSRF, Idempotency-Key)
│   ├── ChatbotWidget.tsx                # Interfaz WCAG 2.2 AA, resumen borrador, confirmación humana, FAQ fallback
│   └── chatbot-privacy.ts               # Limpieza de contexto en memoria (logout/expiración/cambio cuenta/clear)
└── tests/e2e/
    └── spec012-ai-chatbot.spec.ts       # E2E-11, E2E-12, contingencia FAQ, logout cleanup, WCAG 2.2 AA

docker/
├── docker-compose.deploy.yml            # Reconciliar tras SPEC-011: añadir ai-assistant en ai_net aislada
└── docker-compose.ai-gemini.yml         # Overlay explícito opcional para modo gemini autorizado (egress acotado)
```

**Structure Decision**: Se mantiene el monolito modular `apps/api` + SPA `apps/web` y se incorpora `services/ai-assistant/` como servicio auxiliar separado de `services/dni-adapter/`, sobre una red interna dedicada `ai_net` (aislada de `edge_net`, `data_net` e `identity_net`) para garantizar que `dni-adapter` nunca adquiera salida externa y que Express siga siendo la única autoridad.

## Architectural Design Summary

### 1. Reconciliación Obligatoria con `SPEC-011` antes de Implementar
- `011-dni-adapter` (`d51bb12`, CI #230 SUCCESS) aún no está fusionada en `main`.
- **Gate previo a `/speckit-implement`**: fusionar `SPEC-011` en `main` y actualizar `012-ai-chatbot` sobre `main` para reconciliar:
  1. Migraciones `0025`/`0026` tras `0023`/`0024`.
  2. `OperationRegistry` y `report-metrics.integration.test.ts` (evitando `CI-011-03`: actualizar conteo exacto de series y verificar las 5 rutas nuevas de `SPEC-012` dentro del presupuesto `<= 128` series).
  3. `validate-env.{sh,ps1}`, `.env.deploy.example` y `spec010-deploy-config.unit.test.ts` (evitando `CI-011-02`: secretos `AI_ASSISTANT_INTERNAL_SECRET` distintos y obligatorios sin respaldos fijos).
  4. `.github/workflows/ci.yml` y `spec009-ci-scope.unit.test.ts` (evitando `CI-011-01`: incluir `services/ai-assistant/` en clasificación de cambios y job proporcional Python solo donde se necesite).

### 2. Parámetros Operativos, TTL, Cuotas y Timeouts

| Parámetro | Valor Planificado | Autoridad / Mecanismo |
|---|---|---|
| TTL borrador/confirmación (`draft_appointment` / cancelación) | **`300 s`** (5 min) | `chatbot_action_drafts` (PostgreSQL ACID, consumo único) |
| Límite por actor | **`5` req / `5 min`** (`300 s`) | `AbuseProtectionStore` (`'chatbot_turn'`, `accountId` o hash HMAC de IP confiable) |
| Presupuesto diario global Gemini real | **`20` llamadas / día** (reinicio medianoche `America/Los_Angeles`) | `chatbot_quota_daily` (PostgreSQL atómico previo a despacho, `0` reembolsos) |
| Concurrencia global simultánea | **`2`** invocaciones | `chatbot_concurrency_leases` (2 slots fijos, `lease_ttl = 35 s`) |
| Longitud de mensaje / contexto dinámico | **`1000`** chars / **`6000`** chars | Validación Zod en Express + límite cuerpo `16 KiB` en FastAPI |
| Presupuesto de tokens por llamada Gemini | **`4096`** entrada / **`1024`** salida (incl. `thoughts_token_count`) | `GenerateContentConfig` (`max_output_tokens=1024`, `thinking_level=minimal`) |
| Reintentos automáticos externos | **`0`** | `HttpRetryOptions(attempts=1)` en SDK + `0` retries en `ai-adapter.client.ts` |
| Timeouts | SDK **`20 s`** / HTTP Express→FastAPI **`25 s`** / Turno total **`28 s`** | `AbortSignal.timeout` + degradación inmediata a `FAQ_FALLBACK` |
| Rondas máximas de herramientas | **`1`** ronda por turno | Express devuelve resultados privados directo sin reenviarlos a Gemini |

### 3. Gate de Activación de Gemini Real y Limitaciones Declaradas
- **Deshabilitado por defecto**: `AI_ASSISTANT_MODE=stub` en todos los entornos por defecto; `gemini` requiere evidencia verificada de cuotas RPM/TPM/RPD en Google AI Studio, ausencia de facturación activa (`$0.00`), aceptación de términos para evaluadores adultos (18+) con datos 100% sintéticos y autorización explícita del propietario.
- **No apto para uso hospitalario real**: bajo Free Tier (Unpaid Services), Google utiliza entradas/salidas para mejora de productos y prohíbe uso clínico y acceso de menores (<18). La demo pública puede operar en modo `stub` o `faq_fallback` claramente rotulado.
- **No acreditación cruzada**: los resultados del `stub` acreditan únicamente `SC-001`–`SC-006`; `SC-007`–`SC-011` requieren la evaluación controlada separada de `D4 §18.5`; `SC-012` (`RF-055`) requiere revisión humana por hablantes competentes de quechua ayacuchano.

## Complexity Tracking

> Sin violaciones constitucionales. Ninguna complejidad adicional no justificada fue introducida.
