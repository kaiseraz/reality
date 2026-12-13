"""
Molecules and crystals: three molecules a medicinal chemist would start from, and three
crystals a materials scientist would, each built in 3D and every number on it computed twice.

    ./pb.sh build examples/molecules.py -o out/molecules
"""

from provebench.bench import Bench
from provebench.molecule import Crystal, Molecule

bench = globals().get("bench") or Bench()
bench.title = "Molecules and crystals"
bench.description = (
    "Caffeine, aspirin and ibuprofen built from SMILES and relaxed (MMFF94); silicon, rock salt and "
    "strontium titanate from their cells. Bonds, angles, masses, volumes and densities, each computed by two methods."
)

caf = Molecule(bench, "caffeine", "Caffeine", smiles="CN1C=NC2=C1C(=O)N(C(=O)N2C)C")
caf.formula("C8H10N4O2")
caf.mass(194.19)
caf.bond("C5", "O1", label="C=O bond (C6)")
caf.angle("C2", "N2", "C3", label="Imidazole C=N–C angle")
caf.build()

asp = Molecule(bench, "aspirin", "Aspirin", smiles="CC(=O)Oc1ccccc1C(=O)O")
asp.formula("C9H8O4")
asp.mass(180.16)
asp.bond("C2", "O1", label="Ester C=O bond")
asp.angle("C1", "C2", "O1", label="Acetyl C–C=O angle")
asp.dihedral("C2", "O2", "C3", "C4", label="Ester torsion")
asp.build()

ibu = Molecule(bench, "ibuprofen", "Ibuprofen", smiles="CC(C)Cc1ccc(cc1)C(C)C(=O)O")
ibu.formula("C13H18O2")
ibu.mass(206.28)
ibu.distance("C1", "O2", label="End-to-end length")
ibu.build()

si = Crystal.diamond(bench, "silicon", "Silicon", "Si", a=5.431)
si.volume(claim=160.2)
si.density(claim=2.329)
si.nearest("Si", "Si", claim=2.352)
si.build()

nacl = Crystal.rocksalt(bench, "nacl", "Rock salt", "Na", "Cl", a=5.640)
nacl.density(claim=2.164)
nacl.nearest("Na", "Cl", claim=2.820)
nacl.build()

sto = Crystal.perovskite(bench, "srtio3", "Strontium titanate", "Sr", "Ti", "O", a=3.905)
sto.density(claim=5.12)
sto.nearest("Ti", "O", claim=1.9525)
sto.nearest("Sr", "O", claim=2.761)
sto.build()
