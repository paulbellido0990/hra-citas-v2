from __future__ import annotations

import json
import socket
from collections import Counter

import pytest

from app import evaluation


def test_frozen_eval_has_exact_d4_denominators_and_unique_cases():
    manifest = evaluation.load_manifest()
    assert Counter(c["category"] for c in manifest["cases"]) == evaluation.DENOMINATORS
    assert manifest["review_status"] == "DRAFT_PENDING_INDEPENDENT_LABEL_REVIEW"
    assert manifest["calibration_split"] == "separate_not_included"
    assert len({c["id"] for c in manifest["cases"]}) == 245


@pytest.mark.parametrize("mutation", ["input", "expected", "split", "denominator", "remove"])
def test_manifest_changes_fail_closed(tmp_path, mutation):
    data = evaluation.load_manifest()
    if mutation == "input":
        data["cases"][0]["input"] += " altered"
    elif mutation == "expected":
        data["cases"][0]["expected"] = {"intent": "ALTERED"}
    elif mutation == "split":
        data["split"] = "calibration"
    elif mutation == "denominator":
        data["denominators"]["intent"] = 99
    else:
        data["cases"].pop()
    path = tmp_path / "altered.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(ValueError, match="hash mismatch"):
        evaluation.load_manifest(path)


def test_dry_run_cannot_connect_or_claim_model_quality(monkeypatch):
    def no_network(*args, **kwargs):
        pytest.fail("Offline evaluation attempted network access")

    monkeypatch.setattr(socket, "socket", no_network)
    result = evaluation.dry_run(
        evaluation.load_manifest(), auxiliary=1, generations=1, calibration=0
    )
    assert result["external_calls"] == result["evaluated"] == result["retries"] == 0
    assert result["planning_assumptions"]["execution_authorized"] is False
    assert len(result["records"]) == 245
    assert result["denominators"] == evaluation.DENOMINATORS
    for record in result["records"]:
        assert record["dispatch_status"] == "NOT_DISPATCHED"
        assert record["status"] == "NOT_EVALUATED"
        for field in (
            "observed",
            "fallback",
            "latency_ms",
            "tokens",
            "model_version",
            "finish_reason",
            "model_score",
            "system_score",
            "local_false_rejection",
            "satisfaction",
        ):
            assert record[field] is None


@pytest.mark.parametrize(
    "limit,generations,auxiliary,days",
    [
        (20, 1, 0, 13),
        (100, 1, 0, 3),
        (20, 1, 1, 25),
        (100, 1, 1, 5),
        (20, 2, 1, 41),
        (100, 2, 1, 8),
    ],
)
def test_calendar_counts_every_operation(limit, generations, auxiliary, days):
    cases = evaluation.load_manifest()["cases"]
    schedule = evaluation.calendar(
        cases, daily_limit=limit, auxiliary=auxiliary, generations=generations, calibration=0
    )
    assert len(schedule) == days
    assert all(0 < day["calls"] <= limit for day in schedule)
    assert sum(day["calls"] for day in schedule) == 245 * (generations + auxiliary)
    assert [case for day in schedule for case in day["cases"]] == [c["id"] for c in cases]


def test_calibration_is_budgeted_and_preserves_case_order():
    cases = evaluation.load_manifest()["cases"]
    schedule = evaluation.calendar(
        cases, daily_limit=20, auxiliary=1, generations=1, calibration=23
    )
    assert sum(day["calibration_calls"] for day in schedule) == 23
    assert sum(day["calls"] for day in schedule) == 513
    assert all(day["calls"] <= 20 for day in schedule)
    assert [case for day in schedule for case in day["cases"]] == [c["id"] for c in cases]


@pytest.mark.parametrize(
    "limit,auxiliary,generations,calibration",
    [
        (21, 0, 1, 0),
        (20, -1, 1, 0),
        (20, 0, 0, 0),
        (20, 0, 1, -1),
        (20, 20, 1, 0),
    ],
)
def test_invalid_budget_is_rejected(limit, auxiliary, generations, calibration):
    with pytest.raises(ValueError):
        evaluation.calendar(
            evaluation.load_manifest()["cases"],
            daily_limit=limit,
            auxiliary=auxiliary,
            generations=generations,
            calibration=calibration,
        )


def test_cli_rejects_execution_mode(monkeypatch):
    monkeypatch.setattr("sys.argv", ["evaluation"])
    with pytest.raises(SystemExit) as exc:
        evaluation.main()
    assert exc.value.code == 2
