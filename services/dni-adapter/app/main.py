from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.config import DniAdapterSettings, load_settings
from app.internal_auth import InternalAuthGuard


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
    lookup_handler: Callable[[str, str], Any] | None = None,
) -> FastAPI:
    resolved_settings = settings or load_settings()
    guard = InternalAuthGuard(
        secret=resolved_settings.internal_secret,
        wall_clock=wall_clock,
        monotonic_clock=monotonic_clock,
        quarantine_seconds=resolved_settings.startup_quarantine_seconds,
        max_entries=resolved_settings.replay_max_entries,
    )

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/internal/v1/health")
    async def health() -> JSONResponse:
        return JSONResponse(
            status_code=200,
            content={"status": "ok"},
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

        if lookup_handler is None:
            return _error_response(
                status_code=501,
                code="LOOKUP_NOT_CONFIGURED",
                message="Lookup handler no configurado todavía.",
                correlation_id=auth.correlation_id,
            )

        return await lookup_handler(
            raw_body.decode("utf-8", errors="strict"),
            auth.correlation_id or "",
        )

    return app


def _create_runtime_app() -> FastAPI:
    return create_app()


if __name__ != "__main__":
    # Lazy factory for uvicorn `app.main:create_app --factory` or direct `app.main:app`
    pass
