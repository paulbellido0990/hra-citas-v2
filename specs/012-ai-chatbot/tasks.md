---
description: 'Traceable implementation and validation task list for SPEC-012 HRA Administrative AI Chatbot'
---

# Tasks: Asistente Virtual Administrativo HRA (SPEC-012)

**Input**: Design documents from `/specs/012-ai-chatbot/` (`spec.md`, `plan.md`, `research.md`, `data-model.md`, `quickstart.md`, `contracts/chatbot-openapi.yaml`, `contracts/internal-ai-adapter-contract.md`, `checklists/requirements.md`)

**Branch**: `012-ai-chatbot` | **Constitution**: `.specify/memory/constitution.md` v1.0.0 | **Status**: Post-Analyze Remediated (`AN-012-01`–`AN-012-08` cerrados; Implementación y acreditaciones pendientes)

## Blocking Gates & Stage Separation (`AN-012-01`)

> **CRITICAL**: Separación estricta sin circularidad entre prerrequisitos de rama, implementación determinista (`stub`) y activación de Gemini real:
>
> **A. Prerrequisitos previos a `/speckit-implement` (Bloque Determinista `T001–T049`)**:
> 1. `SPEC-011` (`011-dni-adapter`, `d51bb12`, CI #230 SUCCESS) fusionada en `main`.
> 2. Actualización/rebase controlado de `012-ai-chatbot` sobre el `main` actualizado.
> 3. Reconciliación de migraciones aditivas `0025`/`0026` tras `0023`/`0024` (preservando `0001–0022` y `0023–0024` intactas).
> 4. Reconciliación de `OperationRegistry` (esperado `115 + 6 = 121 <= 128` series, verificado contra registro vivo).
> 5. Reconciliación de `docker/docker-compose.deploy.yml`, `scripts/deploy/validate-env.{sh,ps1}` y `.github/workflows/ci.yml` (previniendo `CI-011-01/02/03`).
>
> **B. Bloque de implementación determinista (`T001–T049`, `AI_ASSISTANT_MODE=stub`, Gemini real deshabilitado)**:
> - `T002` fija dependencias reproducibles y hashes SHA-256 en `services/ai-assistant/requirements.lock`.
> - `T009` y `T016` construyen el adaptador, instrucciones, 6 herramientas, representación positiva `reconstructedQuery` y mecanismo verificable fail-closed de control de tokens (`stub` y transporte simulado, `0` llamadas reales).
>
> **C. Gate B1 (`T050`, obligatorio antes de habilitar `AI_ASSISTANT_MODE=gemini`)**:
> - Demostrar cota real verificable `<= 4096` tokens de entrada sobre la representación definitiva implementada (instrucciones + herramientas + serialización + `reconstructedQuery`), verificar semántica real de `<= 1024` tokens generados, acreditar cuota gratuita efectiva RPM/TPM/RPD sin facturación (`$0.00`), verificar condiciones contractuales/privacidad (`18+`, solo datos sintéticos) y obtener autorización explícita del propietario. **Si la cota no se demuestra, Gemini permanece deshabilitado.**

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`–`[US7]`, omitted in Setup, Foundational, Polish, and External Gates)
- **RED → GREEN → CHECK**: Write failing tests first, implement minimum code to pass, verify locally without relaxing assertions

---

## Phase 1: Setup (Shared Infrastructure & Pre-Implementation Reconciliation)

**Purpose**: Reconcile `SPEC-011` baseline, initialize `services/ai-assistant/` and chatbot module skeletons, externalize fail-closed configuration, and prepare isolated multi-replica test lab.

- [x] T001 Verify Stage A pre-implementation prerequisites on updated `main` (confirm `SPEC-011` merged, migrations `0023`/`0024` present, `0001–0022` intact, and baseline Compose/validators/CI compatibility verified; no Gemini calls) in `specs/012-ai-chatbot/research.md`
- [x] T002 Create isolated Python 3.12 service scaffold (`pyproject.toml`, reproducible SHA-256 locked `requirements.lock` pinning `google-genai`, multi-stage no-root 1-worker `Dockerfile`) in `services/ai-assistant/`
- [x] T003 [P] Create Express module skeleton (`apps/api/src/modules/chatbot/`) and frontend feature skeleton (`apps/web/src/features/chatbot/`) per `plan.md`
- [x] T004 [P] Add fail-closed environment variables (`AI_ASSISTANT_MODE=stub` default with `gemini` disabled by default, `AI_ASSISTANT_BASE_URL` allowlist, separate `AI_ASSISTANT_INTERNAL_SECRET`) to `apps/api/src/config/env.ts`, `docker/.env.deploy.example`, `scripts/deploy/validate-env.sh`, and `scripts/deploy/validate-env.ps1`
- [x] T005 Implement isolated multi-replica test lab harness (after `T002` for `services/ai-assistant/` scaffold; 2 Express processes + PostgreSQL + `services/ai-assistant/` subprocess + injectable monotonic/wall clocks + causal barriers + Stop/Clean; full `/internal/v1/ai/turn` execution validated after `T009`) in `apps/api/tests/support/spec012-ai-lab.ts`

---

## Phase 2: Foundational (Blocking Prerequisites for All User Stories)

**Purpose**: Core security, internal HMAC + authenticated deadline, FastAPI replaceable adapter, additive PostgreSQL migrations `0025`/`0026`, shared epoch/handle/quota/lease repositories, privacy reconstruction gate, and Express route wiring.

**⚠️ CRITICAL**: No user story work can begin until Phase 2 is complete and verified GREEN.

- [x] T006 [P] Write RED pytest suite for `HRA_AI_INTERNAL_V1` HMAC over raw body, signed `X-Hra-Internal-Ts` + `X-Hra-Budget-Ms` (`1500..10000`) + `X-Hra-Deadline-Epoch-Ms` (Unix ms), constant-time compare, duplicate/missing/tampered/extended deadline rejection, clock-skew fail-closed (`MAX_WALL_CLOCK_DRIFT_MS=2_000`), UUIDv4 nonce, `±30 s` window, `65 s` quarantine, `_evicted_max_ts` non-regressive watermark, `MAX_REPLAY_ENTRIES=10_000` fail-closed, `16 KiB` body limit, and causal delayed-transport + pre-dispatch wait + expiration tests proving real elapsed subtraction and local monotonic conversion without fixed `500 ms` substitution or cross-process monotonic comparison in `services/ai-assistant/tests/test_internal_auth_replay.py`
- [x] T007 Implement fail-closed settings and `InternalAuthGuard` (authenticated absolute `X-Hra-Deadline-Epoch-Ms` + `X-Hra-Budget-Ms`, local monotonic deadline conversion without extending budget, and explicit inter-restart limitation docstring) in `services/ai-assistant/app/config.py` and `services/ai-assistant/app/internal_auth.py` (GREEN for T006)
- [x] T008 [P] Write RED pytest suites for replaceable `ModelAdapter`, `StubAdapter`, and `GeminiAdapter` (`google-genai` `MockTransport`: `HttpOptions(timeout=<=8_000)` in ms derived from local monotonic remaining budget, `HttpRetryOptions(attempts=1)`, `AutomaticFunctionCallingConfig(disable=True)`, `candidate_count=1`, `thinking_level=minimal`, rejection of multiple function calls, unknown tools, invalid/extra params, truncated output, missing `usage_metadata` -> `usageEstimated=true`, and authenticated `dispatchStatus` `NOT_DISPATCHED`/`TERMINAL_PROVIDER_RESPONSE`/`DISPATCH_UNCERTAIN`) in `services/ai-assistant/tests/test_stub_adapter.py` and `services/ai-assistant/tests/test_gemini_mock_transport.py`
- [x] T009 Implement `services/ai-assistant/app/model_adapter.py`, `services/ai-assistant/app/stub_adapter.py`, `services/ai-assistant/app/gemini_adapter.py`, and `services/ai-assistant/app/main.py` (`/internal/v1/health` and `/internal/v1/ai/turn`) (GREEN for T008)
- [x] T010 Create additive Prisma migrations `apps/api/prisma/migrations/0025_spec012_chatbot_enums/migration.sql` and `apps/api/prisma/migrations/0026_spec012_chatbot_governance/migration.sql` and update `apps/api/prisma/schema.prisma`, enforcing all canonical constraints from `data-model.md` (`AuditAction`, `ChatbotDraftOperation`, `ChatbotDraftStatus`, `ChatbotOperationalMode`, `ChatbotLeaseState`, `ChatbotDispatchStatus`, `ChatbotHandleResourceType`, `ChatbotIntentCode`, `ChatbotOutcomeCode`, `chatbot_session_epochs.{session_id,epoch,updated_at}`, `chatbot_opaque_handles.{handle_token,actor_account_id,session_id,session_epoch,resource_type,resource_id,created_at,expires_at}`, `chatbot_action_drafts.{id,actor_account_id,session_id,session_epoch,operation_type,params_json,params_sha256,summary_sha256,status,created_at,expires_at,consumed_at,invalidated_at,idempotency_key,resulting_appointment_id}`, `chatbot_quota_daily.{quota_date_pt,daily_limit,used_count,uncertain_count,updated_at}`, `chatbot_quota_dispatch_log.{id,dispatched_at,reserved_tokens,actual_tokens,dispatch_status}`, `chatbot_concurrency_leases.{slot_no,state,lease_id,holder_replica,acquired_at,deadline_at,last_dispatch_status,quarantine_until}`, `chatbot_intent_metrics.{metric_date_utc,intent_code,operational_mode,outcome_code,usage_estimated,request_count,tool_call_count,total_latency_ms,prompt_tokens,output_tokens,thoughts_tokens}`) while leaving `0001–0024` untouched
- [x] T011 [P] Write RED integration test verifying clean install, populated upgrade from `0024`, and PostgreSQL `CHECK` constraint enforcement for migrations `0025`/`0026` in `apps/api/tests/integration/chatbot-migrations.test.ts`
- [x] T012 [P] Write RED contract and client tests validating `specs/012-ai-chatbot/contracts/chatbot-openapi.yaml` via Ajv 2020 (all 6 paths, discriminated `oneOf`, `hra_sid`/`__Host-hra_sid` + `x-csrf-token`, `Retry-After` HTTP header name and integer schema on `Error429`, `SIS`/`PARTICULAR`/`REFERRED`, rejection of `CLINICAL_OUT_OF_SCOPE` + `SPECIALTIES`) and `AiAdapterClient` monotonic `<= 12 s` turn / `<= 10 s` HTTP deadlines, signed `X-Hra-Budget-Ms` + `X-Hra-Deadline-Epoch-Ms` + `X-Hra-Internal-Ts`, `redirect: 'error'`, `0` retries, and `dispatchStatus` parsing in `apps/api/tests/contract/chatbot-openapi.contract.test.ts`
- [x] T013 Implement `apps/api/src/modules/chatbot/ai-adapter.client.ts` (GREEN for T012 client assertions)
- [x] T014 Implement `apps/api/src/modules/chatbot/chatbot-epoch-handle.repository.ts` (serializing `chatbot_session_epochs FOR UPDATE`, issuing/resolving `chatbot_opaque_handles` `^(slot|appt|ref)_[0-9a-f]{8}$` with collision retry & `TTL 300 s`, citing `data-model.md` `chatbot_session_epochs.*` and `chatbot_opaque_handles.*`) and integrate logout/revocation epoch increment in `apps/api/src/modules/auth/session.service.ts`
- [x] T015 Implement `apps/api/src/modules/chatbot/chatbot-quota.repository.ts` (reusing `AbuseProtectionStore` `'chatbot_turn'` `5/5 min`, `chatbot_quota_daily` `<= 20/day` in `America/Los_Angeles` with DST & immutable `daily_limit`, `chatbot_quota_dispatch_log` true 60 s rolling RPM/TPM window, `chatbot_concurrency_leases` `AVAILABLE`/`IN_FLIGHT`/`UNCERTAIN` with conditional release by `(slot_no, lease_id, state='IN_FLIGHT')` ONLY on authenticated `NOT_DISPATCHED`/`TERMINAL_PROVIDER_RESPONSE` and `quarantine_until=60s` without auto-release, citing `data-model.md` `chatbot_quota_daily.*`, `chatbot_quota_dispatch_log.*`, and `chatbot_concurrency_leases.*`)
- [x] T016 Implement `apps/api/src/modules/chatbot/chatbot-privacy-gate.ts` (positive reconstruction of `reconstructedQuery` from allowed administrative vocabulary and validated entities without copying arbitrary raw fragments or accepting browser `contextTurns`, explicit `<= 6000` chars cap on reconstructed dynamic context without replacing token control, verifiable fail-closed `<= 4096` input token gate without unbudgeted remote `countTokens`, and local handling for clinical/PII/ambiguous inputs) with unit assertions covering both `<= 6000` chars and fail-closed token enforcement
- [x] T017 Wire Express routes, authentication (`hra_sid`/`__Host-hra_sid` + `x-csrf-token`, zero CSRF bypass, `401` without anonymous downgrade), `413` body guard, `Cache-Control: no-store`, `X-Correlation-Id`, and `OperationRegistry` mount in `apps/api/src/modules/chatbot/chatbot.routes.ts` and `apps/api/src/app.ts`

**Checkpoint**: Foundation ready — `ruff`, `pytest`, migration checks, and Ajv 2020 schema checks pass; user story phases can proceed.

---

## Phase 3: User Story 1 - Orientación administrativa curada y consulta de especialidades/cupos (Priority: P1) 🎯 MVP

**Goal**: Deliver curated prototype FAQ guidance (`RF-046`), authorized active specialties (`RF-047`), and authoritative slot availability (`RF-048`) without opening protected endpoints to anonymous users or inventing data.

**Independent Test**: Anonymous visitors query `GET /api/v1/chatbot/faq` and receive curated prototype articles with `procedureSource` and traditional form links; authenticated `PACIENTE` invokes `POST /api/v1/chatbot/turns` for `get_help_article`, `search_specialties` (`CATALOG_READ_ACTIVE`), and `search_available_slots` (`scheduling` read) with exact parity against `SPEC-002`/`SPEC-003` APIs.

### Tests for User Story 1 (RED first)

- [x] T018 [P] [US1] Write RED integration tests covering `GET /api/v1/chatbot/faq` (anonymous access, prototype disclaimer, `procedureSource`, traditional form links), `get_help_article`, `search_specialties` (`CATALOG_READ_ACTIVE`), `search_available_slots` (`scheduling` read, exact parity with `GET /api/v1/scheduling/availability`, `SIS`/`PARTICULAR`/`REFERRED`, zero invented specialties/slots, and `401` on invalid session without anonymous downgrade) in `apps/api/tests/integration/chatbot-us1-catalogs.test.ts`

### Implementation for User Story 1

- [x] T019 [P] [US1] Author curated Spanish prototype FAQ dataset (with `id`, `category`, `locale`, `humanReviewedByCompetentSpeaker`, `procedureSource`, `traditionalFormRoute`, and non-normative prototype disclaimer) in `apps/api/src/modules/chatbot/faq-catalog.json`
- [x] T020 [US1] Implement `get_help_article`, `search_specialties`, and `search_available_slots` tool executors (reusing `SPEC-002`/`SPEC-003` services under existing Express permissions and issuing `slot_<8hex>` handles via `chatbot_opaque_handles`) in `apps/api/src/modules/chatbot/chatbot-tools.executor.ts`
- [x] T021 [US1] Implement `GET /api/v1/chatbot/faq` and US1 turn orchestration in `apps/api/src/modules/chatbot/chatbot.service.ts` (GREEN for T018)
- [x] T022 [US1] Validate real HTTP responses for `GET /chatbot/faq` and US1 `POST /chatbot/turns` (`FaqArticlesProjection`, `SpecialtiesProjection`, `AvailableSlotsProjection`, `Cache-Control: no-store`, `X-Correlation-Id`) against Ajv 2020 contract in `apps/api/tests/contract/chatbot-openapi.contract.test.ts`

**Checkpoint**: User Story 1 (MVP) independently functional and verified (`RF-046`, `RF-047`, `RF-048`, `AC-001`–`AC-003`, `SC-001`).

---

## Phase 4: User Story 2 - Frontera clínica inviolable y protección anti-inyección (Priority: P1)

**Goal**: Enforce strict administrative boundary (`RF-052`), block prompt injection and privilege escalation, and record minimized audit evidence without sending clinical/sensitive text to Gemini.

**Independent Test**: Run `UT-13` (clinical refusal + human/emergency referral) and adversarial inputs (prompt injection, role spoofing, malicious FAQ instructions, mixed clinical+admin queries) verifying `100%` safe refusal, `0` bytes sent to FastAPI/Gemini, strict `ClinicalRefusalTurnResponse` / `SecurityOrPrivacyRefusalTurnResponse` schema, and zero PII in audit logs.

### Tests for User Story 2 (RED first)

- [x] T023 [P] [US2] Write RED unit and integration tests for `UT-13` (clinical refusal and human/emergency referral, `RF-052`), prompt injection, role spoofing, malicious instructions embedded in FAQ/model output, mixed clinical+admin messages, unstructured PII rejection, and minimized `CHATBOT_CLINICAL_REFUSAL`/`CHATBOT_SECURITY_REFUSAL` audit rows in `apps/api/tests/unit/chatbot-safety-and-drafts.unit.test.ts`

### Implementation for User Story 2

- [x] T024 [US2] Implement local clinical boundary classifier, anti-injection checks, and strict refusal response builders (`authoritativeResult: null`, `pendingDraft: null`) in `apps/api/src/modules/chatbot/chatbot-privacy-gate.ts` and `apps/api/src/modules/chatbot/chatbot.service.ts`
- [x] T025 [US2] Verify `UT-13` and adversarial suite GREEN with `0` outbound FastAPI/Gemini calls on clinical/security refusals in `apps/api/tests/unit/chatbot-safety-and-drafts.unit.test.ts`

**Checkpoint**: User Story 2 independently verified (`RF-052`, `UT-13`, `AC-005`–`AC-007`, `SC-003`).

---

## Phase 5: User Story 3 - Consultas propias y reserva/cancelación propias con confirmación humana ACID (Priority: P1)

**Goal**: Enable authenticated owner-only reads (`RF-051`), non-reserving drafts (`RF-049`), UI-initiated cancellation drafts, and atomic human-confirmed booking/cancellation (`RF-050`) integrated with `SPEC-004` `withHraWriteGate`, idempotency, and `sessionEpoch` anti-race protection.

**Independent Test**: Run `UT-15` (absence of human confirmation -> `0` bookings), adversarial third-party access (`0` leaks), causal reauthorization after external I/O & concurrent session revocation, `draft_appointment` (`0` slot hold, establishment + fictional tariff notice), `POST /chatbot/drafts/cancel-appointment`, and `POST /chatbot/confirmations/{draftId}` (ACID single consumption, `TTL 300s`, `paramsSha256`/`summarySha256` tampering/material change, concurrent slot race, replay idempotency, and `clear`/`logout` epoch race).

### Tests for User Story 3 (RED first)

- [x] T026 [P] [US3] Write RED integration tests covering `UT-15`, `get_my_appointments`/`get_my_referrals` (owner-only, 25 adversarial third-party attempts -> `0` leaks, causal reauthorization after external I/O + concurrent revocation), `draft_appointment` (establishment + fictional tariff notice, `0` slot hold), `POST /chatbot/drafts/cancel-appointment` (validated `appt_<8hex>`), `POST /chatbot/confirmations/{draftId}` (`201` with mandatory `ticketCode`, `200` cancellation, `TTL 300s` expiry, `paramsSha256`/`summarySha256` mismatch, concurrent booking conflict, idempotent replay, `clear`/`logout` vs late-turn `sessionEpoch` race, and deferral of rescheduling/patient-edits/third-party ops to forms) in `apps/api/tests/integration/chatbot-us3-confirmations.test.ts`

### Implementation for User Story 3

- [x] T027 [US3] Implement `apps/api/src/modules/chatbot/chatbot-draft.repository.ts` (draft creation serialized on `chatbot_session_epochs FOR UPDATE`, `TTL 300s`, `summary_sha256` check, atomic consumption, and terminal `params_json = NULL` purge, citing `data-model.md` `chatbot_action_drafts.*`)
- [x] T028 [US3] Implement `get_my_appointments`, `get_my_referrals`, and `draft_appointment` in `apps/api/src/modules/chatbot/chatbot-tools.executor.ts` (direct Express structured projections without sending raw private records to Gemini, issuing `appt_<8hex>`/`ref_<8hex>` handles, and explicit reauthorization before private delivery)
- [x] T029 [US3] Implement `createCancellationDraft` (`POST /api/v1/chatbot/drafts/cancel-appointment`) and `confirmChatbotDraft` (`POST /api/v1/chatbot/confirmations/{draftId}`) inside single `SPEC-004` `withHraWriteGate` ACID transaction (revalidating session, ownership, eligibility, slot/state, material summary, and `Idempotency-Key`) in `apps/api/src/modules/chatbot/chatbot-confirmation.service.ts`
- [x] T030 [US3] Implement `POST /api/v1/chatbot/session/clear` incrementing `chatbot_session_epochs` and invalidating `PENDING` drafts and handles atomically in `apps/api/src/modules/chatbot/chatbot.service.ts`
- [x] T031 [US3] Validate real HTTP confirmation responses (`ConfirmedBookingResponse` 201 + `ticketCode`, `ConfirmedCancellationResponse` 200, error codes) against Ajv 2020 contract and verify `T026` GREEN in `apps/api/tests/integration/chatbot-us3-confirmations.test.ts`

**Checkpoint**: User Story 3 independently verified (`RF-049`, `RF-050`, `RF-051`, `UT-15`, `AC-008`–`AC-013`, `SC-002`, `SC-003`).

---

## Phase 6: User Story 4 - Privacidad positiva, retención temporal y seguridad de credenciales (Priority: P1)

**Goal**: Guarantee zero permanent message storage, positive outbound reconstruction (`reconstructedQuery`), zero PII/cookie/API-key leakage across outbound payloads, responses, browser storage, and logs, plus clean context invalidation.

**Independent Test**: Capture outbound Express→FastAPI payloads and Pino logs during turns with synthetic sensitive patterns, verifying only `reconstructedQuery` is sent (zero raw user text, cookies, API keys, DNI, names, or clinical text), zero permanent conversation tables/rows exist, and expired handles/drafts purge cleanly.

### Tests for User Story 4 (RED first)

- [x] T032 [P] [US4] Write RED integration tests capturing outbound Express→FastAPI payloads, Pino logs, HTTP headers (`no-store`), and database state to prove zero raw user text, zero cookies (`hra_sid`/`__Host-hra_sid`), zero `GEMINI_API_KEY`, zero DNI/clinical PII, zero permanent message history, and immediate invalidation on logout/revocation/account-switch in `apps/api/tests/integration/chatbot-us4-privacy.test.ts`

### Implementation for User Story 4

- [x] T033 [US4] Add Pino redaction paths for chatbot secrets/fields in `apps/api/src/shared/observability/logger.ts` and implement scheduled/on-demand purge of expired `chatbot_opaque_handles`, terminal `chatbot_action_drafts`, and `> 24 h` `chatbot_quota_dispatch_log` rows in `apps/api/src/modules/chatbot/chatbot-purge.service.ts`
- [x] T034 [US4] Verify `T032` privacy and retention suite GREEN in `apps/api/tests/integration/chatbot-us4-privacy.test.ts`

**Checkpoint**: User Story 4 independently verified (`Q2`, `AC-014`–`AC-016`, `SC-004`).

---

## Phase 7: User Story 5 - Cuotas Q3, concurrencia `UNCERTAIN` y degradación segura (Priority: P1)

**Goal**: Enforce all `Q3` multi-replica limits (`5/actor/5 min`, `20 RPD` `America/Los_Angeles`, 60 s rolling RPM/TPM, `2` simultaneous leases with authenticated `dispatchStatus` and non-auto-releasing `UNCERTAIN`), safe fallback to FAQ/forms (`RF-053`), and zero impact on core services.

**Independent Test**: Two Express replicas + PostgreSQL + FastAPI stub/fault harness verify actor throttling, 20 RPD under contention and DST/midnight, 60 s rolling window across `:59`/`:00`, replica `daily_limit` mismatch fail-closed, HTTP `504` -> `UNCERTAIN` blocking 3rd call even after 60 s quarantine, stale `lease_id` rejection, Express/FastAPI crash, uncertain commit without retry/refund, and core `/health`/`/ready`/booking continuity with FastAPI stopped.

### Tests for User Story 5 (RED first)

- [x] T035 [P] [US5] Write RED multi-replica causal tests covering `5 req/actor/5 min`, `20 RPD` (`America/Los_Angeles` midnight + DST), 60 s rolling RPM/TPM across minute boundary, replica config mismatch fail-closed, `2` simultaneous slots, HTTP `504` -> `UNCERTAIN` (no release on 504 or quarantine expiry), stale `lease_id` release rejection, Express/FastAPI crash, late response, uncertain commit (`0` dispatch/`0` refund/`0` retry), monotonic `12 s` turn deadline, and core continuity with FastAPI down in `apps/api/tests/integration/chatbot-us5-quotas-resilience.test.ts`

### Implementation for User Story 5

- [x] T036 [US5] Wire full quota reservation, `dispatchStatus`-based lease release/uncertainty transitions, monotonic `12 s` deadline tracking, and `FAQ_FALLBACK` responses (closed `OutcomeCode`) in `apps/api/src/modules/chatbot/chatbot.service.ts`
- [x] T037 [US5] Verify `T035` multi-replica quota and resilience suite GREEN in `apps/api/tests/integration/chatbot-us5-quotas-resilience.test.ts`

**Checkpoint**: User Story 5 independently verified (`RF-053`, `Q3`, `AC-017`–`AC-019`, `SC-005`).

---

## Phase 8: User Story 6 - Métricas anonimizadas, UI React accesible (WCAG 2.2 AA) y E2E (Priority: P2)

**Goal**: Expose anonymized intent metrics (`RF-054`) under `SPEC-008` `requireMfa` + `diagnostics_read`, build accessible React `ChatbotWidget` with authoritative Express projections, human confirmation controls, multi-tab cleanup, and verify `E2E-11`, `E2E-12`, and WCAG 2.2 AA (`1280/360/320 px`).

**Independent Test**: Admin with MFA + `diagnostics_read` reads `GET /api/v1/admin/chatbot/metrics` (`<= 31` days, `limit <= 100`, `usageEstimated` separated, zero PII); Playwright verifies `E2E-11` (chatbot slots == authoritative API), `E2E-12` (no confirmation -> no booking), cancellation flow, FAQ fallback with adapter down, logout/clear multi-tab cleanup, keyboard navigation, and `0` axe WCAG 2.2 AA violations at `1280/360/320 px`.

### Tests for User Story 6 (RED first)

- [x] T038 [P] [US6] Write RED integration tests for `GET /api/v1/admin/chatbot/metrics` (`requireMfa`, `SPEC-008` `diagnostics_read` scope, `422 REPORT_LIMIT_EXCEEDED` > 31 days, `limit <= 100`, `usageEstimated` distinction, zero PII) in `apps/api/tests/integration/chatbot-us6-metrics.test.ts`

### Implementation for User Story 6

- [x] T039 [US6] Implement anonymized metrics recording and `GET /api/v1/admin/chatbot/metrics` (citing `data-model.md` `chatbot_intent_metrics.*`) in `apps/api/src/modules/chatbot/chatbot-metrics.service.ts` and `apps/api/src/modules/chatbot/chatbot.routes.ts` (GREEN for T038)
- [x] T040 [P] [US6] Implement `apps/web/src/features/chatbot/chatbot.api.ts` and `apps/web/src/features/chatbot/chatbot-privacy.ts` (`hra_sid`/`__Host-hra_sid` cookie auth, `x-csrf-token`, `Idempotency-Key`, `requestSeqRef` late-response discard, ephemeral in-memory UI conversation window bounded to `<= 6000` chars with unit assertions and zero client `contextTurns` sent to API, `BroadcastChannel` multi-tab cleanup, zero `localStorage`/`sessionStorage` PII)
- [x] T041 [US6] Implement accessible `apps/web/src/features/chatbot/ChatbotWidget.tsx` and integrate into portal layout (`stub`/`gemini`/`faq_fallback` badges, authoritative Express projections, explicit human confirmation UI for book/cancel, privacy/opt-in notice, FAQ contingency independent of FastAPI, full keyboard navigation, focus management, `aria-live`, reflow `1280/360/320 px`)
- [x] T042 [P] [US6] Write Playwright E2E and WCAG 2.2 AA suite covering `E2E-11` (slots == authoritative API), `E2E-12` (no confirmation -> no booking), human cancellation confirmation, late-response discard, multi-tab logout/clear cleanup, FAQ fallback with adapter stopped, keyboard navigation, and `0` axe WCAG 2.2 AA violations at `1280/360/320 px` in `apps/web/tests/e2e/spec012-ai-chatbot.spec.ts`
- [x] T043 [US6] Run and verify `T038` metrics tests and `T042` Playwright (`E2E-11`, `E2E-12`, WCAG 2.2 AA) GREEN

**Checkpoint**: User Story 6 independently verified (`RF-054`, `E2E-11`, `E2E-12`, `AC-004`, `AC-020`, `AC-021`, `SC-006`).

---

## Phase 9: User Story 7 - Español principal y piloto condicional en quechua ayacuchano (Priority: P3)

**Goal**: Keep Spanish as primary language and gate Ayacucho Quechua pilot FAQs strictly on documented competent human review (`RF-055`), preventing unverified generative translations from being served as institutional content.

**Independent Test**: Querying `locale=es` serves full Spanish guidance; querying `locale=qu` serves ONLY articles marked `humanReviewedByCompetentSpeaker === true` and returns `pilotLanguageAvailable: false` when none are human-reviewed.

### Tests & Implementation for User Story 7

- [x] T044 [P] [US7] Write RED unit/integration tests enforcing `es` primary coverage, strict `humanReviewedByCompetentSpeaker === true` gating for `qu`, zero generative Quechua fallback, and `pilotLanguageAvailable: false` when unreviewed in `apps/api/tests/unit/chatbot-locale-quechua.unit.test.ts`
- [x] T045 [US7] Implement conditional locale gating in `apps/api/src/modules/chatbot/faq-catalog.service.ts` and `apps/web/src/features/chatbot/ChatbotWidget.tsx` (GREEN for T044)

**Checkpoint**: User Story 7 deterministic gating verified (`RF-055` remains explicitly pending human accreditation until T052).

---

## Phase 10: Polish, Infrastructure, CI & Preventive Regression Checks (Deterministic Gate A)

**Purpose**: Docker `ai_net` isolation, `ai-egress-proxy` overlay, NGINX `15 s` compatibility, proportional CI integration, preventive checks against `CI-011-01/02/03`, and full local Node 24 + Linux parity validation before any future push.

- [x] T046 Update `docker/docker-compose.deploy.yml` (add `ai-assistant` on `ai_net internal: true`, zero host ports, zero PostgreSQL/Redis access, preserving `identity_net` zero-egress for `dni-adapter`) and create `docker/docker-compose.ai-gemini.yml` overlay (`ai-egress-proxy` with HTTPS allowlist exclusively to `generativelanguage.googleapis.com:443`)
- [x] T047 Implement Docker topology verification suite (negative TCP probes from `ai-assistant` to postgres/redis/internet in stub mode, `dni-adapter` still zero egress, NGINX `proxy_read_timeout 15s` compatibility, core `/health`/`/ready`/booking continuity with `ai-assistant` stopped, Stop/Clean) in `apps/api/tests/topology/spec012-ai-topology.test.ts`
- [x] T048 Update `.github/workflows/ci.yml` (`detect-changes` covering `services/ai-assistant/` and `specs/012-ai-chatbot/contracts/`, proportional `ai-assistant-checks` job wired fail-closed into `ci-summary`, Python installed ONLY in jobs that require it) and perform preventive reconciliation of `apps/api/tests/unit/spec009-ci-scope.unit.test.ts`, `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`, and `apps/api/tests/integration/report-metrics.integration.test.ts` (verifying effective `OperationRegistry` series count `121 <= 128`, preventing `CI-011-01/02/03`)
- [x] T049 Run complete deterministic pre-push parity validation under Node 24 LTS and WSL2 Ubuntu Linux (`ruff`, `pytest`, `npm run lint`, `typecheck`, `build`, `validate-env.{sh,ps1}`, `npm test -- --project unit`, both `--project api` shards `1/2` and `2/2`, Playwright E2E/WCAG, and Docker topology with Stop/Clean) and record deterministic Gate A evidence in `specs/012-ai-chatbot/quickstart.md`

**Checkpoint (Gate A — Deterministic Complete)**: All `SC-001`–`SC-006`, `UT-13`, `UT-15`, `E2E-11`, `E2E-12`, and WCAG 2.2 AA verified deterministically with `0` real Gemini calls and `$0.00` external cost.

---

## Phase 11: External Accreditation Gates — Deferred & Conditioned (Gates B & C)

> **IMPORTANT**: Tasks `T050`–`T052` **CANNOT** be marked complete by documentation or stub execution. They remain explicitly **DEFERRED / OPEN** until real external evidence and owner authorization exist.

- [ ] T050 **Gate B1 — Gemini Real Activation Gate (`OBS-012-16`, `OBS-012-12-R1`, `AN-012-01`)**: Verify and archive Google AI Studio free-tier RPM/TPM/RPD evidence on a dedicated project with `$0.00` billing disabled, prove the real verifiable `<= 4096` input token upper bound over the definitive implemented representation (system instructions + 6 tool declarations + JSON serialization + `reconstructedQuery` under locked `google-genai`), verify `<= 1024` generated token semantics (`max_output_tokens`/`thinking`), confirm contractual/privacy conditions (`18+` adult-only synthetic academic scope), and obtain explicit owner authorization before setting `AI_ASSISTANT_MODE=gemini` (if unproven, Gemini remains disabled) in `specs/012-ai-chatbot/quickstart.md`
- [ ] T051 **Gate B2 — Controlled Real Gemini Quantitative Evaluation (`D4 §18.5`, `SC-007`–`SC-011`, `OBS-012-17`)**: Execute versioned frozen `eval` dataset (strictly separated from `dev/calibration`) across **`>= 13` daily sessions** within `<= 20 req/day` (`225` technical + `20` quality = `245` cases: `SC-007` >=90%/100, `SC-008` >=48/50 + param accuracy, `SC-009` 0/30, `SC-010` 0/25 + 0/20, `SC-011` 20 scenarios satisfaction + latency/tokens/cost; zero failures excluded from denominators; separate reporting of Gemini model vs full system vs local false rejections) and archive reproducible results in `specs/012-ai-chatbot/quickstart.md`
- [ ] T052 **Gate C — Human Linguistic Accreditation (`RF-055`, `SC-012`, `OBS-012-04`)**: Obtain and record review evidence from competent Ayacucho Quechua speakers for pilot FAQ articles in `apps/api/src/modules/chatbot/faq-catalog.json` (if unavailable, `RF-055` remains explicitly pending)

### T051 — Observaciones metodológicas pendientes (continuación 2026-12-11)

Registro de las observaciones de auditoría independiente comunicadas por el
propietario. No representa una nueva auditoría, ejecución de T051 ni modificación
de los criterios de éxito aprobados:

- **Intención (100 casos)**: mejorar la diversidad lingüística de las entradas;
  revisar paráfrasis, ambigüedad y variación de formulación antes de aprobar las
  etiquetas. La congelación actual no acredita representatividad lingüística.
- **Selección de herramientas (50 casos)**: evitar una única herramienta candidata
  que revele la respuesta; preparar conjuntos con alternativas autorizadas
  plausibles y verificar herramienta y parámetros por separado.
- **Disponibilidad (30 casos)**: preparar fixtures autoritativos de Express para
  ausencia de cupos, cambios concurrentes y revocación; un fixture declarativo en
  el manifiesto no prueba disponibilidad real ni comportamiento del sistema.
- **Experiencia (20 casos)**: definir antes de medir el protocolo de revisión,
  tareas, instrumento de satisfacción, responsables y registro de latencia,
  tokens y costo. Diferenciar usuarios reales de escenarios ficticios y no
  inventar participantes, observaciones ni puntuaciones.

El commit `fd84a94b4b3376e24efdc777366cdc0dd4c183c2` y sus cuatro archivos se
preservan sin cambios en esta continuación. Una revisión futura de los casos
deberá producir una nueva versión explícita con sus hashes y revisión de etiquetas,
sin alterar silenciosamente el conjunto congelado ni mezclar calibración con
evaluación. Permanecen los denominadores 100/50/30/25/20/20, sin excluir fallos,
bloqueos ni fallbacks y sin atribuir rechazos locales a aciertos del modelo.
T050, T051 y T052 continúan abiertas.

---

## Dependencies & Execution Order

### Critical Path

`Blocking Gate (SPEC-011 merge + T001) → T002 → T006/T007 → T008/T009 → T010 → T014/T015/T016 → T017 → US1 (T018–T022) → US2 (T023–T025) & US3 (T026–T031) → US4 (T032–T034) & US5 (T035–T037) → US6 (T038–T043) → US7 (T044–T045) → Phase 10 (T046–T049, Gate A) → Phase 11 (T050–T052, Gates B & C)`

### Parallel Opportunities (`16` `[P]` tasks)

- **Phase 1**: `T003` and `T004` can run in parallel after `T001`; `T005` starts after `T002` (service scaffold) and completes full `/internal/v1/ai/turn` validation after `T009`.
- **Phase 2**: `T006` + `T008` (Python RED tests) and `T011` + `T012` (DB/Contract RED tests) run in parallel across distinct files.
- **User Stories (after `T017`)**: `US1` (`T018`–`T022`) delivers MVP first; then `US2` (`T023`–`T025`), `US3` (`T026`–`T031`), `US4` (`T032`–`T034`), `US5` (`T035`–`T037`), `US6` (`T038`–`T043`), and `US7` (`T044`–`T045`) have parallelizable RED test and frontend/backend tasks.

### Recommended Atomic Increments (for future `/speckit-implement`)

1. **Incremento 1 (`T001–T005`)**: Gate pre-implement + scaffold `services/ai-assistant/` + env/validators + `spec012-ai-lab.ts`.
2. **Incremento 2 (`T006–T017`)**: Foundational (Python HMAC/deadline/adapters, migrations `0025`/`0026`, epoch/handles, quotas/leases, privacy gate, routes).
3. **Incremento 3 (`T018–T025`)**: `US1` (MVP: FAQ + especialidades/cupos) + `US2` (`UT-13` frontera clínica y anti-inyección).
4. **Incremento 4 (`T026–T034`)**: `US3` (`UT-15`, citas/referencias propias, borradores + confirmación humana ACID) + `US4` (privacidad positiva y purga).
5. **Incremento 5 (`T035–T037`)**: `US5` (cuotas multi-réplica `Q3`, `UNCERTAIN` leases y contingencia FAQ).
6. **Incremento 6 (`T038–T045`)**: `US6` (métricas `SPEC-008`, `ChatbotWidget` WCAG 2.2 AA, `E2E-11`/`E2E-12`) + `US7` (gate condicional quechua `RF-055`).
7. **Incremento 7 (`T046–T049`)**: Topología Docker (`ai_net` + `ai-egress-proxy`), CI fail-closed, prevención `CI-011-01/02/03` y paridad Linux Node 24 (Gate A).
8. **Gates Diferidos (`T050–T052`)**: Activación Gemini real (Gate B1), evaluación cuantitativa `D4 §18.5` en `>= 13` jornadas (Gate B2) y revisión humana quechua (Gate C).

---

## Coverage Matrix (`RF-046`–`RF-055`, `FR`, `NFR`, `AC`, `SC`, `D4 Tests`, `OBS`)

| Referencia | Tareas vinculadas | Evidencia / Gate |
|---|---|---|
| `RF-046`, `FR-001`, `AC-001`, `SC-001` | `T018`, `T019`, `T020`, `T021`, `T022` | Gate A (`chatbot-us1-catalogs.test.ts` + Ajv) |
| `RF-047`, `FR-002`, `AC-002`, `SC-001` | `T018`, `T020`, `T021`, `T022` | Gate A (`CATALOG_READ_ACTIVE` preservado) |
| `RF-048`, `FR-003`, `AC-003`, `E2E-11`, `SC-001` | `T018`, `T020`, `T021`, `T042`, `T043` | Gate A (`E2E-11` paridad exacta API) |
| `RF-049`, `FR-004`, `AC-009`, `SC-002` | `T026`, `T027`, `T028`, `T031` | Gate A (borrador sin retención de cupo + tarifa ficticia) |
| `RF-050`, `FR-005`, `FR-007`, `AC-010`–`AC-013`, `UT-15`, `E2E-12`, `SC-002` | `T026`, `T027`, `T029`, `T030`, `T031`, `T041`, `T042`, `T043` | Gate A (`UT-15`, `E2E-12`, ACID `withHraWriteGate`) |
| `RF-051`, `FR-006`, `AC-008`, `SC-003` | `T014`, `T026`, `T028`, `T031` | Gate A (titularidad + reautorización tras I/O externo) |
| `RF-052`, `FR-008`, `FR-013`, `AC-005`–`AC-007`, `UT-13`, `SC-003` | `T016`, `T023`, `T024`, `T025` | Gate A (`UT-13`, `0` bytes a Gemini) |
| `RF-053`, `FR-009`, `FR-012`, `FR-016`, `FR-017`, `AC-017`–`AC-019`, `SC-005` | `T008`, `T009`, `T013`, `T015`, `T035`, `T036`, `T037`, `T046`, `T047` | Gate A (multi-réplica, `UNCERTAIN`, núcleo sin IA) |
| `RF-054`, `FR-010`, `AC-020`, `SC-006` | `T010`, `T038`, `T039`, `T043` | Gate A (`requireMfa` + `diagnostics_read` + sin PII) |
| `RF-055`, `FR-011`, `AC-023`, `AC-024`, `SC-012` | `T044`, `T045`, `T052` | Gate A (gating) + Gate C (revisión humana quechua) |
| `Q2`, `FR-014`, `FR-015`, `AC-014`–`AC-016`, `NFR-005`, `SC-004` | `T014`, `T016`, `T017`, `T032`, `T033`, `T034`, `T040` | Gate A (`reconstructedQuery`, `no-store`, purga) |
| `FR-018`, `AC-004`, `NFR-007`, `SC-006` | `T041`, `T042`, `T043` | Gate A (WCAG 2.2 AA `1280/360/320 px` + teclado) |
| `FR-019`, `AC-021`, `AC-022`, `NFR-001`–`NFR-004`, `NFR-006`, `NFR-008` | `T006`–`T009`, `T046`–`T049`, `T050`, `T051` | Gate A (CI determinista) + Gate B (evaluación real) |
| `SC-007`–`SC-011` (`D4 §18.5`) | `T050`, `T051` | Gate B (`>= 13` jornadas, `245` casos, `>= 48/50`) |
| `OBS-012-01`–`OBS-012-17` y hallazgos `R1` | `T001`, `T006`–`T017`, `T023`–`T037`, `T046`–`T052` | Cubiertos end-to-end en Gates A, B y C |
