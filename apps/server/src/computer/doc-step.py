"""
Documents of the web on a bot's computer: a data sheet, a drawing, a picture. The browser shows a
PDF but gives no text of it, so a bot that opened one read an empty page.

  fetch <url> <name>            keeps the file in ~/library/pages, and the text of a PDF beside it
  look <path> <page> <region>   makes one picture of a page, a picture or a part of either

  drawings <path> ...           the pages that give dimensions of something they do not show

Each prints one line of JSON. What a document says is never run.
"""

import json
import os
import re
import subprocess
import sys

HOME = os.path.expanduser("~/library/pages")
LOOK = "/tmp/reality-look.jpg"
EDGE = 1568  # finer than this costs the model tokens and shows it no more
AGENT = "Reality/1.0 (research assistant)"
KINDS = [
    (b"%PDF", "pdf", ".pdf"),
    (b"\x89PNG", "picture", ".png"),
    (b"\xff\xd8\xff", "picture", ".jpg"),
    (b"GIF8", "picture", ".gif"),
    (b"ISO-10303-21", "file", ".step"),
    (b"PK\x03\x04", "file", ".zip"),
]


def kind_of(path, url):
    with open(path, "rb") as f:
        head = f.read(2048)
    for magic, kind, ext in KINDS:
        if head.lstrip().startswith(magic) or head.startswith(magic):
            return kind, ext
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "picture", ".webp"
    low = head.lower()
    if b"<svg" in low and b"<html" not in low:
        return "picture", ".svg"
    if b"<html" in low or b"<!doctype html" in low:
        return "page", ".html"
    ext = os.path.splitext(url.split("?")[0].split("#")[0])[1].lower()
    return "file", ext if 1 < len(ext) <= 8 and ext[1:].isalnum() else ".bin"


def fetch(url, name):
    os.makedirs(HOME, exist_ok=True)
    part = f"{HOME}/{name}.part"
    got = subprocess.run(
        ["curl", "-sSL", "--fail", "--max-time", "90", "--max-filesize", "80000000"]
        + ["-A", AGENT, "-o", part, "--", url],
        capture_output=True,
        text=True,
    )
    if got.returncode != 0 or not os.path.exists(part) or not os.path.getsize(part):
        if os.path.exists(part):
            os.remove(part)
        return {"kind": "none", "why": (got.stderr or "nothing came").strip()[-300:]}
    kind, ext = kind_of(part, url)
    if kind == "page":
        os.remove(part)
        return {"kind": "page"}
    path = f"{HOME}/{name}{ext}"
    os.replace(part, path)
    out = {"kind": kind, "path": path, "bytes": os.path.getsize(path)}
    if kind == "pdf":
        import fitz

        doc = fitz.open(path)
        texts = [p.get_text() for p in doc]
        whole = "\n\n".join(f"## Page {i + 1}\n{t.strip()}" for i, t in enumerate(texts))
        text = f"{HOME}/{name}.txt"
        with open(text, "w", encoding="utf-8", errors="replace") as f:
            f.write(whole.replace("\x00", ""))
        with open(f"{text}.head", "w", encoding="utf-8", errors="replace") as f:
            f.write(whole.replace("\x00", "")[:20000])
        out.update(
            title=str((doc.metadata or {}).get("title") or "")[:200],
            pages=len(texts),
            chars=len(whole),
            text=text,
            drawn=[i + 1 for i, t in enumerate(texts) if len(t.strip()) < 200][:40],
        )
    return out


def look(path, page, region):
    import fitz
    from PIL import Image

    path = os.path.expanduser(path)
    if not os.path.exists(path):
        return {"why": f"{path}: no such file."}
    with open(path, "rb") as f:
        head = f.read(2048)
    pages = 1
    if head.lstrip().startswith(b"%PDF") or b"<svg" in head.lower():
        doc = fitz.open(path)
        pages = len(doc)
        if not 1 <= page <= pages:
            return {"why": f"It has {pages} pages; there is no page {page}."}
        sheet = doc[page - 1]
        r = sheet.rect
        if region:
            r = fitz.Rect(
                r.x0 + region[0] * r.width,
                r.y0 + region[1] * r.height,
                r.x0 + region[2] * r.width,
                r.y0 + region[3] * r.height,
            )
        zoom = EDGE / max(r.width, r.height)
        pix = sheet.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=r, alpha=False)
        im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    else:
        im = Image.open(path)
        im.load()
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            white = Image.new("RGBA", im.size, "white")
            white.alpha_composite(im)
            im = white
        im = im.convert("RGB")
        if region:
            w, h = im.size
            im = im.crop(
                (int(region[0] * w), int(region[1] * h), int(region[2] * w), int(region[3] * h))
            )
        im.thumbnail((EDGE, EDGE))
    im.save(LOOK, quality=80)
    return {"picture": LOOK, "pages": pages, "width": im.width, "height": im.height}


# What only stands on a drawing: a diameter, a scale. A page of text says neither beside its lines.
DRAWN = re.compile(r"[Ø⌀∅]\s?\d|\b\d+\s?:\s?\d+\b")
SMALL = 12  # points: an arrow head or a tick is no outline


def shown(sheet):
    """Whether a page shows a shape: one visible path with a width and a height, or lines that meet."""
    ends = []
    for d in sheet.get_drawings():
        light = lambda c: c is None or min(c) > 0.97
        if light(d.get("color") if "s" in d["type"] else None) and light(d.get("fill") if "f" in d["type"] else None):
            continue
        r = d["rect"]
        if r.width > SMALL and r.height > SMALL:
            return True
        if max(r.width, r.height) > SMALL and "s" in d["type"]:
            flat = r.width > r.height
            for p in ((r.x0, r.y0), (r.x1, r.y1)):
                if any(f != flat and abs(p[0] - x) + abs(p[1] - y) < 1.5 for x, y, f in ends):
                    return True
            ends += [(r.x0, r.y0, flat), (r.x1, r.y1, flat)]
    return False


def drawings(paths):
    import fitz

    out = {}
    for path in paths:
        path = os.path.expanduser(path)
        if not os.path.exists(path):
            continue
        with fitz.open(path) as doc:
            out[path] = [
                i + 1
                for i, sheet in enumerate(doc)
                if i < 60
                and DRAWN.search(sheet.get_text())
                and len(sheet.get_drawings()) > 1
                and not sheet.get_images()
                and not shown(sheet)
            ]
    return {"empty": out}


def main(argv):
    try:
        if argv[0] == "drawings":
            return drawings(argv[1:])
        if argv[0] == "fetch":
            return fetch(argv[1], argv[2])
        region = [float(x) for x in argv[3].split(",")] if argv[3] else None
        return look(argv[1], int(argv[2]), region)
    except Exception as err:  # a broken file is an answer, not a crash
        return {"kind": "none", "why": f"{type(err).__name__}: {err}"[:300]}


print(json.dumps(main(sys.argv[1:])))
