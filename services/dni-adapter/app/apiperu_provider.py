from __future__ import annotations

import asyncio
import os
from datetime import UTC, datetime
from typing import Literal

import httpx

from app.normalizer import (
    ProviderLookupResult,
    ProviderResponseError,
    normalize_apiperu_pe_payload,
)

MAX_PROVIDER_RESPONSE_BYTES = 65_536
DEFAULT_TOTAL_DEADLINE_SECONDS = 3.0


class ApiPeruDniClient:
    """Concrete apiperu.pe client (POST /dni), verified via MockTransport in SPEC-011."""

    def __init__(
        self,
        *,
        base_url: str = "https://api.apiperu.pe",
        dni_path: str = "/dni",
        token: str,
        operational_mode: Literal["sandbox", "live"] = "sandbox",
        transport: httpx.AsyncBaseTransport | None = None,
        total_deadline_seconds: float = DEFAULT_TOTAL_DEADLINE_SECONDS,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._dni_path = dni_path if dni_path.startswith("/") else f"/{dni_path}"
        self._token = token
        self._operational_mode = operational_mode
        self._transport = transport
        self._total_deadline_seconds = total_deadline_seconds

    async def lookup(self, dni: str) -> ProviderLookupResult:
        observed_at = datetime.now(tz=UTC).isoformat().replace("+00:00", "Z")
        timeout = httpx.Timeout(connect=1.5, read=2.5, write=1.5, pool=1.0)
        limits = httpx.Limits(max_connections=16, max_keepalive_connections=8)

        proxy_url = (
            None
            if self._transport is not None
            else (os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or "").strip()
            or None
        )

        try:
            async with asyncio.timeout(self._total_deadline_seconds):
                async with httpx.AsyncClient(
                    base_url=self._base_url,
                    timeout=timeout,
                    limits=limits,
                    transport=self._transport,
                    proxy=proxy_url,
                    follow_redirects=False,
                ) as client:
                    async with client.stream(
                        "POST",
                        self._dni_path,
                        json={"dni": dni},
                        headers={
                            "Authorization": f"Bearer {self._token}",
                            "Accept": "application/json",
                            "Content-Type": "application/json",
                        },
                    ) as response:
                        status = response.status_code

                        if status in (401, 403, 404):
                            # OBS-011-05: Ambiguous HTTP 404 is NEVER mapped to NOT_FOUND.
                            raise ProviderResponseError(
                                status_code=502,
                                code="PROVIDER_AUTH_OR_CONFIG_ERROR",
                                message="Error de autenticación o configuración del proveedor.",
                            )

                        if status == 429:
                            raw_ra = response.headers.get("Retry-After", "60")
                            retry_after = int(raw_ra) if raw_ra.isdigit() else 60
                            raise ProviderResponseError(
                                status_code=429,
                                code="PROVIDER_QUOTA_EXCEEDED",
                                message="Cuota reportada por el proveedor agotada.",
                                retry_after=max(1, retry_after),
                            )

                        if status >= 500:
                            raise ProviderResponseError(
                                status_code=503,
                                code="PROVIDER_UNAVAILABLE",
                                message="Proveedor externo temporalmente indisponible.",
                            )

                        if status != 200:
                            raise ProviderResponseError(
                                status_code=502,
                                code="PROVIDER_INVALID_RESPONSE",
                                message="Código HTTP inesperado del proveedor.",
                            )

                        chunks: list[bytes] = []
                        total = 0
                        async for chunk in response.aiter_bytes():
                            total += len(chunk)
                            if total > MAX_PROVIDER_RESPONSE_BYTES:
                                raise ProviderResponseError(
                                    status_code=502,
                                    code="PROVIDER_INVALID_RESPONSE",
                                    message="La respuesta del proveedor excede 64 KiB.",
                                )
                            chunks.append(chunk)
                        raw_bytes = b"".join(chunks)
        except ProviderResponseError:
            raise
        except (TimeoutError, httpx.TimeoutException) as exc:
            raise ProviderResponseError(
                status_code=504,
                code="PROVIDER_TIMEOUT",
                message="Tiempo de espera excedido en la consulta al proveedor.",
            ) from exc
        except httpx.HTTPError as exc:
            raise ProviderResponseError(
                status_code=503,
                code="PROVIDER_UNAVAILABLE",
                message="Error de transporte con el proveedor.",
            ) from exc

        try:
            import json

            parsed = json.loads(raw_bytes.decode("utf-8"))
        except Exception as exc:
            raise ProviderResponseError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="JSON inválido del proveedor.",
            ) from exc

        if isinstance(parsed, dict) and parsed.get("success") is False:
            code_str = str(parsed.get("code") or "").strip().lower()
            if code_str in ("document_not_found", "not_found"):
                return ProviderLookupResult(
                    status="NOT_FOUND",
                    operational_mode=self._operational_mode,
                    observed_at=observed_at,
                )

        normalized = normalize_apiperu_pe_payload(parsed, expected_dni=dni)
        return ProviderLookupResult(
            status="MATCHED",
            operational_mode=self._operational_mode,
            observed_at=observed_at,
            normalized_identity=normalized,
        )
