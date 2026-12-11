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
    assert cfg.thinking_config.thinking_budget == 0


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
