"""What a program on the desktop shows, by name, and one step at a time in it.

Reads the accessibility bus: the front window's buttons, fields, lists and texts with their places,
and every command of its menus without opening one. Presses with the real mouse. One JSON line in,
one JSON line out; it stays up between two questions.
"""

import json
import os
import subprocess
import sys
import time
from collections import Counter

import pyatspi as ax
from gi.repository import Atspi

# A program that stands still must not hold the whole job.
Atspi.set_timeout(2500, 8000)

ROLES = {
    "push button": "button", "toggle button": "check_box", "icon": "button",
    "menu": "menu_item", "menu item": "menu_item", "check menu item": "menu_item",
    "radio menu item": "menu_item", "check box": "check_box", "radio button": "radio_button",
    "text": "text_field", "entry": "text_field", "password text": "secure_text_field",
    "spin button": "text_field", "combo box": "combo_box", "page tab": "tab",
    "list item": "row", "table cell": "cell", "tree item": "cell", "link": "link",
    "label": "static_text", "paragraph": "static_text", "heading": "heading",
    "slider": "slider", "dialog": "dialog", "alert": "dialog",
    "document text": "text_area", "text area": "text_area",
}
ENTRIES = ("list item", "menu item", "table cell")
MENU = ("menu", "menu item", "check menu item", "radio menu item")
PRESS = {
    "press": ("click", 1),
    "double": ("click", "--repeat", 2, "--delay", 90, 1),
    "menu": ("click", 3),
    "set": ("click", "--repeat", 3, "--delay", 60, 1),
}
WIDTH, HEIGHT = 1280, 1024
ENV = dict(os.environ, DISPLAY=os.environ.get("DISPLAY", ":99"))

elements = []
commands = {}


def xdo(*args):
    out = subprocess.run(
        ["xdotool", *map(str, args)], env=ENV, capture_output=True, text=True, timeout=60
    )
    return out.stdout.strip()


def children(o, most=300):
    for i in range(min(o.childCount, most)):
        try:
            c = o.getChildAtIndex(i)
        except Exception:
            c = None
        if c is not None:
            yield c


def has(o, state):
    return o.getState().contains(state)


def usable(o):
    return has(o, ax.STATE_SENSITIVE) or has(o, ax.STATE_ENABLED)


def box(o):
    return o.queryComponent().getExtents(0)


def value_of(o, role):
    try:
        text = o.queryText().getText(0, 300)
    except Exception:
        try:
            text = str(o.queryValue().currentValue)
        except Exception:
            text = None
    return o.name if role == "combo_box" and not text else text


def entries(o):
    """What a list offers, so that a plan can name it without opening the list."""
    queue, found, seen = [o], [], 0
    while queue and seen < 90 and len(found) < 40:
        seen += 1
        for c in children(queue.pop(0), 40):
            role = c.getRoleName()
            if role in ENTRIES:
                if c.name:
                    found.append(c.name.strip()[:60])
            elif role in ("list", "menu", "window", "filler", "table"):
                queue.append(c)
    return list(dict.fromkeys(found))


def describe(o, role):
    try:
        e = box(o)
    except Exception:
        return None
    if e.width < 2 or e.height < 2 or e.x < 0 or e.y < 0:
        return None
    if e.x + e.width / 2 >= WIDTH or e.y + e.height / 2 >= HEIGHT:
        return None
    d = {
        "role": role, "name": (o.name or o.description or "").strip()[:200], "in": True,
        "x": e.x + e.width // 2, "y": e.y + e.height // 2, "w": e.width,
    }
    if role in ("text_field", "text_area", "combo_box"):
        d["value"] = value_of(o, role) or ""
        if not d["name"] or d["name"] == d["value"]:
            for r in o.getRelationSet():
                if r.getRelationType() == ax.RELATION_LABELLED_BY:
                    d["name"] = r.getTarget(0).name
    if role == "combo_box":
        try:
            offered = entries(o)
            if offered:
                d["opts"] = offered
        except Exception:
            pass
    if role in ("check_box", "radio_button"):
        d["value"] = "1" if has(o, ax.STATE_CHECKED) or has(o, ax.STATE_PRESSED) else "0"
    if has(o, ax.STATE_FOCUSED):
        d["focused"] = True
    if has(o, ax.STATE_SELECTED):
        d["selected"] = True
    # A field that only shows a result does not say that it is off.
    shows_only = o.getRoleName() in ("text", "entry") and not has(o, ax.STATE_EDITABLE)
    if not usable(o) or shows_only:
        d["disabled"] = True
    return d if d["name"] or d.get("value") or role == "text_field" else None


def walk(o, out, depth=0):
    if len(out) > 600 or depth > 40:
        return
    try:
        role = o.getRoleName()
        showing = has(o, ax.STATE_SHOWING) and has(o, ax.STATE_VISIBLE)
        if depth > 1 and not showing and role not in ("panel", "filler"):
            return
        if role in ROLES:
            d = describe(o, ROLES[role])
            if d:
                out.append(d)
                elements.append(o)
        if role == "combo box" and not has(o, ax.STATE_EXPANDED):
            return
        for c in children(o):
            walk(c, out, depth + 1)
    except Exception:
        return  # It went away while it was read.


def name_by_text(out):
    """A field without a name of its own goes by the text beside or above it, as a person reads it."""
    often = Counter((d["role"], d["name"]) for d in out)
    texts = [d for d in out if d["role"] == "static_text" and d["name"]]
    for d in out:
        if d["role"] not in ("text_field", "combo_box", "check_box", "slider", "text_area"):
            continue
        own = "" if d["name"] == d.get("value") else d["name"]
        if own and often[(d["role"], d["name"])] < 2:
            continue
        best = None
        for t in texts:
            down = d["y"] - t["y"]
            right = (d["x"] - d["w"] // 2) - (t["x"] + t["w"] // 2)
            left_edges = abs((t["x"] - t["w"] // 2) - (d["x"] - d["w"] // 2))
            if abs(down) < 14 and -6 <= right < 260:
                far = right + abs(down)
            elif 10 < down < 36 and left_edges < 40:
                far = 200 + down
            else:
                continue
            if best is None or far < best[0]:
                best = (far, t["name"])
        if best:
            d["name"] = f"{own} {best[1]}".strip().rstrip(":")


def front_program():
    pid = xdo("getactivewindow", "getwindowpid")
    for a in children(ax.Registry.getDesktop(0)):
        try:
            if str(a.get_process_id()) == pid:
                return a
        except Exception:
            pass
    return None


def see():
    elements.clear()
    out, title, program = [], xdo("getactivewindow", "getwindowname"), front_program()
    if program is None:
        return {"title": title, "url": "", "els": [], "app": ""}
    windows = list(children(program))
    active = [w for w in windows if has(w, ax.STATE_ACTIVE)]
    active = active or [w for w in windows if w.name == title] or windows
    for w in windows:
        if w in active or w.getRoleName() in ("window", "popup menu"):
            walk(w, out)
    name_by_text(out)
    return {"title": title, "url": "", "app": program.name, "els": out}


def place(o):
    """Where to press it: the middle of the part that shows, a panel may cut the rest off."""
    if not has(o, ax.STATE_SHOWING):
        raise RuntimeError("the screen changed")
    e = box(o)
    x0, y0, x1, y1 = e.x, e.y, e.x + e.width, e.y + e.height
    if "menu" not in o.getRoleName():
        p, up = o.parent, 0
        while p is not None and up < 25:
            if p.getRoleName() in ("application", "desktop frame", "combo box"):
                break
            if p.getRoleName() == "page tab":  # The tab itself, not the page that hangs on it.
                p, up = p.parent, up + 1
                continue
            try:
                c = box(p)
                if c.width > 4 and c.height > 4:
                    x0, y0 = max(x0, c.x), max(y0, c.y)
                    x1, y1 = min(x1, c.x + c.width), min(y1, c.y + c.height)
            except Exception:
                pass
            p, up = p.parent, up + 1
        if x1 - x0 < 4 or y1 - y0 < 4:
            raise RuntimeError("it is outside the part that shows")
    return (x0 + x1) // 2, (y0 + y1) // 2


def choose(combo, x, y, text):
    want, found = text.strip().lower(), []
    xdo("mousemove", x, y, "click", 1)
    time.sleep(0.35)

    def look(o, depth=0):
        if depth > 6:
            return
        for c in children(o):
            if (c.name or "").strip().lower() == want and c.getRoleName() in ENTRIES:
                found.append(c)
            look(c, depth + 1)

    look(combo)
    if not found:
        xdo("key", "Escape")
        raise RuntimeError("the list has no such entry")
    try:
        combo.querySelection().selectChild(found[0].getIndexInParent())
    except Exception:
        pass
    e = box(found[0])
    xdo("mousemove", e.x + min(e.width // 2, 60), e.y + e.height // 2, "click", 1)
    time.sleep(0.2)


def act(s):
    kind = s["do"]
    if kind == "key":
        xdo("key", "--clearmodifiers", s["key"])
        time.sleep(0.15)
        return {"ok": True}
    if kind == "at":
        xdo("mousemove", s["x"], s["y"], "sleep", 0.03, *PRESS[s["how"]])
        time.sleep(0.2)
        return {"ok": True}
    if kind == "type" and s.get("n") is None:  # Into whatever is being written in: a sheet's cell.
        xdo("type", "--delay", 8, "--", s["text"])
        time.sleep(0.15)
        return {"ok": True}
    o = elements[s["n"]]
    if kind == "type":
        if o.getRoleName() == "password text":
            raise RuntimeError("a password is the person's to type")
        if not has(o, ax.STATE_FOCUSED):
            xdo("mousemove", *place(o), "click", 1)
        xdo("type", "--delay", 8, "--", s["text"])
        time.sleep(0.15)
        return {"ok": True}
    if o.getRoleName() == "password text":
        raise RuntimeError("a password is the person's to type")
    if not usable(o):
        raise RuntimeError("it is disabled")
    x, y = place(o)
    if kind == "set" and o.getRoleName() == "combo box" and entries(o):
        choose(o, x, y, s["text"])
        return {"ok": True}
    if kind == "set" and o.getRoleName() in ("check box", "radio button", "toggle button"):
        on = has(o, ax.STATE_CHECKED) or has(o, ax.STATE_PRESSED)
        if on != (s["text"].strip().lower() in ("1", "true", "on", "yes")):
            xdo("mousemove", x, y, "sleep", 0.03, "click", 1)
        time.sleep(0.15)
        return {"ok": True}
    xdo("mousemove", x, y, "sleep", 0.03, *PRESS[kind])
    if kind == "set":
        time.sleep(0.05)
        xdo("key", "ctrl+a")
        xdo("type", "--delay", 8, "--", s["text"])
        time.sleep(0.06)
        try:  # What the field holds now, from the field itself.
            return {"ok": True, "value": o.queryText().getText(0, 300)}
        except Exception:
            return {"ok": True}
    time.sleep(0.15)
    return {"ok": True}


def menus():
    """Every command of the program's own menus, without opening one."""
    commands.clear()
    program, out = front_program(), []

    def look(o, path, depth):
        if depth > 8 or len(out) > 900:
            return
        for c in children(o, 150):
            try:
                role = c.getRoleName()
                if role in MENU:
                    name = (c.name or "").split("\t")[0].strip()
                    here = path + [name] if name else path
                    if name and c.childCount == 0 and " > ".join(here) not in commands:
                        commands[" > ".join(here)] = c
                        out.append({"path": " > ".join(here), "on": usable(c)})
                    look(c, here, depth + 1)
                elif role in ("menu bar", "popup menu", "frame", "filler", "panel", "window"):
                    look(c, path, depth + 1)
            except Exception:
                continue

    if program is not None:  # Two windows of one program: the menus of the one in front.
        front = [w for w in children(program) if has(w, ax.STATE_ACTIVE)]
        for w in front:
            look(w, [], 1)
        if not out:
            look(program, [], 0)
    return {"cmds": out}


def open_by_mouse(o):
    """Some programs stand still while a window they opened is up: go through the menu instead."""
    chain = []
    while o is not None and o.getRoleName() != "menu bar":
        if o.getRoleName() in MENU and o.name:
            chain.insert(0, o)
        o = o.parent
    for c in chain:
        for _ in range(15):
            e = box(c)
            if e.width > 4 and e.x >= 0 and e.y >= 0 and has(c, ax.STATE_SHOWING):
                break
            time.sleep(0.1)
        else:
            xdo("key", "Escape", "Escape")
            raise RuntimeError("the menu did not open")
        xdo("mousemove", e.x + min(e.width // 2, 40), e.y + e.height // 2, "sleep", 0.05, "click", 1)
        time.sleep(0.25)
    time.sleep(0.5)


def command(path):
    if path not in commands:
        menus()
    if path not in commands:
        raise RuntimeError("the program has no such command")
    action = commands[path].queryAction()
    if action.getName(0) != "Press":
        open_by_mouse(commands[path])
        return {"ok": True}
    try:
        action.doAction(0)
    except Exception as err:  # A command that opens a window answers only when it is closed.
        said = str(err).lower()
        if not any(x in said for x in ("did not receive a reply", "timeout", "noreply")):
            raise
    time.sleep(0.4)
    return {"ok": True}


for line in sys.stdin:
    try:
        job = json.loads(line)
        if job["cmd"] == "see":
            done = see()
        elif job["cmd"] == "menus":
            done = menus()
        elif job["cmd"] == "command":
            done = command(job["path"])
        else:
            done = act(job["step"])
    except Exception as err:
        done = {"error": str(err) or type(err).__name__}
    print(json.dumps(done), flush=True)
