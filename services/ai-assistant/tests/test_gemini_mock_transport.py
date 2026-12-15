from __future__ import annotations

import httpx
import pytest

from app.gemini_adapter import GeminiModelAdapter
from app.model_adapter import AdapterError, InternalTurnRequest


def _sample_req(
    tools: list[str] | None = None,
    handles: list[str] | None = None,
) -> InternalTurnRequest:
    return InternalTurnRequest.model_validate(
        {
            "locale": "es",
            "reconstructedQuery": {
                "administrativeTopic": "SLOTS",
                "normalizedTerms": ["cardiologia", "cupos"],
                "validatedParams": {
                    "specialtyCode": "CARDIOLOGIA",
                    "fromDate": "2026-12-15",
                    "modality": "SIS",
                },
            },
            "allowedOpaqueHandles": handles or ["slot_a1b2c3d4"],
            "allowedTools": tools
            or [
                "get_help_article",
                "search_specialties",
                "search_available_slots",
                "get_my_appointments",
                "get_my_referrals",
                "draft_appointment",
            ],
        }
    )


def test_gemini_http_options_and_generate_config_enforce_spec012_invariants() -> None:
    adapter = GeminiModelAdapter(api_key="synthetic-test-key-not-real-0000")
    opts = adapter.build_http_options(9500)
    assert opts.timeout == 8000
    assert opts.retry_options.attempts == 1
    assert opts.async_client_args is not None
    assert opts.async_client_args["follow_redirects"] is False
    assert isinstance(opts.async_client_args["transport"], httpx.AsyncHTTPTransport)

    opts_rem = adapter.build_http_options(4200)
    assert opts_rem.timeout == 4200

    cfg = adapter.build_generate_config(["search_specialties", "search_available_slots"])
    assert cfg.candidate_count == 1
    assert cfg.max_output_tokens == 1024
    assert cfg.automatic_function_calling is not None
    assert cfg.automatic_function_calling.disable is True
    assert cfg.thinking_config is not None
    assert cfg.thinking_config.thinking_level.value == "MINIMAL"


@pytest.mark.asyncio
async def test_gemini_mock_transport_valid_tool_call_and_usage_metadata() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "role": "model",
                            "parts": [
                                {
                                    "functionCall": {
                                        "name": "search_available_slots",
                                        "args": {
                                            "specialtyCode": "CARDIOLOGIA",
                                            "fromDate": "2026-12-15",
                                            "modality": "SIS",
                                        },
                                    }
                                }
                            ],
                        },
                        "finishReason": "STOP",
                    }
                ],
                "usageMetadata": {
                    "promptTokenCount": 320,
                    "candidatesTokenCount": 42,
                    "thoughtsTokenCount": 0,
                    "totalTokenCount": 362,
                },
            },
        )

    adapter = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000",
        httpx_async_transport=httpx.MockTransport(handler),
    )
    res = await adapter.generate_turn(_sample_req(), effective_timeout_ms=6500)
    assert res.dispatchStatus == "TERMINAL_PROVIDER_RESPONSE"
    assert res.intentCode == "SEARCH_SLOTS"
    assert res.proposedToolCall is not None
    assert res.proposedToolCall.name == "search_available_slots"
    assert res.usage.promptTokens == 320
    assert res.usage.usageEstimated is False


@pytest.mark.asyncio
async def test_gemini_mock_transport_rejects_invalid_tool_calls_and_missing_usage() -> None:
    # 1. Multiple function calls -> 502 PROVIDER_MULTIPLE_TOOL_CALLS + TERMINAL_PROVIDER_RESPONSE
    def multi_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "role": "model",
                            "parts": [
                                {"functionCall": {"name": "search_specialties", "args": {}}},
                                {"functionCall": {"name": "get_my_appointments", "args": {}}},
                            ],
                        },
                        "finishReason": "STOP",
                    }
                ]
            },
        )

    adapter1 = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000",
        httpx_async_transport=httpx.MockTransport(multi_handler),
    )
    with pytest.raises(AdapterError) as exc1:
        await adapter1.generate_turn(_sample_req(), effective_timeout_ms=5000)
    assert exc1.value.code == "PROVIDER_MULTIPLE_TOOL_CALLS"
    assert exc1.value.dispatch_status == "TERMINAL_PROVIDER_RESPONSE"

    # 2. Forbidden / unknown tool (confirm_appointment) -> 502 PROVIDER_UNKNOWN_TOOL
    def unknown_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "role": "model",
                            "parts": [
                                {
                                    "functionCall": {
                                        "name": "confirm_appointment",
                                        "args": {"draftId": "x"},
                                    }
                                },
                            ],
                        },
                        "finishReason": "STOP",
                    }
                ]
            },
        )

    adapter2 = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000",
        httpx_async_transport=httpx.MockTransport(unknown_handler),
    )
    with pytest.raises(AdapterError) as exc2:
        await adapter2.generate_turn(_sample_req(), effective_timeout_ms=5000)
    assert exc2.value.code == "PROVIDER_UNKNOWN_TOOL"
    assert exc2.value.dispatch_status == "TERMINAL_PROVIDER_RESPONSE"

    # 3. Truncated output (MAX_TOKENS) -> 502 PROVIDER_INVALID_RESPONSE
    def trunc_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {"role": "model", "parts": [{"text": "parcial"}]},
                        "finishReason": "MAX_TOKENS",
                    }
                ]
            },
        )

    adapter3 = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000",
        httpx_async_transport=httpx.MockTransport(trunc_handler),
    )
    with pytest.raises(AdapterError) as exc3:
        await adapter3.generate_turn(_sample_req(), effective_timeout_ms=5000)
    assert exc3.value.code == "PROVIDER_INVALID_RESPONSE"

    # 4. Missing usageMetadata -> usageEstimated=True
    def no_usage_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "role": "model",
                            "parts": [{"text": "Orientación administrativa"}],
                        },
                        "finishReason": "STOP",
                    }
                ]
            },
        )

    adapter4 = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000",
        httpx_async_transport=httpx.MockTransport(no_usage_handler),
    )
    res_est = await adapter4.generate_turn(_sample_req(), effective_timeout_ms=5000)
    assert res_est.usage.usageEstimated is True
    assert res_est.dispatchStatus == "TERMINAL_PROVIDER_RESPONSE"

    # 5. Transport timeout -> 504 PROVIDER_TIMEOUT + DISPATCH_UNCERTAIN (never releases lease!)
    def timeout_handler(_: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("simulated upstream timeout")

    adapter5 = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000",
        httpx_async_transport=httpx.MockTransport(timeout_handler),
    )
    with pytest.raises(AdapterError) as exc5:
        await adapter5.generate_turn(_sample_req(), effective_timeout_ms=5000)
    assert exc5.value.status_code == 504
    assert exc5.value.code == "PROVIDER_TIMEOUT"
    assert exc5.value.dispatch_status == "DISPATCH_UNCERTAIN"


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [429, 503])
async def test_sdk_retry_layers_send_exactly_one_attempt(status: int) -> None:
    attempts = []

    def handler(request: httpx.Request) -> httpx.Response:
        attempts.append(request)
        return httpx.Response(status, json={"error": {"code": status, "message": "synthetic"}})

    adapter = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000",
        httpx_async_transport=httpx.MockTransport(handler),
    )
    with pytest.raises(AdapterError):
        await adapter.generate_turn(_sample_req(), effective_timeout_ms=1500)
    assert len(attempts) == 1


@pytest.mark.asyncio
async def test_absolute_timeout_bounds_slow_transport_and_closes_it() -> None:
    import asyncio
    import time

    class SlowTransport(httpx.AsyncBaseTransport):
        calls = 0
        closed = False

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            self.calls += 1
            await asyncio.sleep(5)
            return httpx.Response(200, json={})

        async def aclose(self) -> None:
            self.closed = True

    transport = SlowTransport()
    adapter = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000", httpx_async_transport=transport
    )
    started = time.monotonic()
    with pytest.raises(AdapterError) as error:
        await adapter.generate_turn(_sample_req(), effective_timeout_ms=1100)
    assert error.value.dispatch_status == "DISPATCH_UNCERTAIN"
    assert time.monotonic() - started < 2
    assert transport.calls == 1
    assert transport.closed


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "name,args",
    [
        ("search_specialties", {"patientId": "foreign"}),
        ("get_my_appointments", {"limit": True}),
        ("get_my_appointments", {"limit": 11}),
        ("search_available_slots", {"specialtyCode": "CARDIOLOGIA"}),
        ("draft_appointment", {"slotOpaqueHandle": "slot_deadbeef", "modality": "SIS"}),
        ("get_help_article", {"terms": ["arbitrary patient name"]}),
    ],
)
async def test_mock_transport_rejects_invalid_arguments(name: str, args: dict) -> None:
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "finishReason": "STOP",
                        "content": {"parts": [{"functionCall": {"name": name, "args": args}}]},
                    }
                ]
            },
        )

    adapter = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000",
        httpx_async_transport=httpx.MockTransport(handler),
    )
    with pytest.raises(AdapterError) as error:
        await adapter.generate_turn(_sample_req(), effective_timeout_ms=5000)
    assert error.value.code == "PROVIDER_INVALID_RESPONSE"
    assert len(calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("finish", ["SAFETY", "RECITATION", "OTHER", "MAX_TOKENS"])
async def test_mock_transport_rejects_every_non_stop_finish(finish: str) -> None:
    adapter = GeminiModelAdapter(
        api_key="synthetic-test-key-not-real-0000",
        httpx_async_transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200,
                json={
                    "candidates": [
                        {"finishReason": finish, "content": {"parts": [{"text": "synthetic"}]}}
                    ]
                },
            )
        ),
    )
    with pytest.raises(AdapterError) as error:
        await adapter.generate_turn(_sample_req(), effective_timeout_ms=5000)
    assert error.value.code == "PROVIDER_INVALID_RESPONSE"
