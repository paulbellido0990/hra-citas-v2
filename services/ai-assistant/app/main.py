from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Callable
from functools import partial
from typing import Any

from fastapi import FastAPI, Request, Response
from pydantic import ValidationError

from app.assist_adapter import (
    InternalAssistRequest,
    generate_assist_stub,
    generate_assist_with_gemini,
)
from app.config import MAX_BODY_BYTES, AiAssistantSettings, load_settings_from_env
from app.gemini_adapter import GeminiModelAdapter
from app.internal_auth import InternalAuthGuard, compute_response_signature
from app.model_adapter import AdapterError, InternalTurnRequest, ModelAdapter
from app.stub_adapter import StubModelAdapter


def create_app(
    *,
    settings: AiAssistantSettings | None = None,
    adapter: ModelAdapter | None = None,
    wall_clock: Callable[[], float] | None = None,
    monotonic_clock: Callable[[], float] | None = None,
    fault_state: dict[str, Any] | None = None,
) -> FastAPI:
    cfg = settings or load_settings_from_env()
    guard = InternalAuthGuard(
        secret=cfg.internal_secret,
        wall_clock=wall_clock,
        monotonic_clock=monotonic_clock,
    )

    active_adapter: ModelAdapter
    if adapter is not None:
        active_adapter = adapter
    elif cfg.mode == "gemini":
        active_adapter = GeminiModelAdapter(
            api_key=cfg.gemini_api_key or "",
            model_id=cfg.gemini_model_id,
        )
    else:
        active_adapter = StubModelAdapter()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    def _signed_json(
        *,
        status_code: int,
        payload: dict[str, Any],
        correlation_id: str,
        nonce: str,
        dispatch_status: str,
        request_sha256: str,
        retry_after: int | None = None,
    ) -> Response:
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        sig = compute_response_signature(
            secret=cfg.internal_secret,
            status_code=status_code,
            correlation_id=correlation_id,
            nonce=nonce,
            dispatch_status=dispatch_status,
            raw_body=raw,
            request_sha256=request_sha256,
        )
        headers = {
            "Cache-Control": "no-store",
            "X-Correlation-Id": correlation_id,
            "X-Hra-Internal-Response-Signature": sig,
        }
        if retry_after is not None:
            headers["Retry-After"] = str(retry_after)
        return Response(
            content=raw,
            status_code=status_code,
            media_type="application/json",
            headers=headers,
        )

    @app.get("/internal/v1/health")
    async def health(request: Request) -> Response:
        nonce = request.headers.get("X-Hra-Anchor-Nonce")
        if nonce and not guard.issue_dispatch_anchor(
            nonce, request.headers.get("X-Hra-Anchor-Signature", "")
        ):
            return Response(status_code=503)
        raw = json.dumps({"status": "ok", "mode": cfg.mode}).encode("utf-8")
        return Response(
            content=raw,
            status_code=200,
            media_type="application/json",
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/internal/v1/ready")
    async def ready() -> Response:
        state = await guard.readiness()
        return Response(
            content=json.dumps(
                {"status": "ready" if state.ok else "not_ready", "code": state.code}
            ),
            status_code=200 if state.ok else 503,
            media_type="application/json",
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/internal/v1/ai/turn")
    async def process_turn(request: Request) -> Response:
        raw_body = await request.body()
        turn_json = partial(_signed_json, request_sha256=hashlib.sha256(raw_body).hexdigest())
        corr_fallback = request.headers.get("X-Correlation-Id", "missing-corr").strip()[:64]
        nonce_fallback = request.headers.get("X-Hra-Internal-Nonce", "").strip()

        if len(raw_body) > MAX_BODY_BYTES:
            return turn_json(
                status_code=413,
                payload={
                    "code": "INTERNAL_PAYLOAD_TOO_LARGE",
                    "message": "Cuerpo de solicitud interna excede 16 KiB.",
                    "dispatchStatus": "NOT_DISPATCHED",
                },
                correlation_id=corr_fallback or "missing-corr",
                nonce=nonce_fallback,
                dispatch_status="NOT_DISPATCHED",
            )

        auth = await guard.verify(
            method="POST",
            path="/internal/v1/ai/turn",
            raw_headers=request.headers.raw,
            raw_body=raw_body,
        )
        corr = auth.correlation_id or corr_fallback or "missing-corr"
        nonce = auth.nonce or nonce_fallback
        if not auth.ok or auth.local_deadline_mono_ms is None:
            return turn_json(
                status_code=auth.status_code,
                payload={
                    "code": auth.code,
                    "message": auth.message,
                    "dispatchStatus": "NOT_DISPATCHED",
                },
                correlation_id=corr,
                nonce=nonce,
                dispatch_status="NOT_DISPATCHED",
                retry_after=auth.retry_after,
            )

        # Harness-only fault injection (never present in deliverable app.main unless injected)
        if fault_state is not None:
            captures = fault_state.setdefault("request_captures", [])
            captures.append(
                {"body": raw_body.decode("utf-8"), "header_names": list(request.headers.keys())}
            )
            del captures[:-20]
            delay_ms = int(fault_state.get("delay_ms") or 0)
            if delay_ms > 0:
                await asyncio.sleep(delay_ms / 1000.0)
            forced_status = fault_state.get("force_status")
            if forced_status is not None:
                ds = str(fault_state.get("force_dispatch_status") or "DISPATCH_UNCERTAIN")
                return turn_json(
                    status_code=int(forced_status),
                    payload={
                        "code": (
                            "PROVIDER_TIMEOUT"
                            if int(forced_status) == 504
                            else "PROVIDER_UNAVAILABLE"
                        ),
                        "message": "Fallo inyectado por harness de pruebas.",
                        "dispatchStatus": ds,
                    },
                    correlation_id=corr,
                    nonce=nonce,
                    dispatch_status=ds,
                )

        try:
            turn_req = InternalTurnRequest.model_validate_json(raw_body)
        except ValidationError:
            return turn_json(
                status_code=400,
                payload={
                    "code": "INTERNAL_VALIDATION_ERROR",
                    "message": "Solicitud interna no cumple el esquema administrativo cerrado.",
                    "dispatchStatus": "NOT_DISPATCHED",
                },
                correlation_id=corr,
                nonce=nonce,
                dispatch_status="NOT_DISPATCHED",
            )

        effective_ms = guard.remaining_sdk_timeout_ms(auth.local_deadline_mono_ms)
        if effective_ms is None:
            return turn_json(
                status_code=400,
                payload={
                    "code": "INTERNAL_DEADLINE_INVALID",
                    "message": "Presupuesto agotado antes del despacho al proveedor.",
                    "dispatchStatus": "NOT_DISPATCHED",
                },
                correlation_id=corr,
                nonce=nonce,
                dispatch_status="NOT_DISPATCHED",
            )

        try:
            turn_res = await active_adapter.generate_turn(
                turn_req,
                effective_timeout_ms=effective_ms,
            )
        except AdapterError as err:
            return turn_json(
                status_code=err.status_code,
                payload={
                    "code": err.code,
                    "message": err.message,
                    "dispatchStatus": err.dispatch_status,
                },
                correlation_id=corr,
                nonce=nonce,
                dispatch_status=err.dispatch_status,
            )

        return turn_json(
            status_code=200,
            payload=turn_res.model_dump(),
            correlation_id=corr,
            nonce=nonce,
            dispatch_status=turn_res.dispatchStatus,
        )

    @app.post("/internal/v1/ai/assist")
    async def process_assist(request: Request) -> Response:
        raw_body = await request.body()
        assist_json = partial(_signed_json, request_sha256=hashlib.sha256(raw_body).hexdigest())
        corr_fallback = request.headers.get("X-Correlation-Id", "missing-corr").strip()[:64]
        nonce_fallback = request.headers.get("X-Hra-Internal-Nonce", "").strip()

        if len(raw_body) > MAX_BODY_BYTES:
            return assist_json(
                status_code=413,
                payload={
                    "code": "INTERNAL_PAYLOAD_TOO_LARGE",
                    "message": "Cuerpo de solicitud interna excede 16 KiB.",
                    "dispatchStatus": "NOT_DISPATCHED",
                },
                correlation_id=corr_fallback or "missing-corr",
                nonce=nonce_fallback,
                dispatch_status="NOT_DISPATCHED",
            )

        auth = await guard.verify(
            method="POST",
            path="/internal/v1/ai/assist",
            raw_headers=request.headers.raw,
            raw_body=raw_body,
        )
        corr = auth.correlation_id or corr_fallback or "missing-corr"
        nonce = auth.nonce or nonce_fallback
        if not auth.ok or auth.local_deadline_mono_ms is None:
            return assist_json(
                status_code=auth.status_code,
                payload={
                    "code": auth.code,
                    "message": auth.message,
                    "dispatchStatus": "NOT_DISPATCHED",
                },
                correlation_id=corr,
                nonce=nonce,
                dispatch_status="NOT_DISPATCHED",
                retry_after=auth.retry_after,
            )

        try:
            assist_req = InternalAssistRequest.model_validate_json(raw_body)
        except ValidationError:
            return assist_json(
                status_code=400,
                payload={
                    "code": "INTERNAL_VALIDATION_ERROR",
                    "message": "Solicitud de asistencia conversacional inválida.",
                    "dispatchStatus": "NOT_DISPATCHED",
                },
                correlation_id=corr,
                nonce=nonce,
                dispatch_status="NOT_DISPATCHED",
            )

        effective_ms = guard.remaining_sdk_timeout_ms(auth.local_deadline_mono_ms)
        if effective_ms is None:
            return assist_json(
                status_code=400,
                payload={
                    "code": "INTERNAL_DEADLINE_INVALID",
                    "message": "Presupuesto agotado antes del despacho al proveedor.",
                    "dispatchStatus": "NOT_DISPATCHED",
                },
                correlation_id=corr,
                nonce=nonce,
                dispatch_status="NOT_DISPATCHED",
            )

        try:
            if cfg.mode == "gemini":
                assist_res = await generate_assist_with_gemini(
                    assist_req,
                    api_key=cfg.gemini_api_key or "",
                    model_id=cfg.gemini_model_id,
                    effective_timeout_ms=effective_ms,
                )
            else:
                assist_res = generate_assist_stub(assist_req)
        except AdapterError as err:
            return assist_json(
                status_code=err.status_code,
                payload={
                    "code": err.code,
                    "message": err.message,
                    "dispatchStatus": err.dispatch_status,
                },
                correlation_id=corr,
                nonce=nonce,
                dispatch_status=err.dispatch_status,
            )

        return assist_json(
            status_code=200,
            payload=assist_res.model_dump(),
            correlation_id=corr,
            nonce=nonce,
            dispatch_status=assist_res.dispatchStatus,
        )

    return app
