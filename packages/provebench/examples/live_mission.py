"""
The sensor-pod mission, live: the bundle is written after every step while the viewer
watches. Start it, then open the bundle live_mission in the viewer.

    ./pb.sh build examples/live_mission.py -o out/live_mission
"""

import os

from provebench import Bench

bench = globals().get("bench") or Bench()
live = bench.live("out/live_mission", who="Thermal bot")
pace = 6.0
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "mission.py"), encoding="utf-8").read())  # noqa: S102
live.done("Mission finished")
