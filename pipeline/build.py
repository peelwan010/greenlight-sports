#!/usr/bin/env python3
"""GreenLight Sports data pipeline.

Usage:
    python3 pipeline/build.py            # build all sports
    python3 pipeline/build.py football   # one sport: football | basketball
"""

import datetime as dt
import json
import sys
import time
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from basketball import build_basketball  # noqa: E402
from football import build_football  # noqa: E402
from validate import validate_file  # noqa: E402

DATA = Path(__file__).resolve().parent.parent / "data"
BUILDERS = {"football": build_football, "basketball": build_basketball}


def ratings_through(path: Path):
    try:
        return dt.date.fromisoformat(json.loads(path.read_text(encoding="utf-8")).get("ratingsThrough", ""))
    except Exception:
        return None


def run_sport(name: str) -> bool:
    path = DATA / f"{name}.json"
    previous = path.read_text(encoding="utf-8") if path.exists() else None
    t0 = time.time()
    try:
        BUILDERS[name]()
        errors = validate_file(name)
        old_through = dt.date.fromisoformat(json.loads(previous).get("ratingsThrough", "")) if previous else None
        new_through = ratings_through(path)
        if old_through and new_through and new_through < old_through:
            errors.append(f"{name}.ratingsThrough went backwards: {old_through} -> {new_through}")
        if errors:
            raise ValueError("; ".join(errors))
        print(f"OK {name}: built and validated in {time.time() - t0:.1f}s", flush=True)
        return True
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        # A failed or invalid build must never replace good data.
        if previous is not None:
            path.write_text(previous, encoding="utf-8")
            print(f"KEPT previous {name}.json ({e})", flush=True)
        else:
            print(f"FAILED {name}: {e}", flush=True)
        return False


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    sports = args or list(BUILDERS)
    unknown = [s for s in sports if s not in BUILDERS]
    if unknown:
        print(f"unknown sport: {', '.join(unknown)}")
        return 2
    failed = [s for s in sports if not run_sport(s)]
    if failed:
        print(f"PIPELINE FAILED: {', '.join(failed)}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
