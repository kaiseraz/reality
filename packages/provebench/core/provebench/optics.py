"""
Optics and photonics on the bench: thin-film stacks and ring resonators, their spectra
computed twice.

    from provebench.optics import ThinFilm, Ring
    f = ThinFilm(bench, "ar", "AR coating", n0=1.0, ns=1.52, wl=(400, 800))
    f.layer("MgF2", 1.38, 550 / (4 * 1.38))          # thickness in nm
    f.reflectance(550, claim=1.26, unit="%")
    f.build()

    r = Ring(bench, "ring", "Silicon ring", radius_um=10, n_eff=2.4, n_g=4.2, r_self=0.98, loss_db_cm=3, wl=(1540, 1560))
    r.fsr(claim=9.1); r.q(); r.build()

How, twice:

  stack spectrum     Abelès characteristic matrices   · Rouard's recursion of Fresnel coefficients
  energy             R + T = 1 for lossless layers, at every wavelength
  quarter-wave R     the spectrum at the design wavelength · ((n0 n_L^2N − ns n_H^2N)/(…+…))² (mirrors)
  ring spectrum      the closed form (a² − 2ra cos φ + r²)/(1 − 2ar cos φ + (ra)²)
                     · the field summed over 4000 round trips
  FSR                spacing of resonances in the computed spectrum · λ² / (n_g L)
  loaded Q           λ / FWHM measured in the spectrum · π n_g L √(ra) / (λ (1 − ra))
"""

from __future__ import annotations

import math

import numpy as np


# ── thin films ──────────────────────────────────────────────────────────────


class ThinFilm:
    def __init__(self, bench, id: str, title: str, *, n0: float = 1.0, ns: float = 1.52, wl=(400.0, 800.0),
                 points: int = 801, substrate: str = "glass", description: str = ""):
        self.bench, self.id, self.title = bench, id, title
        self.n0, self.ns, self.substrate, self.description = n0, ns, substrate, description
        self.wl = np.linspace(wl[0], wl[1], points)
        self.layers: list[dict] = []
        self.claims: list[tuple] = []
        self.mirror: tuple | None = None

    def layer(self, name: str, n: float, d_nm: float, k: float = 0.0) -> None:
        if d_nm <= 0:
            raise ValueError("A layer needs a positive thickness.")
        self.layers.append({"name": name, "n": float(n), "k": float(k), "d": float(d_nm)})

    def quarter_wave_mirror(self, nH: float, nL: float, pairs: int, wl0: float, names=("TiO2", "SiO2")) -> None:
        """(HL)^N on the substrate, each layer a quarter wave thick at wl0."""
        for _ in range(pairs):
            self.layer(names[0], nH, wl0 / (4 * nH))
            self.layer(names[1], nL, wl0 / (4 * nL))
        self.mirror = (nH, nL, pairs, wl0)

    def reflectance(self, wl_nm: float, *, claim=None, unit: str = "%") -> None:
        self.claims.append((wl_nm, claim, unit))

    # Abelès: the product of characteristic matrices.
    def _rt_matrix(self, wl):
        n0, ns = self.n0, self.ns
        M = np.array([[1, 0], [0, 1]], complex)
        for L in self.layers:
            N = L["n"] - 1j * L["k"]
            d = 2 * math.pi * N * L["d"] / wl
            M = M @ np.array([[np.cos(d), 1j * np.sin(d) / N], [1j * N * np.sin(d), np.cos(d)]])
        B, C = M @ np.array([1, ns])
        r = (n0 * B - C) / (n0 * B + C)
        t = 2 * n0 / (n0 * B + C)
        return abs(r) ** 2, (ns / n0) * abs(t) ** 2

    # Rouard: from the substrate up, the reflection coefficient of what lies below each interface.
    def _r_rouard(self, wl):
        idx = [self.n0] + [L["n"] - 1j * L["k"] for L in self.layers] + [self.ns]
        r = (idx[-2] - idx[-1]) / (idx[-2] + idx[-1])
        for j in range(len(self.layers) - 1, -1, -1):
            n_above, n_j = idx[j], idx[j + 1]
            rho = (n_above - n_j) / (n_above + n_j)
            delta = 2 * math.pi * n_j * self.layers[j]["d"] / wl
            ph = np.exp(-2j * delta)
            r = (rho + r * ph) / (1 + rho * r * ph)
        return abs(r) ** 2

    def build(self) -> dict:
        b, pid = self.bench, self.id
        R = np.empty_like(self.wl)
        T = np.empty_like(self.wl)
        R2 = np.empty_like(self.wl)
        for i, w in enumerate(self.wl):
            R[i], T[i] = self._rt_matrix(w)
            R2[i] = self._r_rouard(w)
        gap = float(np.abs(R - R2).max())
        b.note_check(f"{pid}_spectrum", f"{self.title}: reflectance spectrum", gap < 1e-9,
                     "Abelès characteristic matrices, and Rouard's recursion of Fresnel coefficients, at every wavelength",
                     f"{len(self.wl)} wavelengths, {self.wl[0]:.0f}–{self.wl[-1]:.0f} nm, largest gap {gap:.1e}")
        if all(L["k"] == 0 for L in self.layers):
            e = float(np.abs(R + T - 1).max())
            b.note_check(f"{pid}_energy", f"{self.title}: energy conserved", e < 1e-9, "R + T = 1 for lossless layers",
                         f"largest |R + T − 1| = {e:.1e}")
        facts = []
        for (w, claim, unit) in self.claims:
            ra, _ = self._rt_matrix(w)
            rb = self._r_rouard(w)
            k = 100 if unit == "%" else 1
            cid = f"{pid}_R{w:g}".replace(".", "_")
            v = b.twice(cid, f"{self.title}: reflectance at {w:g} nm", ra * k, rb * k, method_a="Abelès matrices",
                        method_b="Rouard's recursion", unit=unit, claim=claim, rel=1e-9, abs_tol=1e-12)
            facts.append({"label": f"R at {w:g} nm", "value": f"{v:.4g} {unit}", "check": cid})
        if self.mirror:
            nH, nL, N, w0 = self.mirror
            y = (self.n0 / self.ns) * (nL / nH) ** (2 * N)  # admittance ratio of (HL)^N on the substrate
            r_formula = ((1 - y) / (1 + y)) ** 2
            ra, _ = self._rt_matrix(w0)
            b.twice(f"{pid}_qw", f"{self.title}: peak reflectance, {N} pairs", ra * 100, r_formula * 100,
                    method_a="the computed spectrum at the design wavelength",
                    method_b="((1 − (n0/ns)(nL/nH)^2N) / (1 + …))²", unit="%", rel=1e-9)
            # The stop band of the endless stack, two ways: where the period's Bloch condition
            # |½ tr(M_H M_L)| = 1 is met (found by bisection), and Δg = (4/π) asin((nH − nL)/(nH + nL)).
            def half_trace(w):
                def m(n):
                    d = 2 * math.pi * n * (w0 / (4 * n)) / w
                    return np.array([[math.cos(d), 1j * math.sin(d) / n], [1j * n * math.sin(d), math.cos(d)]])
                return float(abs(np.trace(m(nH) @ m(nL)).real) / 2)

            def edge(inside, outside):
                for _ in range(100):
                    mid = (inside + outside) / 2
                    if half_trace(mid) > 1:
                        inside = mid
                    else:
                        outside = mid
                return (inside + outside) / 2

            lo_edge, hi_edge = edge(w0, w0 * 0.5), edge(w0, w0 * 1.9)
            bw_meas = hi_edge - lo_edge
            dg = (2 / math.pi) * math.asin((nH - nL) / (nH + nL))
            bw_form = w0 / (1 - dg) - w0 / (1 + dg)
            b.twice(f"{pid}_band", f"{self.title}: stop band of the endless stack", bw_meas, bw_form,
                    method_a="Bloch condition |½ tr M| = 1, by bisection", method_b="(4/π) asin((nH − nL)/(nH + nL)), as wavelengths",
                    unit="nm", rel=1e-6)
            self.band = (lo_edge, hi_edge)
            facts.append({"label": "Peak R", "value": f"{ra * 100:.3f} %", "check": f"{pid}_qw"})
            facts.append({"label": "Stop band", "value": f"{bw_meas:.0f} nm", "check": f"{pid}_band"})
        facts.append({"label": "Layers · total", "value": f"{len(self.layers)} · {sum(L['d'] for L in self.layers):.0f} nm", "check": None})
        data = {"type": "film", "id": pid, "title": self.title, "description": self.description, "n0": self.n0,
                "ns": self.ns, "substrate": self.substrate, "layers": self.layers,
                "wl": self.wl.round(3).tolist(), "R": R.round(6).tolist(), "T": T.round(6).tolist(),
                "R2": R2[::8].round(6).tolist(), "wl2": self.wl[::8].round(3).tolist(), "facts": facts,
                "marks": [w for w, _, _ in self.claims], "band": list(getattr(self, "band", ())) or None}
        b.extras.setdefault("optics", {"items": []})["items"].append(data)
        b.step(f"Ready: {self.title}", force=True)  # live: each result shows as it comes
        csv = "wavelength_nm,R,T\n" + "\n".join(f"{w:.3f},{r:.6f},{t:.6f}" for w, r, t in zip(self.wl, R, T))
        b.write_file(f"{self.title} (spectrum CSV)", f"{pid}_spectrum.csv", lambda p: open(p, "w").write(csv + "\n"))
        return data


# ── ring resonators ─────────────────────────────────────────────────────────


class Ring:
    def __init__(self, bench, id: str, title: str, *, radius_um: float, n_eff: float, n_g: float | None = None,
                 r_self: float = 0.98, loss_db_cm: float = 2.0, wl=(1540.0, 1560.0), points: int = 6001,
                 wl0: float = 1550.0, description: str = ""):
        self.bench, self.id, self.title, self.description = bench, id, title, description
        self.R_um, self.n_eff, self.n_g = radius_um, n_eff, n_g or n_eff
        self.r, self.loss = r_self, loss_db_cm
        self.wl = np.linspace(wl[0], wl[1], points)
        self.wl0 = wl0
        self._claims: dict[str, object] = {}

    @property
    def L_um(self) -> float:
        return 2 * math.pi * self.R_um

    @property
    def a(self) -> float:
        # Field round-trip transmission from the power loss in dB/cm.
        return 10 ** (-self.loss * self.L_um * 1e-4 / 20)

    def _phase(self, wl):
        # n_eff with first-order dispersion, so the group index is n_g.
        n = self.n_eff - (self.n_g - self.n_eff) * (wl - self.wl0) / self.wl0
        return 2 * math.pi * n * self.L_um * 1e3 / wl

    def fsr(self, claim=None) -> None:
        self._claims["fsr"] = claim

    def q(self, claim=None) -> None:
        self._claims["q"] = claim

    def build(self) -> dict:
        b, pid = self.bench, self.id
        a, r = self.a, self.r
        phi = self._phase(self.wl)
        T = (a * a - 2 * r * a * np.cos(phi) + r * r) / (1 - 2 * a * r * np.cos(phi) + (r * a) ** 2)
        # The same, as the field summed over round trips: E = r − κ² a e^{iφ} Σ (r a e^{iφ})^m.
        k2 = 1 - r * r
        z = a * np.exp(1j * phi)
        acc = np.zeros_like(phi, complex)
        term = np.ones_like(phi, complex)
        for _ in range(4000):
            acc += term
            term *= r * z
        E = r - k2 * z * acc
        T2 = np.abs(E) ** 2
        gap = float(np.abs(T - T2).max())
        b.note_check(f"{pid}_spectrum", f"{self.title}: transmission spectrum", gap < 1e-6,
                     "the closed form of the all-pass ring, and the field summed over 4000 round trips",
                     f"{len(self.wl)} wavelengths, largest gap {gap:.1e}")
        # Resonances: the minima.
        mins = [i for i in range(1, len(T) - 1) if T[i] < T[i - 1] and T[i] <= T[i + 1] and T[i] < 0.9 * T.max()]

        def refine(i):
            # A parabola through the three points around the minimum.
            y0, y1, y2 = T[i - 1], T[i], T[i + 1]
            d = (y0 - y2) / (2 * (y0 - 2 * y1 + y2))
            return float(self.wl[i] + d * (self.wl[1] - self.wl[0]))

        res = [refine(i) for i in mins]
        facts = []
        out = {"type": "ring", "id": pid, "title": self.title, "description": self.description, "radius_um": self.R_um,
               "n_eff": self.n_eff, "n_g": self.n_g, "r": r, "a": a, "loss_db_cm": self.loss,
               "wl": self.wl[::3].round(4).tolist(), "T": T[::3].round(6).tolist(),
               "wl2": self.wl[::60].round(4).tolist(), "T2": T2[::60].round(6).tolist(), "resonances": res, "facts": facts}
        if len(res) >= 2:
            centre = min(range(len(res)), key=lambda i: abs(res[i] - self.wl0))
            j = centre + 1 if centre + 1 < len(res) else centre - 1
            fsr_meas = abs(res[j] - res[centre])
            lam = (res[j] + res[centre]) / 2
            fsr_form = lam ** 2 / (self.n_g * self.L_um * 1e3)
            v = b.twice(f"{pid}_fsr", f"{self.title}: free spectral range", fsr_meas, fsr_form,
                        method_a="spacing of two resonances in the spectrum", method_b="λ² / (n_g L)", unit="nm",
                        claim=self._claims.get("fsr"), rel=2e-3)
            facts.append({"label": "FSR", "value": f"{v:.3f} nm", "check": f"{pid}_fsr"})
            # Loaded Q: λ0 / FWHM, the FWHM measured on a fine sweep around the resonance.
            l0 = res[centre]
            ww = np.linspace(l0 - fsr_meas / 8, l0 + fsr_meas / 8, 40001)
            ph = self._phase(ww)
            Tw = (a * a - 2 * r * a * np.cos(ph) + r * r) / (1 - 2 * a * r * np.cos(ph) + (r * a) ** 2)
            half = (Tw.max() + Tw.min()) / 2
            inside = ww[Tw <= half]
            fwhm = float(inside.max() - inside.min())
            q_meas = l0 / fwhm
            q_form = math.pi * self.n_g * self.L_um * 1e3 * math.sqrt(r * a) / (l0 * (1 - r * a))
            qv = b.twice(f"{pid}_q", f"{self.title}: loaded Q", q_meas, q_form, method_a="λ / FWHM measured in the spectrum",
                         method_b="π n_g L √(ra) / (λ (1 − ra))", unit="", claim=self._claims.get("q"), rel=0.01)
            ext = float(-10 * math.log10(max(Tw.min(), 1e-12)))
            ext_form = float(-10 * math.log10(max(((a - r) / (1 - a * r)) ** 2, 1e-12)))
            b.twice(f"{pid}_ext", f"{self.title}: extinction at resonance", ext, ext_form,
                    method_a="the deepest point of the fine sweep", method_b="((a − r)/(1 − ar))² at φ = 2πm", unit="dB", rel=5e-3)
            facts.append({"label": "Loaded Q", "value": f"{qv:,.0f}", "check": f"{pid}_q"})
            facts.append({"label": "Extinction", "value": f"{ext:.1f} dB", "check": f"{pid}_ext"})
            facts.append({"label": "Coupling", "value": "under-coupled" if r > a else "over-coupled" if r < a else "critical", "check": None})
            out["fwhm"] = fwhm
            # Around the resonance, ±6 line widths, finely: what the laser sweep shows.
            zw = np.linspace(l0 - 6 * fwhm, l0 + 6 * fwhm, 481)
            zp = self._phase(zw)
            zT = (a * a - 2 * r * a * np.cos(zp) + r * r) / (1 - 2 * a * r * np.cos(zp) + (r * a) ** 2)
            out["fine"] = {"wl": zw.round(6).tolist(), "T": zT.round(6).tolist(), "l0": l0, "fwhm": fwhm}
        else:
            b.note_check(f"{pid}_fsr", f"{self.title}: free spectral range", False, "two resonances in the sweep",
                         f"{len(res)} resonance(s) found: widen the wavelength range.")
        b.extras.setdefault("optics", {"items": []})["items"].append(out)
        b.step(f"Ready: {self.title}", force=True)  # live: each result shows as it comes
        csv = "wavelength_nm,T\n" + "\n".join(f"{w:.4f},{t:.6f}" for w, t in zip(self.wl, T))
        b.write_file(f"{self.title} (spectrum CSV)", f"{pid}_spectrum.csv", lambda p: open(p, "w").write(csv + "\n"))
        return out
