"""
provebench build <script.py> -o <dir>   run a build123d script that fills `bench`, write the bundle
    --live [--who NAME] [--pace S]       ... and show it in the viewer while it is built (S: slow down to watch)
provebench verify <dir>                 run the independent check on a bundle again
provebench mcp                          serve the bench tools to an agent over MCP (stdio)
"""

from __future__ import annotations

import argparse
import json
import runpy
import sys

from .bench import Bench


def _print_summary(scene: dict) -> int:
    s = scene["checks"]["summary"]
    print(
        f"{scene['title']}: {len(scene['parts'])} parts, {len(scene['annotations'])} labels. "
        f"Checks {s['passed']} passed, {s['failed']} failed "
        f"(labels: {s.get('verified', 0)} verified, {s.get('mismatch', 0)} mismatch, "
        f"{s.get('unconfirmed', 0)} unconfirmed)."
    )
    for item in scene["checks"]["items"]:
        if not item["ok"]:
            print(f"  ✗ {item['title']}: {item.get('detail', '')}")
    return 0 if s["failed"] == 0 else 1


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="provebench")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="run a script that fills `bench`, write the bundle")
    b.add_argument("script")
    b.add_argument("-o", "--out", required=True)
    b.add_argument("--live", action="store_true", help="show the work in the viewer while it happens")
    b.add_argument("--who", default="Bot", help="who is at work, for the live feed")
    b.add_argument("--pace", type=float, default=0.0, help="live: pause after each step shown (s), to watch")
    v = sub.add_parser("verify", help="check a bundle again")
    v.add_argument("dir")
    v.add_argument("--json", action="store_true")
    sub.add_parser("mcp", help="serve the bench tools over MCP (stdio)")
    args = ap.parse_args(argv)

    if args.cmd == "build":
        bench = Bench()
        if not args.live:
            runpy.run_path(args.script, init_globals={"bench": bench}, run_name="__provebench__")
            return _print_summary(bench.save(args.out))
        live = bench.live(args.out, who=args.who)
        live.pace = args.pace
        try:
            runpy.run_path(args.script, init_globals={"bench": bench}, run_name="__provebench__")
        except BaseException as e:
            live.fail(f"Stopped: {e}")
            raise
        return _print_summary(live.done(f"{bench.title}: built and checked"))
    if args.cmd == "verify":
        from .verify import verify_bundle

        scene = verify_bundle(args.dir)
        if args.json:
            json.dump(scene["checks"], sys.stdout, indent=1, ensure_ascii=False)
            return 0
        return _print_summary(scene)
    if args.cmd == "mcp":
        from .server import serve

        serve()
        return 0
    return 2


if __name__ == "__main__":
    sys.exit(main())
