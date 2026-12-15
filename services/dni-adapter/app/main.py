from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any, Protocol

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.apiperu_provider import ApiPeruDniClient
from app.config import DniAdapterSettings, load_settings
from app.internal_auth import InternalAuthGuard
from app.normalizer import (
    DniValidationError,
    ProviderLookupResult,
    ProviderResponseError,
    validate_dni,
)
from app.stub_provider import StubDniProvider


class DniProviderProtocol(Protocol):
    async def lookup(self, raw_dni: str) -> ProviderLookupResult: ...


async def _read_bounded_body(request: Request, max_bytes: int) -> bytes | None:
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            if int(content_length) > max_bytes:
                return None
        except ValueError:
            return None

    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            return None
        chunks.append(chunk)
    return b"".join(chunks)


def _error_response(
    *,
    status_code: int,
    code: str,
    message: str,
    correlation_id: str | None = None,
    retry_after: int | None = None,
) -> JSONResponse:
    headers = {"Cache-Control": "no-store"}
    if retry_after is not None:
        headers["Retry-After"] = str(retry_after)
    body: dict[str, Any] = {"code": code, "message": message}
    if correlation_id:
        body["correlationId"] = correlation_id
    return JSONResponse(status_code=status_code, content=body, headers=headers)


def create_app(
    *,
    settings: DniAdapterSettings | None = None,
    wall_clock: Callable[[], float] | None = None,
    monotonic_clock: Callable[[], float] | None = None,
    provider: DniProviderProtocol | None = None,
) -> FastAPI:
    resolved_settings = settings or load_settings()
    guard = InternalAuthGuard(
        secret=resolved_settings.internal_secret,
        wall_clock=wall_clock,
        monotonic_clock=monotonic_clock,
        quarantine_seconds=resolved_settings.startup_quarantine_seconds,
        max_entries=resolved_settings.replay_max_entries,
    )
    active_provider: DniProviderProtocol
    if provider is not None:
        active_provider = provider
    elif resolved_settings.mode == "live":
        active_provider = ApiPeruDniClient(
            base_url=resolved_settings.apiperu_base_url,
            dni_path=resolved_settings.apiperu_dni_path,
            token=resolved_settings.apiperu_token or "",
            operational_mode="live",
        )
    else:
        active_provider = StubDniProvider()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/internal/v1/health")
    async def health() -> JSONResponse:
        return JSONResponse(
            status_code=200,
            content={"status": "ok"},
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/internal/v1/ready")
    async def ready() -> JSONResponse:
        state = await guard.readiness()
        return JSONResponse(
            status_code=200 if state.ok else 503,
            content={"status": "ready" if state.ok else "not_ready", "code": state.code},
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/internal/v1/dni/lookup")
    async def lookup_dni(request: Request) -> JSONResponse:
        raw_body = await _read_bounded_body(request, resolved_settings.max_body_bytes)
        if raw_body is None:
            return _error_response(
                status_code=413,
                code="INTERNAL_PAYLOAD_TOO_LARGE",
                message="El cuerpo interno excede el límite de 1024 bytes.",
            )

        auth = await guard.verify(
            method=request.method,
            path=request.url.path,
            headers=request.headers,
            raw_body=raw_body,
        )
        if not auth.ok:
            return _error_response(
                status_code=auth.status_code,
                code=auth.code,
                message=auth.message,
                correlation_id=auth.correlation_id,
                retry_after=auth.retry_after,
            )

        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except Exception:
            return _error_response(
                status_code=400,
                code="VALIDATION_ERROR",
                message="JSON interno inválido.",
                correlation_id=auth.correlation_id,
            )

        if not isinstance(payload, dict) or set(payload.keys()) != {"dni"}:
            return _error_response(
                status_code=400,
                code="VALIDATION_ERROR",
                message="El cuerpo interno debe contener únicamente la clave 'dni'.",
                correlation_id=auth.correlation_id,
            )

        try:
            dni = validate_dni(
                payload.get("dni"), allow_real_dni=resolved_settings.mode == "live"
            )
            result = await active_provider.lookup(dni)
        except DniValidationError as exc:
            return _error_response(
                status_code=400,
                code="VALIDATION_ERROR",
                message=str(exc),
                correlation_id=auth.correlation_id,
            )
        except ProviderResponseError as exc:
            return _error_response(
                status_code=exc.status_code,
                code=exc.code,
                message=exc.message,
                correlation_id=auth.correlation_id,
                retry_after=exc.retry_after,
            )

        body: dict[str, Any] = {
            "status": result.status,
            "operationalMode": result.operational_mode,
            "observedAt": result.observed_at,
        }
        if result.status == "MATCHED" and result.normalized_identity is not None:
            body["normalizedIdentity"] = result.normalized_identity

        return JSONResponse(
            status_code=200,
            content=body,
            headers={"Cache-Control": "no-store"},
        )

    return app
