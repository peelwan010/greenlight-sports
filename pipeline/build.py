#!/usr/bin/env python3
"""GreenLight Sports data pipeline.

Usage:
    python3 pipeline/build.py            # build all sports
    python3 pipeline/build.py football   # one sport: football | basketball
"""
import sys
import time
import traceback

import basketball
import football


def main():
    which = sys.argv[1:] or ["football", "basketball"]
    for name in which:
        t0 = time.time()
        print(f"\n=== building {name} ===", flush=True)
        try:
            if name == "football":
                football.build_football()
            elif name == "basketball":
                basketball.build_basketball()
            else:
                print("unknown sport", name)
                continue
            print(f"=== {name} done in {time.time()-t0:.1f}s", flush=True)
        except Exception:
            traceback.print_exc()


if __name__ == "__main__":
    main()
