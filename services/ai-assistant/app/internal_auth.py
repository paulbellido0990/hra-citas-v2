from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import math
import re
import time
import uuid
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from app.config import (
    MAX_BUDGET_MS,
    MAX_REPLAY_ENTRIES,
    MAX_SDK_TIMEOUT_MS,
    MAX_WALL_CLOCK_DRIFT_MS,
    MIN_BUDGET_MS,
    MIN_SDK_DISPATCH_MS,
    STARTUP_QUARANTINE_SECONDS,
)

INTERNAL_CANONICAL_VERSION = "HRA_AI_INTERNAL_V1"
INTERNAL_RESPONSE_VERSION = "HRA_AI_INTERNAL_RESP_V2"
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
    nonce: str | None = None
    budget_ms: int | None = None
    deadline_epoch_ms: int | None = None
    local_deadline_mono_ms: int | None = None


def _extract_single_header(
    raw_headers: Iterable[tuple[bytes | str, bytes | str]],
    name: str,
) -> tuple[str | None, bool]:
    """Return (value, duplicated) across raw ASGI/mapping headers (case-insensitive)."""
    target = name.lower()
    found: list[str] = []
    for k, v in raw_headers:
        ks = k.decode("latin-1").lower() if isinstance(k, bytes) else k.lower()
        if ks == target:
            vs = v.decode("latin-1") if isinstance(v, bytes) else v
            found.append(vs)
    if len(found) > 1:
        return None, True
    if not found:
        return None, False
    return found[0].strip(), False


def compute_internal_signature(
    *,
    secret: str,
    method: str,
    path: str,
    ts: str,
    nonce: str,
    correlation_id: str,
    budget_ms: str,
    deadline_epoch_ms: str,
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
            budget_ms,
            deadline_epoch_ms,
            body_hash,
        ]
    )
    return hmac.new(
        secret.encode("utf-8"),
        canonical.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def compute_response_signature(
    *,
    secret: str,
    status_code: int,
    correlation_id: str,
    nonce: str,
    dispatch_status: str,
    raw_body: bytes,
    request_sha256: str,
) -> str:
    """Authenticate internal FastAPI responses binding status, corr, nonce & dispatchStatus."""
    body_hash = hashlib.sha256(raw_body).hexdigest()
    canonical = "\n".join(
        [
            INTERNAL_RESPONSE_VERSION,
            str(status_code),
            correlation_id,
            nonce,
            dispatch_status,
            body_hash,
            request_sha256,
        ]
    )
    return hmac.new(
        secret.encode("utf-8"),
        canonical.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


class InternalAuthGuard:
    """Atomic single-process HMAC + anti-replay + 65s quarantine + authenticated deadline guard.

    Anti-replay retention invariant:
    - Every accepted nonce is retained until BOTH `now_mono > exp_mono` (drift-safe)
      AND `now_wall > ts_int + 30`.
    - Evicting any nonce monotonically raises `_evicted_max_ts` (O(1) memory) so a deep
      wall-clock rollback never makes previously evicted signatures acceptable again.

    Deadline invariant (AN-012-02):
    - Never compares monotonic clocks across processes.
    - Never substitutes elapsed transit/validation time with a fixed 500 ms constant.
    - Never extends `budget_ms` upon arrival.
    - Computes conservative remaining budget discounting real transit and clock uncertainty,
      converts immediately to `local_deadline_mono_ms`, and subtracts pre-dispatch local time.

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
        max_wall_drift_ms: int = MAX_WALL_CLOCK_DRIFT_MS,
    ) -> None:
        self._secret = secret
        self._wall_clock = wall_clock or time.time
        self._monotonic_clock = monotonic_clock or time.monotonic
        self._quarantine_seconds = quarantine_seconds
        self._nonce_ttl_seconds = nonce_ttl_seconds
        self._max_entries = max_entries
        self._max_wall_drift_ms = max_wall_drift_ms
        self._started_mono = self._monotonic_clock()
        self._last_mono = self._started_mono
        self._quarantine_until_mono = self._started_mono + self._quarantine_seconds
        self._anchor_mono = self._started_mono
        self._anchor_wall = self._wall_clock()
        self._nonces: dict[str, tuple[float, int]] = {}
        self._dispatch_anchors: dict[str, float] = {}
        self._evicted_max_ts: int | None = None
        self._lock = asyncio.Lock()

    def _compute_nonce_exp_mono(self, *, now_mono: float, ts_int: int) -> float:
        wall_window_end = ts_int + TIMESTAMP_TOLERANCE_SECONDS
        drift_s = self._max_wall_drift_ms / 1000.0
        drift_safe_mono = self._anchor_mono + (wall_window_end + drift_s - self._anchor_wall)
        return max(now_mono + self._nonce_ttl_seconds, drift_safe_mono)

    def issue_dispatch_anchor(self, nonce: str, signature: str) -> bool:
        """Authenticated health round trip: anchor is local and precedes sender budget capture.

        No cross-process clock comparison or synchronization assumption is needed.
        Retain only a bounded set; missing/old evidence fails closed at dispatch.
        """
        expected = hmac.new(
            self._secret.encode(), f"HRA_AI_ANCHOR_V1\n{nonce}".encode(), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(expected, signature) or not re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", nonce
        ):
            return False
        now = self._monotonic_clock()
        self._dispatch_anchors = {
            key: at for key, at in self._dispatch_anchors.items() if now - at <= 65
        }
        if nonce in self._dispatch_anchors or len(self._dispatch_anchors) >= MAX_REPLAY_ENTRIES:
            return False
        self._dispatch_anchors[nonce] = now
        return True

    def _evict_expired_nonces(self, *, now_mono: float, now_wall: float) -> None:
        expired = [
            (nonce, ts_int)
            for nonce, (exp_mono, ts_int) in self._nonces.items()
            if now_mono > exp_mono and now_wall > (ts_int + TIMESTAMP_TOLERANCE_SECONDS)
        ]
        for nonce, ts_int in expired:
            del self._nonces[nonce]
            if self._evicted_max_ts is None or ts_int > self._evicted_max_ts:
                self._evicted_max_ts = ts_int

    def remaining_sdk_timeout_ms(self, local_deadline_mono_ms: int) -> int | None:
        """Compute effective SDK timeout in ms right before dispatch, subtracting local wait."""
        now_mono_ms = int(self._monotonic_clock() * 1000)
        remaining = local_deadline_mono_ms - now_mono_ms
        if remaining < MIN_SDK_DISPATCH_MS:
            return None
        return min(MAX_SDK_TIMEOUT_MS, remaining)

    def _check_temporal_state(
        self, now_mono: float, now_wall: float, correlation_id: str | None
    ) -> InternalAuthResult | None:
        if not math.isfinite(now_mono) or not math.isfinite(now_wall) or now_mono < self._last_mono:
            return InternalAuthResult(
                ok=False,
                status_code=503,
                code="INTERNAL_CLOCK_ANOMALY",
                message="Anomalía en reloj monotónico local.",
                correlation_id=correlation_id,
            )
        self._last_mono = now_mono

        # Check wall clock drift vs process monotonic anchor
        expected_wall_ms = int((self._anchor_wall + (now_mono - self._anchor_mono)) * 1000)
        drift_ms = abs(int(now_wall * 1000) - expected_wall_ms)
        if drift_ms > self._max_wall_drift_ms:
            logging.getLogger(__name__).warning(
                "Internal clock drift: delta_ms=%d wall=%.6f monotonic=%.6f",
                drift_ms,
                now_wall,
                now_mono,
            )
            # A genuine jump rejects this request and starts a full recovery quarantine.
            # Keep replay evidence, extending retention under the new wall anchor.
            self._anchor_mono = now_mono
            self._anchor_wall = now_wall
            self._quarantine_until_mono = now_mono + self._quarantine_seconds
            self._dispatch_anchors.clear()
            self._nonces = {
                nonce: (
                    max(expiry, self._compute_nonce_exp_mono(now_mono=now_mono, ts_int=ts)),
                    ts,
                )
                for nonce, (expiry, ts) in self._nonces.items()
            }
            return InternalAuthResult(
                ok=False,
                status_code=503,
                code="INTERNAL_CLOCK_ANOMALY",
                message="Deriva de reloj de pared supera el margen seguro permitido.",
                retry_after=max(1, math.ceil(self._quarantine_seconds)),
                correlation_id=correlation_id,
            )

        # Non-regressive watermark check against deep wall-clock rollback
        if (
            self._evicted_max_ts is not None
            and now_wall <= self._evicted_max_ts + TIMESTAMP_TOLERANCE_SECONDS
        ):
            return InternalAuthResult(
                ok=False,
                status_code=503,
                code="INTERNAL_CLOCK_ANOMALY",
                message="Reloj en zona temporal previamente purgada (fail-closed).",
                correlation_id=correlation_id,
            )

        # Startup quarantine (65 s monotonic)
        if now_mono < self._quarantine_until_mono:
            retry_after = max(1, math.ceil(self._quarantine_until_mono - now_mono))
            return InternalAuthResult(
                ok=False,
                status_code=503,
                code="INTERNAL_STARTUP_QUARANTINE",
                message="Adaptador en cuarentena monotónica de arranque.",
                retry_after=retry_after,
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
        *,
        method: str,
        path: str,
        raw_headers: Iterable[tuple[bytes | str, bytes | str]],
        raw_body: bytes,
    ) -> InternalAuthResult:
        headers_list = list(raw_headers)
        corr, corr_dup = _extract_single_header(headers_list, "X-Correlation-Id")
        if corr_dup or not corr or not CORRELATION_ID_RE.match(corr):
            return InternalAuthResult(
                ok=False,
                status_code=401,
                code="INTERNAL_AUTH_INVALID",
                message="Cabecera X-Correlation-Id ausente, duplicada o inválida.",
            )

        now_mono = self._monotonic_clock()
        now_wall = self._wall_clock()

        async with self._lock:
            temporal_error = self._check_temporal_state(now_mono, now_wall, corr)
            if temporal_error:
                return temporal_error

            arrival_wall_ms = int(now_wall * 1000)
            arrival_mono_ms = int(now_mono * 1000)

            ts_raw, ts_dup = _extract_single_header(headers_list, "X-Hra-Internal-Ts")
            nonce_raw, nonce_dup = _extract_single_header(headers_list, "X-Hra-Internal-Nonce")
            budget_raw, budget_dup = _extract_single_header(headers_list, "X-Hra-Budget-Ms")
            deadline_raw, deadline_dup = _extract_single_header(
                headers_list, "X-Hra-Deadline-Epoch-Ms"
            )
            sig_raw, sig_dup = _extract_single_header(headers_list, "X-Hra-Internal-Signature")

            if (
                ts_dup
                or nonce_dup
                or budget_dup
                or deadline_dup
                or sig_dup
                or not ts_raw
                or not nonce_raw
                or not budget_raw
                or not deadline_raw
                or not sig_raw
            ):
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_AUTH_INVALID",
                    message="Cabeceras de autenticación interna ausentes o duplicadas.",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            # Validate UUIDv4 nonce
            try:
                parsed_nonce = uuid.UUID(nonce_raw)
                if parsed_nonce.version != 4 or str(parsed_nonce) != nonce_raw.lower():
                    raise ValueError("not canonical uuidv4")
            except ValueError:
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_AUTH_INVALID",
                    message="X-Hra-Internal-Nonce debe ser UUID v4 válido.",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            # Validate integer fields
            if not ts_raw.isdigit() or not budget_raw.isdigit() or not deadline_raw.isdigit():
                return InternalAuthResult(
                    ok=False,
                    status_code=400,
                    code="INTERNAL_DEADLINE_INVALID",
                    message="Cabeceras temporales deben ser enteros positivos.",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            ts_int = int(ts_raw)
            budget_ms = int(budget_raw)
            deadline_epoch_ms = int(deadline_raw)

            # Verify HMAC BEFORE mutating replay cache or accepting deadlines
            expected_sig = compute_internal_signature(
                secret=self._secret,
                method=method,
                path=path,
                ts=ts_raw,
                nonce=nonce_raw,
                correlation_id=corr,
                budget_ms=budget_raw,
                deadline_epoch_ms=deadline_raw,
                raw_body=raw_body,
            )
            if not hmac.compare_digest(expected_sig, sig_raw.lower()):
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_AUTH_INVALID",
                    message="Firma HMAC interna inválida.",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            # Timestamp window ±30 s
            if abs(arrival_wall_ms - (ts_int * 1000)) > TIMESTAMP_TOLERANCE_SECONDS * 1000:
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_AUTH_INVALID",
                    message="Marca temporal fuera de ventana permitida (±30 s).",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            if self._evicted_max_ts is not None and ts_int <= self._evicted_max_ts:
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_REPLAY_DETECTED",
                    message="Marca temporal no supera watermark de nonces purgados.",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            # Validate budget & deadline consistency (no artificial extension)
            if budget_ms < MIN_BUDGET_MS or budget_ms > MAX_BUDGET_MS:
                return InternalAuthResult(
                    ok=False,
                    status_code=400,
                    code="INTERNAL_DEADLINE_INVALID",
                    message="X-Hra-Budget-Ms fuera de rango permitido (1500..10000 ms).",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            # Express computed ts = floor(tsMs / 1000) and deadlineEpochMs = tsMs + budgetMs,
            # so deadlineEpochMs - ts*1000 must lie in [budgetMs, budgetMs + 999].
            delta_from_ts = deadline_epoch_ms - (ts_int * 1000)
            if delta_from_ts < budget_ms or delta_from_ts > budget_ms + 999:
                return InternalAuthResult(
                    ok=False,
                    status_code=400,
                    code="INTERNAL_DEADLINE_INVALID",
                    message="Inconsistencia entre X-Hra-Internal-Ts, Budget y Deadline.",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            # The authenticated health anchor was created BEFORE Express captures this
            # signed budget/deadline. Subtract its full local monotonic age, including
            # health response transit, sender wait, turn transit and validation.
            # This is conservative even with independent clocks and constant offset.
            anchor = self._dispatch_anchors.get(nonce_raw)
            if anchor is None or now_mono < anchor or now_mono - anchor > 10:
                return InternalAuthResult(
                    ok=False,
                    status_code=503,
                    code="INTERNAL_CLOCK_ANOMALY",
                    message="Falta evidencia temporal causal vigente.",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )
            elapsed_upper_ms = math.ceil((now_mono - anchor) * 1000)
            remaining_at_arrival_ms = min(
                budget_ms - elapsed_upper_ms, deadline_epoch_ms - arrival_wall_ms
            )
            if remaining_at_arrival_ms < MIN_SDK_DISPATCH_MS:
                return InternalAuthResult(
                    ok=False,
                    status_code=400,
                    code="INTERNAL_DEADLINE_INVALID",
                    message="Presupuesto temporal vencido o insuficiente al llegar al adaptador.",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            local_deadline_mono_ms = arrival_mono_ms + remaining_at_arrival_ms

            # Evict expired nonces & check replay / bounded capacity
            self._evict_expired_nonces(now_mono=now_mono, now_wall=now_wall)
            if nonce_raw in self._nonces:
                return InternalAuthResult(
                    ok=False,
                    status_code=401,
                    code="INTERNAL_REPLAY_DETECTED",
                    message="Nonce interno reutilizado (replay bloqueado).",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )
            if len(self._nonces) >= self._max_entries:
                return InternalAuthResult(
                    ok=False,
                    status_code=503,
                    code="INTERNAL_REPLAY_GUARD_FULL",
                    message="Capacidad del registro anti-replay alcanzada (fail-closed).",
                    correlation_id=corr,
                    nonce=nonce_raw,
                )

            exp_mono = self._compute_nonce_exp_mono(now_mono=now_mono, ts_int=ts_int)
            self._nonces[nonce_raw] = (exp_mono, ts_int)

            return InternalAuthResult(
                ok=True,
                status_code=200,
                code="OK",
                correlation_id=corr,
                nonce=nonce_raw,
                budget_ms=budget_ms,
                deadline_epoch_ms=deadline_epoch_ms,
                local_deadline_mono_ms=local_deadline_mono_ms,
            )
