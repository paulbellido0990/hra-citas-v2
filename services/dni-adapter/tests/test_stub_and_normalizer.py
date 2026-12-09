from __future__ import annotations

import pytest

from app.normalizer import (
    DniValidationError,
    ProviderResponseError,
    normalize_apiperu_pe_payload,
    validate_synthetic_dni,
)
from app.stub_provider import StubDniProvider


def test_validate_synthetic_dni_accepts_only_8_digits_starting_with_9() -> None:
    assert validate_synthetic_dni("91000001") == "91000001"
    for bad in ("12345678", "81000001", "9100000", "910000001", "9100000*", "", "9100000a"):
        with pytest.raises(DniValidationError):
            validate_synthetic_dni(bad)


def test_normalizer_accepts_valid_pe_payload_and_strips_extra_fields() -> None:
    payload = {
        "success": True,
        "data": {
            "numero": "91000001",
            "nombre_completo": "ANA MARIA QUISPE HUAMAN",
            "nombres": "ANA MARIA",
            "apellido_paterno": "QUISPE",
            "apellido_materno": "HUAMAN",
            "codigo_verificacion": 7,
            "direccion": "JR FALSO 123",
            "ubigeo": "050101",
        },
    }
    normalized = normalize_apiperu_pe_payload(payload, expected_dni="91000001")
    assert normalized["fullName"] == "ANA MARIA QUISPE HUAMAN"
    assert normalized["givenNames"] == "ANA MARIA"
    assert normalized["paternalSurname"] == "QUISPE"
    assert normalized["maternalSurname"] == "HUAMAN"
    assert "numero" not in normalized
    assert "direccion" not in normalized
    assert "ubigeo" not in normalized
    assert "codigo_verificacion" not in normalized


def test_normalizer_rejects_missing_success_or_mismatched_numero_or_unverified_dni_alias() -> None:
    # success != True
    with pytest.raises(ProviderResponseError):
        normalize_apiperu_pe_payload(
            {"success": False, "data": {"numero": "91000001", "nombre_completo": "ANA QUISPE"}},
            expected_dni="91000001",
        )

    # mismatched data.numero
    with pytest.raises(ProviderResponseError):
        normalize_apiperu_pe_payload(
            {"success": True, "data": {"numero": "91000002", "nombre_completo": "ANA QUISPE"}},
            expected_dni="91000001",
        )

    # data.dni alias without data.numero is NOT accepted (OBS-011-13)
    with pytest.raises(ProviderResponseError):
        normalize_apiperu_pe_payload(
            {"success": True, "data": {"dni": "91000001", "nombre_completo": "ANA QUISPE"}},
            expected_dni="91000001",
        )

    # name too short
    with pytest.raises(ProviderResponseError):
        normalize_apiperu_pe_payload(
            {"success": True, "data": {"numero": "91000001", "nombre_completo": "AB"}},
            expected_dni="91000001",
        )


@pytest.mark.asyncio
async def test_stub_provider_deterministic_ranges() -> None:
    provider = StubDniProvider()

    matched = await provider.lookup("91000001")
    assert matched.status == "MATCHED"
    assert matched.operational_mode == "stub"
    assert matched.normalized_identity is not None
    assert len(matched.normalized_identity["fullName"]) >= 3

    not_found = await provider.lookup("91999901")
    assert not_found.status == "NOT_FOUND"
    assert not_found.normalized_identity is None

    # Simulated controlled fault codes in 91999950..91999999
    with pytest.raises(ProviderResponseError) as exc_quota:
        await provider.lookup("91999952")
    assert exc_quota.value.status_code == 429
    assert exc_quota.value.code == "PROVIDER_QUOTA_EXCEEDED"

    with pytest.raises(ProviderResponseError) as exc_unavail:
        await provider.lookup("91999951")
    assert exc_unavail.value.status_code == 503
    assert exc_unavail.value.code == "PROVIDER_UNAVAILABLE"

    with pytest.raises(ProviderResponseError) as exc_invalid:
        await provider.lookup("91999953")
    assert exc_invalid.value.status_code == 502
    assert exc_invalid.value.code == "PROVIDER_INVALID_RESPONSE"
