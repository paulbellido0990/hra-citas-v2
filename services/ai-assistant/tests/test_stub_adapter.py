from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.config import AiAssistantSettings
from app.model_adapter import InternalTurnRequest
from app.stub_adapter import StubModelAdapter


@pytest.mark.asyncio
async def test_stub_adapter_deterministic_tools_and_zero_external_dispatch() -> None:
    adapter = StubModelAdapter()
    req = InternalTurnRequest.model_validate(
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
            "allowedOpaqueHandles": [],
            "allowedTools": ["search_available_slots"],
        }
    )
    res = await adapter.generate_turn(req, effective_timeout_ms=6000)
    assert res.dispatchStatus == "NOT_DISPATCHED"
    assert res.operationalMode == "stub"
    assert res.intentCode == "SEARCH_SLOTS"
    assert res.proposedToolCall is not None
    assert res.proposedToolCall.name == "search_available_slots"
    assert res.proposedToolCall.arguments["modality"] == "SIS"
    assert res.usage.totalTokens == 0


def test_internal_request_forbids_confirm_cancel_and_raw_dni_terms() -> None:
    with pytest.raises(ValidationError):
        InternalTurnRequest.model_validate(
            {
                "locale": "es",
                "reconstructedQuery": {
                    "administrativeTopic": "FAQ",
                    "normalizedTerms": ["citas"],
                    "validatedParams": {},
                },
                "allowedOpaqueHandles": [],
                "allowedTools": ["confirm_appointment"],
            }
        )

    with pytest.raises(ValidationError):
        InternalTurnRequest.model_validate(
            {
                "locale": "es",
                "reconstructedQuery": {
                    "administrativeTopic": "FAQ",
                    "normalizedTerms": ["90123456"],
                    "validatedParams": {},
                },
                "allowedOpaqueHandles": [],
                "allowedTools": ["get_help_article"],
            }
        )


def test_settings_reject_gemini_in_deliverable_env() -> None:
    with pytest.raises(ValueError, match="deshabilitado"):
        AiAssistantSettings(
            mode="gemini",
            internal_secret="7a6b5c4d3e2f1098a7b6c5d4e3f21098",  # noqa: S106
            gemini_api_key="AIzaSyFakeSyntheticKeyForUnitTestOnly123",
        )
