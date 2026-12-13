"""
Quantum circuits on the bench: the state after every gate, simulated two ways.

    from provebench.quantum import QuantumCircuit
    q = QuantumCircuit(bench, "bell", "Bell pair", 2)
    q.h(0).cx(0, 1)
    q.probability("00", claim=0.5)
    q.build()

  final state     gate by gate on the state vector (tensor contraction)
                  · the full 2ⁿ×2ⁿ unitary built by Kronecker products, applied once   (fidelity)
  probabilities   |amplitude|² from each of the two states
  unitarity       U†U = 1 for the full matrix
  entanglement    purity of each qubit's reduced state, from both states

Qubit 0 is the leftmost character of a bit string ("01": qubit 0 is 0, qubit 1 is 1).
"""

from __future__ import annotations

import math

import numpy as np

I2 = np.eye(2, dtype=complex)
H = np.array([[1, 1], [1, -1]], complex) / math.sqrt(2)
X = np.array([[0, 1], [1, 0]], complex)
Y = np.array([[0, -1j], [1j, 0]], complex)
Z = np.array([[1, 0], [0, -1]], complex)
S = np.array([[1, 0], [0, 1j]], complex)
T = np.array([[1, 0], [0, np.exp(1j * math.pi / 4)]], complex)


def _rx(t):
    return np.array([[math.cos(t / 2), -1j * math.sin(t / 2)], [-1j * math.sin(t / 2), math.cos(t / 2)]], complex)


def _ry(t):
    return np.array([[math.cos(t / 2), -math.sin(t / 2)], [math.sin(t / 2), math.cos(t / 2)]], complex)


def _rz(t):
    return np.array([[np.exp(-1j * t / 2), 0], [0, np.exp(1j * t / 2)]], complex)


class QuantumCircuit:
    def __init__(self, bench, id: str, title: str, n: int, description: str = ""):
        if not 1 <= n <= 10:
            raise ValueError("1 to 10 qubits.")
        self.bench, self.id, self.title, self.n, self.description = bench, id, title, n, description
        self.gates: list[dict] = []
        self._claims: list[tuple[str, float | None]] = []

    # ── gates ──────────────────────────────────────────────────────────────
    def _g(self, name, qs, m, param=None):
        for q in qs:
            if not 0 <= q < self.n:
                raise ValueError(f"No qubit {q}.")
        if len(set(qs)) != len(qs):
            raise ValueError("A gate needs distinct qubits.")
        self.gates.append({"name": name, "q": list(qs), "m": m, "param": param})
        return self

    def h(self, q): return self._g("H", [q], H)
    def x(self, q): return self._g("X", [q], X)
    def y(self, q): return self._g("Y", [q], Y)
    def z(self, q): return self._g("Z", [q], Z)
    def s(self, q): return self._g("S", [q], S)
    def t(self, q): return self._g("T", [q], T)
    def rx(self, q, theta): return self._g("RX", [q], _rx(theta), theta)
    def ry(self, q, theta): return self._g("RY", [q], _ry(theta), theta)
    def rz(self, q, theta): return self._g("RZ", [q], _rz(theta), theta)

    def cx(self, c, t):
        m = np.eye(4, dtype=complex)
        m[2:, 2:] = X
        return self._g("CX", [c, t], m)

    def cz(self, c, t):
        return self._g("CZ", [c, t], np.diag([1, 1, 1, -1]).astype(complex))

    def cp(self, c, t, phi):
        return self._g("CP", [c, t], np.diag([1, 1, 1, np.exp(1j * phi)]).astype(complex), phi)

    def swap(self, a, b):
        m = np.eye(4, dtype=complex)[[0, 2, 1, 3]]
        return self._g("SWAP", [a, b], m)

    def qft(self, qubits=None):
        """The quantum Fourier transform on these qubits (all by default), with the final swaps."""
        qs = list(range(self.n)) if qubits is None else list(qubits)
        for i, q in enumerate(qs):
            self.h(q)
            for j, r in enumerate(qs[i + 1:], start=2):
                self.cp(r, q, math.pi / 2 ** (j - 1))
        for i in range(len(qs) // 2):
            self.swap(qs[i], qs[-1 - i])
        return self

    def probability(self, bits: str, claim: float | None = None):
        if len(bits) != self.n or set(bits) - {"0", "1"}:
            raise ValueError(f"A bit string of {self.n} zeros and ones.")
        self._claims.append((bits, claim))
        return self

    # ── two simulations ────────────────────────────────────────────────────
    def _apply(self, psi, g):
        """Gate by gate: contract the gate with the state tensor on its qubits."""
        k = len(g["q"])
        st = psi.reshape([2] * self.n)
        st = np.moveaxis(st, g["q"], list(range(k)))
        sh = st.shape
        st = (g["m"] @ st.reshape(2 ** k, -1)).reshape(sh)
        st = np.moveaxis(st, list(range(k)), g["q"])
        return st.reshape(-1)

    def _full(self, g):
        """The gate as a 2ⁿ×2ⁿ matrix, built independently: sum over the gate's matrix elements of Kronecker products."""
        n = self.n
        q = g["q"]
        k = len(q)
        U = np.zeros((2 ** n, 2 ** n), complex)
        for a in range(2 ** k):
            for b in range(2 ** k):
                v = g["m"][a, b]
                if v == 0:
                    continue
                ops = [I2] * n
                for i, qq in enumerate(q):
                    ai = (a >> (k - 1 - i)) & 1
                    bi = (b >> (k - 1 - i)) & 1
                    e = np.zeros((2, 2), complex)
                    e[ai, bi] = 1
                    ops[qq] = e
                term = ops[0]
                for o in ops[1:]:
                    term = np.kron(term, o)
                U += v * term
        return U

    @staticmethod
    def _bloch(psi, n, q):
        st = np.moveaxis(psi.reshape([2] * n), q, 0).reshape(2, -1)
        rho = st @ st.conj().T
        return [float(2 * rho[0, 1].real), float(2 * rho[1, 0].imag), float((rho[0, 0] - rho[1, 1]).real)], float(np.trace(rho @ rho).real)

    def build(self) -> dict:
        b, pid, n = self.bench, self.id, self.n
        psi = np.zeros(2 ** n, complex)
        psi[0] = 1
        steps = []

        def snap(state, label):
            probs = np.abs(state) ** 2
            bl = [self._bloch(state, n, q) for q in range(n)]
            steps.append({"label": label, "probs": probs.round(6).tolist(),
                          "phases": np.angle(state).round(4).tolist(),
                          "bloch": [[round(v, 5) for v in x] for x, _ in bl], "purity": [round(p, 5) for _, p in bl]})

        snap(psi, "start")
        for g in self.gates:
            psi = self._apply(psi, g)
            snap(psi, g["name"])
        U = np.eye(2 ** n, dtype=complex)
        for g in self.gates:
            U = self._full(g) @ U
        psi_u = U[:, 0]
        fid = float(abs(np.vdot(psi, psi_u)) ** 2)
        b.note_check(f"{pid}_state", f"{self.title}: final state", abs(fid - 1) < 1e-10,
                     "gate by gate on the state vector, and the full unitary from Kronecker products",
                     f"{len(self.gates)} gates on {n} qubits, fidelity between the two {fid:.12f}")
        un = float(np.abs(U.conj().T @ U - np.eye(2 ** n)).max())
        b.note_check(f"{pid}_unitary", f"{self.title}: the circuit is unitary", un < 1e-10, "U†U − 1, largest element",
                     f"{un:.1e}")
        claims = []
        for bits, claim in self._claims:
            i = int(bits, 2)
            cid = f"{pid}_p{bits}"
            v = b.twice(cid, f"{self.title}: P(|{bits}⟩)", float(abs(psi[i]) ** 2), float(abs(psi_u[i]) ** 2),
                        method_a="state vector, gate by gate", method_b="full unitary", unit="", claim=claim, rel=1e-9, abs_tol=1e-12)
            claims.append({"bits": bits, "p": v, "check": cid})
        pur = [self._bloch(psi, n, q)[1] for q in range(n)]
        pur_u = [self._bloch(psi_u, n, q)[1] for q in range(n)]
        ent = [q for q in range(n) if pur[q] < 0.999]
        b.note_check(f"{pid}_purity", f"{self.title}: entanglement of each qubit", all(abs(a - c) < 1e-9 for a, c in zip(pur, pur_u)),
                     "purity tr(ρ²) of each qubit's reduced state, from both final states",
                     ("entangled: qubits " + ", ".join(map(str, ent))) if ent else "no qubit entangled (all pure)")
        data = {"id": pid, "title": self.title, "description": self.description, "n": n,
                "gates": [{"name": g["name"], "q": g["q"], "param": g["param"]} for g in self.gates], "steps": steps,
                "claims": claims, "fidelity": fid}
        b.extras.setdefault("quantum", {"items": []})["items"].append(data)
        b.step(f"Ready: {self.title}", force=True)  # live: each result shows as it comes
        qasm = ["OPENQASM 2.0;", 'include "qelib1.inc";', f"qreg q[{n}];"]
        names = {"H": "h", "X": "x", "Y": "y", "Z": "z", "S": "s", "T": "t", "CX": "cx", "CZ": "cz", "SWAP": "swap",
                 "RX": "rx", "RY": "ry", "RZ": "rz", "CP": "cu1"}
        for g in self.gates:
            par = f"({g['param']:.12g})" if g["param"] is not None else ""
            qasm.append(f"{names[g['name']]}{par} " + ",".join(f"q[{q}]" for q in g["q"]) + ";")
        text = "\n".join(qasm) + "\n"
        b.write_file(f"{self.title} (OpenQASM 2)", f"{pid}.qasm", lambda p: open(p, "w").write(text))
        return data
