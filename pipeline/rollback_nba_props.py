#!/usr/bin/env python3
"""Promote or roll back a versioned NBA props model in the local registry."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from train_nba_props import promote_model, rollback_model


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--registry", default="models/nba-props/registry.json")
    parser.add_argument("--rollback", action="store_true", help="restore the previous active model")
    parser.add_argument("--version", help="specific version to restore from history")
    parser.add_argument("--promote-candidate", help="candidate JSON that passed the gate")
    args = parser.parse_args()
    registry_path = Path(args.registry)
    if args.promote_candidate:
        candidate = json.loads(Path(args.promote_candidate).read_text(encoding="utf-8"))
        if args.version:
            raise SystemExit("use --promote-candidate without --version")
        state = promote_model(registry_path, candidate, Path(args.promote_candidate))
    elif args.rollback or args.version:
        state = rollback_model(registry_path, args.version)
    else:
        state = json.loads(registry_path.read_text(encoding="utf-8"))
    print(json.dumps(state, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
