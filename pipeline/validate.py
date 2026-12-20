"""Validate pipeline output files before they are committed or deployed."""

import datetime as dt
import json
import sys
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"

REQUIRED_COUNTS = {
    "football": {"leagues": 6, "teams": 80, "profiles": 6, "models": 1},
    "basketball": {"teams": 28, "players": 300, "stdLines": 4},
}


def validate_file(name: str) -> list[str]:
    path = DATA / f"{name}.json"
    if not path.exists():
        return [f"{name}: file is missing"]
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        return [f"{name}: invalid JSON ({e})"]
    if not isinstance(obj, dict):
        return [f"{name}: top level is not an object"]
    errors: list[str] = []
    for key in ("generatedAt", "ratingsThrough"):
        if not isinstance(obj.get(key), str):
            errors.append(f"{name}.{key}: missing")
    try:
        dt.datetime.fromisoformat(obj.get("generatedAt", ""))
    except Exception:
        errors.append(f"{name}.generatedAt: not an ISO timestamp")
    try:
        dt.date.fromisoformat(obj.get("ratingsThrough", ""))
    except Exception:
        errors.append(f"{name}.ratingsThrough: not an ISO date")
    for key, minimum in REQUIRED_COUNTS.get(name, {}).items():
        value = obj.get(key)
        count = len(value) if isinstance(value, (dict, list)) else 0
        if count < minimum:
            errors.append(f"{name}.{key}: has {count}, expected at least {minimum}")
    return errors


def validate_all() -> list[str]:
    errors: list[str] = []
    for name in REQUIRED_COUNTS:
        errors.extend(validate_file(name))
    return errors


if __name__ == "__main__":
    problems = validate_all()
    for p in problems:
        print(f"FAIL {p}")
    if not problems:
        print("OK football.json and basketball.json pass validation")
    sys.exit(1 if problems else 0)
