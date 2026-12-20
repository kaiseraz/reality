"""
The rocket, built live: once the bench is live, every part shows the moment it is added (it
flies in), its checks pending until the full check, running behind, catches up. Nothing in
rocket.py asks for it. Start it, then open the bundle live_build in the viewer.

    ./pb.sh build examples/live_build.py -o out/live_build
"""

import os

from provebench import Bench

bench = globals().get("bench") or Bench()
live = bench.live("out/live_build", who="Rocket bot")
live.pace = 0.1  # slowed down a little to watch; a bot works at full speed
live.say("Plan: engine, aft section, tanks, pressurant, avionics, recovery, nose; then weigh and balance")
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "rocket.py"), encoding="utf-8").read())  # noqa: S102
live.say("Parts list, masses and centre of gravity: computed two ways")
live.done("Rocket built and checked")
