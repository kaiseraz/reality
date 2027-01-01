"""
Documents of the web on a bot's computer: a data sheet, a drawing, a picture. The browser shows a
PDF but gives no text of it, so a bot that opened one read an empty page.

  fetch <url> <name>            keeps the file in ~/library/pages, and the text of a PDF beside it
  look <path> <page> <region>   makes one picture of a page, a picture or a part of either

  sheets <path> <name> <places> the pages as pictures in one page for the browser, with the places
                                that were taken from them ([{page, find}]) marked for reading.js
  drawings <path> ...           the pages that give dimensions of something they do not show

Each prints one line of JSON. What a document says is never run.
"""

import gzip
import html
import json
import os
import re
import shutil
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


def rows(sheet, page=None):
    """
    The lines of a page that stand in columns, as (cells, box). In its plain text a table falls apart:
    "Reference voltage" came in one place and its 1.25 in another, and nobody found it. Where a table has rules, all between two of them is one row, its name first.
    """
    lines = []
    for x0, y0, x1, y1, word, *_ in sorted(sheet.get_text("words", textpage=page), key=lambda w: w[1] + w[3]):
        mid, high = (y0 + y1) / 2, y1 - y0
        for line in reversed(lines[-8:]):
            if abs(line["mid"] - mid) < 0.45 * min(high, line["high"]):
                line["words"].append((x0, x1, y0, y1, word))
                break
        else:
            lines.append({"mid": mid, "high": high, "words": [(x0, x1, y0, y1, word)]})
    found = []
    for line in lines:
        words = sorted(line["words"])
        cells, end, starts = [], None, []
        for x0, x1, _, _, word in words:
            if end is None or x0 - end > max(9, 1.1 * line["high"]):
                cells.append(word)
                starts.append(x0)
            else:
                cells[-1] += " " + word
            end = max(x1, end or x1)
        pair = len(cells) == 2 and len(cells[0]) < 60 and len(cells[1]) < 40 and re.search(r"\d", cells[1])
        box = (words[0][0], min(w[2] for w in words), max(w[1] for w in words), max(w[3] for w in words))
        found.append((cells, box, starts, len(cells) > 2 or bool(pair)))
    if not any(f[3] for f in found):
        return []
    rules = []
    for d in sheet.get_drawings():
        for item in d["items"]:
            if item[0] == "l" and abs(item[1].y - item[2].y) < 1:
                rules.append((min(item[1].x, item[2].x), max(item[1].x, item[2].x), item[1].y))
            elif item[0] == "re" and item[1].height < 2:
                rules.append((item[1].x0, item[1].x1, item[1].y0))
    # Drawn cell by cell, a rule is the line that its pieces make. Those that part the rows reach the
    # left edge, where the names stand.
    whole = []
    for x0, x1, y in sorted(rules, key=lambda q: (round(q[2]), q[0])):
        if whole and abs(whole[-1][2] - y) < 1.5 and x0 - whole[-1][1] < 4:
            whole[-1][1] = max(whole[-1][1], x1)
        else:
            whole.append([x0, x1, y])
    rules = [q for q in whole if q[1] - q[0] > 20]
    edge = {}
    for cells, box, _, table in found:
        mid = (box[1] + box[3]) / 2
        over = [q for q in rules if q[0] <= box[2] and q[1] >= box[0]]
        if not over:
            continue
        left = min(q[0] for q in over)
        cuts = sorted({round(q[2], 1) for q in over if q[0] < left + 15})
        up = max((c for c in cuts if c <= mid), default=None)
        down = min((c for c in cuts if c > mid), default=None)
        if up is not None and down is not None and down - up < 200:
            edge.setdefault((up, down), []).append((cells, box, _, table, left))
    out, done = [], set()
    for band, parts in edge.items():
        if len(parts) < 2 or not any(q[3] for q in parts):
            continue
        # A box of plain text between two rules is no table.
        if sum(len(q[0]) for q in parts) < 3 or any(len(c) > 90 for q in parts for c in q[0]):
            continue
        name, rest = [], []
        for cells, box, starts, _, left in sorted(parts, key=lambda q: q[1][1]):
            done.add(box)
            for c, x in zip(cells, starts):
                (name if x < left + 15 else rest).append(c)
        boxes = [q[1] for q in parts]
        box = (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
        out.append((([" ".join(name)] if name else []) + rest, box))
    out += [(cells, box) for cells, box, _, table in found if table and box not in done]
    return sorted(out, key=lambda q: q[1][1])


def page_text(sheet):
    # A paragraph is one block: with an empty line between them they stay apart, where a page came
    # as one paragraph and a name could not be told from the next value.
    page = sheet.get_textpage()
    text = "\n\n".join(b[4].strip() for b in sheet.get_text("blocks", textpage=page) if b[6] == 0)
    table = ["| " + " | ".join(c.replace("|", "/") for c in cells) + " |" for cells, _ in rows(sheet, page)]
    return text + ("\n\n" + "\n".join(table) if text and table else "")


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
        texts = [page_text(p) for p in doc]
        whole = "\n\n".join(f"## Page {i + 1}\n{t.strip()}" for i, t in enumerate(texts))
        text = f"{HOME}/{name}.txt"
        with open(text, "w", encoding="utf-8", errors="replace") as f:
            f.write(whole.replace("\x00", ""))
        with open(f"{text}.head", "w", encoding="utf-8", errors="replace") as f:
            f.write(whole.replace("\x00", "")[:20000])
        # Packed, because every piece that leaves the computer is a call of its own.
        with gzip.open(f"{text}.gz", "wb") as f:
            f.write(whole.replace("\x00", "").encode("utf-8", "replace"))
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


MOST_SHEETS = 40


def sheets(path, name, places):
    """A PDF as a page the browser can scroll and mark; its own viewer lets nobody do either."""
    import fitz

    doc = fitz.open(os.path.expanduser(path))
    spots = {}
    for i, p in enumerate(places):
        n = int(p["page"]) - 1
        if not 0 <= n < len(doc):
            continue
        words = p["find"].split()
        rects = []
        # Written over two columns or with a sign of its own, the beginning still finds it.
        bare = lambda s: re.sub(r"[\W_]+", "", s)
        row = " | " in p["find"] and next(
            (b for cells, b in rows(doc[n]) if bare("".join(cells)) == bare(p["find"])), None
        )
        if row:
            spots.setdefault(n, []).append((i, fitz.Rect(row)))
            continue
        for part in (p["find"], " ".join(words[:8]), " ".join(words[:4])):
            rects = part.strip() and doc[n].search_for(part)
            if rects:
                break
        if rects:
            box = fitz.Rect(rects[0])
            for r in rects[1:]:
                # Said again elsewhere on the page is another place, not more of this one.
                if r.y0 - box.y1 < 2 * r.height and box.y0 - r.y1 < 2 * r.height:
                    box |= r
            spots.setdefault(n, []).append((i, box))
    near = {0} | {m for n in spots for m in (n - 1, n, n + 1)}
    some = [n for n in range(len(doc)) if len(doc) <= MOST_SHEETS or n in near][:MOST_SHEETS]
    out = f"/tmp/reality-sheets/{name}"
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    body, marked = [], []
    for n in some:
        sheet = doc[n]
        sheet.get_pixmap(matrix=fitz.Matrix(1100 / sheet.rect.width, 1100 / sheet.rect.width), alpha=False).save(
            f"{out}/{n + 1}.png"
        )
        r = sheet.rect
        at = ""
        for i, b in sorted(spots.get(n, []), key=lambda s: s[1].y0):
            marked.append(i)
            at += '<i data-place style="left:%.3f%%;top:%.3f%%;width:%.3f%%;height:%.3f%%"></i>' % (
                100 * (b.x0 - r.x0) / r.width,
                100 * (b.y0 - r.y0) / r.height,
                100 * b.width / r.width,
                100 * b.height / r.height,
            )
        body.append(f'<p>Page {n + 1} of {len(doc)}</p><div><img src="{n + 1}.png">{at}</div>')
    title = html.escape(name)
    with open(f"{out}/index.html", "w", encoding="utf-8") as f:
        f.write(
            f'<!doctype html><meta charset="utf-8"><title>{title}</title><style>'
            "body{margin:0;background:#e9e9ea;font:13px system-ui,sans-serif;color:#555}"
            "p{margin:18px auto 6px;max-width:1000px}div{position:relative;max-width:1000px;margin:auto}"
            "img{display:block;width:100%}i{position:absolute}</style>" + "".join(body)
        )
    return {"path": f"{out}/index.html", "marked": marked}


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
        if argv[0] == "sheets":
            return sheets(argv[1], argv[2], json.loads(argv[3]))
        if argv[0] == "fetch":
            return fetch(argv[1], argv[2])
        region = [float(x) for x in argv[3].split(",")] if argv[3] else None
        return look(argv[1], int(argv[2]), region)
    except Exception as err:  # a broken file is an answer, not a crash
        return {"kind": "none", "why": f"{type(err).__name__}: {err}"[:300]}


print(json.dumps(main(sys.argv[1:])))
