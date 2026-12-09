from __future__ import annotations

import asyncio
import hashlib
import hmac
import math
import re
import time
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from app.config import MAX_REPLAY_ENTRIES, STARTUP_QUARANTINE_SECONDS

INTERNAL_CANONICAL_VERSION = "HRA_DNI_INTERNAL_V1"
TIMESTAMP_TOLERANCE_SECONDS = 30
NONCE_TTL_SECONDS = 65.0
CORRELATION_ID_RE = re.compile(r"^[A-Za-z0-9._-]{8,64}$")


@dataclass(frozen=True)
class InternalAuthResult:
    ok: bool
    status_code: int = 200
    code: str = "OK"
    message: str = ""
    retry_after: int | None = None
    correlation_id: str | None = None


def _get_header_ci(headers: Mapping[str, str], name: str) -> str | None:
    target = name.lower()
    for key, value in headers.items():
        if key.lower() == target:
            return value
    return None


def compute_internal_signature(
    *,
    secret: str,
    method: str,
    path: str,
    ts: str,
    nonce: str,
    correlation_id: str,
    raw_body: bytes,
) -> str:
    body_hash = hashlib.sha256(raw_body).hexdigest()
    canonical = "\n".join(
        [
            INTERNAL_CANONICAL_VERSION,
            method.upper(),
            path,
            ts,
            nonce,
            correlation_id,
            body_hash,
        ]
    )
    return hmac.new(
        secret.encode("utf-8"),
        canonical.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


class InternalAuthGuard:
    """Atomic single-process HMAC + anti-replay + 65s monotonic startup quarantine guard."""

    def __init__(
        self,
        *,
        secret: str,
        wall_clock: Callable[[], float] | None = None,
        monotonic_clock: Callable[[], float] | None = None,
        quarantine_seconds: float = STARTUP_QUARANTINE_SECONDS,
        nonce_ttl_seconds: float = NONCE_TTL_SECONDS,
        max_entries: int = MAX_REPLAY_ENTRIES,
    ) -> None:
        self._secret = secret
        self._wall_clock = wall_clock or time.time
        self._monotonic_clock = monotonic_clock or time.monotonic
        self._quarantine_seconds = quarantine_seconds
        self._nonce_ttl_seconds = nonce_ttl_seconds
        self._max_entries = max_entries
        self._started_mono = self._monotonic_clock()
        self._last_mono = self._started_mono
        self._nonces: dict[str, float] = {}
        self._lock = asyncio.Lock()

    async def verify(
        self,
        method: str,
        path: str,
        headers: Mapping[str, str],
        raw_body: bytes,
    ) -> InternalAuthResult:
        correlation_id = (_get_header_ci(headers, "X-Correlation-Id") or "").strip()
        if not CORRELATION_ID_RE.match(correlation_id):
            return InternalAuthResult(
                ok=False,
                status_code=401,
                code="INTERNAL_AUTH_INVALID",
                message="Cabecera X-Correlation-Id inválida.",
            )

        now_mono = self._monotonic_clock()
        async with self._lock:
            if (
                not math.isfinite(now_mono)
                or now_mono < self._last_mono
                or now_mono < self._started_mono
            ):
                return InternalAuthResult(
                    ok=False,
                    status_code=503,
                    code="INTERNAL_CLOCK_ANOMALY",
                    message="Anomalía temporal detectada en el adaptador interno.",
                    retry_after=5,
                    correlation_id=correlation_id,
                )
            self._last_mono = now_mono

            elapsed_since_boot = now_mono - self._started_mono
            if elapsed_since_boot < self._quarantine_seconds:
                remaining = max(1, math.ceil(self._quarantine_seconds - elapsed_since_boot))
                return InternalAuthResult(
                    ok=False,
                    status_code=503,
                    code="INTERNAL_STARTUP_QUARANTINE",
                    message="Adaptador en cuarentena de arranque para prevenir replay.",
                    retry_after=remaining,
                    correlation_id=correlation_id,
                )

            raw_ts = (_get_header_ci(headers, "X-Hra-Internal-Ts") or "").strip()
            raw_nonce = (_get_header_ci(headers, "X-Hra-Internal-Nonce") or "").strip()
            raw_sig = (_get_header_ci(headers, "X-Hra-Internal-Signature") or "").strip().lower()

            if not raw_ts or not raw_nonce or not raw_sig:
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_AUTH_MISSING",
                    message="Cabeceras de autenticación interna incompletas.",
                    correlation_id=correlation_id,
                )

            if not re.fullmatch(r"\d+", raw_ts):
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_AUTH_INVALID",
                    message="Timestamp interno inválido.",
                    correlation_id=correlation_id,
                )

            try:
                parsed_uuid = uuid.UUID(raw_nonce)
                if parsed_uuid.version != 4:
                    raise ValueError("not v4")
            except ValueError:
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_AUTH_INVALID",
                    message="Nonce interno debe ser UUID v4.",
                    correlation_id=correlation_id,
                )

            now_wall = self._wall_clock()
            ts_int = int(raw_ts)
            if abs(now_wall - ts_int) > TIMESTAMP_TOLERANCE_SECONDS:
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_TIMESTAMP_OUT_OF_WINDOW",
                    message="Timestamp fuera de la ventana permitida.",
                    correlation_id=correlation_id,
                )

            expected_sig = compute_internal_signature(
                secret=self._secret,
                method=method,
                path=path,
                ts=raw_ts,
                nonce=raw_nonce,
                correlation_id=correlation_id,
                raw_body=raw_body,
            )
            if not hmac.compare_digest(raw_sig, expected_sig):
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_SIGNATURE_INVALID",
                    message="Firma interna inválida.",
                    correlation_id=correlation_id,
                )

            # Evict expired nonces before checking replay or capacity.
            expired = [k for k, exp_mono in self._nonces.items() if exp_mono <= now_mono]
            for k in expired:
                del self._nonces[k]

            if raw_nonce in self._nonces:
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_REPLAY_DETECTED",
                    message="Nonce interno duplicado.",
                    correlation_id=correlation_id,
                )

            if len(self._nonces) >= self._max_entries:
                return InternalAuthResult(
                    ok=False,
                    status_code=503,
                    code="INTERNAL_REPLAY_GUARD_FULL",
                    message="Registro anti-replay lleno; fallo cerrado.",
                    retry_after=5,
                    correlation_id=correlation_id,
                )

            self._nonces[raw_nonce] = now_mono + self._nonce_ttl_seconds
            return InternalAuthResult(ok=True, correlation_id=correlation_id)
