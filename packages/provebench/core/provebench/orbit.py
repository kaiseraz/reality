"""
Orbits on the bench: satellites from their elements, propagated twice.

    from provebench.orbit import Orbits
    o = Orbits(bench, "leo", "Constellation")                 # Earth by default
    o.satellite("ISS", a_km=6778, e=0.0005, i_deg=51.6, raan_deg=0, argp_deg=0, nu_deg=0)
    o.period("ISS", claim=92.6)                                # minutes
    o.hohmann(6778, 42164, claim_dv=3.9)                       # km/s, LEO to GEO
    o.build(hours=6)

  position over time   Kepler's equation (Newton on E)   · numerical two-body integration (SciPy DOP853)
  period               2π √(a³/μ)                        · time between periapsis passes of the integrated path
  perigee speed        vis-viva √(μ (2/r − 1/a))         · fastest speed on the integrated path
  energy, h            constant along the integrated path (largest relative change)
  Hohmann Δv           vis-viva at both ends             · the integrated transfer ellipse reaching the target radius
"""

from __future__ import annotations

import math

import numpy as np

BODIES = {
    "Earth": {"mu": 398600.4418, "radius": 6378.137, "color": "#3b7dd8", "day_s": 86164.0905},
    "Moon": {"mu": 4902.800, "radius": 1737.4, "color": "#9a9a9a", "day_s": 2360591.5},
    "Mars": {"mu": 42828.37, "radius": 3396.2, "color": "#c1440e", "day_s": 88642.66},
}


def _kepler_state(mu, a, e, i, raan, argp, nu0, t):
    """Position at time t (s) from elements, by Kepler's equation."""
    n = math.sqrt(mu / a ** 3)
    E0 = 2 * math.atan2(math.sqrt(1 - e) * math.sin(nu0 / 2), math.sqrt(1 + e) * math.cos(nu0 / 2))
    M = E0 - e * math.sin(E0) + n * t
    E = M
    for _ in range(50):
        d = (E - e * math.sin(E) - M) / (1 - e * math.cos(E))
        E -= d
        if abs(d) < 1e-14:
            break
    nu = 2 * math.atan2(math.sqrt(1 + e) * math.sin(E / 2), math.sqrt(1 - e) * math.cos(E / 2))
    r = a * (1 - e * math.cos(E))
    return _rotate(np.array([r * math.cos(nu), r * math.sin(nu), 0.0]), i, raan, argp)


def _rotate(v, i, raan, argp):
    cO, sO, ci, si, cw, sw = math.cos(raan), math.sin(raan), math.cos(i), math.sin(i), math.cos(argp), math.sin(argp)
    R = np.array([[cO * cw - sO * sw * ci, -cO * sw - sO * cw * ci, sO * si],
                  [sO * cw + cO * sw * ci, -sO * sw + cO * cw * ci, -cO * si],
                  [sw * si, cw * si, ci]])
    return R @ v


def _initial(mu, a, e, i, raan, argp, nu0):
    p = a * (1 - e * e)
    r = p / (1 + e * math.cos(nu0))
    rv = np.array([r * math.cos(nu0), r * math.sin(nu0), 0.0])
    vv = math.sqrt(mu / p) * np.array([-math.sin(nu0), e + math.cos(nu0), 0.0])
    return _rotate(rv, i, raan, argp), _rotate(vv, i, raan, argp)


class Orbits:
    def __init__(self, bench, id: str, title: str, body: str = "Earth", description: str = ""):
        self.bench, self.id, self.title, self.description = bench, id, title, description
        self.body = body
        self.mu = BODIES[body]["mu"]
        self.sats: list[dict] = []
        self.transfers: list[dict] = []

    def satellite(self, name, *, a_km, e=0.0, i_deg=0.0, raan_deg=0.0, argp_deg=0.0, nu_deg=0.0, color=None):
        rb = BODIES[self.body]["radius"]
        if a_km * (1 - e) <= rb:
            raise ValueError(f"{name}: periapsis {a_km * (1 - e):.0f} km is inside {self.body} ({rb:.0f} km).")
        if not 0 <= e < 1:
            raise ValueError(f"{name}: only closed orbits (0 ≤ e < 1).")
        self.sats.append({"name": name, "a": a_km, "e": e, "i": math.radians(i_deg), "raan": math.radians(raan_deg),
                          "argp": math.radians(argp_deg), "nu": math.radians(nu_deg), "color": color, "claims": {}})
        return self

    def _sat(self, name):
        for s in self.sats:
            if s["name"] == name:
                return s
        raise ValueError(f'No satellite "{name}".')

    def period(self, name, claim=None):
        self._sat(name)["claims"]["period"] = claim

    def perigee_speed(self, name, claim=None):
        self._sat(name)["claims"]["vp"] = claim

    def hohmann(self, r1_km, r2_km, *, claim_dv=None, name="Hohmann transfer"):
        self.transfers.append({"r1": r1_km, "r2": r2_km, "claim": claim_dv, "name": name})

    def build(self, hours: float = 3.0, frames: int = 240) -> dict:
        from scipy.integrate import solve_ivp

        b, pid, mu = self.bench, self.id, self.mu
        rb = BODIES[self.body]["radius"]

        def rhs(t, y):
            r = y[:3]
            return np.concatenate([y[3:], -mu * r / np.linalg.norm(r) ** 3])

        T_all = hours * 3600
        ts = np.linspace(0, T_all, frames)
        out_sats = []
        for k, s in enumerate(self.sats):
            a, e = s["a"], s["e"]
            T = 2 * math.pi * math.sqrt(a ** 3 / mu)
            r0, v0 = _initial(mu, a, e, s["i"], s["raan"], s["argp"], s["nu"])
            span = max(T_all, 2.2 * T)
            dense = np.linspace(0, span, 4000)
            sol = solve_ivp(rhs, (0, span), np.concatenate([r0, v0]), method="DOP853", rtol=1e-11, atol=1e-9, t_eval=dense)
            Y = sol.y.T
            kep = np.array([_kepler_state(mu, a, e, s["i"], s["raan"], s["argp"], s["nu"], t) for t in dense])
            gap = float(np.linalg.norm(Y[:, :3] - kep, axis=1).max())
            sid = f"{pid}_{k}"
            b.note_check(f"{sid}_path", f"{s['name']}: position over time", gap < 0.05,
                         "Kepler's equation, and numerical two-body integration (SciPy DOP853)",
                         f"over {span / 3600:.1f} h, largest distance between the two {gap * 1000:.1f} m (must be < 50 m)")
            rr = np.linalg.norm(Y[:, :3], axis=1)
            vv = np.linalg.norm(Y[:, 3:], axis=1)
            energy = vv ** 2 / 2 - mu / rr
            h = np.linalg.norm(np.cross(Y[:, :3], Y[:, 3:]), axis=1)
            de = float(np.abs(energy / energy[0] - 1).max())
            dh = float(np.abs(h / h[0] - 1).max())
            b.note_check(f"{sid}_const", f"{s['name']}: energy and angular momentum kept", de < 1e-7 and dh < 1e-7,
                         "specific energy v²/2 − μ/r and |r × v| along the integrated path",
                         f"largest change {de:.1e} (energy), {dh:.1e} (angular momentum)")
            # The period from the integrated path: times the satellite crosses its start plane-angle again.
            if e > 1e-3:
                # Periapsis passes: minima of r, refined by a parabola.
                idx = [j for j in range(1, len(rr) - 1) if rr[j] < rr[j - 1] and rr[j] <= rr[j + 1]]
                tp = []
                for j in idx:
                    y0, y1, y2 = rr[j - 1], rr[j], rr[j + 1]
                    tp.append(dense[j] + (y0 - y2) / (2 * (y0 - 2 * y1 + y2)) * (dense[1] - dense[0]))
                T_num = float(np.mean(np.diff(tp))) if len(tp) > 1 else float("nan")
                how = "time between periapsis passes of the integrated path"
            else:
                # Near-circular: the angle swept, unwrapped, against time.
                nrm = np.cross(r0, v0)
                e1 = r0 / np.linalg.norm(r0)
                e2 = np.cross(nrm / np.linalg.norm(nrm), e1)
                ang = np.unwrap(np.arctan2(Y[:, :3] @ e2, Y[:, :3] @ e1))
                # The time the path takes to sweep a full turn, interpolated (angle grows monotonically).
                ang = ang * np.sign(ang[-1] - ang[0])
                T_num = float(np.interp(ang[0] + 2 * math.pi, ang, dense))
                how = "time to sweep a full turn on the integrated path"
            Tm = b.twice(f"{sid}_T", f"{s['name']}: orbital period", T / 60, T_num / 60, method_a="2π √(a³/μ)",
                         method_b=how, unit="min", claim=s["claims"].get("period"), rel=2e-6)
            vp_a = math.sqrt(mu * (2 / (a * (1 - e)) - 1 / a))
            vp_b = float(vv.max())
            b.twice(f"{sid}_vp", f"{s['name']}: speed at periapsis", vp_a, vp_b, method_a="vis-viva",
                    method_b="fastest speed on the integrated path", unit="km/s", claim=s["claims"].get("vp"),
                    rel=1e-5 if e > 1e-3 else 1e-6)
            sol2 = solve_ivp(rhs, (0, T_all), np.concatenate([r0, v0]), method="DOP853", rtol=1e-11, atol=1e-9, t_eval=ts)
            ring = np.array([_kepler_state(mu, a, e, s["i"], s["raan"], s["argp"], s["nu"], t) for t in np.linspace(0, T, 241)])
            out_sats.append({"name": s["name"], "a": a, "e": e, "i_deg": math.degrees(s["i"]), "color": s["color"],
                             "period_min": Tm, "perigee_km": a * (1 - e) - rb, "apogee_km": a * (1 + e) - rb,
                             "path": (sol2.y[:3].T / 1000).round(5).tolist(), "orbit": (ring / 1000).round(5).tolist(),
                             "checks": [f"{sid}_path", f"{sid}_T", f"{sid}_vp", f"{sid}_const"]})
        out_tr = []
        for k, tr in enumerate(self.transfers):
            r1, r2 = tr["r1"], tr["r2"]
            at = (r1 + r2) / 2
            v1, v2 = math.sqrt(mu / r1), math.sqrt(mu / r2)
            vp, va = math.sqrt(mu * (2 / r1 - 1 / at)), math.sqrt(mu * (2 / r2 - 1 / at))
            dv = (vp - v1) + (v2 - va)
            # The burn applied to an integrated circular orbit: does the coast reach r2, after half a transfer period?
            tt = math.pi * math.sqrt(at ** 3 / mu)
            sol = solve_ivp(rhs, (0, tt), [r1, 0, 0, 0, vp, 0], method="DOP853", rtol=1e-12, atol=1e-10, dense_output=True)
            rf = float(np.linalg.norm(sol.y[:3, -1]))
            vf = float(np.linalg.norm(sol.y[3:, -1]))
            dv_b = (vp - v1) + (v2 - vf)
            tid = f"{pid}_h{k}"
            b.twice(f"{tid}_r", f"{tr['name']}: reaches the target orbit", rf, r2, method_a="the integrated coast after the first burn",
                    method_b="the target radius", unit="km", rel=1e-7)
            v = b.twice(f"{tid}_dv", f"{tr['name']}: total Δv", dv, dv_b, method_a="vis-viva at both ends",
                        method_b="first burn, then the speed the integrated coast arrives with", unit="km/s", claim=tr["claim"], rel=1e-7)
            pts = sol.sol(np.linspace(0, tt, 121))[:3].T / 1000
            out_tr.append({"name": tr["name"], "r1": r1, "r2": r2, "dv": v, "tof_h": tt / 3600, "path": pts.round(5).tolist(),
                           "checks": [f"{tid}_dv", f"{tid}_r"]})
        data = {"id": pid, "title": self.title, "description": self.description, "body": self.body,
                "radius": rb / 1000, "color": BODIES[self.body]["color"], "day_s": BODIES[self.body]["day_s"],
                "times": ts.round(2).tolist(), "satellites": out_sats, "transfers": out_tr, "unit": "1000 km"}
        b.extras.setdefault("orbit", {"items": []})["items"].append(data)
        b.step(f"Ready: {self.title}", force=True)  # live: each result shows as it comes
        return data
