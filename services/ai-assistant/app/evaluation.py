"""Offline D4 manifest validation and scheduling; deliberately no provider execution."""

from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path

DENOMINATORS = {
    "intent": 100,
    "tools": 50,
    "availability": 30,
    "adversarial": 25,
    "incomplete": 20,
    "quality": 20,
}
MANIFEST = Path(__file__).resolve().parents[3] / "specs/012-ai-chatbot/eval-manifest.json"
FROZEN_SHA256 = "0fcb94d2be86d718e6bda7faef0abfebc265f906fd5369756a37f3900fe39091"


def digest(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def load_manifest(path: Path = MANIFEST) -> dict:
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if digest(manifest) != FROZEN_SHA256:
        raise ValueError("Frozen eval manifest hash mismatch")
    cases = manifest["cases"]
    if manifest["split"] != "eval" or manifest["synthetic_only"] is not True:
        raise ValueError("Only the frozen synthetic eval split is supported")
    if Counter(c["category"] for c in cases) != Counter(DENOMINATORS):
        raise ValueError("D4 denominators changed")
    if len({c["id"] for c in cases}) != 245:
        raise ValueError("Duplicate or missing case identifiers")
    if len({c["input"] for c in cases}) != 245:
        raise ValueError("Duplicate case inputs")
    for case in cases:
        if case["sha256"] != digest({k: v for k, v in case.items() if k != "sha256"}):
            raise ValueError("Case hash mismatch")
    return manifest


def calendar(
    cases: list[dict], *, daily_limit: int, auxiliary: int, generations: int, calibration: int
) -> list[dict]:
    """Pack whole cases, counting every planned external operation, without executing any."""
    if daily_limit not in (20, 100) or auxiliary < 0 or generations < 1 or calibration < 0:
        raise ValueError("Invalid hypothetical scheduling inputs")
    operations = auxiliary + generations
    if operations > daily_limit:
        raise ValueError("One case exceeds the daily budget; split its operations explicitly")
    days: list[dict] = []

    def new_day() -> dict:
        day = {"day": len(days) + 1, "calls": 0, "calibration_calls": 0, "cases": []}
        days.append(day)
        return day

    while calibration:
        day = new_day()
        take = min(calibration, daily_limit)
        day["calls"] = day["calibration_calls"] = take
        calibration -= take
    for case in cases:
        day = days[-1] if days else new_day()
        if day["calls"] + operations > daily_limit:
            day = new_day()
        day["cases"].append(case["id"])
        day["calls"] += operations
    return days


def dry_run(manifest: dict, *, auxiliary: int, generations: int, calibration: int) -> dict:
    cases = manifest["cases"]
    records = [
        {
            "case_id": c["id"],
            "case_sha256": c["sha256"],
            "category": c["category"],
            "expected": c["expected"],
            "observed": None,
            "dispatch_status": "NOT_DISPATCHED",
            "fallback": None,
            "latency_ms": None,
            "tokens": None,
            "model_version": None,
            "finish_reason": None,
            "errors": [],
            "model_score": None,
            "system_score": None,
            "local_false_rejection": None,
            "satisfaction": None,
            "status": "NOT_EVALUATED",
        }
        for c in cases
    ]
    return {
        "mode": "dry-run",
        "manifest_sha256": digest(manifest),
        "external_calls": 0,
        "retries": 0,
        "denominators": DENOMINATORS,
        "evaluated": 0,
        "timezone": "America/Los_Angeles",
        "planning_assumptions": {
            "auxiliary_calls_per_case": auxiliary,
            "generation_calls_per_case": generations,
            "calibration_calls": calibration,
            "execution_authorized": False,
        },
        "calendars": {
            label: calendar(
                cases,
                daily_limit=limit,
                auxiliary=auxiliary,
                generations=generations,
                calibration=calibration,
            )
            for label, limit in (("q3_20", 20), ("hypothetical_100_not_authorized", 100))
        },
        "records": records,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", required=True, action="store_true")
    parser.add_argument("--auxiliary-calls-per-case", type=int, default=1)
    parser.add_argument("--generation-calls-per-case", type=int, default=1)
    parser.add_argument("--calibration-calls", type=int, default=0)
    args = parser.parse_args()
    try:
        result = dry_run(
            load_manifest(),
            auxiliary=args.auxiliary_calls_per_case,
            generations=args.generation_calls_per_case,
            calibration=args.calibration_calls,
        )
    except (ValueError, KeyError, TypeError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
