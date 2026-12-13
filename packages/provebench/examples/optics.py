"""
Optics and photonics: an anti-reflection coating, a dielectric mirror and a silicon ring
resonator. Spectra computed by two independent methods; peak reflectance, stop band, free
spectral range and Q checked against the formulas.

    ./pb.sh build examples/optics.py -o out/optics
"""

from provebench import Bench
from provebench.optics import Ring, ThinFilm

bench = globals().get("bench") or Bench()
bench.title = "Optics and photonics"
bench.description = (
    "A two-layer anti-reflection coating on glass, a nine-pair TiO₂/SiO₂ Bragg mirror and a 10 µm silicon "
    "ring resonator: every spectrum computed two ways, every figure of merit checked against its formula."
)

ar = ThinFilm(bench, "ar", "Anti-reflection coating", n0=1.0, ns=1.52, wl=(400, 800),
              description="Quarter-wave MgF₂ over half-wave ZrO₂ on BK7 glass, designed for 550 nm.")
ar.layer("MgF₂", 1.38, 550 / (4 * 1.38))
ar.layer("ZrO₂", 2.05, 550 / (2 * 2.05))
ar.reflectance(550, claim=1.26)
ar.reflectance(450)
ar.build()

mirror = ThinFilm(bench, "bragg", "Bragg mirror", n0=1.0, ns=1.52, wl=(450, 750),
                  description="Nine pairs of quarter-wave TiO₂ (2.35) and SiO₂ (1.46) at 600 nm.")
mirror.quarter_wave_mirror(2.35, 1.46, 9, 600)
mirror.reflectance(600, claim=99.95)
mirror.build()

ring = Ring(bench, "ring", "Silicon ring resonator", radius_um=10, n_eff=2.4, n_g=4.2, r_self=0.997, loss_db_cm=3,
            wl=(1540, 1560), description="Radius 10 µm, n_eff 2.4, n_g 4.2, self-coupling 0.997, 3 dB/cm loss.")
ring.fsr(claim=9.08)
ring.q()
ring.build()
