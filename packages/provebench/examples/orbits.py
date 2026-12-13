"""
Orbits: a space station, a sun-synchronous imager, a Molniya relay and a geostationary
satellite around Earth, and the Hohmann transfer from low orbit to GEO. Every orbit
propagated twice: by Kepler's equation and by numerical integration.

    ./pb.sh build examples/orbits.py -o out/orbits
"""

from provebench import Bench
from provebench.orbit import Orbits

bench = globals().get("bench") or Bench()
bench.title = "Orbits"
bench.description = (
    "Four satellites around Earth and a transfer from low orbit to geostationary, each propagated by "
    "Kepler's equation and again by numerical integration; periods, speeds and Δv checked both ways."
)

o = Orbits(bench, "earth", "Earth orbits", description="Low, polar, highly elliptical and geostationary.")
o.satellite("Space station", a_km=6378.137 + 420, e=0.0005, i_deg=51.6, raan_deg=30, color="#f2b766")
o.satellite("Sun-synchronous imager", a_km=6378.137 + 705, e=0.001, i_deg=98.2, raan_deg=110, color="#5fd3a6")
o.satellite("Molniya relay", a_km=26600, e=0.74, i_deg=63.4, raan_deg=200, argp_deg=270, color="#ff7b8a")
o.satellite("Geostationary", a_km=42164, e=0.0, i_deg=0.0, color="#7fe3f0")
o.period("Space station", claim=92.97)
o.period("Geostationary", claim=1436.1)
o.period("Molniya relay", claim=719.6)
o.perigee_speed("Molniya relay")
o.hohmann(6378.137 + 300, 42164, claim_dv=3.89, name="LEO to GEO")
o.build(hours=12)
