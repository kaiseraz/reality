"""
Data and statistics: a curing study, with a fit on two predictors, three suppliers compared
and a roughness distribution. Every statistic computed two ways.

    ./pb.sh build examples/data.py -o out/data
"""

import numpy as np

from provebench import Bench
from provebench.data import Data

bench = globals().get("bench") or Bench()
bench.title = "Data and statistics"
bench.description = (
    "A curing study: strength against temperature and time, three resin suppliers compared, surface "
    "roughness. Fits, tests and moments, each computed two ways."
)

rng = np.random.default_rng(42)
temp = rng.uniform(60, 120, 48)
time = rng.uniform(10, 60, 48)
strength = 12 + 0.31 * temp + 0.18 * time + rng.normal(0, 2.2, 48)
d = Data(bench, "cure", "Curing study", "48 coupons cured between 60 and 120 °C for 10 to 60 min.")
d.regression({"temperature (°C)": temp, "time (min)": time}, strength, y_name="strength (MPa)")
d.compare({"Supplier A": rng.normal(48, 2.5, 14), "Supplier B": rng.normal(50.5, 2.5, 14), "Supplier C": rng.normal(47, 2.5, 14)},
          y_name="strength (MPa)")
d.histogram(rng.gamma(9, 0.18, 400), name="roughness Ra (µm)")
d.build()

