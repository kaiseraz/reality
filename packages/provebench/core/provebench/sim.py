"""
Simulations over time on the bench: fields, particles and signals that move, each run checked
by a second, independent method.

    from provebench.sim import heat_plate, lennard_jones, oscillator
    heat_plate(bench, "plate", "Cooling plate", n=41, alpha=1.0e-4, size=0.1, t_end=20)
    lennard_jones(bench, "argon", "Argon, 64 atoms", n_side=4, steps=1500)
    oscillator(bench, "spring", "Damped oscillator", m=1, k=40, c=0.8, x0=0.05)

Or put your own run on the bench (frames you computed, and your own checks with bench.twice):

    s = Simulation(bench, "id", "Title")
    s.field(x, y, frames, times, unit="°C")       # a scalar field on a grid, over time
    s.particles(frames, times, box=(L, L, L))     # positions over time
    s.series("Energy", times, values, unit="J")   # a curve under the view, with a time cursor
    s.build()

The ready runs and their second methods:

  heat_plate      explicit finite differences  · the Fourier series of the exact solution
  lennard_jones   velocity Verlet, energy kept · forces by the gradient · by central differences
  oscillator      RK4 of the ODE               · the closed-form solution, and SciPy solve_ivp

Live: heat_plate and lennard_jones take live=bench.live(...) and show the run while it computes
(the frames so far, marked running); the checks come when the run is done.
"""

from __future__ import annotations

import math

import numpy as np


class Simulation:
    def __init__(self, bench, id: str, title: str, description: str = "", time_unit: str = "s"):
        self.bench, self.id, self.title, self.description = bench, id, title, description
        self.data: dict = {"id": id, "title": title, "description": description, "time_unit": time_unit,
                           "series": [], "facts": []}

    def field(self, x, y, frames, times, *, unit: str = "", label: str = "", scale_z: float | None = None,
              colormap: str = "heat") -> None:
        F = np.asarray(frames, float)
        if F.ndim != 3 or F.shape[1:] != (len(y), len(x)):
            raise ValueError("frames must be [time][y][x].")
        lo, hi = float(F.min()), float(F.max())
        self.data["field"] = {
            "x": [round(float(v), 6) for v in x], "y": [round(float(v), 6) for v in y],
            "frames": [[[round(float(v), 4) for v in row] for row in fr] for fr in F],
            "range": [lo, hi], "unit": unit, "label": label, "colormap": colormap,
            "scale_z": scale_z if scale_z is not None else 0.6 * (float(x[-1]) - float(x[0])),
        }
        self._times(times)

    def particles(self, frames, times, *, box=None, radius: float = 0.5, color_by: str = "speed",
                  colors=None, bonds=None) -> None:
        P = np.asarray(frames, float)
        if P.ndim != 3 or P.shape[2] != 3:
            raise ValueError("frames must be [time][particle][xyz].")
        speed = np.zeros(P.shape[:2])
        speed[1:] = np.linalg.norm(np.diff(P, axis=0), axis=2)
        speed[0] = speed[1] if len(P) > 1 else 0
        self.data["particles"] = {
            "frames": [[[round(float(v), 4) for v in p] for p in fr] for fr in P],
            "speed": [[round(float(v), 5) for v in fr] for fr in speed],
            "box": list(box) if box is not None else None, "radius": radius, "color_by": color_by,
            "colors": colors, "bonds": bonds,
        }
        self._times(times)

    def series(self, name: str, times, values, *, unit: str = "", color: str | None = None, group: str = "") -> None:
        self.data["series"].append({"name": name, "t": [round(float(v), 6) for v in times],
                                    "y": [float(f"{v:.6g}") for v in values], "unit": unit, "color": color,
                                    "group": group or unit})

    def fact(self, label: str, value: str, check: str | None = None) -> None:
        self.data["facts"].append({"label": label, "value": value, "check": check})

    def _times(self, times) -> None:
        t = [round(float(v), 6) for v in times]
        if "times" in self.data and len(self.data["times"]) != len(t):
            raise ValueError("Field and particles need the same times.")
        self.data["times"] = t

    def build(self) -> None:
        _put(self.bench, self.data)


def _put(bench, data: dict) -> None:
    """Into the bench's runs, in place of a partial one with the same id."""
    items = bench.extras.setdefault("sim", {"items": []})["items"]
    for i, it in enumerate(items):
        if it["id"] == data["id"]:
            items[i] = data
            return
    items.append(data)


def _show_running(bench, live, sim: "Simulation", note: str) -> None:
    sim.data["running"] = True
    _put(bench, sim.data)
    live.preview(note)


# ── heat in a plate ─────────────────────────────────────────────────────────


def heat_plate(bench, id: str, title: str, *, n: int = 41, size: float = 0.1, alpha: float = 1.0e-4,
               t0: float = 80.0, edge: float = 20.0, t_end: float = 30.0, frames: int = 60,
               claim_centre: float | None = None, live=None, updates: int = 8) -> Simulation:
    """
    A square plate (size m, thermal diffusivity alpha m²/s), uniformly at t0 °C, its edges held
    at `edge` °C from t = 0. Solved by explicit finite differences (FTCS, stable step), and
    checked against the exact solution as a Fourier series: the centre temperature at t_end,
    and the largest difference anywhere.
    """
    h = size / (n - 1)
    dt = 0.2 * h * h / alpha  # FTCS is stable below 0.25 h²/α in 2D
    steps = int(math.ceil(t_end / dt))
    dt = t_end / steps
    u = np.full((n, n), t0, float)
    u[0, :] = u[-1, :] = u[:, 0] = u[:, -1] = edge
    keep = np.unique(np.linspace(0, steps, frames).round().astype(int))
    out, times = [], []
    centre = []
    r = alpha * dt / h / h
    xs0 = np.linspace(0, size, n)
    every = max(2, len(keep) // max(1, updates))
    for s in range(steps + 1):
        if s in keep:
            out.append(u.copy())
            times.append(s * dt)
            if live is not None and len(out) % every == 0 and s < steps:
                part = Simulation(bench, id, title, "Running…")
                part.field(xs0, xs0, out, times, unit="°C", label="Temperature")
                _show_running(bench, live, part, f"{title}: t = {s * dt:.1f} s of {t_end:g} s")
        centre.append((s * dt, u[n // 2, n // 2]))
        if s == steps:
            break
        lap = np.zeros_like(u)
        lap[1:-1, 1:-1] = u[2:, 1:-1] + u[:-2, 1:-1] + u[1:-1, 2:] + u[1:-1, :-2] - 4 * u[1:-1, 1:-1]
        u = u + r * lap

    def exact(x, y, t, terms=61):
        # (t0 − edge) · Σ_odd 16/(π² m n) sin(mπx/L) sin(nπy/L) exp(−α π² (m²+n²) t / L²) + edge
        acc = np.zeros_like(x)
        for m in range(1, terms, 2):
            for k in range(1, terms, 2):
                acc += (16 / (math.pi ** 2 * m * k)) * np.sin(m * math.pi * x / size) * np.sin(k * math.pi * y / size) \
                    * math.exp(-alpha * math.pi ** 2 * (m * m + k * k) * t / size ** 2)
        return edge + (t0 - edge) * acc

    xs = np.linspace(0, size, n)
    X, Y = np.meshgrid(xs, xs)
    ex = exact(X, Y, t_end)
    ex[0, :] = ex[-1, :] = ex[:, 0] = ex[:, -1] = edge
    c_fd, c_ex = float(u[n // 2, n // 2]), float(ex[n // 2, n // 2])
    s = Simulation(bench, id, title, f"{size * 1000:.0f} mm plate, α = {alpha:g} m²/s, from {t0:g} °C with its edges at "
                   f"{edge:g} °C, {steps} time steps of {dt * 1000:.1f} ms on a {n}×{n} grid.")
    bench.twice(f"{id}_centre", f"{title}: centre at t = {t_end:g} s", c_fd, c_ex,
                method_a="explicit finite differences (FTCS)", method_b="Fourier series of the exact solution",
                unit="°C", claim=claim_centre, rel=0.01, abs_tol=0.05)
    err = float(np.abs(u - ex).max())
    bench.note_check(f"{id}_field", f"{title}: whole field against the exact solution", err < 0.5,
                     "largest difference between the finite-difference field and the Fourier series, at every grid point",
                     f"max |FD − exact| = {err:.3f} °C (must be < 0.5 °C)")
    energy = [float(fr[1:-1, 1:-1].mean()) for fr in out]
    mono = all(b <= a + 1e-9 for a, b in zip(energy, energy[1:]))
    bench.note_check(f"{id}_cools", f"{title}: only cools", mono and float(u.max()) <= t0 + 1e-9,
                     "mean interior temperature never rises, no point above the start (maximum principle)",
                     f"{energy[0]:.2f} → {energy[-1]:.2f} °C")
    s.field(xs, xs, out, times, unit="°C", label="Temperature")
    ts = [t for t, _ in centre][:: max(1, len(centre) // 300)]
    s.series("Centre, finite differences", ts, [c for _, c in centre][:: max(1, len(centre) // 300)], unit="°C")
    tt = np.linspace(0, t_end, 60)
    s.series("Centre, exact", tt, [float(exact(np.array(size / 2), np.array(size / 2), t)) if t > 0 else t0 for t in tt],
             unit="°C", color="#f2b766")
    s.fact("Centre at the end", f"{c_fd:.2f} °C", f"{id}_centre")
    s.fact("Largest error", f"{err:.3f} °C", f"{id}_field")
    s.fact("Grid · steps", f"{n}×{n} · {steps}", None)
    s.build()
    return s


# ── Lennard-Jones particles ──────────────────────────────────────────────────


def _lj_forces(pos, L, rc):
    d = pos[:, None, :] - pos[None, :, :]
    d -= L * np.round(d / L)
    r2 = (d ** 2).sum(-1)
    np.fill_diagonal(r2, np.inf)
    mask = r2 < rc * rc
    inv2 = np.where(mask, 1.0 / r2, 0.0)
    inv6 = inv2 ** 3
    f = (24 * inv2 * inv6 * (2 * inv6 - 1))[:, :, None] * d
    shift = 4 * (rc ** -12 - rc ** -6)
    pot = 0.5 * float(np.where(mask, 4 * inv6 * (inv6 - 1) - shift, 0.0).sum())
    return f.sum(1), pot


def _lj_energy(pos, L, rc):
    return _lj_forces(pos, L, rc)[1]


def lennard_jones(bench, id: str, title: str, *, n_side: int = 5, density: float = 0.8, temperature: float = 1.0,
                  dt: float = 0.004, steps: int = 1500, frames: int = 120, seed: int = 3, rc: float = 2.5,
                  live=None, updates: int = 8) -> Simulation:
    """
    Particles with the Lennard-Jones pair potential (reduced units: σ = ε = m = 1) in a periodic
    box, on a simple cubic start with random velocities, run with velocity Verlet. Checked:
    total energy kept (drift under 0.5 %), momentum zero, and the force on every particle by
    the analytic gradient and by central differences of the energy.
    """
    rng = np.random.default_rng(seed)
    N = n_side ** 3
    L = (N / density) ** (1 / 3)
    g = (np.arange(n_side) + 0.5) * L / n_side
    if rc >= L / 2:
        raise ValueError(f"The cutoff {rc} must be under half the box ({L / 2:.2f}); use more particles.")
    pos = np.array([[a, b, c] for a in g for b in g for c in g]) + rng.normal(0, 0.04, (N, 3))
    vel = rng.normal(0, math.sqrt(temperature), (N, 3))
    vel -= vel.mean(0)
    vel *= math.sqrt(3 * (N - 1) * temperature / (vel ** 2).sum())
    f, pot = _lj_forces(pos, L, rc)

    # Forces two ways, at the start.
    h = 1e-6
    fd = np.zeros_like(pos)
    for i in range(N):
        for k in range(3):
            p1 = pos.copy()
            p1[i, k] += h
            p2 = pos.copy()
            p2[i, k] -= h
            fd[i, k] = -(_lj_energy(p1, L, rc) - _lj_energy(p2, L, rc)) / (2 * h)
    ferr = float(np.abs(fd - f).max())
    fmax = float(np.abs(f).max())
    bench.note_check(f"{id}_forces", f"{title}: forces by two methods", ferr < 1e-4 * max(1.0, fmax),
                     "analytic gradient of the pair potential, and central differences of the total energy",
                     f"largest difference {ferr:.2e} (forces up to {fmax:.2f})")

    keep = set(np.unique(np.linspace(0, steps, frames).round().astype(int)).tolist())
    out, times, E, K, U, T = [], [], [], [], [], []
    unwrapped = pos.copy()
    every = max(2, len(keep) // max(1, updates))
    for s in range(steps + 1):
        kin = 0.5 * float((vel ** 2).sum())
        if s in keep:
            out.append(unwrapped.copy())
            times.append(s * dt)
            if live is not None and len(out) % every == 0 and s < steps:
                part = Simulation(bench, id, title, "Running…", time_unit="τ")
                part.particles([p % L for p in out], times, box=(L, L, L), radius=0.32)
                _show_running(bench, live, part, f"{title}: step {s} of {steps}")
        if s % 5 == 0 or s == steps:
            K.append(kin)
            U.append(pot)
            E.append(kin + pot)
            T.append(s * dt)
        if s == steps:
            break
        vel += 0.5 * dt * f
        step = dt * vel
        pos = (pos + step) % L
        unwrapped += step
        f, pot = _lj_forces(pos, L, rc)
        vel += 0.5 * dt * f
    drift = max(abs(e - E[0]) for e in E) / abs(E[0])
    drift_b = float(np.max(np.abs(np.asarray(E) - E[0])) / abs(E[0]))
    bench.note_check(f"{id}_energy", f"{title}: total energy kept", drift < 5e-3 and abs(drift - drift_b) < 1e-12,
                     "largest change of kinetic + potential energy over the run, by Python and by NumPy",
                     f"drift {drift * 100:.3f} % over {steps} steps (must be < 0.5 %)")
    mom = float(np.abs(vel.sum(0)).max())
    bench.note_check(f"{id}_momentum", f"{title}: momentum zero", mom < 1e-9, "sum of the velocities", f"|Σv| = {mom:.1e}")
    # Reported, not checked: one formula, so there is no second method for it.
    t_kin_a = 2 * float(np.mean(K)) / (3 * (N - 1))

    s = Simulation(bench, id, title, f"{N} particles, Lennard-Jones (σ = ε = m = 1), density {density}, box {L:.2f} σ, "
                   f"velocity Verlet with Δt = {dt} τ, {steps} steps.", time_unit="τ")
    # Particles drawn in the box: wrap the unwrapped paths back for display.
    s.particles([p % L for p in out], times, box=(L, L, L), radius=0.32)
    s.series("Kinetic", T, K, unit="ε", color="#f2b766", group="energy")
    s.series("Potential", T, U, unit="ε", color="#72bfff", group="energy")
    s.series("Total", T, E, unit="ε", color="#5fd3a6", group="energy")
    s.fact("Energy drift", f"{drift * 100:.3f} %", f"{id}_energy")
    s.fact("Forces, two ways", f"Δ {ferr:.1e}", f"{id}_forces")
    s.fact("Mean temperature", f"{t_kin_a:.3f} ε/k", None)
    s.build()
    return s


# ── a damped oscillator ──────────────────────────────────────────────────────


def oscillator(bench, id: str, title: str, *, m: float = 1.0, k: float = 40.0, c: float = 0.8, x0: float = 0.05,
               v0: float = 0.0, t_end: float = 10.0, n: int = 2000, claim_period: float | None = None) -> Simulation:
    """A mass on a spring with a damper: RK4, checked against the closed form and SciPy."""
    from scipy.integrate import solve_ivp

    w0 = math.sqrt(k / m)
    z = c / (2 * math.sqrt(k * m))
    if z >= 1:
        raise ValueError("Only the underdamped case (c < 2√(km)) is drawn here.")
    wd = w0 * math.sqrt(1 - z * z)
    dt = t_end / n

    def acc(x, v):
        return -(k * x + c * v) / m

    xs, vs, ts = [x0], [v0], [0.0]
    x, v = x0, v0
    for i in range(n):
        k1x, k1v = v, acc(x, v)
        k2x, k2v = v + 0.5 * dt * k1v, acc(x + 0.5 * dt * k1x, v + 0.5 * dt * k1v)
        k3x, k3v = v + 0.5 * dt * k2v, acc(x + 0.5 * dt * k2x, v + 0.5 * dt * k2v)
        k4x, k4v = v + dt * k3v, acc(x + dt * k3x, v + dt * k3v)
        x += dt * (k1x + 2 * k2x + 2 * k3x + k4x) / 6
        v += dt * (k1v + 2 * k2v + 2 * k3v + k4v) / 6
        xs.append(x)
        vs.append(v)
        ts.append((i + 1) * dt)
    T = np.asarray(ts)
    A = x0
    B = (v0 + z * w0 * x0) / wd
    exact = np.exp(-z * w0 * T) * (A * np.cos(wd * T) + B * np.sin(wd * T))
    sol = solve_ivp(lambda t, y: [y[1], acc(y[0], y[1])], (0, t_end), [x0, v0], t_eval=T, rtol=1e-10, atol=1e-12)
    e1 = float(np.abs(np.asarray(xs) - exact).max())
    e2 = float(np.abs(sol.y[0] - exact).max())
    bench.note_check(f"{id}_path", f"{title}: path against the closed form", max(e1, e2) < 1e-4 * abs(x0),
                     "RK4 and SciPy solve_ivp (DOP853 tolerances), each against x(t) = e^(−ζω₀t)(A cos ω_d t + B sin ω_d t)",
                     f"RK4 off by {e1:.1e} m, SciPy by {e2:.1e} m")
    # The period two ways: from the formula, and from zero crossings of the RK4 path.
    xa = np.asarray(xs)
    cross = [ts[i] - xa[i] * (ts[i + 1] - ts[i]) / (xa[i + 1] - xa[i]) for i in range(n) if xa[i] > 0 >= xa[i + 1]]
    p_num = float(np.mean(np.diff(cross))) if len(cross) > 1 else float("nan")
    bench.twice(f"{id}_period", f"{title}: damped period", 2 * math.pi / wd, p_num, method_a="2π / ω₀√(1−ζ²)",
                method_b="zero crossings of the RK4 path", unit="s", claim=claim_period, rel=1e-5)
    s = Simulation(bench, id, title, f"m = {m:g} kg, k = {k:g} N/m, c = {c:g} N·s/m (ζ = {z:.3f}), x₀ = {x0 * 1000:g} mm.")
    stride = max(1, n // 400)
    s.series("RK4", ts[::stride], xs[::stride], unit="m", color="#72bfff", group="x")
    s.series("Closed form", ts[::stride], exact[::stride], unit="m", color="#f2b766", group="x")
    env = math.hypot(A, B) * np.exp(-z * w0 * T)
    s.series("Envelope", ts[::stride], env[::stride], unit="m", color="#565f89", group="x")
    # A 1-D 'particle' for the 3D view: the mass on its spring, along x.
    keep = np.linspace(0, n, 160).round().astype(int)
    s.particles([[[float(xs[i]) * 20, 0, 0]] for i in keep], [ts[i] for i in keep], radius=0.35, color_by="single")
    s.data["spring"] = {"anchor": [-2.5, 0, 0]}
    s.fact("ζ · ω₀", f"{z:.3f} · {w0:.3f} rad/s", None)
    s.fact("Damped period", f"{2 * math.pi / wd:.4f} s", f"{id}_period")
    s.fact("Error RK4 · SciPy", f"{e1:.1e} · {e2:.1e} m", f"{id}_path")
    s.build()
    return s
