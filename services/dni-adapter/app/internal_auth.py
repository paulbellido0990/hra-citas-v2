from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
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
MAX_WALL_CLOCK_DRIFT_SECONDS = 15.0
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
    """Atomic single-process HMAC + anti-replay + 65s quarantine + wall-clock drift guard.

    Anti-replay retention invariant (AUD-011-07-R1 / AUD-011-07-R2):
    - Every accepted nonce is retained in memory until BOTH `now_mono > exp_mono` (strict,
      accounting for `±max_wall_drift_seconds`) AND `now_wall > ts_int + 30` (strict).
    - Whenever any nonce is evicted, a non-regressive in-process watermark `_evicted_max_ts`
      is raised monotonically (`max(_evicted_max_ts, ts_int)`, O(1) memory).
    - After a deep wall-clock rollback, the guard NEVER recovers into a wall-clock zone
      where `now_wall <= _evicted_max_ts + 30` (fails closed `503 INTERNAL_CLOCK_ANOMALY`)
      and never accepts `ts_int <= _evicted_max_ts`. Thus no previously accepted signature
      can ever be replayed within the same process.

    Post-restart boundary (explicit limitation):
    In-memory nonces and `_evicted_max_ts` do not persist across process restarts because
    FastAPI has no persistent store by architectural design. Cross-restart protection relies
    on the 65s monotonic startup quarantine (`65s > 2 * 30s`), assuming host wall-clock does
    not roll back or lag by `>= 5s` across a restart. Absolute cross-restart immunity under
    arbitrary host clock rollback is NOT claimed without a persistent temporal authority.
    """

    def __init__(
        self,
        *,
        secret: str,
        wall_clock: Callable[[], float] | None = None,
        monotonic_clock: Callable[[], float] | None = None,
        quarantine_seconds: float = STARTUP_QUARANTINE_SECONDS,
        nonce_ttl_seconds: float = NONCE_TTL_SECONDS,
        max_entries: int = MAX_REPLAY_ENTRIES,
        max_wall_drift_seconds: float = MAX_WALL_CLOCK_DRIFT_SECONDS,
    ) -> None:
        self._secret = secret
        self._wall_clock = wall_clock or time.time
        self._monotonic_clock = monotonic_clock or time.monotonic
        self._quarantine_seconds = quarantine_seconds
        self._nonce_ttl_seconds = nonce_ttl_seconds
        self._max_entries = max_entries
        self._max_wall_drift_seconds = max_wall_drift_seconds
        self._started_mono = self._monotonic_clock()
        self._last_mono = self._started_mono
        self._quarantine_until_mono = self._started_mono + self._quarantine_seconds
        self._anchor_mono = self._started_mono
        self._anchor_wall = self._wall_clock()
        self._last_wall = self._anchor_wall
        self._nonces: dict[str, tuple[float, int]] = {}
        self._evicted_max_ts: int | None = None
        self._lock = asyncio.Lock()

    def _compute_nonce_exp_mono(self, *, now_mono: float, ts_int: int) -> float:
        """Compute monotonic expiry that covers both base TTL and worst-case drift + future ts."""
        wall_window_end = ts_int + TIMESTAMP_TOLERANCE_SECONDS
        drift_safe_mono = self._anchor_mono + (
            wall_window_end + self._max_wall_drift_seconds - self._anchor_wall
        )
        return max(now_mono + self._nonce_ttl_seconds, drift_safe_mono)

    def _evict_expired_nonces(self, *, now_mono: float, now_wall: float) -> None:
        """Evict nonces strictly past BOTH monotonic drift-safe TTL and wall window."""
        expired = [
            (nonce, ts_int)
            for nonce, (exp_mono, ts_int) in self._nonces.items()
            if now_mono > exp_mono and now_wall > (ts_int + TIMESTAMP_TOLERANCE_SECONDS)
        ]
        for nonce, ts_int in expired:
            del self._nonces[nonce]
            if self._evicted_max_ts is None or ts_int > self._evicted_max_ts:
                self._evicted_max_ts = ts_int

    def _check_temporal_state(
        self, now_mono: float, now_wall: float, correlation_id: str | None
    ) -> InternalAuthResult | None:
        # 1. Monotonic clock anomaly check
        if (
            not math.isfinite(now_mono)
            or not math.isfinite(now_wall)
            or now_mono < self._last_mono
            or now_mono < self._started_mono
        ):
            return InternalAuthResult(
                ok=False,
                status_code=503,
                code="INTERNAL_CLOCK_ANOMALY",
                message="Anomalía temporal monotónica detectada en el adaptador interno.",
                retry_after=max(1, math.ceil(self._quarantine_seconds)),
                correlation_id=correlation_id,
            )

        # 2. Wall-clock rollback / drift vs monotonic check (AUD-011-07)
        expected_wall = self._anchor_wall + (now_mono - self._anchor_mono)
        wall_drift = abs(now_wall - expected_wall)
        wall_rollback = now_wall < (self._last_wall - 1.0)
        if wall_rollback or wall_drift > self._max_wall_drift_seconds:
            logging.getLogger(__name__).warning(
                "Internal clock drift: delta_ms=%d wall=%.6f monotonic=%.6f",
                int(wall_drift * 1000),
                now_wall,
                now_mono,
            )
            # Re-anchor and re-arm full 65s monotonic quarantine, while preserving any stored
            # nonces whose timestamps could still fall inside ±30s under the new wall clock.
            self._anchor_mono = now_mono
            self._anchor_wall = now_wall
            self._last_mono = now_mono
            self._last_wall = now_wall
            self._nonces = {
                nonce: (
                    max(
                        old_exp_mono,
                        self._compute_nonce_exp_mono(now_mono=now_mono, ts_int=ts_int),
                    ),
                    ts_int,
                )
                for nonce, (old_exp_mono, ts_int) in self._nonces.items()
            }
            self._evict_expired_nonces(now_mono=now_mono, now_wall=now_wall)
            self._quarantine_until_mono = now_mono + self._quarantine_seconds
            return InternalAuthResult(
                ok=False,
                status_code=503,
                code="INTERNAL_CLOCK_ANOMALY",
                message="Salto o retroceso del reloj detectado; cuarentena reactivada.",
                retry_after=max(1, math.ceil(self._quarantine_seconds)),
                correlation_id=correlation_id,
            )

        self._last_mono = now_mono
        self._last_wall = now_wall

        # 3. Monotonic quarantine check (startup or post-anomaly recovery)
        if now_mono < self._quarantine_until_mono:
            remaining = max(1, math.ceil(self._quarantine_until_mono - now_mono))
            return InternalAuthResult(
                ok=False,
                status_code=503,
                code="INTERNAL_STARTUP_QUARANTINE",
                message="Adaptador en cuarentena monotónica para prevenir replay.",
                retry_after=remaining,
                correlation_id=correlation_id,
            )

        # 3b. Non-regressive watermark check (AUD-011-07-R2): fail closed if wall clock
        # has regressed into a range that could re-admit previously evicted timestamps.
        if (
            self._evicted_max_ts is not None
            and now_wall <= self._evicted_max_ts + TIMESTAMP_TOLERANCE_SECONDS
        ):
            safe_wall = self._evicted_max_ts + TIMESTAMP_TOLERANCE_SECONDS + 1
            return InternalAuthResult(
                ok=False,
                status_code=503,
                code="INTERNAL_CLOCK_ANOMALY",
                message=(
                    "Reloj por debajo de la marca de agua no regresiva; "
                    "fallo cerrado hasta recuperar referencia temporal segura."
                ),
                retry_after=max(1, math.ceil(safe_wall - now_wall)),
                correlation_id=correlation_id,
            )
        return None

    async def readiness(self) -> InternalAuthResult:
        """Use the same temporal gate as dispatch; liveness alone is not readiness."""
        async with self._lock:
            error = self._check_temporal_state(self._monotonic_clock(), self._wall_clock(), None)
            return error or InternalAuthResult(ok=True)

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
        now_wall = self._wall_clock()
        async with self._lock:
            temporal_error = self._check_temporal_state(now_mono, now_wall, correlation_id)
            if temporal_error:
                return temporal_error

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

            ts_int = int(raw_ts)
            if abs(now_wall - ts_int) > TIMESTAMP_TOLERANCE_SECONDS or (
                self._evicted_max_ts is not None and ts_int <= self._evicted_max_ts
            ):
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
            self._evict_expired_nonces(now_mono=now_mono, now_wall=now_wall)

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

            self._nonces[raw_nonce] = (
                self._compute_nonce_exp_mono(now_mono=now_mono, ts_int=ts_int),
                ts_int,
            )
            return InternalAuthResult(ok=True, correlation_id=correlation_id)
