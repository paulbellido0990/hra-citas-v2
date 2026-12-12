from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import uuid

import httpx
import pytest

from app.config import AiAssistantSettings
from app.internal_auth import (
    InternalAuthGuard,
    compute_internal_signature,
    compute_response_signature,
)
from app.main import create_app
from app.stub_adapter import StubModelAdapter

TEST_SECRET = "7a6b5c4d3e2f1098a7b6c5d4e3f21098a7b6c5d4e3f21098a7b6c5d4e3f21098"  # noqa: S105


@pytest.mark.asyncio
async def test_est012_rejections_of_replay_do_not_terminate_original_admission() -> None:
    clock = {"wall": 1_760_000_000.0, "mono": 1000.0}
    started, finish = asyncio.Event(), asyncio.Event()
    admissions = 0

    class BlockingStub(StubModelAdapter):
        async def generate_turn(self, req, *, effective_timeout_ms):
            nonlocal admissions
            admissions += 1
            started.set()
            await finish.wait()
            return await super().generate_turn(req, effective_timeout_ms=effective_timeout_ms)

    app = create_app(
        settings=AiAssistantSettings(mode="stub", internal_secret=TEST_SECRET),
        adapter=BlockingStub(),
        wall_clock=lambda: clock["wall"],
        monotonic_clock=lambda: clock["mono"],
    )
    raw = json.dumps(
        {
            "locale": "es",
            "reconstructedQuery": {
                "administrativeTopic": "FAQ",
                "normalizedTerms": ["citas"],
                "validatedParams": {},
            },
            "allowedTools": ["get_help_article"],
            "allowedOpaqueHandles": [],
        }
    ).encode()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://ai.internal"
    ) as client:
        # A first rejection genuinely performs no work, yet a rejection alone is
        # not a general proof about any earlier admission in another delivery.
        rejected = await client.post(
            "/internal/v1/ai/turn",
            content=raw,
            headers=dict(_signed_headers(body=raw, ts_ms=int(clock["wall"] * 1000))),
        )
        assert rejected.json()["code"] == "INTERNAL_STARTUP_QUARANTINE"
        assert admissions == 0
        clock["wall"] += 66
        clock["mono"] += 66
        nonce = str(uuid.uuid4())
        headers = dict(_signed_headers(body=raw, ts_ms=int(clock["wall"] * 1000), nonce=nonce))
        anchor = hmac.new(
            TEST_SECRET.encode(), f"HRA_AI_ANCHOR_V1\n{nonce}".encode(), hashlib.sha256
        ).hexdigest()
        await client.get(
            "/internal/v1/health",
            headers={"X-Hra-Anchor-Nonce": nonce, "X-Hra-Anchor-Signature": anchor},
        )
        original = asyncio.create_task(
            client.post("/internal/v1/ai/turn", content=raw, headers=headers)
        )
        await asyncio.wait_for(started.wait(), timeout=1)
        try:
            for phase in ["replay", "expired_deadline", "clock_jump", "quarantine", "lost_anchor"]:
                current_headers = headers
                if phase == "expired_deadline":
                    clock["wall"] += 9
                    clock["mono"] += 9
                elif phase == "clock_jump":
                    clock["wall"] -= 20
                elif phase == "lost_anchor":
                    clock["wall"] += 66
                    clock["mono"] += 66
                    current_headers = dict(
                        _signed_headers(body=raw, ts_ms=int(clock["wall"] * 1000), nonce=nonce)
                    )
                response = await client.post(
                    "/internal/v1/ai/turn", content=raw, headers=current_headers
                )
                assert response.status_code != 200
                assert admissions == 1
                assert not original.done(), phase
                assert response.headers[
                    "X-Hra-Internal-Response-Signature"
                ] == compute_response_signature(
                    secret=TEST_SECRET,
                    status_code=response.status_code,
                    correlation_id=current_headers["X-Correlation-Id"],
                    nonce=nonce,
                    dispatch_status=response.json()["dispatchStatus"],
                    raw_body=response.content,
                    request_sha256=hashlib.sha256(raw).hexdigest(),
                )
                if phase == "replay":
                    assert response.json()["code"] == "INTERNAL_REPLAY_DETECTED"
                if phase == "expired_deadline":
                    assert response.json()["code"] == "INTERNAL_DEADLINE_INVALID"
                if phase == "clock_jump":
                    assert response.json()["code"] == "INTERNAL_CLOCK_ANOMALY"
                if phase == "quarantine":
                    assert response.json()["code"] == "INTERNAL_STARTUP_QUARANTINE"
                if phase == "lost_anchor":
                    assert response.json()["code"] == "INTERNAL_CLOCK_ANOMALY"
        finally:
            finish.set()
            await original


@pytest.mark.asyncio
async def test_readiness_observes_quarantine_and_real_clock_jump_without_dispatch() -> None:
    clock = {"wall": 1_760_000_000.0, "mono": 1000.0}
    app = create_app(
        settings=AiAssistantSettings(mode="stub", internal_secret=TEST_SECRET),
        wall_clock=lambda: clock["wall"],
        monotonic_clock=lambda: clock["mono"],
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://ai.internal"
    ) as client:
        assert (await client.get("/internal/v1/health")).status_code == 200
        assert (await client.get("/internal/v1/ready")).status_code == 503
        clock["wall"] += 66
        clock["mono"] += 66
        assert (await client.get("/internal/v1/ready")).status_code == 200
        clock["wall"] -= 3
        rejected = await client.get("/internal/v1/ready")
        assert rejected.status_code == 503
        assert rejected.json()["code"] == "INTERNAL_CLOCK_ANOMALY"
        clock["wall"] += 64
        clock["mono"] += 64
        assert (await client.get("/internal/v1/ready")).status_code == 503
        clock["wall"] += 2
        clock["mono"] += 2
        assert (await client.get("/internal/v1/ready")).status_code == 200
        assert (await client.post("/internal/v1/ai/turn", content=b"{}")).status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize("wall_jump", [-20, 20])
async def test_wall_jump_rejects_then_recovers_only_after_full_quarantine(wall_jump: int) -> None:
    clock = {"wall": 1_760_000_000.0, "mono": 1000.0}
    guard = InternalAuthGuard(
        secret=TEST_SECRET,
        wall_clock=lambda: clock["wall"],
        monotonic_clock=lambda: clock["mono"],
    )
    clock["wall"] += 66
    clock["mono"] += 66
    accepted = _signed_headers(guard=guard, body=b"{}", ts_ms=int(clock["wall"] * 1000))
    first = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=accepted, raw_body=b"{}"
    )
    assert first.ok
    nonce_count = len(guard._nonces)
    old_expiries = {n: entry[0] for n, entry in guard._nonces.items()}

    clock["wall"] += wall_jump
    rejected = _signed_headers(guard=guard, body=b"{}", ts_ms=int(clock["wall"] * 1000))
    result = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=rejected, raw_body=b"{}"
    )
    assert not result.ok and result.code == "INTERNAL_CLOCK_ANOMALY"
    assert result.retry_after == 65
    assert not guard._dispatch_anchors
    assert len(guard._nonces) == nonce_count
    assert all(guard._nonces[n][0] >= expiry for n, expiry in old_expiries.items())

    clock["wall"] += 64
    clock["mono"] += 64
    result = await guard.verify(
        method="POST",
        path="/internal/v1/ai/turn",
        raw_headers=_signed_headers(guard=guard, body=b"{}", ts_ms=int(clock["wall"] * 1000)),
        raw_body=b"{}",
    )
    assert not result.ok and result.code == "INTERNAL_STARTUP_QUARANTINE"
    clock["wall"] += 2
    clock["mono"] += 2
    result = await guard.verify(
        method="POST",
        path="/internal/v1/ai/turn",
        raw_headers=_signed_headers(guard=guard, body=b"{}", ts_ms=int(clock["wall"] * 1000)),
        raw_body=b"{}",
    )
    assert result.ok
    assert guard.remaining_sdk_timeout_ms(result.local_deadline_mono_ms) <= 8000


@pytest.mark.asyncio
@pytest.mark.parametrize("receiver_offset_ms", [-2000, 0, 2000])
async def test_independent_clocks_causal_anchor_bounds_real_sender_budget(
    receiver_offset_ms: int,
) -> None:
    sender_wall_ms = 1_760_000_000_000
    receiver = {"wall": (sender_wall_ms + receiver_offset_ms) / 1000, "mono": 1000.0}
    guard = InternalAuthGuard(
        secret=TEST_SECRET,
        wall_clock=lambda: receiver["wall"],
        monotonic_clock=lambda: receiver["mono"],
        quarantine_seconds=0,
    )
    nonce = str(uuid.uuid4())
    signature = hmac.new(
        TEST_SECRET.encode(), f"HRA_AI_ANCHOR_V1\n{nonce}".encode(), hashlib.sha256
    ).hexdigest()
    assert guard.issue_dispatch_anchor(nonce, signature)
    # Health response transit + sender queue + turn transit. Local drift stays zero.
    receiver["mono"] += 3
    receiver["wall"] += 3
    result = await guard.verify(
        method="POST",
        path="/internal/v1/ai/turn",
        raw_headers=_signed_headers(body=b"{}", ts_ms=sender_wall_ms, nonce=nonce),
        raw_body=b"{}",
    )
    assert result.ok and result.local_deadline_mono_ms is not None
    assert guard.remaining_sdk_timeout_ms(result.local_deadline_mono_ms) <= 5000
    receiver["mono"] += 1.5
    receiver["wall"] += 1.5
    assert guard.remaining_sdk_timeout_ms(result.local_deadline_mono_ms) <= 3500


@pytest.mark.asyncio
async def test_missing_anchor_restart_and_stale_anchor_fail_closed() -> None:
    clock = {"wall": 1_760_000_000.0, "mono": 1000.0}
    guard = InternalAuthGuard(
        secret=TEST_SECRET,
        wall_clock=lambda: clock["wall"],
        monotonic_clock=lambda: clock["mono"],
        quarantine_seconds=0,
    )
    headers = _signed_headers(body=b"{}", ts_ms=int(clock["wall"] * 1000))
    result = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=headers, raw_body=b"{}"
    )
    assert not result.ok and result.code == "INTERNAL_CLOCK_ANOMALY"
    headers = _signed_headers(guard=guard, body=b"{}", ts_ms=int(clock["wall"] * 1000))
    clock["mono"] += 11
    clock["wall"] += 11
    result = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=headers, raw_body=b"{}"
    )
    assert not result.ok


def _signed_headers(
    *,
    body: bytes,
    guard: InternalAuthGuard | None = None,
    ts_ms: int,
    budget_ms: int = 8000,
    deadline_epoch_ms: int | None = None,
    nonce: str | None = None,
    corr: str = "corr-spec012-auth-01",
    secret: str = TEST_SECRET,
) -> list[tuple[str, str]]:
    n = nonce or str(uuid.uuid4())
    if guard:
        signature = hmac.new(
            secret.encode(), f"HRA_AI_ANCHOR_V1\n{n}".encode(), hashlib.sha256
        ).hexdigest()
        guard.issue_dispatch_anchor(n, signature)
    ts_s = str(ts_ms // 1000)
    dl_ms = str(deadline_epoch_ms if deadline_epoch_ms is not None else ts_ms + budget_ms)
    sig = compute_internal_signature(
        secret=secret,
        method="POST",
        path="/internal/v1/ai/turn",
        ts=ts_s,
        nonce=n,
        correlation_id=corr,
        budget_ms=str(budget_ms),
        deadline_epoch_ms=dl_ms,
        raw_body=body,
    )
    return [
        ("X-Hra-Internal-Ts", ts_s),
        ("X-Hra-Internal-Nonce", n),
        ("X-Correlation-Id", corr),
        ("X-Hra-Budget-Ms", str(budget_ms)),
        ("X-Hra-Deadline-Epoch-Ms", dl_ms),
        ("X-Hra-Internal-Signature", sig),
    ]


@pytest.mark.asyncio
async def test_startup_quarantine_and_valid_hmac_with_local_monotonic_deadline() -> None:
    clock = {"wall": 1_760_000_000.0, "mono": 1000.0}
    guard = InternalAuthGuard(
        secret=TEST_SECRET,
        wall_clock=lambda: clock["wall"],
        monotonic_clock=lambda: clock["mono"],
    )
    body = b'{"locale":"es"}'

    # Inside 65s quarantine -> 503 fail-closed
    res_q = await guard.verify(
        method="POST",
        path="/internal/v1/ai/turn",
        raw_headers=_signed_headers(guard=guard, body=body, ts_ms=int(clock["wall"] * 1000)),
        raw_body=body,
    )
    assert not res_q.ok
    assert res_q.status_code == 503
    assert res_q.code == "INTERNAL_STARTUP_QUARANTINE"
    assert res_q.retry_after is not None and res_q.retry_after >= 65

    # Advance past 65s quarantine in lockstep
    clock["wall"] += 66.0
    clock["mono"] += 66.0

    # Valid request with 8000ms budget and 2500ms real transit delay
    sent_ts_ms = int((clock["wall"] - 2.5) * 1000)
    headers = _signed_headers(guard=guard, body=body, ts_ms=sent_ts_ms, budget_ms=8000)
    res_ok = await guard.verify(
        method="POST",
        path="/internal/v1/ai/turn",
        raw_headers=headers,
        raw_body=body,
    )
    assert res_ok.ok
    assert res_ok.local_deadline_mono_ms is not None
    # Remaining at arrival must be ~5500ms (8000 - 2500), NOT 8000 - 500 = 7500!
    rem_before_wait = guard.remaining_sdk_timeout_ms(res_ok.local_deadline_mono_ms)
    assert rem_before_wait is not None
    assert 5400 <= rem_before_wait <= 5600

    # Simulate 1500ms pre-dispatch local validation/wait -> remaining must drop to ~4000ms
    clock["mono"] += 1.5
    clock["wall"] += 1.5
    rem_after_wait = guard.remaining_sdk_timeout_ms(res_ok.local_deadline_mono_ms)
    assert rem_after_wait is not None
    assert 3900 <= rem_after_wait <= 4100

    # Advance another 3500ms -> < 1000ms left -> must reject dispatch (None)
    clock["mono"] += 3.5
    clock["wall"] += 3.5
    assert guard.remaining_sdk_timeout_ms(res_ok.local_deadline_mono_ms) is None


@pytest.mark.asyncio
async def test_clock_ahead_and_behind_never_extend_budget_and_reject_drift() -> None:
    clock = {"wall": 1_760_000_000.0, "mono": 1000.0}
    guard = InternalAuthGuard(
        secret=TEST_SECRET,
        wall_clock=lambda: clock["wall"],
        monotonic_clock=lambda: clock["mono"],
    )
    clock["wall"] += 70.0
    clock["mono"] += 70.0
    body = b"{}"

    # FastAPI wall clock behind Express by 1.5s -> deadline_epoch_ms - arrival_wall_ms = 9500 > 8000
    # Must NEVER extend above budget_ms (8000)
    express_ts_ms = int((clock["wall"] + 1.5) * 1000)
    res_behind = await guard.verify(
        method="POST",
        path="/internal/v1/ai/turn",
        raw_headers=_signed_headers(guard=guard, body=body, ts_ms=express_ts_ms, budget_ms=8000),
        raw_body=body,
    )
    assert res_behind.ok and res_behind.local_deadline_mono_ms is not None
    assert guard.remaining_sdk_timeout_ms(res_behind.local_deadline_mono_ms) <= 8000

    # FastAPI wall clock ahead of Express so deadline expired -> 400 INTERNAL_DEADLINE_INVALID
    expired_ts_ms = int((clock["wall"] - 9.0) * 1000)
    res_expired = await guard.verify(
        method="POST",
        path="/internal/v1/ai/turn",
        raw_headers=_signed_headers(guard=guard, body=body, ts_ms=expired_ts_ms, budget_ms=8000),
        raw_body=body,
    )
    assert not res_expired.ok
    assert res_expired.status_code == 400
    assert res_expired.code == "INTERNAL_DEADLINE_INVALID"

    # Local wall-clock drift > MAX_WALL_CLOCK_DRIFT_MS (2000ms) -> 503 INTERNAL_CLOCK_ANOMALY
    clock["wall"] += 3.5
    res_drift = await guard.verify(
        method="POST",
        path="/internal/v1/ai/turn",
        raw_headers=_signed_headers(
            guard=guard, body=body, ts_ms=int(clock["wall"] * 1000), budget_ms=8000
        ),
        raw_body=body,
    )
    assert not res_drift.ok
    assert res_drift.status_code == 503
    assert res_drift.code == "INTERNAL_CLOCK_ANOMALY"


@pytest.mark.asyncio
async def test_duplicate_tampered_extended_deadline_and_replay_watermark() -> None:
    clock = {"wall": 1_760_000_000.0, "mono": 1000.0}
    guard = InternalAuthGuard(
        secret=TEST_SECRET,
        wall_clock=lambda: clock["wall"],
        monotonic_clock=lambda: clock["mono"],
        max_entries=2,
    )
    clock["wall"] += 70.0
    clock["mono"] += 70.0
    body = b"{}"
    ts_ms = int(clock["wall"] * 1000)

    # Duplicate X-Hra-Deadline-Epoch-Ms header -> 401
    dup_headers = _signed_headers(guard=guard, body=body, ts_ms=ts_ms) + [
        ("X-Hra-Deadline-Epoch-Ms", str(ts_ms + 9000))
    ]
    res_dup = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=dup_headers, raw_body=body
    )
    assert not res_dup.ok and res_dup.status_code == 401

    # Artificially extended deadline (deadline > ts*1000 + budget + 999) -> 400
    ext_headers = _signed_headers(
        guard=guard, body=body, ts_ms=ts_ms, budget_ms=5000, deadline_epoch_ms=ts_ms + 9000
    )
    res_ext = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=ext_headers, raw_body=body
    )
    assert not res_ext.ok and res_ext.status_code == 400

    # Replay detection on same nonce
    valid_h = _signed_headers(guard=guard, body=body, ts_ms=ts_ms, budget_ms=6000)
    first = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=valid_h, raw_body=body
    )
    assert first.ok
    second = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=valid_h, raw_body=body
    )
    assert not second.ok and second.code == "INTERNAL_REPLAY_DETECTED"

    # Bounded capacity fail-closed (max_entries=2)
    h2 = _signed_headers(guard=guard, body=body, ts_ms=ts_ms, budget_ms=6000)
    res_h2 = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=h2, raw_body=body
    )
    assert res_h2.ok
    h3 = _signed_headers(guard=guard, body=body, ts_ms=ts_ms, budget_ms=6000)
    res_full = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=h3, raw_body=body
    )
    assert not res_full.ok and res_full.status_code == 503
    assert res_full.code == "INTERNAL_REPLAY_GUARD_FULL"

    # Evict legitimately after 100s -> _evicted_max_ts raised; deep rollback fails closed
    clock["wall"] += 100.0
    clock["mono"] += 100.0
    h4 = _signed_headers(guard=guard, body=body, ts_ms=int(clock["wall"] * 1000), budget_ms=6000)
    res_h4 = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=h4, raw_body=body
    )
    assert res_h4.ok

    # Roll back wall clock to original timestamp zone -> must NEVER accept old signature
    clock["wall"] -= 100.0
    res_rb = await guard.verify(
        method="POST", path="/internal/v1/ai/turn", raw_headers=valid_h, raw_body=body
    )
    assert not res_rb.ok and res_rb.status_code == 503
    assert res_rb.code == "INTERNAL_CLOCK_ANOMALY"


@pytest.mark.asyncio
async def test_16kib_body_limit_and_signed_response_binding() -> None:
    clock = {"wall": 1_760_000_000.0, "mono": 1000.0}
    settings = AiAssistantSettings(mode="stub", internal_secret=TEST_SECRET)
    app = create_app(
        settings=settings,
        wall_clock=lambda: clock["wall"],
        monotonic_clock=lambda: clock["mono"],
    )
    clock["wall"] += 70.0
    clock["mono"] += 70.0

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # 16 KiB limit -> 413 with signed response and NOT_DISPATCHED
        oversized = b"x" * (16 * 1024 + 1)
        r413 = await client.post(
            "/internal/v1/ai/turn",
            content=oversized,
            headers={
                "X-Correlation-Id": "corr-spec012-413",
                "X-Hra-Internal-Nonce": str(uuid.uuid4()),
            },
        )
        assert r413.status_code == 413
        assert r413.json()["dispatchStatus"] == "NOT_DISPATCHED"
        assert r413.headers.get("Cache-Control") == "no-store"

        # Valid turn -> 200 with verifiable response HMAC binding status/corr/nonce/dispatchStatus
        payload = {
            "locale": "es",
            "reconstructedQuery": {
                "administrativeTopic": "SPECIALTIES",
                "normalizedTerms": ["cardiologia"],
                "validatedParams": {},
            },
            "allowedOpaqueHandles": [],
            "allowedTools": ["search_specialties"],
        }
        raw = json.dumps(payload).encode("utf-8")
        nonce = str(uuid.uuid4())
        corr = "corr-spec012-200"
        hdrs = dict(
            _signed_headers(
                body=raw,
                ts_ms=int(clock["wall"] * 1000),
                budget_ms=8000,
                nonce=nonce,
                corr=corr,
            )
        )
        anchor_sig = hmac.new(
            TEST_SECRET.encode(), f"HRA_AI_ANCHOR_V1\n{nonce}".encode(), hashlib.sha256
        ).hexdigest()
        await client.get(
            "/internal/v1/health",
            headers={"X-Hra-Anchor-Nonce": nonce, "X-Hra-Anchor-Signature": anchor_sig},
        )
        r200 = await client.post("/internal/v1/ai/turn", content=raw, headers=hdrs)
        assert r200.status_code == 200
        body_json = r200.json()
        expected_resp_sig = compute_response_signature(
            secret=TEST_SECRET,
            status_code=200,
            correlation_id=corr,
            nonce=nonce,
            dispatch_status=body_json["dispatchStatus"],
            raw_body=r200.content,
            request_sha256=hashlib.sha256(raw).hexdigest(),
        )
        assert r200.headers.get("X-Hra-Internal-Response-Signature") == expected_resp_sig
