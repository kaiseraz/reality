"""
Circuits and signals on the bench: a netlist, its schematic, and its response, each computed
by the bench's own solver and again by ngspice.

    from provebench.circuit import Circuit
    c = Circuit(bench, "lp", "RC low-pass")
    c.V("V1", "in", "0", ac=1, pulse=(0, 1, 1e-4))     # a source: AC 1 V, and a 0→1 V step at 0.1 ms
    c.R("R1", "in", "out", 1e3)
    c.C("C1", "out", "0", 100e-9)
    c.ac("out", 10, 1e6)                               # a Bode plot of v(out)
    c.tran("out", 5e-3)                                # the step response
    c.cutoff("out", claim=1591.5)                      # the −3 dB frequency, two ways
    c.build()

Two methods for everything, and no number counts unless they agree:

  operating point   modified nodal analysis (NumPy)       · ngspice .op
  AC sweep          MNA with complex admittances          · ngspice .ac   (largest gap in dB)
  transient         MNA, trapezoidal companion models     · ngspice .tran (largest gap in V)
  −3 dB frequency   from the bench's sweep (interpolated) · from ngspice's sweep (and a formula, if given)

Values are in SI units (Ω, F, H, V, A, s, Hz). Node "0" is ground.
"""

from __future__ import annotations

import math
import os
import re
import shutil
import subprocess
import tempfile

import numpy as np

PREFIX = {"T": 1e12, "G": 1e9, "M": 1e6, "k": 1e3, "": 1.0, "m": 1e-3, "u": 1e-6, "µ": 1e-6, "n": 1e-9, "p": 1e-12, "f": 1e-15}


def eng(v: float, unit: str = "") -> str:
    """1500 → 1.5 k, 1e-7 → 100 n."""
    if v == 0:
        return f"0 {unit}".strip()
    for p, f in PREFIX.items():
        if p == "µ":
            continue
        if abs(v) >= f * 0.9999:
            x = v / f
            return f"{x:.4g} {'µ' if p == 'u' else p}{unit}".strip()
    return f"{v:.3g} {unit}".strip()


class Circuit:
    def __init__(self, bench, id: str, title: str, description: str = ""):
        self.bench, self.id, self.title, self.description = bench, id, title, description
        self.parts: list[dict] = []
        self.nodes: list[str] = []
        self.analyses: list[dict] = []
        self._cut: list[tuple] = []

    # ── the netlist ────────────────────────────────────────────────────────
    def _add(self, kind: str, name: str, a: str, b: str, value: float, **kw) -> None:
        if any(p["name"] == name for p in self.parts):
            raise ValueError(f'There is already a part "{name}".')
        if kind in "RLC" and not value > 0:
            raise ValueError(f"{name}: the value must be positive.")
        for n in (a, b):
            if n != "0" and n not in self.nodes:
                self.nodes.append(n)
        self.parts.append({"kind": kind, "name": name, "a": a, "b": b, "value": float(value), **kw})

    def R(self, name, a, b, ohm):
        self._add("R", name, a, b, ohm)

    def C(self, name, a, b, farad):
        self._add("C", name, a, b, farad)

    def L(self, name, a, b, henry):
        self._add("L", name, a, b, henry)

    def V(self, name, a, b, dc: float = 0.0, *, ac: float = 0.0, pulse: tuple | None = None, sine: tuple | None = None):
        """A voltage source from a (+) to b (−). pulse=(v0, v1, delay) is a step; sine=(offset, amplitude, f)."""
        self._add("V", name, a, b, dc, ac=ac, pulse=pulse, sine=sine)

    def I(self, name, a, b, dc: float = 0.0, *, ac: float = 0.0):
        """A current source pushing current from a through itself to b."""
        self._add("I", name, a, b, dc, ac=ac)

    # ── the bench's own solver ─────────────────────────────────────────────
    def _index(self):
        ni = {n: i for i, n in enumerate(self.nodes)}
        extra = [p for p in self.parts if p["kind"] in ("V", "L")]
        return ni, {p["name"]: len(self.nodes) + k for k, p in enumerate(extra)}, len(self.nodes) + len(extra)

    def _stamp(self, s: complex | None, *, src: str = "dc", t: float = 0.0, dt: float | None = None, prev=None):
        """The MNA system at complex frequency s (AC), or DC (s None), or one trapezoidal step (dt)."""
        ni, xi, n = self._index()
        cplx = s is not None
        A = np.zeros((n, n), complex if cplx else float)
        z = np.zeros(n, complex if cplx else float)

        def g(a, b, y):
            ia, ib = ni.get(a), ni.get(b)
            if ia is not None:
                A[ia, ia] += y
            if ib is not None:
                A[ib, ib] += y
            if ia is not None and ib is not None:
                A[ia, ib] -= y
                A[ib, ia] -= y

        def inj(a, b, cur):  # current cur flowing from a through the part to b
            if ni.get(a) is not None:
                z[ni[a]] -= cur
            if ni.get(b) is not None:
                z[ni[b]] += cur

        for p in self.parts:
            k, a, b, v = p["kind"], p["a"], p["b"], p["value"]
            ia, ib = ni.get(a), ni.get(b)
            if k == "R":
                g(a, b, 1 / v)
            elif k == "C":
                if cplx:
                    g(a, b, s * v)
                elif dt is not None:
                    # Trapezoidal: i = (2C/dt)(v − v_prev) − i_prev.
                    gc = 2 * v / dt
                    vp, ip = prev["v"](a, b), prev["iC"][p["name"]]
                    g(a, b, gc)
                    inj(a, b, -(gc * vp + ip))
            elif k in ("V", "L"):
                r = xi[p["name"]]
                if ia is not None:
                    A[ia, r] += 1
                    A[r, ia] += 1
                if ib is not None:
                    A[ib, r] -= 1
                    A[r, ib] -= 1
                if k == "L":
                    if cplx:
                        A[r, r] -= s * v
                    elif dt is not None:
                        # Trapezoidal: v = (2L/dt)(i − i_prev) − v_prev.
                        A[r, r] -= 2 * v / dt
                        z[r] = -(2 * v / dt) * prev["x"][r] - prev["v"](a, b)
                else:
                    z[r] = p.get("ac", 0.0) if src == "ac" else self._vsrc(p, t)
            elif k == "I":
                cur = p.get("ac", 0.0) if src == "ac" else v
                inj(a, b, cur)
        return A, z, ni, xi

    rise = 1e-12

    def _vsrc(self, p, t):
        if p.get("pulse"):
            v0, v1, d = p["pulse"][:3]
            if t < d:
                return v0
            return v1 if t >= d + self.rise else v0 + (v1 - v0) * (t - d) / self.rise
        if p.get("sine"):
            off, amp, f = p["sine"][:3]
            return off + amp * math.sin(2 * math.pi * f * t)
        return p["value"]

    def _solve_op(self) -> dict:
        A, z, ni, xi = self._stamp(None, src="dc", t=-1)
        # Capacitors open, inductors shorted (their row: v_a − v_b = 0) at DC.
        x = np.linalg.solve(A + np.eye(len(z)) * 1e-15, z)
        return {n: float(x[i]) for n, i in ni.items()}

    def _solve_ac(self, node: str, freqs) -> np.ndarray:
        out = []
        for f in freqs:
            A, z, ni, _ = self._stamp(2j * math.pi * f, src="ac")
            x = np.linalg.solve(A, z)
            out.append(x[ni[node]])
        return np.asarray(out)

    def _solve_tran(self, node: str, t_stop: float, dt: float) -> tuple[np.ndarray, np.ndarray]:
        # Start from the operating point with every source at its t = 0⁻ value.
        A, z, ni, xi = self._stamp(None, src="dc", t=-1)
        x = np.linalg.solve(A + np.eye(len(z)) * 1e-15, z)

        def volt(xv):
            return lambda a, b: (xv[ni[a]] if a in ni else 0.0) - (xv[ni[b]] if b in ni else 0.0)

        iC = {p["name"]: 0.0 for p in self.parts if p["kind"] == "C"}
        ts, vs = [0.0], [float(x[ni[node]])]
        steps = int(round(t_stop / dt))
        for k in range(1, steps + 1):
            t = k * dt
            prev = {"v": volt(x), "iC": iC, "x": x}
            A, z, _, _ = self._stamp(None, src="tran", t=t, dt=dt, prev=prev)
            xn = np.linalg.solve(A, z)
            vn = volt(xn)
            iC = {p["name"]: (2 * p["value"] / dt) * (vn(p["a"], p["b"]) - prev["v"](p["a"], p["b"])) - iC[p["name"]]
                  for p in self.parts if p["kind"] == "C"}
            x = xn
            ts.append(t)
            vs.append(float(x[ni[node]]))
        return np.asarray(ts), np.asarray(vs)

    # ── ngspice ────────────────────────────────────────────────────────────
    def netlist(self) -> str:
        lines = [f"* {self.title}"]
        for p in self.parts:
            k, n = p["kind"], p["name"]
            name = n if n.upper().startswith(k) else k + n
            if k in "RLC":
                lines.append(f"{name} {p['a']} {p['b']} {p['value']:.9g}")
            elif k == "V":
                spec = f"DC {p['value']:.9g}"
                if p.get("pulse"):
                    v0, v1, d = p["pulse"][:3]
                    spec = f"DC {v0:.9g} PULSE({v0:.9g} {v1:.9g} {d:.9g} {self.rise:.9g} {self.rise:.9g} 1e3 2e3)"
                if p.get("sine"):
                    off, amp, f = p["sine"][:3]
                    spec = f"DC {off:.9g} SIN({off:.9g} {amp:.9g} {f:.9g})"
                if p.get("ac"):
                    spec += f" AC {p['ac']:.9g}"
                lines.append(f"{name} {p['a']} {p['b']} {spec}")
            elif k == "I":
                lines.append(f"{name} {p['a']} {p['b']} DC {p['value']:.9g}" + (f" AC {p['ac']:.9g}" if p.get("ac") else ""))
        return "\n".join(lines)

    def _spice(self, analysis: str, node: str) -> np.ndarray | None:
        exe = shutil.which("ngspice")
        if not exe:
            return None
        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, "out.txt")
            deck = f"{self.netlist()}\n.options numdgt=12\n.control\nset wr_singlescale\nset wr_vecnames\n{analysis}\n" \
                   f"wrdata {out} {node}\n.endc\n.end\n"
            path = os.path.join(d, "c.cir")
            open(path, "w").write(deck)
            subprocess.run([exe, "-b", path], capture_output=True, text=True, timeout=120, cwd=d)
            if not os.path.exists(out):
                return None
            rows = [ln.split() for ln in open(out).read().strip().splitlines()[1:]]
            return np.array([[float(v) for v in r] for r in rows if r and re.match(r"^[-+0-9.eE]+$", r[0])])

    # ── analyses ───────────────────────────────────────────────────────────
    def ac(self, node: str, f_start: float, f_stop: float, points_per_decade: int = 40) -> None:
        self.analyses.append({"type": "ac", "node": node, "f": (f_start, f_stop), "ppd": points_per_decade})

    def tran(self, node: str, t_stop: float, steps: int = 2000) -> None:
        self.analyses.append({"type": "tran", "node": node, "t_stop": t_stop, "steps": steps})

    def cutoff(self, node: str, *, claim: float | None = None, formula: float | None = None, below: float = 20 * math.log10(math.sqrt(2))) -> None:
        """The frequency where v(node) falls `below` dB (half the power) under its gain far below the sweep."""
        self._cut.append((node, claim, formula, below))

    def build(self) -> dict:
        b, pid = self.bench, self.id
        result: dict = {"id": pid, "title": self.title, "description": self.description, "nodes": self.nodes,
                        "parts": [{**p, "label": eng(p["value"], {"R": "Ω", "C": "F", "L": "H", "V": "V", "I": "A"}[p["kind"]])}
                                  for p in self.parts],
                        "netlist": self.netlist(), "op": None, "ac": [], "tran": [], "facts": []}
        spice_ok = shutil.which("ngspice") is not None
        if not spice_ok:
            b.note_check(f"{pid}_spice", f"{self.title}: ngspice", False, "ngspice on the PATH",
                         "ngspice is not installed: nothing here is checked a second time")

        # Operating point.
        op = self._solve_op()
        result["op"] = op
        spice_op = {}
        if spice_ok:
            for n in self.nodes:
                r = self._spice("op", f"v({n})")
                if r is not None and len(r):
                    spice_op[n] = float(r[0][-1])
            gap = max((abs(op[n] - spice_op[n]) for n in spice_op), default=float("nan"))
            b.note_check(f"{pid}_op", f"{self.title}: operating point", len(spice_op) == len(self.nodes) and gap < 1e-6,
                         "modified nodal analysis (NumPy), and ngspice .op",
                         ", ".join(f"v({n}) = {op[n]:.4g} V" for n in self.nodes[:5]) + f" · largest gap {gap:.1e} V")

        for an in self.analyses:
            node = an["node"]
            if an["type"] == "ac":
                f0, f1 = an["f"]
                dec = math.log10(f1 / f0)
                freqs = np.logspace(math.log10(f0), math.log10(f1), int(round(dec * an["ppd"])) + 1)
                H = self._solve_ac(node, freqs)
                db = 20 * np.log10(np.abs(H))
                ph = np.degrees(np.unwrap(np.angle(H)))
                entry = {"node": node, "f": freqs.tolist(), "db": db.round(5).tolist(), "phase": ph.round(4).tolist()}
                if spice_ok:
                    r = self._spice(f"ac dec {an['ppd']} {f0:.9g} {f1:.9g}", f"vdb({node}) vp({node})")
                    if r is not None and len(r):
                        sf, sdb = r[:, 0], r[:, 1]
                        sph = np.degrees(np.unwrap(r[:, 3] if r.shape[1] > 3 else r[:, 2]))
                        mine = np.interp(np.log10(sf), np.log10(freqs), db)
                        gap = float(np.abs(mine - sdb).max())
                        entry["spice"] = {"f": sf.tolist(), "db": sdb.round(5).tolist(), "phase": sph.round(4).tolist()}
                        b.note_check(f"{pid}_ac_{node}", f"{self.title}: frequency response of v({node})", gap < 0.01,
                                     "MNA with complex admittances, and ngspice .ac, compared point by point",
                                     f"{len(sf)} frequencies from {eng(f0, 'Hz')} to {eng(f1, 'Hz')}, largest gap {gap:.4f} dB (must be < 0.01 dB)")
                        entry["gap_db"] = gap
                result["ac"].append(entry)
                for (cn, claim, formula, below) in self._cut:
                    if cn != node:
                        continue
                    f_ref = f0 / 1000
                    level = 20 * math.log10(abs(self._solve_ac(node, [f_ref])[0])) - below
                    guess = _crossing(freqs, db, level)
                    fa = float("nan")
                    if guess == guess:
                        lo, hi = guess / 1.1, guess * 1.1
                        dbf = lambda f: 20 * math.log10(abs(self._solve_ac(node, [f])[0]))
                        sign = dbf(lo) - level
                        for _ in range(80):
                            mid = math.sqrt(lo * hi)
                            if (dbf(mid) - level) * sign > 0:
                                lo = mid
                            else:
                                hi = mid
                        fa = math.sqrt(lo * hi)
                    fb = float("nan")
                    if spice_ok and guess == guess:
                        r = self._spice(f"ac lin 801 {guess * 0.98:.12g} {guess * 1.02:.12g}", f"vdb({node})")
                        if r is not None and len(r):
                            ref = self._spice(f"ac lin 1 {f_ref:.12g} {f_ref:.12g}", f"vdb({node})")
                            if ref is not None and len(ref):
                                fb = _crossing_lin(r[:, 0], r[:, 1], float(ref[0][1]) - below)
                    v = b.twice(f"{pid}_fc_{node}", f"{self.title}: −{below:.3g} dB frequency", fa, fb,
                                method_a="bisection on the bench's own solver", method_b="ngspice, 801 points around it",
                                unit="Hz", claim=claim, rel=1e-5)
                    if formula is not None:
                        b.twice(f"{pid}_fcf_{node}", f"{self.title}: −{below:.3g} dB frequency against the formula", fa, formula,
                                method_a="the bench's solver", method_b="the textbook formula", unit="Hz", rel=1e-4)
                    entry["cutoff"] = v
                    result["facts"].append({"label": f"−{below:.3g} dB at", "value": eng(v, "Hz"), "check": f"{pid}_fc_{node}"})
            else:
                dt = an["t_stop"] / an["steps"]
                # A step rises over four of the bench's time steps, in both solvers alike.
                self.rise = 4 * dt
                ts, vs = self._solve_tran(node, an["t_stop"], dt)
                entry = {"node": node, "t": ts[:: max(1, len(ts) // 600)].tolist(), "v": vs[:: max(1, len(ts) // 600)].round(6).tolist()}
                if spice_ok:
                    r = self._spice(f"tran {dt / 4:.9g} {an['t_stop']:.9g} 0 {dt / 4:.9g}", f"v({node})")
                    if r is not None and len(r):
                        st, sv = r[:, 0], r[:, 1]
                        mine = np.interp(st, ts, vs)
                        span = float(max(vs.max() - vs.min(), 1e-12))
                        gap = float(np.abs(mine - sv).max())
                        entry["spice"] = {"t": st[:: max(1, len(st) // 600)].tolist(), "v": sv[:: max(1, len(st) // 600)].round(6).tolist()}
                        b.note_check(f"{pid}_tran_{node}", f"{self.title}: transient of v({node})", gap < 0.01 * span,
                                     "MNA with trapezoidal companion models, and ngspice .tran, compared in time",
                                     f"{an['steps']} steps to {eng(an['t_stop'], 's')}, largest gap {gap:.2e} V "
                                     f"({100 * gap / span:.2f} % of the swing, must be < 1 %)")
                        entry["gap_v"] = gap
                result["tran"].append(entry)
                self.rise = 1e-12
        swept = {an["node"] for an in self.analyses if an["type"] == "ac"}
        for (cn, claim, _, below) in self._cut:
            if cn not in swept:
                b.note_check(f"{pid}_fc_{cn}", f"{self.title}: −{below:.3g} dB frequency of v({cn})", False,
                             "needs an AC sweep of the node", f"No ac() on v({cn}), so the claim {claim} was not checked.")
        b.extras.setdefault("circuit", {"items": []})["items"].append(result)
        b.step(f"Ready: {self.title}", force=True)  # live: each result shows as it comes
        net = self.netlist() + "\n.end\n"
        b.write_file(f"{self.title} (SPICE netlist)", f"{pid}.cir", lambda path: open(path, "w").write(net))
        return result



def _crossing_lin(f, db, level) -> float:
    for i in range(1, len(f)):
        if (db[i - 1] - level) * (db[i] - level) <= 0 and db[i] != db[i - 1]:
            return float(f[i - 1] + (level - db[i - 1]) / (db[i] - db[i - 1]) * (f[i] - f[i - 1]))
    return float("nan")


def _crossing(f, db, level) -> float:
    f = np.asarray(f, float)
    db = np.asarray(db, float)
    for i in range(1, len(f)):
        if (db[i - 1] - level) * (db[i] - level) <= 0 and db[i] != db[i - 1]:
            u = (level - db[i - 1]) / (db[i] - db[i - 1])
            return float(10 ** (math.log10(f[i - 1]) + u * (math.log10(f[i]) - math.log10(f[i - 1]))))
    return float("nan")
