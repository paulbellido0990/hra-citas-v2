# Specification Quality Checklist: Asistente Virtual Administrativo HRA (SPEC-012)

**Purpose**: Validate specification & plan completeness, documentary traceability, and real maturity status before `/speckit-tasks` and `/speckit-implement`
**Created**: 2026-12-10
**Updated**: 2026-12-10 (Post-Plan y remediación `OBS-012-08`–`OBS-012-17`)
**Feature**: [spec.md](../spec.md) | **Plan**: [plan.md](../plan.md)

> **Distinción explícita de estados de madurez (`OBS-012-07`)**:
> - **Definido**: especificado y planificado documentalmente sin ambigüedades.
> - **Verificable**: cuenta con contratos estrictos, criterios medibles y protocolo de prueba reproducible.
> - **Implementado**: código, migraciones y pruebas ejecutables construidos (pendiente de `/speckit-tasks` y `/speckit-implement` tras merge de `SPEC-011`).
> - **Acreditado**: ejecutado y aprobado con evidencia real reproducible (pendiente; ninguna garantía técnica se declara acreditada antes de implementar).

## 1. Content Quality & Specification Closure (Estado: Definido)

- [x] No implementation details leak into measurable Success Criteria (`SC-001`–`SC-012`); strategic constraints remain bounded to Governance/Requirements/Plan
- [x] Focused on user value, clinical safety boundary, and HRA administrative needs
- [x] Written clearly for technical and non-technical stakeholders without calling prototype FAQs official validated hospital policies
- [x] All mandatory sections completed (`Clarifications`, `User Scenarios & Testing`, `Requirements`, `Key Entities`, `Success Criteria`, `Trazabilidad Documental`, `Assumptions & Dependencies`)

## 2. Requirement & Plan Completeness (Estado: Definido y Verificable)

- [x] No `[NEEDS CLARIFICATION]` markers remain (`Q1` → `FR-004/005/007`, `Q2` → `FR-014/015`, `Q3` → `FR-016`)
- [x] Requirements are testable and unambiguous (`FR-001`–`FR-019`, `NFR-001`–`NFR-008`, 8 herramientas `D4 §18.2`, roles `D4 §18.7`, reautorización tras I/O externo)
- [x] Exact D4 traceability restored for `RF-046`–`RF-055` and original test semantics `UT-13`, `UT-15`, `E2E-11`, `E2E-12`
- [x] Plan artifacts completed and reconciled (`plan.md`, `research.md`, `data-model.md`, `contracts/chatbot-openapi.yaml`, `contracts/internal-ai-adapter-contract.md`, `quickstart.md`) closing `OBS-012-08`–`OBS-012-17` y hallazgos residuales `R1` (`dispatchStatus` autenticado sin autoliberación `UNCERTAIN`, reconstrucción administrativa positiva, cota verificable de `4096` tokens + ventana rodante 60 s, unión discriminada OpenAPI + modalidades `SIS`/`PARTICULAR`/`REFERRED`, `chatbot_opaque_handles` multi-réplica, `X-Hra-Deadline-Ms` firmado)
- [x] Timeouts (`8 s` SDK ms / `10 s` HTTP / `12 s` turn) compatible with NGINX `proxy_read_timeout = 15 s`; auth reconciled with `hra_sid` / `__Host-hra_sid` / `x-csrf-token` and `SPEC-008` `diagnostics_read` + MFA
- [x] Scope, exclusions, dependencies on `SPEC-011` merge, residual limits, and Constitution Check (`0` design violations) explicitly bounded

## 3. Implementation & Accreditation Gate (Estado: NO Implementado / NO Acreditado aún)

- [ ] `SPEC-011` (`011-dni-adapter`) merged into `main`, `012-ai-chatbot` reconciled on `main`, and `google-genai` locked version verified
- [ ] Tasks generated (`/speckit-tasks`) and deterministic suites (`UT-13`, `UT-15`, `E2E-11`, `E2E-12`, WCAG 2.2 AA, multi-replica quotas/leases, Ajv 2020 real HTTP contracts, Docker `ai_net` topology) implemented and passing (`/speckit-implement`)
- [ ] Controlled real Gemini evaluation (`D4 §18.5`: `245` cases across `>= 13` daily sessions within `<= 20 req/day`, `>= 48/50` for `>= 95%`, zero failures excluded from denominator) executed under verified Google AI Studio free-tier quota and owner authorization
- [ ] Human linguistic review by competent Ayacucho Quechua speakers documented for `RF-055` (otherwise `RF-055` remains explicitly pending)

## Notes

- **Documentary & Plan Readiness**: `10/10` items passing (`OBS-012-01`–`OBS-012-17` closed at documentary/design level).
- **Execution & Accreditation Gate**: `0/4` items (explicitly unchecked — NOT implemented and NOT accredited yet).
- **Next authorized phase**: `/speckit-tasks` (after review) and reconciliation with `SPEC-011` on `main` before `/speckit-implement`.
