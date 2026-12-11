from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from app.apiperu_provider import ApiPeruDniClient
from app.normalizer import ProviderResponseError


@pytest.mark.asyncio
async def test_apiperu_pe_success_and_strict_contract() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        assert request.method == "POST"
        assert str(request.url) == "https://api.apiperu.pe/dni"
        assert request.headers["Authorization"] == "Bearer test-synthetic-token"
        assert json.loads(request.content.decode("utf-8")) == {"dni": "91000001"}
        return httpx.Response(
            200,
            json={
                "success": True,
                "data": {
                    "numero": "91000001",
                    "nombre_completo": "CARLOS ALBERTO MENDOZA RUIZ",
                    "nombres": "CARLOS ALBERTO",
                    "apellido_paterno": "MENDOZA",
                    "apellido_materno": "RUIZ",
                    "extra_ignored": "should-be-stripped",
                },
            },
        )

    client = ApiPeruDniClient(
        base_url="https://api.apiperu.pe",
        token="test-synthetic-token",  # noqa: S106
        operational_mode="sandbox",
        transport=httpx.MockTransport(handler),
    )
    result = await client.lookup("91000001")
    assert calls == 1
    assert result.status == "MATCHED"
    assert result.normalized_identity is not None
    assert result.normalized_identity["fullName"] == "CARLOS ALBERTO MENDOZA RUIZ"
    assert "extra_ignored" not in result.normalized_identity


@pytest.mark.asyncio
async def test_apiperu_pe_ambiguous_404_maps_to_502_never_not_found() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"message": "Not Found"})

    client = ApiPeruDniClient(
        base_url="https://api.apiperu.pe",
        token="test-synthetic-token",  # noqa: S106
        operational_mode="sandbox",
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(ProviderResponseError) as exc_info:
        await client.lookup("91000001")
    assert exc_info.value.status_code == 502
    assert exc_info.value.code == "PROVIDER_AUTH_OR_CONFIG_ERROR"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("http_status", "expected_status", "expected_code"),
    [
        (401, 502, "PROVIDER_AUTH_OR_CONFIG_ERROR"),
        (403, 502, "PROVIDER_AUTH_OR_CONFIG_ERROR"),
        (429, 429, "PROVIDER_QUOTA_EXCEEDED"),
        (500, 503, "PROVIDER_UNAVAILABLE"),
        (503, 503, "PROVIDER_UNAVAILABLE"),
    ],
)
async def test_apiperu_pe_error_mapping_and_zero_retries(
    http_status: int,
    expected_status: int,
    expected_code: str,
) -> None:
    calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(http_status, headers={"Retry-After": "60"}, text="error")

    client = ApiPeruDniClient(
        base_url="https://api.apiperu.pe",
        token="test-synthetic-token",  # noqa: S106
        operational_mode="sandbox",
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(ProviderResponseError) as exc_info:
        await client.lookup("91000001")
    assert calls == 1
    assert exc_info.value.status_code == expected_status
    assert exc_info.value.code == expected_code


@pytest.mark.asyncio
async def test_apiperu_pe_rejects_oversized_response_over_64kib() -> None:
    big_payload = json.dumps(
        {
            "success": True,
            "data": {
                "numero": "91000001",
                "nombre_completo": "ANA MARIA QUISPE",
                "pad": "x" * 70_000,
            },
        }
    ).encode("utf-8")

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, content=big_payload, headers={"Content-Type": "application/json"}
        )

    client = ApiPeruDniClient(
        base_url="https://api.apiperu.pe",
        token="test-synthetic-token",  # noqa: S106
        operational_mode="sandbox",
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(ProviderResponseError) as exc_info:
        await client.lookup("91000001")
    assert exc_info.value.status_code == 502
    assert exc_info.value.code == "PROVIDER_INVALID_RESPONSE"


@pytest.mark.asyncio
async def test_apiperu_pe_enforces_absolute_deadline_504_with_zero_retries() -> None:
    calls = 0

    async def slow_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.5)
        return httpx.Response(200, json={"success": True, "data": {"numero": "91000001"}})

    client = ApiPeruDniClient(
        base_url="https://api.apiperu.pe",
        token="test-synthetic-token",  # noqa: S106
        operational_mode="sandbox",
        transport=httpx.MockTransport(slow_handler),
        total_deadline_seconds=0.05,
    )
    with pytest.raises(ProviderResponseError) as exc_info:
        await client.lookup("91000001")
    assert calls == 1
    assert exc_info.value.status_code == 504
    assert exc_info.value.code == "PROVIDER_TIMEOUT"
