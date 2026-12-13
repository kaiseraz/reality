"""
Molecules and crystals on the bench, every number computed twice.

    from provebench.molecule import Molecule, Crystal
    m = Molecule(bench, "aspirin", "Aspirin", smiles="CC(=O)Oc1ccccc1C(=O)O")   # RDKit embeds 3D
    m.formula("C9H8O4"); m.mass(180.16)
    m.bond("C1", "O2", claim=1.21); m.angle("C1", "O2", "C3"); m.dihedral(...)
    m.build()

    x = Crystal.diamond(bench, "si", "Silicon", "Si", a=5.431)
    x.volume(claim=160.2); x.density(claim=2.33); x.nearest("Si", "Si", claim=2.35); x.build()

Atoms are named by element and order ("C1", "O2", "H5"), or given by index. Geometry is in
ångström. What is computed, and how, twice:

  bond length, distance   numpy vector norm            · math.dist on the plain coordinates
  angle                   arccos of the dot product    · atan2(|a×b|, a·b)
  dihedral                atan2 (Blondel–Karplus)      · signed angle between projected planes
  formula                 counted atoms (Hill order)   · RDKit CalcMolFormula (or the counts again)
  molar mass              atoms × IUPAC weights        · RDKit MolWt (or formula × weights)
  principal moments       numpy eigh of the tensor     · closed-form roots of its characteristic cubic
  bonds                   from the chemistry (RDKit)   · from distances and covalent radii
  cell volume             det of the lattice vectors   · abc·√(1−cos²α−cos²β−cos²γ+2cosαcosβcosγ)
  density                 mass of the cell / volume    · formula units × formula mass / volume
  nearest neighbours      brute force over images      · SciPy k-d tree on a supercell
"""

from __future__ import annotations

import math
import re

import numpy as np

AVOGADRO = 6.02214076e23

# Symbol: (Z, standard atomic weight (IUPAC 2021, abridged), covalent radius Å (Cordero 2008), colour (Jmol)).
ELEMENTS: dict[str, tuple[int, float, float, str]] = {
    "H": (1, 1.008, 0.31, "#ffffff"), "He": (2, 4.0026, 0.28, "#d9ffff"), "Li": (3, 6.94, 1.28, "#cc80ff"),
    "Be": (4, 9.0122, 0.96, "#c2ff00"), "B": (5, 10.81, 0.84, "#ffb5b5"), "C": (6, 12.011, 0.76, "#909090"),
    "N": (7, 14.007, 0.71, "#3050f8"), "O": (8, 15.999, 0.66, "#ff0d0d"), "F": (9, 18.998, 0.57, "#90e050"),
    "Ne": (10, 20.180, 0.58, "#b3e3f5"), "Na": (11, 22.990, 1.66, "#ab5cf2"), "Mg": (12, 24.305, 1.41, "#8aff00"),
    "Al": (13, 26.982, 1.21, "#bfa6a6"), "Si": (14, 28.085, 1.11, "#f0c8a0"), "P": (15, 30.974, 1.07, "#ff8000"),
    "S": (16, 32.06, 1.05, "#ffff30"), "Cl": (17, 35.45, 1.02, "#1ff01f"), "Ar": (18, 39.95, 1.06, "#80d1e3"),
    "K": (19, 39.098, 2.03, "#8f40d4"), "Ca": (20, 40.078, 1.76, "#3dff00"), "Ti": (22, 47.867, 1.60, "#bfc2c7"),
    "Cr": (24, 51.996, 1.39, "#8a99c7"), "Mn": (25, 54.938, 1.39, "#9c7ac7"), "Fe": (26, 55.845, 1.32, "#e06633"),
    "Co": (27, 58.933, 1.26, "#f090a0"), "Ni": (28, 58.693, 1.24, "#50d050"), "Cu": (29, 63.546, 1.32, "#c88033"),
    "Zn": (30, 65.38, 1.22, "#7d80b0"), "Ga": (31, 69.723, 1.22, "#c28f8f"), "Ge": (32, 72.630, 1.20, "#668f8f"),
    "As": (33, 74.922, 1.19, "#bd80e3"), "Se": (34, 78.971, 1.20, "#ffa100"), "Br": (35, 79.904, 1.20, "#a62929"),
    "Sr": (38, 87.62, 1.95, "#00ff00"), "Zr": (40, 91.224, 1.75, "#94e0e0"), "Ag": (47, 107.87, 1.45, "#c0c0c0"),
    "Sn": (50, 118.71, 1.39, "#668080"), "I": (53, 126.90, 1.39, "#940094"), "Ba": (56, 137.33, 2.15, "#00c900"),
    "Pt": (78, 195.08, 1.36, "#d0d0e0"), "Au": (79, 196.97, 1.36, "#ffd123"), "Pb": (82, 207.2, 1.46, "#575961"),
}


def _el(sym: str) -> tuple[int, float, float, str]:
    if sym not in ELEMENTS:
        raise ValueError(f'Unknown element "{sym}".')
    return ELEMENTS[sym]


def hill(counts: dict[str, int]) -> str:
    """A formula in Hill order: C, then H, then the rest alphabetically (all alphabetical without C)."""
    keys = sorted(counts)
    if "C" in counts:
        keys = ["C"] + (["H"] if "H" in counts else []) + [k for k in keys if k not in ("C", "H")]
    return "".join(f"{k}{counts[k] if counts[k] > 1 else ''}" for k in keys)


def parse_formula(f: str) -> dict[str, int]:
    out: dict[str, int] = {}
    for sym, n in re.findall(r"([A-Z][a-z]?)(\d*)", f):
        out[sym] = out.get(sym, 0) + (int(n) if n else 1)
    return out


# ── geometry, two ways each ─────────────────────────────────────────────────


def _angle_a(p, q, r) -> float:
    u, v = np.asarray(p) - q, np.asarray(r) - q
    return math.degrees(math.acos(max(-1.0, min(1.0, float(u @ v / (np.linalg.norm(u) * np.linalg.norm(v)))))))


def _angle_b(p, q, r) -> float:
    u = [p[i] - q[i] for i in range(3)]
    v = [r[i] - q[i] for i in range(3)]
    cx = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    return math.degrees(math.atan2(math.sqrt(sum(c * c for c in cx)), sum(u[i] * v[i] for i in range(3))))


def _dihedral_a(p0, p1, p2, p3) -> float:
    b0, b1, b2 = np.asarray(p0) - p1, np.asarray(p2) - p1, np.asarray(p3) - p2
    b1n = b1 / np.linalg.norm(b1)
    v = b0 - (b0 @ b1n) * b1n
    w = b2 - (b2 @ b1n) * b1n
    return math.degrees(math.atan2(float(np.cross(b1n, v) @ w), float(v @ w)))


def _dihedral_b(p0, p1, p2, p3) -> float:
    """Angle between the planes (p0,p1,p2) and (p1,p2,p3), signed by the orientation."""
    a = np.asarray(p1) - p0
    b = np.asarray(p2) - p1
    c = np.asarray(p3) - p2
    n1 = np.cross(a, b)
    n2 = np.cross(b, c)
    cosang = float(n1 @ n2 / (np.linalg.norm(n1) * np.linalg.norm(n2)))
    ang = math.degrees(math.acos(max(-1.0, min(1.0, cosang))))
    return ang if float(np.cross(n1, n2) @ b) >= 0 else -ang


def _eig_cubic(t: np.ndarray) -> list[float]:
    """Eigenvalues of a symmetric 3×3 matrix from its characteristic cubic (trigonometric roots)."""
    a = [[float(t[i][j]) for j in range(3)] for i in range(3)]
    p1 = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2
    q = (a[0][0] + a[1][1] + a[2][2]) / 3
    if p1 < 1e-30:
        return sorted([a[0][0], a[1][1], a[2][2]])
    p2 = (a[0][0] - q) ** 2 + (a[1][1] - q) ** 2 + (a[2][2] - q) ** 2 + 2 * p1
    p = math.sqrt(p2 / 6)
    bm = [[(a[i][j] - (q if i == j else 0)) / p for j in range(3)] for i in range(3)]
    det = (bm[0][0] * (bm[1][1] * bm[2][2] - bm[1][2] * bm[2][1]) - bm[0][1] * (bm[1][0] * bm[2][2] - bm[1][2] * bm[2][0])
           + bm[0][2] * (bm[1][0] * bm[2][1] - bm[1][1] * bm[2][0]))
    r = max(-1.0, min(1.0, det / 2))
    phi = math.acos(r) / 3
    e1 = q + 2 * p * math.cos(phi)
    e3 = q + 2 * p * math.cos(phi + 2 * math.pi / 3)
    return sorted([e1, 3 * q - e1 - e3, e3])


class _Atoms:
    """Shared by molecules and crystals: atoms, their names, and measurements on them."""

    def __init__(self, bench, id: str, title: str):
        self.bench, self.id, self.title = bench, id, title
        self.els: list[str] = []
        self.xyz = np.zeros((0, 3))
        self.measures: list[dict] = []
        self.props: list[dict] = []
        self._n = 0

    def _names(self) -> list[str]:
        seen: dict[str, int] = {}
        out = []
        for e in self.els:
            seen[e] = seen.get(e, 0) + 1
            out.append(f"{e}{seen[e]}")
        return out

    def _idx(self, a) -> int:
        if isinstance(a, (int, np.integer)):
            if not 0 <= a < len(self.els):
                raise ValueError(f"No atom {a}.")
            return int(a)
        names = self._names()
        if a not in names:
            raise ValueError(f'No atom "{a}"; atoms are named like {", ".join(names[:6])}…')
        return names.index(a)

    def _cid(self, what: str) -> str:
        self._n += 1
        return f"{self.id}_{what}{self._n}"

    def distance(self, a, b, *, claim=None, label: str | None = None, kind: str = "distance") -> float:
        i, j = self._idx(a), self._idx(b)
        p, q = self.xyz[i], self.xyz[j]
        names = self._names()
        label = label or f"{names[i]}–{names[j]} {'bond' if kind == 'bond' else 'distance'}"
        cid = self._cid(kind)
        v = self.bench.twice(cid, f"{self.title}: {label}", float(np.linalg.norm(p - q)), math.dist(p.tolist(), q.tolist()),
                             method_a="numpy vector norm", method_b="math.dist on the coordinates", unit="Å",
                             claim=claim, rel=1e-9)
        self.measures.append({"kind": kind, "atoms": [i, j], "value": v, "unit": "Å", "label": label, "check": cid})
        return v

    def bond(self, a, b, *, claim=None, label: str | None = None) -> float:
        return self.distance(a, b, claim=claim, label=label, kind="bond")

    def angle(self, a, b, c, *, claim=None, label: str | None = None) -> float:
        i, j, k = self._idx(a), self._idx(b), self._idx(c)
        names = self._names()
        label = label or f"{names[i]}–{names[j]}–{names[k]} angle"
        cid = self._cid("angle")
        P = [self.xyz[x] for x in (i, j, k)]
        v = self.bench.twice(cid, f"{self.title}: {label}", _angle_a(*P), _angle_b(*[p.tolist() for p in P]),
                             method_a="arccos of the dot product", method_b="atan2(|u×v|, u·v)", unit="°",
                             claim=claim, rel=1e-7, abs_tol=1e-6)
        self.measures.append({"kind": "angle", "atoms": [i, j, k], "value": v, "unit": "°", "label": label, "check": cid})
        return v

    def dihedral(self, a, b, c, d, *, claim=None, label: str | None = None) -> float:
        ids = [self._idx(x) for x in (a, b, c, d)]
        names = self._names()
        label = label or f"{'–'.join(names[x] for x in ids)} torsion"
        cid = self._cid("torsion")
        P = [self.xyz[x] for x in ids]
        v = self.bench.twice(cid, f"{self.title}: {label}", _dihedral_a(*P), _dihedral_b(*P),
                             method_a="atan2 of projected bond vectors", method_b="signed angle between the two planes",
                             unit="°", claim=claim, rel=1e-6, abs_tol=1e-5)
        self.measures.append({"kind": "dihedral", "atoms": ids, "value": v, "unit": "°", "label": label, "check": cid})
        return v

    def _prop(self, label: str, value: str, check: str | None) -> None:
        self.props.append({"label": label, "value": value, "check": check})


class Molecule(_Atoms):
    def __init__(self, bench, id: str, title: str, *, smiles: str | None = None, xyz: str | None = None,
                 seed: int = 7, optimize: bool = True):
        super().__init__(bench, id, title)
        self.smiles = smiles
        self.rd = None
        self.bonds: list[tuple[int, int, float]] = []
        if smiles:
            from rdkit import Chem
            from rdkit.Chem import AllChem

            m = Chem.AddHs(Chem.MolFromSmiles(smiles))
            if m is None:
                raise ValueError(f'RDKit cannot read the SMILES "{smiles}".')
            params = AllChem.ETKDGv3()
            params.randomSeed = seed
            if AllChem.EmbedMolecule(m, params) != 0:
                raise ValueError("RDKit could not embed the molecule in 3D.")
            if optimize:
                AllChem.MMFFOptimizeMolecule(m, maxIters=2000)
            conf = m.GetConformer()
            self.els = [a.GetSymbol() for a in m.GetAtoms()]
            self.xyz = np.array([[p.x, p.y, p.z] for p in (conf.GetAtomPosition(i) for i in range(m.GetNumAtoms()))])
            self.bonds = [(b.GetBeginAtomIdx(), b.GetEndAtomIdx(), b.GetBondTypeAsDouble()) for b in m.GetBonds()]
            self.rd = m
        elif xyz:
            lines = [ln.split() for ln in xyz.strip().splitlines() if ln.strip()]
            if lines and len(lines[0]) == 1:
                lines = lines[2:]  # an .xyz file: count and comment first
            self.els = [ln[0] for ln in lines]
            self.xyz = np.array([[float(v) for v in ln[1:4]] for ln in lines])
        else:
            raise ValueError("Give smiles= or xyz=.")
        for e in self.els:
            _el(e)
        self.xyz -= self.xyz.mean(axis=0)
        self._formula_claim = None
        self._mass_claim = None

    def bond(self, a, b, *, claim=None, label: str | None = None) -> float:
        i, j = self._idx(a), self._idx(b)
        if self.bonds and not any({i, j} == {p, q} for p, q, _ in self.bonds):
            names = self._names()
            nb = [names[q if p == i else p] for p, q, _ in self.bonds if i in (p, q)]
            raise ValueError(f"{names[i]} and {names[j]} are not bonded; {names[i]} is bonded to {', '.join(nb)}. "
                             "Use distance() for atoms that are not bonded.")
        return super().bond(a, b, claim=claim, label=label)

    def formula(self, claim: str) -> None:
        self._formula_claim = claim

    def mass(self, claim: float | str) -> None:
        self._mass_claim = claim

    def _bonds_by_distance(self) -> set[tuple[int, int]]:
        out = set()
        n = len(self.els)
        for i in range(n):
            for j in range(i + 1, n):
                lim = 1.15 * (_el(self.els[i])[2] + _el(self.els[j])[2])
                if math.dist(self.xyz[i], self.xyz[j]) <= lim:
                    out.add((i, j))
        return out

    def build(self) -> None:
        b, pid = self.bench, self.id
        counts: dict[str, int] = {}
        for e in self.els:
            counts[e] = counts.get(e, 0) + 1
        f_a = hill(counts)
        if self.rd is not None:
            from rdkit.Chem import Descriptors, rdMolDescriptors

            f_b, method_fb = rdMolDescriptors.CalcMolFormula(self.rd), "RDKit CalcMolFormula"
            m_b, method_mb = Descriptors.MolWt(self.rd), "RDKit MolWt"
        else:
            f_b, method_fb = hill(parse_formula(f_a)), "the formula parsed back"
            m_b, method_mb = sum(n * _el(e)[1] for e, n in parse_formula(f_a).items()), "formula × atomic weights"
        ok = f_a == f_b and (self._formula_claim is None or parse_formula(self._formula_claim) == counts)
        b.note_check(f"{pid}_formula", f"{self.title}: " + "Molecular formula", ok, f"atoms counted, and {method_fb}",
                     f"{f_a} · {f_b}" + (f" · claim {self._formula_claim}" if self._formula_claim else ""))
        self._prop("Formula", f_a, f"{pid}_formula")
        m_a = sum(_el(e)[1] for e in self.els)
        b.twice(f"{pid}_mass", f"{self.title}: " + "Molar mass", m_a, m_b, method_a="atoms × IUPAC standard atomic weights",
                method_b=method_mb, unit="g/mol", claim=self._mass_claim, rel=2e-4)
        self._prop(f"{self.title}: " + "Molar mass", f"{m_a:.2f} g/mol", f"{pid}_mass")

        # Bonds: the chemistry's, and what the distances say; they must agree.
        by_dist = self._bonds_by_distance()
        if self.bonds:
            chem = {(min(i, j), max(i, j)) for i, j, _ in self.bonds}
            b.note_check(f"{pid}_bonds", f"{self.title}: " + "Bonds agree with the geometry", chem == by_dist,
                         "bonds from the chemistry (RDKit), and from distances ≤ 1.15 × the covalent radii",
                         f"{len(chem)} bonds" + ("" if chem == by_dist else f"; differ: {sorted(chem ^ by_dist)[:6]}"))
        else:
            self.bonds = [(i, j, 1.0) for i, j in sorted(by_dist)]
        self._prop("Atoms · bonds", f"{len(self.els)} · {len(self.bonds)}", f"{pid}_bonds" if self.rd is not None else None)

        # No two atoms that are not bonded closer than 0.7 × their covalent radii.
        bonded = {(min(i, j), max(i, j)) for i, j, _ in self.bonds}
        worst_a, worst_b = math.inf, math.inf
        D = np.linalg.norm(self.xyz[:, None, :] - self.xyz[None, :, :], axis=-1)
        n = len(self.els)
        for i in range(n):
            for j in range(i + 1, n):
                if (i, j) in bonded:
                    continue
                r = _el(self.els[i])[2] + _el(self.els[j])[2]
                worst_a = min(worst_a, D[i, j] / r)
                worst_b = min(worst_b, math.dist(self.xyz[i], self.xyz[j]) / r)
        if n > 2 and math.isfinite(worst_a):
            b.note_check(f"{pid}_clash", f"{self.title}: " + "No atoms clash", worst_a >= 0.7 and abs(worst_a - worst_b) < 1e-9,
                         "closest non-bonded pair over the sum of covalent radii, by numpy and by math.dist",
                         f"closest {worst_a:.3f} × the radii (must be ≥ 0.7)")

        # Principal moments of inertia.
        w = np.array([_el(e)[1] for e in self.els])
        c = (w[:, None] * self.xyz).sum(0) / w.sum()
        r = self.xyz - c
        tensor = np.zeros((3, 3))
        for wi, ri in zip(w, r):
            tensor += wi * (np.dot(ri, ri) * np.eye(3) - np.outer(ri, ri))
        ea = np.linalg.eigvalsh(tensor)
        eb = _eig_cubic(tensor)
        moments = []
        for k, name in enumerate("ABC"):
            v = b.twice(f"{pid}_inertia_{name}", f"{self.title}: " + f"Principal moment I{name}", ea[k], eb[k],
                        method_a="numpy eigh of the inertia tensor", method_b="roots of its characteristic cubic",
                        unit="amu·Å²", rel=1e-7, abs_tol=1e-7)
            moments.append(v)
        self._prop("Moments of inertia", " · ".join(f"{m:.1f}" for m in moments) + " amu·Å²", f"{pid}_inertia_A")

        names = self._names()
        b.extras.setdefault("molecule", {"items": []})["items"].append({
            "type": "molecule", "id": pid, "title": self.title, "smiles": self.smiles, "formula": f_a,
            "atoms": [[e, *[round(float(x), 4) for x in p]] for e, p in zip(self.els, self.xyz)],
            "names": names, "bonds": [[i, j, o] for i, j, o in self.bonds], "measures": self.measures,
            "props": self.props, "colors": {e: _el(e)[3] for e in set(self.els)},
            "radii": {e: _el(e)[2] for e in set(self.els)},
        })
        b.step(f"Ready: {self.title}", force=True)  # live: each result shows as it comes
        lines = [str(len(self.els)), self.title] + [f"{e} {p[0]:.5f} {p[1]:.5f} {p[2]:.5f}" for e, p in zip(self.els, self.xyz)]
        b.write_file(f"{self.title} (XYZ)", f"{pid}.xyz", lambda path: open(path, "w").write("\n".join(lines) + "\n"))
        if self.rd is not None:
            from rdkit import Chem

            block = Chem.MolToMolBlock(self.rd)
            b.write_file(f"{self.title} (MOL)", f"{pid}.mol", lambda path: open(path, "w").write(block))


class Crystal(_Atoms):
    def __init__(self, bench, id: str, title: str, *, a: float, b: float | None = None, c: float | None = None,
                 alpha: float = 90, beta: float = 90, gamma: float = 90, basis: list, formula_units: int = 1,
                 structure: str = "", repeat=(1, 1, 1), formula: str | None = None):
        super().__init__(bench, id, title)
        b = a if b is None else b
        c = a if c is None else c
        self.abc = (a, b, c)
        self.angles = (alpha, beta, gamma)
        al, be, ga = (math.radians(x) for x in self.angles)
        # Lattice vectors: a along x, b in the xy plane.
        va = np.array([a, 0, 0])
        vb = np.array([b * math.cos(ga), b * math.sin(ga), 0])
        cx = c * math.cos(be)
        cy = c * (math.cos(al) - math.cos(be) * math.cos(ga)) / math.sin(ga)
        vc = np.array([cx, cy, math.sqrt(max(c * c - cx * cx - cy * cy, 0))])
        self.cell = np.array([va, vb, vc])
        self.frac = np.array([p for _, p in basis], float) % 1.0
        self.els = [e for e, _ in basis]
        self.xyz = self.frac @ self.cell
        self.Z = formula_units
        self.structure = structure
        self.repeat = tuple(repeat)
        self._claims: dict[str, object] = {}
        self.formula_name = formula

    # Common structures.
    @classmethod
    def diamond(cls, bench, id, title, el: str, a: float, **kw):
        fcc = [(0, 0, 0), (0, .5, .5), (.5, 0, .5), (.5, .5, 0)]
        basis = [(el, p) for p in fcc] + [(el, (x + .25, y + .25, z + .25)) for x, y, z in fcc]
        return cls(bench, id, title, a=a, basis=basis, formula_units=8, structure="diamond cubic, Fd-3m", **kw)

    @classmethod
    def rocksalt(cls, bench, id, title, cation: str, anion: str, a: float, **kw):
        fcc = [(0, 0, 0), (0, .5, .5), (.5, 0, .5), (.5, .5, 0)]
        basis = [(cation, p) for p in fcc] + [(anion, (x + .5, y, z)) for x, y, z in fcc]
        kw.setdefault("formula", cation + anion)
        return cls(bench, id, title, a=a, basis=basis, formula_units=4, structure="rock salt, Fm-3m", **kw)

    @classmethod
    def perovskite(cls, bench, id, title, A: str, B: str, X: str, a: float, **kw):
        basis = [(A, (0, 0, 0)), (B, (.5, .5, .5)), (X, (.5, .5, 0)), (X, (.5, 0, .5)), (X, (0, .5, .5))]
        kw.setdefault("formula", f"{A}{B}{X}3")
        return cls(bench, id, title, a=a, basis=basis, formula_units=1, structure="cubic perovskite, Pm-3m", **kw)

    def volume(self, claim=None) -> None:
        self._claims["volume"] = claim

    def density(self, claim=None) -> None:
        self._claims["density"] = claim

    def nearest(self, el1: str, el2: str, *, claim=None) -> None:
        self._claims.setdefault("nearest", []).append((el1, el2, claim))

    def _images(self, n=1) -> tuple[np.ndarray, list[str]]:
        pts, els = [], []
        r = range(-n, n + 1)
        for i in r:
            for j in r:
                for k in r:
                    shift = np.array([i, j, k]) @ self.cell
                    pts.append(self.xyz + shift)
                    els += self.els
        return np.vstack(pts), els

    def build(self) -> None:
        from scipy.spatial import cKDTree

        bn, pid = self.bench, self.id
        a, b, c = self.abc
        ca, cb, cg = (math.cos(math.radians(x)) for x in self.angles)
        v_det = abs(float(np.linalg.det(self.cell)))
        v_form = a * b * c * math.sqrt(1 - ca * ca - cb * cb - cg * cg + 2 * ca * cb * cg)
        V = bn.twice(f"{pid}_volume", f"{self.title}: " + "Unit cell volume", v_det, v_form, method_a="determinant of the lattice vectors",
                     method_b="abc·√(1−cos²α−cos²β−cos²γ+2cosαcosβcosγ)", unit="Å³", claim=self._claims.get("volume"), rel=1e-9)
        self._prop("Cell volume", f"{V:.2f} Å³", f"{pid}_volume")
        counts: dict[str, int] = {}
        for e in self.els:
            counts[e] = counts.get(e, 0) + 1
        fu = {e: n // self.Z for e, n in counts.items()}
        formula = hill(fu)
        if self.formula_name:
            same = parse_formula(self.formula_name) == fu and all(n * self.Z == counts[e] for e, n in fu.items())
            bn.note_check(f"{pid}_formula", f"{self.title}: " + "Formula of the cell", same, "atoms in the cell counted, over Z",
                          f"{self.Z} × {self.formula_name}" + ("" if same else f" ≠ the cell's {hill(counts)}"))
            formula = self.formula_name
        m_cell_a = sum(_el(e)[1] for e in self.els)
        m_cell_b = self.Z * sum(n * _el(e)[1] for e, n in parse_formula(formula).items())
        rho_a = m_cell_a / (AVOGADRO * v_det * 1e-24)
        rho_b = m_cell_b / (AVOGADRO * v_form * 1e-24)
        rho = bn.twice(f"{pid}_density", f"{self.title}: " + "Density", rho_a, rho_b, method_a="mass of the atoms in the cell / volume",
                       method_b=f"{self.Z} formula units × {formula} / volume", unit="g/cm³",
                       claim=self._claims.get("density"), rel=1e-9)
        self._prop("Formula · Z", f"{formula} · {self.Z}", None)
        self._prop(f"{self.title}: " + "Density", f"{rho:.3f} g/cm³", f"{pid}_density")

        imgs, iels = self._images(1)
        tree = cKDTree(imgs)
        for el1, el2, claim in self._claims.get("nearest", []):
            best_a, pair = math.inf, None
            best_b = math.inf
            for i, e in enumerate(self.els):
                if e != el1:
                    continue
                d = np.linalg.norm(imgs - self.xyz[i], axis=1)
                mask = np.array([x == el2 for x in iels]) & (d > 1e-6)
                if mask.any():
                    j = int(np.argmin(np.where(mask, d, np.inf)))
                    if d[j] < best_a:
                        best_a, pair = float(d[j]), (i, imgs[j])
                dd, jj = tree.query(self.xyz[i], k=min(len(imgs), 40))
                for dist, j in zip(dd, jj):
                    if dist > 1e-6 and iels[j] == el2:
                        best_b = min(best_b, float(dist))
                        break
            cid = self._cid("nn")
            label = f"Nearest {el1}–{el2}"
            v = bn.twice(cid, f"{self.title}: {label}", best_a, best_b, method_a="brute force over the 27 neighbouring cells",
                         method_b="SciPy k-d tree on the 3×3×3 supercell", unit="Å", claim=claim, rel=1e-9)
            n_coord = 0
            if pair:
                d = np.linalg.norm(imgs - self.xyz[pair[0]], axis=1)
                n_coord = int(sum(1 for i2 in range(len(imgs)) if iels[i2] == el2 and abs(d[i2] - v) < 1e-3))
            self.measures.append({"kind": "nn", "atoms": [pair[0]] if pair else [], "to": [round(float(x), 4) for x in pair[1]] if pair else None,
                                  "value": v, "unit": "Å", "label": label, "check": cid, "coordination": n_coord})
            self._prop(label, f"{v:.3f} Å · {n_coord} neighbours", cid)

        bn.extras.setdefault("molecule", {"items": []})["items"].append({
            "type": "crystal", "id": pid, "title": self.title, "structure": self.structure, "formula": formula,
            "cell": [[round(float(x), 5) for x in v] for v in self.cell], "abc": list(self.abc), "angles": list(self.angles),
            "atoms": [[e, *[round(float(x), 4) for x in p]] for e, p in zip(self.els, self.xyz)],
            "frac": [[round(float(x), 5) for x in p] for p in self.frac], "names": self._names(), "repeat": list(self.repeat),
            "measures": self.measures, "props": self.props, "colors": {e: _el(e)[3] for e in set(self.els)},
            "radii": {e: _el(e)[2] for e in set(self.els)}, "Z": self.Z,
        })
        bn.step(f"Ready: {self.title}", force=True)  # live: each result shows as it comes
        cif = [f"data_{pid}", f"_cell_length_a {a:.5f}", f"_cell_length_b {b:.5f}", f"_cell_length_c {c:.5f}",
               f"_cell_angle_alpha {self.angles[0]:.3f}", f"_cell_angle_beta {self.angles[1]:.3f}",
               f"_cell_angle_gamma {self.angles[2]:.3f}", "_symmetry_space_group_name_H-M 'P 1'", "loop_",
               "_atom_site_label", "_atom_site_type_symbol", "_atom_site_fract_x", "_atom_site_fract_y", "_atom_site_fract_z"]
        cif += [f"{n} {e} {p[0]:.5f} {p[1]:.5f} {p[2]:.5f}" for n, e, p in zip(self._names(), self.els, self.frac)]
        bn.write_file(f"{self.title} (CIF)", f"{pid}.cif", lambda path: open(path, "w").write("\n".join(cif) + "\n"))
