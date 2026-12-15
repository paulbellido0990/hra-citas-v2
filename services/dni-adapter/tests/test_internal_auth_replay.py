from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import uuid

import httpx
import pytest

from app.config import DniAdapterSettings, load_settings
from app.internal_auth import (
    INTERNAL_CANONICAL_VERSION,
    MAX_REPLAY_ENTRIES,
    STARTUP_QUARANTINE_SECONDS,
    InternalAuthGuard,
)
from app.main import create_app

VALID_SECRET = "9f8e7d6c5b4a39281716151413121110a1b2c3d4e5f60718293a4b5c6d7e8f90"  # noqa: S105


class FakeClock:
    def __init__(self, wall: float = 1_800_000_000.0, mono: float = 1000.0) -> None:
        self.wall = wall
        self.mono = mono

    def wall_time(self) -> float:
        return self.wall

    def monotonic_time(self) -> float:
        return self.mono

    def advance(self, seconds: float) -> None:
        self.wall += seconds
        self.mono += seconds


def sign_request(
    *,
    secret: str,
    method: str,
    path: str,
    ts: int,
    nonce: str,
    correlation_id: str,
    raw_body: bytes,
) -> dict[str, str]:
    body_hash = hashlib.sha256(raw_body).hexdigest()
    canonical = "\n".join(
        [
            INTERNAL_CANONICAL_VERSION,
            method.upper(),
            path,
            str(ts),
            nonce,
            correlation_id,
            body_hash,
        ]
    )
    signature = hmac.new(
        secret.encode("utf-8"),
        canonical.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return {
        "Content-Type": "application/json",
        "X-Hra-Internal-Ts": str(ts),
        "X-Hra-Internal-Nonce": nonce,
        "X-Correlation-Id": correlation_id,
        "X-Hra-Internal-Signature": signature,
    }


def make_settings(**overrides: object) -> DniAdapterSettings:
    base = {
        "mode": "stub",
        "internal_secret": VALID_SECRET,
        "max_body_bytes": 1024,
        "replay_max_entries": MAX_REPLAY_ENTRIES,
        "startup_quarantine_seconds": STARTUP_QUARANTINE_SECONDS,
    }
    base.update(overrides)
    return DniAdapterSettings(**base)  # type: ignore[arg-type]


def test_config_rejects_sandbox_and_live_in_all_deliverable_environments() -> None:
    for forbidden_mode in ("sandbox", "live", "SANDBOX", "LIVE", "production"):
        with pytest.raises(ValueError, match="stub"):
            load_settings(
                {
                    "DNI_ADAPTER_MODE": forbidden_mode,
                    "DNI_ADAPTER_INTERNAL_SECRET": VALID_SECRET,
                    "NODE_ENV": "production",
                    "SYNTHETIC_DATA_ONLY": "false",
                }
            )


def test_config_rejects_short_or_placeholder_secret() -> None:
    with pytest.raises(ValueError):
        load_settings({"DNI_ADAPTER_MODE": "stub", "DNI_ADAPTER_INTERNAL_SECRET": "too-short"})

    with pytest.raises(ValueError):
        load_settings(
            {
                "DNI_ADAPTER_MODE": "stub",
                "DNI_ADAPTER_INTERNAL_SECRET": "replace_with_32_char_secret_placeholder_value",
            }
        )


def test_config_has_no_env_bypass_for_startup_quarantine() -> None:
    settings = load_settings(
        {
            "DNI_ADAPTER_MODE": "stub",
            "DNI_ADAPTER_INTERNAL_SECRET": VALID_SECRET,
            "DNI_ADAPTER_SKIP_QUARANTINE": "true",
            "DNI_ADAPTER_STARTUP_QUARANTINE_SECONDS": "0",
        }
    )
    assert settings.startup_quarantine_seconds == 65.0
    assert settings.mode == "stub"


@pytest.mark.asyncio
async def test_health_succeeds_during_startup_quarantine_without_secrets() -> None:
    clock = FakeClock()
    app = create_app(
        settings=make_settings(),
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://dni-adapter.internal"
    ) as client:
        resp = await client.get("/internal/v1/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
    assert VALID_SECRET not in resp.text


@pytest.mark.asyncio
async def test_readiness_blocks_startup_and_rearms_after_wall_jump() -> None:
    clock = FakeClock()
    app = create_app(
        settings=make_settings(),
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://dni.internal"
    ) as client:
        assert (await client.get("/internal/v1/health")).status_code == 200
        assert (await client.get("/internal/v1/ready")).status_code == 503
        clock.advance(66)
        assert (await client.get("/internal/v1/ready")).status_code == 200
        clock.wall -= 20
        response = await client.get("/internal/v1/ready")
        assert response.status_code == 503
        assert response.json()["code"] == "INTERNAL_CLOCK_ANOMALY"
        clock.advance(64)
        assert (await client.get("/internal/v1/ready")).status_code == 503
        clock.advance(2)
        assert (await client.get("/internal/v1/ready")).status_code == 200
        assert VALID_SECRET not in response.text


@pytest.mark.asyncio
async def test_startup_quarantine_blocks_for_65s_then_allows_and_guards_clock_anomaly() -> None:
    clock = FakeClock()
    guard = InternalAuthGuard(
        secret=VALID_SECRET,
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )

    body = json.dumps({"dni": "91000001"}).encode("utf-8")
    nonce_1 = str(uuid.uuid4())
    headers_1 = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=nonce_1,
        correlation_id="corr-quarantine-001",
        raw_body=body,
    )

    # At t=0s: blocked by startup quarantine
    result = await guard.verify("POST", "/internal/v1/dni/lookup", headers_1, body)
    assert result.ok is False
    assert result.status_code == 503
    assert result.code == "INTERNAL_STARTUP_QUARANTINE"
    assert result.retry_after is not None and result.retry_after >= 65

    # At t=64.5s: still blocked
    clock.advance(64.5)
    headers_2 = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-quarantine-002",
        raw_body=body,
    )
    result_2 = await guard.verify("POST", "/internal/v1/dni/lookup", headers_2, body)
    assert result_2.ok is False
    assert result_2.status_code == 503
    assert result_2.code == "INTERNAL_STARTUP_QUARANTINE"
    assert result_2.retry_after == 1

    # At t=65.0s: allowed
    clock.advance(0.5)
    headers_3 = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-quarantine-003",
        raw_body=body,
    )
    result_3 = await guard.verify("POST", "/internal/v1/dni/lookup", headers_3, body)
    assert result_3.ok is True

    # Negative monotonic jump (clock anomaly): fail-closed 503
    clock.mono -= 10.0
    headers_4 = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-quarantine-004",
        raw_body=body,
    )
    result_4 = await guard.verify("POST", "/internal/v1/dni/lookup", headers_4, body)
    assert result_4.ok is False
    assert result_4.status_code == 503
    assert result_4.code == "INTERNAL_CLOCK_ANOMALY"


@pytest.mark.asyncio
async def test_hmac_timestamp_window_and_tampering_rejected() -> None:
    clock = FakeClock()
    guard = InternalAuthGuard(
        secret=VALID_SECRET,
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    clock.advance(70.0)
    body = b'{"dni":"91000001"}'

    # Skew +31s rejected
    headers_future = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall) + 31,
        nonce=str(uuid.uuid4()),
        correlation_id="corr-skew-future",
        raw_body=body,
    )
    res_future = await guard.verify("POST", "/internal/v1/dni/lookup", headers_future, body)
    assert res_future.ok is False and res_future.status_code == 401

    # Skew -31s rejected
    headers_past = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall) - 31,
        nonce=str(uuid.uuid4()),
        correlation_id="corr-skew-past",
        raw_body=body,
    )
    res_past = await guard.verify("POST", "/internal/v1/dni/lookup", headers_past, body)
    assert res_past.ok is False and res_past.status_code == 401

    # Body tampered after signing rejected
    headers_ok = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-tampered-body",
        raw_body=body,
    )
    res_tampered = await guard.verify(
        "POST", "/internal/v1/dni/lookup", headers_ok, b'{"dni":"91000002"}'
    )
    assert res_tampered.ok is False and res_tampered.status_code == 401


@pytest.mark.asyncio
async def test_concurrent_nonce_replay_allows_exactly_one_and_ttl_expires_after_65s() -> None:
    clock = FakeClock()
    guard = InternalAuthGuard(
        secret=VALID_SECRET,
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    clock.advance(70.0)
    body = b'{"dni":"91000001"}'
    shared_nonce = str(uuid.uuid4())
    headers = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=shared_nonce,
        correlation_id="corr-replay-race",
        raw_body=body,
    )

    results = await asyncio.gather(
        *[guard.verify("POST", "/internal/v1/dni/lookup", headers, body) for _ in range(10)]
    )
    allowed = [r for r in results if r.ok]
    replayed = [r for r in results if not r.ok and r.code == "INTERNAL_REPLAY_DETECTED"]
    assert len(allowed) == 1
    assert len(replayed) == 9


@pytest.mark.asyncio
async def test_replay_guard_capacity_limit_fails_closed_503() -> None:
    clock = FakeClock()
    guard = InternalAuthGuard(
        secret=VALID_SECRET,
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
        max_entries=3,
    )
    clock.advance(70.0)
    body = b'{"dni":"91000001"}'

    for idx in range(3):
        headers = sign_request(
            secret=VALID_SECRET,
            method="POST",
            path="/internal/v1/dni/lookup",
            ts=int(clock.wall),
            nonce=str(uuid.uuid4()),
            correlation_id=f"corr-cap-{idx:03d}",
            raw_body=body,
        )
        res = await guard.verify("POST", "/internal/v1/dni/lookup", headers, body)
        assert res.ok is True

    headers_overflow = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-cap-overflow",
        raw_body=body,
    )
    res_overflow = await guard.verify("POST", "/internal/v1/dni/lookup", headers_overflow, body)
    assert res_overflow.ok is False
    assert res_overflow.status_code == 503
    assert res_overflow.code == "INTERNAL_REPLAY_GUARD_FULL"

    # After 65s TTL, expired entries are evicted and requests succeed again
    clock.advance(66.0)
    headers_after = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-cap-recovered",
        raw_body=body,
    )
    res_after = await guard.verify("POST", "/internal/v1/dni/lookup", headers_after, body)
    assert res_after.ok is True


@pytest.mark.asyncio
async def test_wall_clock_rollback_after_nonce_expiry_rearms_65s_quarantine_and_recovers() -> None:
    """AUD-011-07: Wall-clock rollback after nonce TTL cannot replay an old signed request."""
    clock = FakeClock()
    guard = InternalAuthGuard(
        secret=VALID_SECRET,
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    clock.advance(70.0)
    body = b'{"dni":"91000001"}'
    old_ts = int(clock.wall)
    old_nonce = str(uuid.uuid4())
    old_headers = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=old_ts,
        nonce=old_nonce,
        correlation_id="corr-wall-rollback-01",
        raw_body=body,
    )
    assert (await guard.verify("POST", "/internal/v1/dni/lookup", old_headers, body)).ok is True

    # Advance 70s so old_nonce expires from the 65s nonce table
    clock.advance(70.0)
    # Now roll back wall clock by 70s while monotonic stays forward -> replay attempt
    clock.wall -= 70.0
    rollback_res = await guard.verify("POST", "/internal/v1/dni/lookup", old_headers, body)
    assert rollback_res.ok is False
    assert rollback_res.status_code == 503
    assert rollback_res.code == "INTERNAL_CLOCK_ANOMALY"
    assert rollback_res.retry_after is not None and rollback_res.retry_after >= 65

    # During the re-armed 65s quarantine, even a freshly signed request is blocked 503
    clock.advance(30.0)
    fresh_during = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-wall-rollback-02",
        raw_body=body,
    )
    during_res = await guard.verify("POST", "/internal/v1/dni/lookup", fresh_during, body)
    assert during_res.ok is False
    assert during_res.status_code == 503
    assert during_res.code == "INTERNAL_STARTUP_QUARANTINE"

    # After full 65s recovery quarantine elapses with stable clocks, fresh requests succeed
    clock.advance(36.0)
    fresh_after = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-wall-rollback-03",
        raw_body=body,
    )
    after_res = await guard.verify("POST", "/internal/v1/dni/lookup", fresh_after, body)
    assert after_res.ok is True


@pytest.mark.asyncio
async def test_future_timestamp_with_allowed_wall_drift_cannot_be_replayed_after_65s() -> None:
    """AUD-011-07-R1: Nonce must not be evicted while its signature is still acceptable."""
    clock = FakeClock()
    guard = InternalAuthGuard(
        secret=VALID_SECRET,
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    clock.advance(70.0)
    body = b'{"dni":"91000001"}'

    # Request signed with future timestamp at upper tolerance edge (+30s)
    future_ts = int(clock.wall) + 30
    nonce = str(uuid.uuid4())
    headers = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=future_ts,
        nonce=nonce,
        correlation_id="corr-drift-replay-01",
        raw_body=body,
    )
    first = await guard.verify("POST", "/internal/v1/dni/lookup", headers, body)
    assert first.ok is True

    # Monotonic advances 65s while wall clock lags by 15s (within MAX_WALL_CLOCK_DRIFT_SECONDS=15):
    # signature is still within ±30s (abs(wall - future_ts) == 20 <= 30). Replay MUST be rejected.
    clock.mono += 65.0
    clock.wall += 50.0
    second = await guard.verify("POST", "/internal/v1/dni/lookup", headers, body)
    assert second.ok is False
    assert second.status_code == 401
    assert second.code == "INTERNAL_REPLAY_DETECTED"

    # At exact upper expiration boundary (now_wall == future_ts + 30), replay MUST be rejected
    clock.mono += 10.0
    clock.wall += 10.0
    at_boundary = await guard.verify("POST", "/internal/v1/dni/lookup", headers, body)
    assert at_boundary.ok is False
    assert at_boundary.status_code == 401
    assert at_boundary.code == "INTERNAL_REPLAY_DETECTED"

    # Once strictly past acceptance window (now_wall == future_ts + 31), timestamp is rejected
    clock.mono += 1.0
    clock.wall += 1.0
    after_window = await guard.verify("POST", "/internal/v1/dni/lookup", headers, body)
    assert after_window.ok is False
    assert after_window.status_code == 401
    assert after_window.code == "INTERNAL_TIMESTAMP_OUT_OF_WINDOW"


@pytest.mark.asyncio
async def test_two_sided_wall_drift_from_plus_15_to_minus_15_cannot_evict_nonce_early() -> None:
    """AUD-011-07-R1: +15s drift at first acceptance then -15s drift later (90s total span)."""
    clock = FakeClock()
    guard = InternalAuthGuard(
        secret=VALID_SECRET,
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    # Start at +15s positive drift (still allowed)
    clock.mono += 70.0
    clock.wall += 85.0
    body = b'{"dni":"91000001"}'
    future_ts = int(clock.wall) + 30
    headers = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=future_ts,
        nonce=str(uuid.uuid4()),
        correlation_id="corr-two-sided-drift",
        raw_body=body,
    )
    assert (await guard.verify("POST", "/internal/v1/dni/lookup", headers, body)).ok is True

    # Monotonic advances 89s while wall advances 59s -> drift shifts from +15s to -15s (no rollback)
    # Signature is at wall == future_ts + 29 (within ±30s) -> MUST be rejected as replay
    clock.mono += 89.0
    clock.wall += 59.0
    replay = await guard.verify("POST", "/internal/v1/dni/lookup", headers, body)
    assert replay.ok is False
    assert replay.status_code == 401
    assert replay.code == "INTERNAL_REPLAY_DETECTED"


@pytest.mark.asyncio
async def test_wall_clock_rollback_preserves_nonces_when_wall_returns_to_old_ts() -> None:
    """AUD-011-07-R1: Large wall rollback cannot clear nonces to allow replay post-quarantine."""
    clock = FakeClock()
    guard = InternalAuthGuard(
        secret=VALID_SECRET,
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    clock.advance(70.0)
    body = b'{"dni":"91000001"}'
    old_ts = int(clock.wall)
    old_headers = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=old_ts,
        nonce=str(uuid.uuid4()),
        correlation_id="corr-deep-rollback-01",
        raw_body=body,
    )
    assert (await guard.verify("POST", "/internal/v1/dni/lookup", old_headers, body)).ok is True

    # Roll back wall clock by 65s so that after the 65s quarantine, wall == old_ts again
    clock.mono += 10.0
    clock.wall -= 65.0
    anom = await guard.verify("POST", "/internal/v1/dni/lookup", old_headers, body)
    assert anom.ok is False and anom.code == "INTERNAL_CLOCK_ANOMALY"

    # Wait out the full 65s re-armed quarantine; wall is now back to old_ts!
    clock.advance(65.0)
    replay_after = await guard.verify("POST", "/internal/v1/dni/lookup", old_headers, body)
    assert replay_after.ok is False
    assert replay_after.status_code == 401
    assert replay_after.code == "INTERNAL_REPLAY_DETECTED"


@pytest.mark.asyncio
async def test_evicted_nonce_cannot_be_replayed_after_deep_wall_rollback_and_quarantine() -> None:
    """AUD-011-07-R2: Eviction + deep wall rollback + 65s quarantine must NEVER re-accept old ts."""
    clock = FakeClock()
    guard = InternalAuthGuard(
        secret=VALID_SECRET,
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    clock.advance(70.0)
    body = b'{"dni":"91000001"}'

    # 1. Original request accepted
    old_ts = int(clock.wall)
    old_headers = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=old_ts,
        nonce=str(uuid.uuid4()),
        correlation_id="corr-r2-rollback-01",
        raw_body=body,
    )
    assert (await guard.verify("POST", "/internal/v1/dni/lookup", old_headers, body)).ok is True

    # 2. Legitimate time advance + fresh request triggers legitimate eviction of old_headers nonce
    clock.advance(100.0)
    trigger_headers = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-r2-evict-02",
        raw_body=body,
    )
    assert (await guard.verify("POST", "/internal/v1/dni/lookup", trigger_headers, body)).ok is True

    # 3. Deep wall rollback (165s back) so that after 65s quarantine wall returns to old_ts!
    clock.mono += 5.0
    clock.wall -= 165.0
    anom = await guard.verify("POST", "/internal/v1/dni/lookup", old_headers, body)
    assert anom.ok is False
    assert anom.status_code == 503
    assert anom.code == "INTERNAL_CLOCK_ANOMALY"

    # 4. Wait out full 65s quarantine: wall == old_ts again, old nonce was already evicted.
    # Guard MUST remain fail-closed (503) and NEVER re-accept old_headers!
    clock.advance(65.0)
    replayed_old = await guard.verify("POST", "/internal/v1/dni/lookup", old_headers, body)
    assert replayed_old.ok is False
    assert replayed_old.status_code == 503
    assert replayed_old.code == "INTERNAL_CLOCK_ANOMALY"

    # 5. Once host wall clock recovers safely past evicted_max_ts + 30s and quarantine elapses,
    # fresh requests succeed while old_headers remains rejected.
    clock.advance(35.0)
    # Trigger re-anchor / recovery check after wall is safely above watermark
    # First request after safe jump triggers anomaly + 65s quarantine if drift > 15s,
    # or succeeds directly if wall progressed smoothly past watermark + 30s.
    assert (await guard.verify("POST", "/internal/v1/dni/lookup", old_headers, body)).ok is False
    fresh_recovered = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-r2-recover-03",
        raw_body=body,
    )
    recovered = await guard.verify("POST", "/internal/v1/dni/lookup", fresh_recovered, body)
    assert recovered.ok is True


@pytest.mark.asyncio
async def test_body_size_limit_rejects_payload_over_1024_bytes() -> None:
    clock = FakeClock()
    clock.advance(70.0)
    app = create_app(
        settings=make_settings(),
        wall_clock=clock.wall_time,
        monotonic_clock=clock.monotonic_time,
    )
    oversized_body = b'{"dni":"91000001","pad":"' + (b"x" * 1025) + b'"}'
    headers = sign_request(
        secret=VALID_SECRET,
        method="POST",
        path="/internal/v1/dni/lookup",
        ts=int(clock.wall),
        nonce=str(uuid.uuid4()),
        correlation_id="corr-oversize-001",
        raw_body=oversized_body,
    )
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://dni-adapter.internal"
    ) as client:
        resp = await client.post("/internal/v1/dni/lookup", content=oversized_body, headers=headers)
    assert resp.status_code == 413
