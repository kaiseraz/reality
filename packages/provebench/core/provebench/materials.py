"""Materials a part can be made of: density for its mass, and how the viewer shades it."""

from dataclasses import dataclass


@dataclass(frozen=True)
class Material:
    id: str
    name: str
    density_g_cm3: float
    color: str
    metal: bool


MATERIALS: dict[str, Material] = {
    m.id: m
    for m in [
        Material("steel", "Steel", 7.85, "#9aa1ab", True),
        Material("stainless", "Stainless steel", 8.00, "#b8bec7", True),
        Material("aluminium", "Aluminium 6061", 2.70, "#c9ced6", True),
        Material("brass", "Brass", 8.50, "#c8a24a", True),
        Material("copper", "Copper", 8.96, "#c87a4a", True),
        Material("titanium", "Titanium Ti-6Al-4V", 4.43, "#a7a49c", True),
        Material("abs", "ABS", 1.04, "#e8e6e1", False),
        Material("pla", "PLA", 1.24, "#f0efe9", False),
        Material("petg", "PETG", 1.27, "#dfe5e8", False),
        Material("asa", "ASA", 1.07, "#e3e1dc", False),
        Material("tpu", "TPU", 1.21, "#3b3e44", False),
        Material("polycarbonate", "Polycarbonate", 1.20, "#d5dde2", False),
        Material("nylon", "Nylon PA12", 1.01, "#dcd8cc", False),
        Material("rubber", "Rubber", 1.20, "#2b2d31", False),
        Material("fr4", "FR4", 1.85, "#2f6b4f", False),
        Material("polyimide", "Polyimide", 1.42, "#c98a2e", False),
        Material("glass", "Glass", 2.50, "#bcd6e0", False),
        Material("gold", "Gold-plated copper", 8.96, "#d9a53f", True),
        Material("adhesive", "Acrylic adhesive", 1.10, "#e7a1b0", False),
        Material("lcp", "Liquid crystal polymer", 1.40, "#2a2c33", False),
        Material("epoxy", "Epoxy mould compound", 1.90, "#26282e", False),
        Material("ceramic", "Ceramic (MLCC)", 3.90, "#b9a27a", False),
        Material("tin", "Tin-plated copper", 7.30, "#c9ccd2", True),
        Material("cfrp", "Carbon fibre (CFRP)", 1.55, "#2b2f36", False),
        Material("inconel", "Inconel 718", 8.19, "#8f8a83", True),
        Material("gfrp", "Glass fibre (G10/FR4 laminate)", 1.85, "#d9d3b4", False),
        Material("phenolic", "Silica phenolic (ablative)", 1.70, "#6b4b33", False),
        Material("graphite", "Graphite", 1.80, "#3a3b3f", False),
        Material("ptfe", "PTFE", 2.20, "#f2f2ee", False),
        Material("nylon_fabric", "Nylon fabric, packed", 0.55, "#e2733b", False),
        Material("plywood", "Birch plywood", 0.68, "#d8b98a", False),
        Material("kraft", "Kraft paper tube, spiral wound", 0.95, "#b98d5e", False),
        Material("propellant", "Composite propellant (AP/HTPB)", 1.70, "#6b5b4b", False),
        Material("lipo", "Lithium-polymer cell", 2.00, "#2f6db3", False),
        Material("generic", "Unspecified", 0.0, "#b4bcc8", False),
    ]
}


ALIASES = {"aluminum": "aluminium", "pc": "polycarbonate", "pa12": "nylon", "stainless_steel": "stainless"}


def find(name: str) -> str | None:
    """The table's id for a material as people write it ("PETG", "Aluminum"), or None when it has none."""
    key = "_".join(str(name).strip().lower().replace("-", " ").split())
    key = ALIASES.get(key, key)
    return key if key in MATERIALS else None


def material(id_: str) -> Material:
    if id_ not in MATERIALS:
        known = ", ".join(sorted(MATERIALS))
        raise ValueError(f'Unknown material "{id_}". Known: {known}.')
    return MATERIALS[id_]


def mass_g(volume_mm3: float, material_id: str) -> float | None:
    """Mass in grams, or None when the material has no density."""
    d = material(material_id).density_g_cm3
    return volume_mm3 / 1000.0 * d if d > 0 else None
