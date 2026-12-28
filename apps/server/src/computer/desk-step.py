"""
One step on a bot's desktop, run on its computer in a single call to a Python session kept on
it (Jupyter, through the computer's API: about 50 ms, where a shell command took 400 ms and starting
Python another 200): the actions (xdotool commands
built and checked by the server), then a wait until the screen is calm, then the open windows and
the text on the screen with its position. It prints one line of JSON.

Reading text is the slow part, so it is read only where the screen changed since the last step:
the last frame and its words are kept in /tmp/reality-screen, the changed bands are read again
and the words elsewhere are kept. Tesseract runs on one thread: the computer has two CPUs, and
its own threads only fought each other (4.7 s against 2.7 s for a full screen).

No single way of reading finds everything: one misses what stands in a button, the next what stands
before a field. "deep" reads the whole screen in two more ways at once and adds what they found; it
is asked for when a label a bot wants was not among the words.

The job: {"pre": shell or null, "actions": [shell], "settle": bool, "read": bool, "deep": bool}.
"""

import base64
import hashlib
import json
import os
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageChops, ImageGrab

DISPLAY = ":99"
STATE = "/tmp/reality-screen"
SCALE = 2  # menu text reads as well at 2x as at 3x, and the enlarging is cheaper
BAND = 32  # rows compared at a time to find what changed
PAD = 8
QUIET_S = 0.6  # nothing changed this long after the action: it is done
STILL_S = 0.25  # changed and then still this long: a page or a dialog comes in more than one go
MOST_S = 2.5  # a screen that never calms down (an animation) is taken as it is
ENV = dict(os.environ, DISPLAY=DISPLAY, OMP_THREAD_LIMIT="1")
HOVER_S = 0.05  # what lights up under the pointer does so before the click is judged

def pointer_to(cmd):
    """The pointer in its own look, gliding to where the action starts (desk-pointer.py)."""
    try:
        if not globals().get("POINTER_DRESSED"):
            globals()["POINTER_DRESSED"] = True
            dress_pointer()
    except Exception:
        pass
    try:
        return glide(cmd)
    except Exception:
        return False



def grab():
    return ImageGrab.grab(xdisplay=DISPLAY)


def sig(im):
    return hashlib.md5(im.tobytes()).digest()


def calm(before):
    """Waits for the action to show and the screen to stop changing."""
    t0 = time.time()
    prev = None
    since = t0
    changed = False
    while True:
        im = grab()
        h = sig(im)
        if h != before:
            changed = True
        waited = time.time() - t0
        if h != prev:
            since = time.time()
        elif changed and time.time() - since >= STILL_S:
            return im
        if not changed and waited >= QUIET_S:
            return im
        if waited >= MOST_S:
            return im
        prev = h
        time.sleep(0.04)


def windows():
    out = subprocess.run(
        "A=$(xdotool getactivewindow 2>/dev/null); "
        'for w in $(xdotool search --onlyvisible --name ".+" 2>/dev/null); do '
        "n=$(xdotool getwindowname $w 2>/dev/null); "
        '[ "$w" = "$A" ] && echo "* $n" || echo "  $n"; done | sort -u',
        shell=True,
        env=ENV,
        capture_output=True,
        text=True,
        timeout=15,
    )
    return out.stdout


def regions(prev, now):
    """Boxes around what changed, band by band; neighbouring changed bands become one box."""
    w, h = now.size
    diff = ImageChops.difference(prev, now)
    boxes = []
    for top in range(0, h, BAND):
        box = diff.crop((0, top, w, min(h, top + BAND))).getbbox()
        if not box:
            continue
        x0, y0, x1, y1 = box[0], top + box[1], box[2], top + box[3]
        last = boxes[-1] if boxes else None
        if last and y0 - last[3] <= BAND:
            boxes[-1] = (min(last[0], x0), last[1], max(last[2], x1), y1)
        else:
            boxes.append((x0, y0, x1, y1))
    boxes = [
        (max(0, a - PAD), max(0, b - PAD), min(w, c + PAD), min(h, d + PAD)) for a, b, c, d in boxes
    ]
    if len(boxes) > 3:
        boxes = [
            (
                min(b[0] for b in boxes),
                min(b[1] for b in boxes),
                max(b[2] for b in boxes),
                max(b[3] for b in boxes),
            )
        ]
    return boxes


def read(im, box, n, psm="11", scale=SCALE):
    """Words in one box, in screen pixels: [key, left, top, width, height, text]."""
    x0, y0, x1, y1 = box
    part = im.crop(box).convert("L")
    part = part.resize((part.width * scale, part.height * scale), Image.BILINEAR)
    path = f"{STATE}/part-{psm}.pgm"
    part.save(path)
    out = subprocess.run(
        ["tesseract", path, "stdout", "--psm", psm, "tsv"],
        env=ENV,
        capture_output=True,
        text=True,
        timeout=40,
    ).stdout
    words = []
    for line in out.split("\n")[1:]:
        c = line.split("\t")
        if len(c) < 12 or c[0] != "5":
            continue
        text = "\t".join(c[11:]).strip()
        try:
            conf = float(c[10])
        except ValueError:
            continue
        if conf < 30 or not any(ch.isalnum() for ch in text):
            continue
        words.append(
            [
                f"{n}.{c[2]}.{c[3]}.{c[4]}",
                x0 + int(c[6]) / scale,
                y0 + int(c[7]) / scale,
                int(c[8]) / scale,
                int(c[9]) / scale,
                text,
            ]
        )
    return words


def inside(word, box):
    cx = word[1] + word[3] / 2
    cy = word[2] + word[4] / 2
    return box[0] <= cx < box[2] and box[1] <= cy < box[3]


def read_deep(im, words):
    """The words plus those two other ways of reading find where none stood yet."""
    whole = (0, 0, im.width, im.height)
    stamp = int(time.time() * 1000) % 100000
    with ThreadPoolExecutor(2) as pool:
        more = list(
            pool.map(lambda p: read(im, whole, f"{stamp}-d{p}", p, 3), ["3", "6"])
        )
    words = list(words)
    for found in more:
        known = [(w[1], w[2], w[1] + w[3], w[2] + w[4]) for w in words]
        words += [w for w in found if not any(inside(w, k) for k in known)]
    return words


def reality_desk_step(job):
    ms = {}
    started = time.time()

    def lap(name, since):
        ms[name] = round((time.time() - since) * 1000)

    result = {}
    os.makedirs(STATE, exist_ok=True)
    if job.get("pre"):
        subprocess.run(job["pre"], shell=True, env=ENV, capture_output=True, timeout=15)

    t = time.time()
    frame = grab()
    before = sig(frame)
    for i, cmd in enumerate(job.get("actions", [])):
        if pointer_to(cmd):
            time.sleep(HOVER_S)
            before = sig(grab())
        done = subprocess.run(cmd, shell=True, env=ENV, capture_output=True, text=True, timeout=110)
        if done.returncode != 0:
            result["failed"] = {
                "index": i,
                "code": done.returncode,
                "output": (done.stdout + done.stderr)[-500:],
            }
            break
        if job.get("settle") and i < len(job["actions"]) - 1:
            before = sig(calm(before))
    lap("act", t)

    t = time.time()
    if job.get("settle") and job.get("actions"):
        frame = calm(before)
    else:
        frame = grab()
    lap("settle", t)

    t = time.time()
    result["windows"] = windows()
    lap("windows", t)

    if job.get("read"):
        t = time.time()
        raw = f"{STATE}/frame.raw"
        cache = f"{STATE}/words.json"
        prev = None
        words = []
        try:
            meta = json.load(open(cache))
            if tuple(meta["size"]) == frame.size:
                prev = Image.frombytes("RGB", frame.size, open(raw, "rb").read())
                words = meta["words"]
        except (OSError, ValueError, KeyError):
            pass
        boxes = [(0, 0, frame.width, frame.height)] if prev is None else regions(prev, frame)
        if boxes:
            words = [wd for wd in words if not any(inside(wd, b) for b in boxes)]
            stamp = int(time.time() * 1000) % 100000
            for n, box in enumerate(boxes):
                words += read(frame, box, f"{stamp}-{n}")
        if job.get("deep"):
            words = read_deep(frame, words)
        if boxes or job.get("deep"):
            with open(raw, "wb") as f:
                f.write(frame.tobytes())
            with open(cache, "w") as f:
                json.dump({"size": frame.size, "words": words}, f)
        result["words"] = words
        result["read"] = [list(b) for b in boxes]
        lap("read", t)

    ms["all"] = round((time.time() - started) * 1000)
    result["ms"] = ms
    return result
