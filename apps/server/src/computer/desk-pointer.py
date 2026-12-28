"""
The mouse pointer on a bot's desktop: how it looks and how it moves.

The person watches this pointer, so it is easy to see on any window (a round black arrow with a
white edge) and it glides to where it clicks instead of jumping there. The shapes are drawn here and
written as an X cursor theme in ~/.icons, which programs take up as they start; those already open
get them through XFixes.

Run once when a computer starts, and part of the code of every desktop step (desk-step.py). Nothing
here may ever stop a click: whatever fails, the pointer jumps and looks as it did before.
"""

import ctypes
import math
import os
import re
import struct
import time

POINTER_DISPLAY = ":99"
POINTER_THEME = os.path.expanduser("~/.icons/default")
POINTER_LOOK = "2"  # one more when the drawing changes: computers with the old one draw it again
POINTER_FILL = (14, 15, 19, 255)  # black and white, like Reality
POINTER_EDGE = (255, 255, 255, 255)
# Links and buttons keep the arrow: one calm pointer, not a new shape every few pixels.
POINTER_NAMES = {
    "arrow": [
        "left_ptr", "default", "arrow", "top_left_arrow", "pointer", "hand", "hand1", "hand2",
        "pointing_hand", "left_ptr_watch", "watch", "wait", "progress", "half-busy",
        "e29285e634086352946a0e7090d73106", "9d800788f1b08800ae810202380a0822",
    ],
    "text": ["text", "xterm", "ibeam"],
}
POINTER_MENUS = ("_MENU", "_COMBO")


def _pointer_picture(shape):
    """One shape as (picture, hot x, hot y), drawn large and scaled down so that its edge is smooth."""
    from PIL import Image, ImageDraw, ImageFilter

    size, up = 44, 8
    if shape == "arrow":
        points = [(7, 6), (33, 16), (20.5, 20.5), (16, 33)]
        path, edge, body, hot = points + points[:1], 8.4, 3.6, (5, 4)
    else:
        path, edge, body, hot = [(22, 11), (22, 33)], 6.6, 2.8, (22, 22)

    def drawn(width, colour):
        im = Image.new("RGBA", (size * up, size * up), colour[:3] + (0,))
        d = ImageDraw.Draw(im)
        at = [(x * up, y * up) for x, y in path]
        if len(at) > 2:
            d.polygon(at, fill=colour)
        r = width * up / 2
        d.line(at, fill=colour, width=round(2 * r))
        for x, y in at:
            d.ellipse((x - r, y - r, x + r, y + r), fill=colour)
        return im

    shade = drawn(edge, (0, 0, 0, 105)).filter(ImageFilter.GaussianBlur(1.6 * up))
    im = Image.new("RGBA", shade.size, (0, 0, 0, 0))
    im.alpha_composite(shade, (0, round(1.4 * up)))
    im.alpha_composite(drawn(edge, POINTER_EDGE))
    im.alpha_composite(drawn(body, POINTER_FILL))
    return im.resize((size, size), Image.LANCZOS), hot[0], hot[1]


def _pointer_file(im, hot_x, hot_y, nominal=24):
    """The picture in the Xcursor file format: a header, one entry, the pixels as premultiplied ARGB."""
    pixels = b"".join(
        struct.pack("<BBBB", b * a // 255, g * a // 255, r * a // 255, a)
        for r, g, b, a in struct.iter_unpack("4B", im.tobytes())
    )
    head = b"Xcur" + struct.pack("<III", 16, 0x10000, 1)
    entry = struct.pack("<III", 0xFFFD0002, nominal, 28)
    image = struct.pack(
        "<IIIIIIIII", 36, 0xFFFD0002, nominal, 1, im.width, im.height, hot_x, hot_y, 0
    )
    return head + entry + image + pixels


@ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)
def _pointer_error(_display, _event):
    """A window that closes while it is looked at is no matter; X would end the whole program."""
    return 0


def _pointer_x():
    """A connection to the desktop and the X libraries."""
    x = ctypes.CDLL("libX11.so.6")
    x.XSetErrorHandler.argtypes = [ctypes.c_void_p]
    x.XSetErrorHandler.restype = ctypes.c_void_p
    x.XSetErrorHandler(ctypes.cast(_pointer_error, ctypes.c_void_p))
    x.XOpenDisplay.restype = ctypes.c_void_p
    x.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x.XDefaultRootWindow.restype = ctypes.c_ulong
    x.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    x.XCloseDisplay.argtypes = [ctypes.c_void_p]
    x.XFlush.argtypes = [ctypes.c_void_p]
    x.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    dpy = x.XOpenDisplay(POINTER_DISPLAY.encode())
    if not dpy:
        raise OSError("no desktop")
    return x, dpy


def dress_pointer():
    """Writes the theme (once) and gives it to the desktop and to the programs already open."""
    mark = f"{POINTER_THEME}/reality-{POINTER_LOOK}"
    new = not os.path.exists(mark)
    if new:
        os.makedirs(f"{POINTER_THEME}/cursors", exist_ok=True)
        for shape, names in POINTER_NAMES.items():
            data = _pointer_file(*_pointer_picture(shape))
            for name in names:
                path = f"{POINTER_THEME}/cursors/{name}"
                with open(path + ".new", "wb") as f:
                    f.write(data)
                os.replace(path + ".new", path)
        with open(f"{POINTER_THEME}/index.theme", "w") as f:
            f.write("[Icon Theme]\nName=Reality\nInherits=Adwaita\n")
        open(mark, "w").close()

    x, dpy = _pointer_x()
    try:
        cur = ctypes.CDLL("libXcursor.so.1")
        fix = ctypes.CDLL("libXfixes.so.3")
        cur.XcursorFilenameLoadCursor.restype = ctypes.c_ulong
        cur.XcursorFilenameLoadCursor.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
        fix.XFixesChangeCursorByName.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_char_p]
        x.XDefineCursor.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong]
        for names in POINTER_NAMES.values():
            made = cur.XcursorFilenameLoadCursor(
                dpy, f"{POINTER_THEME}/cursors/{names[0]}".encode()
            )
            if not made:
                continue
            for name in names:
                fix.XFixesChangeCursorByName(dpy, made, name.encode())
            if names[0] == "left_ptr":
                root = x.XDefaultRootWindow(dpy)
                x.XDefineCursor(dpy, root, made)
                if new:
                    _replace_arrows(x, fix, dpy, root, made)
        x.XSync(dpy, 0)
    finally:
        x.XCloseDisplay(dpy)


def _replace_arrows(x, fix, dpy, root, arrow):
    """
    The browser is up before this runs and has taken the plain black arrow, which has no name to
    replace it by. What a program made first carries the lowest numbers of its range: each of those
    that is a cursor becomes the new arrow, and X turns down the others without harm.
    """
    fix.XFixesChangeCursor.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong]
    ulong, ptr = ctypes.c_ulong, ctypes.POINTER
    x.XQueryTree.argtypes = [
        ctypes.c_void_p, ulong, ptr(ulong), ptr(ulong), ptr(ptr(ulong)), ptr(ctypes.c_uint),
    ]
    x.XFree.argtypes = [ctypes.c_void_p]

    def children(window):
        r, p, kids, n = ulong(), ulong(), ptr(ulong)(), ctypes.c_uint()
        x.XQueryTree(dpy, window, *(ctypes.byref(v) for v in (r, p, kids, n)))
        found = [kids[i] for i in range(n.value)] if kids else []
        if kids:
            x.XFree(kids)
        return found

    # A program's windows stand in a frame of the window manager's: one step down.
    windows = children(root)
    windows += [w for top in windows for w in children(top)]
    for base in {w & ~0x1FFFFF for w in windows} - {arrow & ~0x1FFFFF}:
        for number in range(1, 1500):
            fix.XFixesChangeCursor(dpy, arrow, base + number)


def _menu_open(x, dpy, root):
    """
    Whether a menu or a list hangs open. Gliding over its neighbours would open those instead (from
    File past Edit), so there the pointer goes straight to its place.
    """

    class Attributes(ctypes.Structure):
        _fields_ = [
            ("x", ctypes.c_int), ("y", ctypes.c_int),
            ("width", ctypes.c_int), ("height", ctypes.c_int),
            ("border_width", ctypes.c_int), ("depth", ctypes.c_int),
            ("visual", ctypes.c_void_p), ("root", ctypes.c_ulong), ("class_", ctypes.c_int),
            ("bit_gravity", ctypes.c_int), ("win_gravity", ctypes.c_int),
            ("backing_store", ctypes.c_int), ("backing_planes", ctypes.c_ulong),
            ("backing_pixel", ctypes.c_ulong), ("save_under", ctypes.c_int),
            ("colormap", ctypes.c_ulong), ("map_installed", ctypes.c_int),
            ("map_state", ctypes.c_int), ("all_event_masks", ctypes.c_long),
            ("your_event_mask", ctypes.c_long), ("do_not_propagate_mask", ctypes.c_long),
            ("override_redirect", ctypes.c_int), ("screen", ctypes.c_void_p),
        ]

    ulong, ptr = ctypes.c_ulong, ctypes.POINTER
    x.XQueryTree.argtypes = [
        ctypes.c_void_p, ulong, ptr(ulong), ptr(ulong), ptr(ptr(ulong)), ptr(ctypes.c_uint),
    ]
    x.XGetWindowAttributes.argtypes = [ctypes.c_void_p, ulong, ptr(Attributes)]
    x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    x.XInternAtom.restype = ulong
    x.XGetAtomName.argtypes = [ctypes.c_void_p, ulong]
    x.XGetAtomName.restype = ctypes.c_void_p
    x.XFree.argtypes = [ctypes.c_void_p]
    x.XGetWindowProperty.argtypes = [
        ctypes.c_void_p, ulong, ulong, ctypes.c_long, ctypes.c_long, ctypes.c_int, ulong,
        ptr(ulong), ptr(ctypes.c_int), ptr(ulong), ptr(ulong), ptr(ptr(ulong)),
    ]
    kind = x.XInternAtom(dpy, b"_NET_WM_WINDOW_TYPE", 0)
    r, p, kids, n = ulong(), ulong(), ptr(ulong)(), ctypes.c_uint()
    if not x.XQueryTree(dpy, root, ctypes.byref(r), ctypes.byref(p), ctypes.byref(kids), ctypes.byref(n)):
        return False
    found = False
    for i in range(n.value):
        at = Attributes()
        if not x.XGetWindowAttributes(dpy, kids[i], ctypes.byref(at)):
            continue
        if at.map_state != 2 or not at.override_redirect or at.width < 20 or at.height < 20:
            continue
        t, f, count, rest, data = ulong(), ctypes.c_int(), ulong(), ulong(), ptr(ulong)()
        x.XGetWindowProperty(
            dpy, kids[i], kind, 0, 8, 0, 4, ctypes.byref(t), ctypes.byref(f),
            ctypes.byref(count), ctypes.byref(rest), ctypes.byref(data),
        )
        for k in range(count.value if data else 0):
            name = x.XGetAtomName(dpy, data[k])
            if name:
                found = found or ctypes.string_at(name).decode().endswith(POINTER_MENUS)
                x.XFree(name)
        if data:
            x.XFree(data)
    if kids:
        x.XFree(kids)
    return found


def glide_path(x0, y0, x1, y1):
    """
    The places between two points and the seconds it takes: slow at both ends, a light bow in the
    middle, as a hand does it. A short way is quick, the longest takes half a second.
    """
    far = math.hypot(x1 - x0, y1 - y0)
    if far < 3:
        return [(x1, y1)], 0.0
    lasts = min(0.5, 0.16 + far / 3200)
    steps = max(4, round(lasts * 60))
    bow = min(28.0, far * 0.06) * (1 if x1 >= x0 else -1)
    path = []
    for i in range(1, steps + 1):
        t = i / steps
        s = t * t * t * (t * (t * 6 - 15) + 10)
        off = bow * math.sin(math.pi * s)
        path.append(
            (
                round(x0 + (x1 - x0) * s + (y1 - y0) / far * off),
                round(y0 + (y1 - y0) * s - (x1 - x0) / far * off),
            )
        )
    path[-1] = (x1, y1)
    return path, lasts


def glide(command):
    """Moves the pointer to where an xdotool command starts. True when it moved."""
    m = re.match(r"DISPLAY=:99 xdotool mousemove (\d+) (\d+)(?: |$)", command)
    if not m:
        return False
    x, dpy = _pointer_x()
    try:
        root = x.XDefaultRootWindow(dpy)
        if _menu_open(x, dpy, root):
            return False
        tst = ctypes.CDLL("libXtst.so.6")
        tst.XTestFakeMotionEvent.argtypes = [
            ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong,
        ]
        x.XQueryPointer.argtypes = [ctypes.c_void_p, ctypes.c_ulong] + [ctypes.c_void_p] * 7
        a, b, mask = ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_uint()
        rx, ry, wx, wy = (ctypes.c_int() for _ in range(4))
        x.XQueryPointer(dpy, root, *(ctypes.byref(v) for v in (a, b, rx, ry, wx, wy, mask)))
        path, lasts = glide_path(rx.value, ry.value, int(m[1]), int(m[2]))
        start = time.monotonic()
        for i, (px, py) in enumerate(path):
            tst.XTestFakeMotionEvent(dpy, -1, px, py, 0)
            x.XFlush(dpy)
            ahead = start + lasts * (i + 1) / len(path) - time.monotonic()
            if ahead > 0:
                time.sleep(ahead)
        x.XSync(dpy, 0)
        return lasts > 0
    finally:
        x.XCloseDisplay(dpy)
