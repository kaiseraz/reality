"""
What the person gets when a sketch is all real: the finished thing as a build plan.

    from provebench.package import package
    told = package(sketch, real, out_dir)      # real = {slot id: solid, in the slot's own frame}

Written to out_dir: the scene bundle of the whole (scene.json, model.glb, model.step), the build plan
(buildplan.pdf: cover, parts list, one assembly step after the other, a drawing of every part), the
parts list as a table (parts-list.csv) and parts.zip with every part once as STEP and STL.

The order of assembly comes from the sketch: within a sub-assembly the part most others hang on is
the base, then always one that an interface joins to what is there; what ends up inside another part
goes on before the part that closes over it. Every step names the interfaces that fasten it.
"""

from __future__ import annotations

import os
import re
import unicodedata
import zipfile

import numpy as np

from . import kernel
from .buildplan import BuildPlan
from .sketch import SketchError, build

MESH = 0.02  # mm the printed mesh of a part may cut a corner


def order_of(ids: list[str], links: list[tuple[str, str]], boxes: dict, weight: dict,
             copied: frozenset | set = frozenset()) -> list[str]:
    """
    Slots in the order they go together, each held by one before it where an interface allows.
    `copied` are those built more than once: four arms are nothing to start from, the hub is.
    """
    near = {x: set() for x in ids}
    for a, b in links:
        if a in near and b in near and a != b:
            near[a].add(b)
            near[b].add(a)

    def inside(a, b):  # a lies wholly inside b's box
        return a != b and np.all(boxes[a][0] >= boxes[b][0] - 1e-6) and np.all(boxes[a][1] <= boxes[b][1] + 1e-6)

    held = {b: {a for a in ids if inside(a, b) and not inside(b, a)} for b in ids}
    out: list[str] = []
    left = list(ids)
    while left:
        have = set(out)
        reach = [x for x in left if near[x] & have] if out else []
        pool = reach or left
        # Closing over something that still has to go in would lock it out: alone, or as the second
        # half of a shell whose first half is there.
        def closes(x):
            if held[x] - have:
                return True
            for y in out:
                both = (np.minimum(boxes[x][0], boxes[y][0]), np.maximum(boxes[x][1], boxes[y][1]))
                for a in reach:
                    if a == x or np.any(boxes[a][0] < both[0] - 1e-6) or np.any(boxes[a][1] > both[1] + 1e-6):
                        continue
                    share = np.minimum(boxes[a][1], boxes[x][1]) - np.maximum(boxes[a][0], boxes[x][0])
                    if np.all(share > 0) and np.prod(share) > 0.25 * np.prod(boxes[a][1] - boxes[a][0]):
                        return True
            return False

        free = [x for x in pool if not closes(x)] if out else pool
        if out:
            # What goes into something that is there comes first: nobody knows what lies in its way later.
            pick = min(free or pool, key=lambda x: (not any(inside(x, y) for y in out), -len(near[x] & have), left.index(x)))
        else:
            pick = max(pool, key=lambda x: (x not in copied, len(near[x]), weight.get(x, 0), -left.index(x)))
        out.append(pick)
        left.remove(pick)
    return out


def _pull(new: tuple, old: tuple, whole: float) -> tuple[tuple, float]:
    """Which way and how far a part stands off in the picture of its step: away from what is there."""
    c, o = (new[0] + new[1]) / 2, (old[0] + old[1]) / 2
    size, room = new[1] - new[0], old[1] - old[0]
    off = c - o
    k = int(np.argmax(np.abs(off) / np.maximum(room, 1e-6)))
    d = np.zeros(3)
    if abs(off[k]) < 1e-3 * whole:
        k = 2
        d[2] = 1.0
    else:
        d[k] = np.sign(off[k])
    # Far enough that the two do not cover each other, near enough that both stay large.
    gap = (old[1][k] - new[0][k]) if d[k] > 0 else (new[1][k] - old[0][k])
    return tuple(d), float(max(gap, 0) + 0.12 * whole + 0.15 * size[k])


def _arrange(b, sketch: dict, parts_of: dict[str, list[str]]) -> None:
    """Gives every part the step it goes on in and the way it moves there (Bench.explode)."""
    by_group: dict[str, list[str]] = {}
    for sid, pids in parts_of.items():
        by_group.setdefault(b.parts[pids[0]].group, []).append(sid)
    box = {p: b.kinds.box(x.shape) for p, x in b.parts.items()}
    of = {sid: (np.min([box[p][0] for p in pids], axis=0), np.max([box[p][1] for p in pids], axis=0))
          for sid, pids in parts_of.items()}
    links = [tuple(i["between"]) for i in sketch.get("interfaces") or []]
    weight = {sid: b.kinds.of(b.parts[p[0]].shape)[0].volume * len(p) for sid, p in parts_of.items()}
    for g, ids in by_group.items():
        order = order_of(ids, links, of, weight, {x for x in ids if len(parts_of[x]) > 1})
        kids = [p for c, v in b.groups.items() if v.get("parent") == g for x in b.subtree(c)
                for p, q in b.parts.items() if q.group == x]
        lo, hi = of[order[0]]
        for p in kids:
            lo, hi = np.minimum(lo, box[p][0]), np.maximum(hi, box[p][1])
        for n, sid in enumerate(order):
            many = len(parts_of[sid]) > 1
            whole = float(np.linalg.norm(np.maximum(hi, of[sid][1]) - np.minimum(lo, of[sid][0])))
            for p in parts_of[sid]:
                if n == 0 and not kids:
                    b.explode(p, (0, 0, 1), 0.0, len(order))
                    continue
                d, far = _pull(box[p] if many else of[sid], (lo, hi), whole)
                b.explode(p, d, min(far, 0.8 * whole), len(order) - n)
            lo, hi = np.minimum(lo, of[sid][0]), np.maximum(hi, of[sid][1])
    # A sub-assembly comes in from the side it lies on, too.
    for g, v in b.groups.items():
        if not v.get("parent"):
            continue
        around = [box[p] for p, x in b.parts.items() if x.group in b.subtree(v["parent"])]
        mine = [box[p] for p, x in b.parts.items() if x.group in b.subtree(g)]
        if not mine or len(mine) == len(around):
            continue
        lo, hi = np.min([x[0] for x in around], axis=0), np.max([x[1] for x in around], axis=0)
        me = (np.min([x[0] for x in mine], axis=0), np.max([x[1] for x in mine], axis=0))
        c = (me[0] + me[1] - lo - hi) / 2
        k = int(np.argmax(np.abs(c) / np.maximum(hi - lo, 1e-6)))
        d = np.zeros(3)
        d[k] = np.sign(c[k]) if abs(c[k]) > 1e-6 else 1.0
        far = float(0.25 * np.linalg.norm(hi - lo) * max(0.4, abs(c[k]) / max((hi - lo)[k], 1e-6) * 2))
        b.group(g, name=v["name"], parent=v["parent"], explode=tuple(d), distance=far)


def _file(name: str, sid: str) -> str:
    for a, b in (("ä", "ae"), ("ö", "oe"), ("ü", "ue"), ("ß", "ss"), ("Ä", "Ae"), ("Ö", "Oe"), ("Ü", "Ue")):
        name = name.replace(a, b)
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    clean = re.sub(r"[^\w.-]+", "_", plain).strip("._")
    return f"{sid}-{clean}"[:80] if clean and clean.lower() != sid else sid


def _stl(shape) -> bytes:
    import trimesh

    v, t, _ = kernel.tessellate(shape, linear=MESH)
    return trimesh.Trimesh(vertices=v, faces=t, process=False).export(file_type="stl")


def package(sketch: dict, real: dict, out_dir: str, number: str = "") -> dict:
    """Writes the package of a sketch whose slots are all real. Says what is in it and what is wrong."""
    from build123d import export_step

    divided = {s["in"] for s in sketch.get("slots") or [] if s.get("in")}
    built = [s for s in sketch.get("slots") or [] if s["id"] not in divided]
    open_ = [str(s.get("name") or s["id"]) for s in built if s["id"] not in real]
    if open_:
        raise SketchError(f"Not all of it is real yet: {', '.join(open_[:20])}.")
    b = build(sketch, real)
    b.kinds = kernel.Kinds()  # parts now, not spaces: measured as finely as every finished part
    parts_of = {r["id"]: r["parts"] for r in b.extras["sketch"]["slots"] if r["parts"]}
    apart = {p: x.explode for p, x in b.parts.items()}
    _arrange(b, sketch, parts_of)
    name = {s["id"]: str(s.get("name") or s["id"]) for s in built}
    joints = []
    for i in b.extras["sketch"]["interfaces"]:
        a, c = i["between"]
        if a not in parts_of or c not in parts_of:
            continue
        text = f"{name[a]} to {name[c]}: {i['text']}" + (f" ({i['name']})" if i.get("name") else "")
        joints.append({"between": [parts_of[a], parts_of[c]], "text": text})
    info = BuildPlan(b, title=b.title, number=number, joints=joints).build()
    # The 3D view pulls the whole apart the way the sketch did, not step by step.
    for p, was in apart.items():
        b.parts[p].explode = was
    # The sheets are in the PDF; as single files they would only bury what the person looks for.
    b.writers = [w for w in b.writers if not re.search(r"_\d\d+\.svg$", w[1])]
    scene = b.save(out_dir)
    os.makedirs(out_dir, exist_ok=True)
    listed = os.path.join(out_dir, "buildplan_assembly_bom.csv")
    if os.path.exists(listed):
        os.replace(listed, os.path.join(out_dir, "parts-list.csv"))
    with zipfile.ZipFile(os.path.join(out_dir, "parts.zip"), "w", zipfile.ZIP_DEFLATED) as z:
        for s in built:
            tmp = os.path.join(out_dir, ".part.step")
            export_step(real[s["id"]], tmp)
            base = _file(name[s["id"]], s["id"])
            z.write(tmp, f"step/{base}.step")
            z.writestr(f"stl/{base}.stl", _stl(real[s["id"]]))
            os.remove(tmp)
    items = scene["checks"]["items"]
    return {
        "sheets": len(info["sheets"]), "steps": len(info["steps"]), "kinds": len(info["rows"]), "parts": len(b.parts),
        "mass_g": round(sum(b.kinds.of(p.shape)[0].volume / 1000 * p.density_g_cm3 for p in b.parts.values()), 2),
        "checks_passed": sum(1 for i in items if i["ok"]),
        "failed": [{"title": i.get("title", i["id"]), "detail": i.get("detail", "")} for i in items if not i["ok"]][:20],
        "order": [{"n": s["n"], "title": s["title"], "parts": s["parts"], "joins": s.get("joins") or []} for s in info["steps"]],
    }
