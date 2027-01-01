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


# What begins like this begins something of its own.
BEGINS = re.compile(r"\s*([•▪◦‣·*–—-]\s|\(?\w{1,2}[.)]\s|(§ ?)?[A-Z]{0,3} ?\d+(\.\d+)+)")


def paragraphs(sheet, page):
    """What stands together, as (box, text): many a document writes every line as one of its own."""
    lines = []
    for b in sheet.get_text("dict", textpage=page)["blocks"]:
        for i, l in enumerate(b.get("lines", ())):
            text = "".join(s["text"] for s in l["spans"])
            if text.strip():
                size = max(s["size"] for s in l["spans"])
                lines.append((l["bbox"], text.strip(), size, i == 0))
    # How far lines go that begin at the same place: one that ends before it ends its paragraph.
    wide = {}
    for box, *_ in lines:
        x = round(box[0] / 3)
        wide[x] = max(wide.get(x, 0), box[2])
    out, last = [], None
    for box, text, size, first in lines:
        if last is None:
            new = True
        else:
            up, before, was, mark = last
            end = max(wide.get(round(up[0] / 3) + k, 0) for k in (-1, 0, 1))
            gap = box[1] - up[3]
            under = abs(box[0] - up[0]) < 3 or (mark and 0 < box[0] - up[0] < 30)
            new = first and not (
                under
                and -0.3 * size < gap < 0.75 * size
                and abs(size - was) < 0.5
                and up[2] - up[0] > 0.75 * (end - up[0])
                and len(before) > 25
                and not BEGINS.match(text)
            )
        if new:
            out.append([list(box), text])
        else:
            b = out[-1][0]
            out[-1][0] = [min(b[0], box[0]), min(b[1], box[1]), max(b[2], box[2]), max(b[3], box[3])]
            out[-1][1] += "\n" + text
        last = (box, text, size, bool(BEGINS.match(text)) and (new or not first))
    return out


def margins(pages):
    """The lines at the top and the bottom that come again on page after page."""
    seen = {}
    for high, parts in pages:
        for key in {k for box, text in parts for k in [margin_of(high, box, text)] if k}:
            seen[key] = seen.get(key, 0) + 1
    return {k for k, n in seen.items() if n > 3}


def margin_of(high, box, text):
    edge = box[3] < high * 0.1 or box[1] > high * 0.9
    if not edge or len(text) > 150 or re.match(r"\d+(\.\d+)+\.? ", text):
        return None
    # Only the number of the page differs from one to the next.
    return re.sub(r"^\d+\s|\s\d+$|^\d+$", "#", " ".join(text.split()))


def page_text(sheet, page, parts):
    # With an empty line between them paragraphs stay apart, where a page came as one and a name
    # could not be told from the next value.
    text = "\n\n".join(t for _, t in parts)
    table = ["| " + " | ".join(c.replace("|", "/") for c in cells) + " |" for cells, _ in rows(sheet, page)]
    return text + ("\n\n" + "\n".join(table) if text and table else "")


def fetch(url, name, words=True):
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
    if kind == "pdf" and words:
        import fitz

        doc = fitz.open(path)
        pages = []
        for p in doc:
            page = p.get_textpage()
            pages.append((p.rect.height, paragraphs(p, page)))
        again = margins(pages)
        texts = [
            page_text(p, p.get_textpage(), [q for q in parts if margin_of(high, *q) not in again])
            for p, (high, parts) in zip(doc, pages)
        ]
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


MOST_SHEETS = 40  # one below the other; a longer document is laid out as a whole first
MOST_LARGE = 16  # of those the pages with something on them, large


def whole_of(sheet, find):
    """All the lines a text stands in on the page, however it is broken there."""
    import fitz

    bare = lambda s: re.sub(r"[\W_]+", "", s).lower()
    want = bare(find)
    words = sheet.get_text("words")
    text, at = "", []
    for w in words:
        b = bare(w[4])
        text += b
        at += [w] * len(b)
    i = text.find(want) if len(want) > 11 else -1
    if i < 0:
        return None
    box = fitz.Rect(at[i][:4])
    for w in at[i : i + len(want)]:
        box |= fitz.Rect(w[:4])
    return box if box.height < sheet.rect.height * 0.4 else None


def sheets(path, name, places):
    """A PDF as a page the browser can scroll and mark; its own viewer lets nobody do either."""
    import fitz

    doc = fitz.open(os.path.expanduser(path))
    spots = {}
    # Words, and no drawing: they are tinted as well as framed.
    said = set()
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
            # Two words alone would find the title at the top of the page.
            if part != p["find"] and len(part.split()) < 4:
                continue
            rects = part.strip() and doc[n].search_for(part)
            if rects:
                break
        drawn = p.get("cut") and figure_of(doc[n], p["cut"])
        if drawn:
            spots.setdefault(n, []).append((i, drawn | rects[0] if rects else drawn))
        elif whole_of(doc[n], p["find"]):
            spots.setdefault(n, []).append((i, whole_of(doc[n], p["find"])))
            said.add(i)
        elif rects:
            said.add(i)
            box = fitz.Rect(rects[0])
            for r in rects[1:]:
                # Said again elsewhere on the page is another place, not more of this one.
                if r.y0 - box.y1 < 2 * r.height and box.y0 - r.y1 < 2 * r.height:
                    box |= r
            spots.setdefault(n, []).append((i, box))
    out = f"/tmp/reality-sheets/{name}"
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    body, marked = [], []
    box = lambda b, r: 'style="left:%.2f%%;top:%.2f%%;width:%.2f%%;height:%.2f%%"' % (
        100 * (b.x0 - r.x0) / r.width,
        100 * (b.y0 - r.y0) / r.height,
        100 * b.width / r.width,
        100 * b.height / r.height,
    )

    def sheet_of(n, width, quality):
        sheet = doc[n]
        r = sheet.rect
        file = f"{n + 1}-{width}.jpg"
        sheet.get_pixmap(matrix=fitz.Matrix(width / r.width, width / r.width), alpha=False).save(
            f"{out}/{file}", jpg_quality=quality
        )
        # All that is read on it, paragraph by paragraph, and what was taken from it.
        # Of hundreds of pages the first ones are enough to begin with.
        wait = ' loading="lazy"' if width < 1000 and n > 30 else ""
        at = "".join(f"<b {box(fitz.Rect(b[:4]), r)}></b>" for b in sheet.get_text("blocks") if b[4].strip())
        for i, b in sorted(spots.get(n, []), key=lambda s: s[1].y0):
            marked.append(i)
            at += f'<i data-place{" data-words" if i in said else ""} {box(b, r)}></i>'
        return f'<div style="aspect-ratio:{r.width:.0f}/{r.height:.0f}"><img data-sheet{wait} src="{file}">{at}</div>'

    some = range(len(doc))
    if len(doc) > MOST_SHEETS:
        body.append(f"<h1>All {len(doc)} pages</h1><section>")
        body += [sheet_of(n, 320, 72) for n in some]
        body.append("</section>")
        some = sorted(sorted(spots, key=lambda n: -len(spots[n]))[:MOST_LARGE])
        if some:
            body.append("<h1>What was found in them</h1>")
    for n in some:
        body.append(f"<p>Page {n + 1} of {len(doc)}</p>" + sheet_of(n, 1100, 88))
    title = html.escape(name)
    with open(f"{out}/index.html", "w", encoding="utf-8") as f:
        f.write(
            f'<!doctype html><meta charset="utf-8"><title>{title}</title><style>'
            "body{margin:0;background:#e9e9ea;font:13px system-ui,sans-serif;color:#555}"
            "p{margin:18px auto 6px;max-width:1000px}div{position:relative;max-width:1000px;margin:auto}"
            "img{display:block;width:100%}i,b{position:absolute}"
            "b.read{outline:1.5px solid #111;outline-offset:2px;background:rgba(0,0,0,.07)}"
            "h1{max-width:1240px;margin:22px auto 12px;font-size:20px;font-weight:500;color:#111}"
            "section{max-width:1240px;margin:auto;display:grid;grid-template-columns:repeat(6,1fr);gap:12px}"
            "section div{width:100%}section div.hit{outline:4px solid #e5141e;outline-offset:1px}section b.read{outline-width:1px;outline-offset:0}</style>" + "".join(body)
        )
    return {"path": f"{out}/index.html", "marked": marked}


# What only stands on a drawing: a diameter, a scale. A page of text says neither beside its lines.
DRAWN = re.compile(r"[Ø⌀∅]\s?\d|\b\d+\s?:\s?\d+\b")
SMALL = 12  # points: an arrow head or a tick is no outline


def figure_of(sheet, find):
    """Where the picture is that a caption speaks of, or the equation with this number."""
    import fitz

    page = sheet.rect
    blocks = [(fitz.Rect(b[:4]), b[4]) for b in sheet.get_text("blocks") if b[6] == 0]
    # Another caption ends a figure as well as a paragraph does.
    other = re.compile(r"\s*(fig|abb|drawing|table|tab|zeichnung)", re.I)
    prose = [r for r, t in blocks if (len(t.split()) >= 9 and r.width > 110) or other.match(t)]
    if re.fullmatch(r"\(\S{1,8}\)", find):
        spots = [r for r in sheet.search_for(find) if not any(p.contains(r) and p.height > 40 for p in prose)]
        if not spots:
            return None
        at = max(spots, key=lambda r: r.x1)
        column = [p.x0 for p in prose if abs(p.x1 - at.x1) < 25]
        box = fitz.Rect(min(column, default=page.width * 0.08) - 4, at.y0 - 30, at.x0 - 3, at.y1 + 30)
        for p in prose:
            if p.contains(at) or p.x1 < box.x0 or p.x0 > box.x1:
                continue
            if p.y1 <= at.y0 + 3:
                box.y0 = max(box.y0, p.y1)
            elif p.y0 >= at.y1 - 3:
                box.y1 = min(box.y1, p.y0)
        return box if box.height > 9 else None
    words = find.split()
    spots = sheet.search_for(" ".join(words[:9])) or sheet.search_for(" ".join(words[:5]))
    if not spots:
        return None
    caption = max((r for r, _ in blocks if r.intersects(spots[0])), key=lambda r: r.width, default=spots[0])
    if caption.height > 90:
        caption = spots[0]
    # What stands on page after page is the mark of a journal.
    marks = {}
    for n in range(min(len(sheet.parent), 60)):
        for i in {q[0] for q in sheet.parent.get_page_images(n)}:
            marks[i] = marks.get(i, 0) + 1
    drawn = [fitz.Rect(i["bbox"]) for i in sheet.get_image_info(xrefs=True) if marks.get(i["xref"], 0) < 3]
    drawn += list(sheet.cluster_drawings())
    drawn = [r & page for r in drawn if r.width > 30 and r.height > 20 and not (r.width > page.width * 0.97 and r.height > page.height * 0.9)]
    beside = lambda r: r.x0 < caption.x1 + 20 and r.x1 > caption.x0 - 20
    for above in (True, False):
        near = [p for p in prose if beside(p) and not p.intersects(caption) and not any(d.contains(p) for d in drawn)]
        if above:
            edge = max([p.y1 for p in near if p.y1 <= caption.y0 + 2], default=page.y0)
            got = [d for d in drawn if beside(d) and d.y1 <= caption.y0 + 12 and d.y0 >= edge - 12]
        else:
            edge = min([p.y0 for p in near if p.y0 >= caption.y1 - 2], default=page.y1)
            got = [d for d in drawn if beside(d) and d.y0 >= caption.y1 - 12 and d.y1 <= edge + 12]
        # The mark of a journal at the top of the page is not what the caption below speaks of.
        if got and min(min(abs(d.y1 - caption.y0), abs(d.y0 - caption.y1)) for d in got) < 90:
            box = fitz.Rect(got[0])
            for d in got:
                box |= d
            # Letters and dimensions at its edge belong to it.
            for r, t in blocks:
                if len(t.split()) < 9 and r.intersects(box + (-14, -14, 14, 14)):
                    box |= r
            if box.height > 45 and box.width > 60:
                return (box + (-5, -5, 5, 5)) & page
    return None


def pictures(wanted):
    """Drawings as pictures the app can keep: of the web, or cut out of the page of a document."""
    import base64
    import io
    from concurrent.futures import ThreadPoolExecutor

    import fitz
    from PIL import Image

    def one(w):
        try:
            path = f"{HOME}/{w['name']}.pdf"
            if w.get("page") and os.path.exists(path):
                return path
            return fetch(w["url"], w["name"], words=False).get("path")
        except Exception:
            return None

    addresses = {w["name"]: w for w in wanted}
    with ThreadPoolExecutor(4) as pool:
        paths = dict(zip(addresses, pool.map(one, addresses.values())))
    out, had = {}, {}
    for i, w in enumerate(wanted):
        path = paths.get(w["name"])
        if not path or had.get(w["of"], 0) >= w["most"]:
            continue
        try:
            if w.get("page"):
                with fitz.open(path) as doc:
                    sheet = doc[int(w["page"]) - 1]
                    box = figure_of(sheet, w.get("find") or "")
                    if not box:
                        continue
                    zoom = min(4, 900 / max(box.width, box.height))
                    pix = sheet.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=box, alpha=False)
                    im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
            else:
                seen = look(path, 1, None)
                im = Image.open(seen["picture"])
                im.thumbnail((900, 900))
                if min(im.size) < 150:
                    continue
            # A piece without anything on it is no drawing.
            if im.convert("L").getextrema()[0] > 200:
                continue
            ink = im.convert("L").point(lambda v: 255 if v < 235 else 0).getbbox()
            if w.get("page") and ink:
                im = im.crop((max(0, ink[0] - 14), max(0, ink[1] - 14), min(im.width, ink[2] + 14), min(im.height, ink[3] + 14)))
            kept = io.BytesIO()
            im.save(kept, "WEBP", quality=72)
            out[i] = base64.b64encode(kept.getvalue()).decode()
            had[w["of"]] = had.get(w["of"], 0) + 1
        except Exception:
            continue
    path = "/tmp/reality-pictures.json.gz"
    with gzip.open(path, "wb") as f:
        f.write(json.dumps(out).encode())
    return {"pictures": path}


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
        if argv[0] == "pictures":
            return pictures(json.loads(argv[1]))
        if argv[0] == "sheets":
            return sheets(argv[1], argv[2], json.loads(argv[3]))
        if argv[0] == "fetch":
            return fetch(argv[1], argv[2])
        region = [float(x) for x in argv[3].split(",")] if argv[3] else None
        return look(argv[1], int(argv[2]), region)
    except Exception as err:  # a broken file is an answer, not a crash
        return {"kind": "none", "why": f"{type(err).__name__}: {err}"[:300]}


print(json.dumps(main(sys.argv[1:])))
