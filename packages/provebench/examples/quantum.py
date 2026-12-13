"""
Quantum circuits: a Bell pair, a GHZ state and a three-qubit Fourier transform, each state
simulated gate by gate and again as one unitary.

    ./pb.sh build examples/quantum.py -o out/quantum
"""

from provebench import Bench
from provebench.quantum import QuantumCircuit

bench = globals().get("bench") or Bench()
bench.title = "Quantum circuits"
bench.description = (
    "Three circuits, each state simulated gate by gate on the state vector and again as one unitary: "
    "probabilities, entanglement and the state after every gate."
)

bell = QuantumCircuit(bench, "bell", "Bell pair", 2, "A Hadamard and a CNOT: two qubits that always agree.")
bell.h(0).cx(0, 1)
bell.probability("00", claim=0.5).probability("11", claim=0.5).probability("01", claim=0)
bell.build()

ghz = QuantumCircuit(bench, "ghz", "GHZ state", 4, "Four qubits, all 0 or all 1, nothing in between.")
ghz.h(0).cx(0, 1).cx(1, 2).cx(2, 3)
ghz.probability("0000", claim=0.5).probability("1111", claim=0.5)
ghz.build()

qft = QuantumCircuit(bench, "qft", "Fourier transform", 3, "|101⟩ prepared, then the three-qubit QFT: equal weights, turning phases.")
qft.x(0).x(2).qft()
qft.probability("000", claim=0.125)
qft.build()
