"""
Live: show the work while a bot does it. The viewer, opened on a bundle with live.json, polls
that file and shows each new revision as it comes, what is new flying in.

    live = bench.live("out/my_job", who="PCB engineer")
    live.say("Placing the processor")
    ... bench.add(...) ...
    live.preview("Processor placed")    # in a moment: shown at once, its checks marked pending
    ...                                 # the full check runs behind, and replaces the preview
    live.publish("Board routed")        # check in full now, then show
    live.done("Board routed and checked")

preview() writes only what the viewer needs (meshes already made are reused), and keeps the
bot's own two-way checks; the kernel and mesh checks show as pending. A worker then checks a
snapshot of the bench in full, apart from the bundle, and puts the result in place only if no
newer revision came meanwhile (then that one is checked instead). Nothing is shown as checked
before it is. The feed is the bot's own words, and marked so.
"""

from __future__ import annotations

import copy
import json
import os
import shutil
import threading
import time


def _detach(snap) -> None:
    """
    Give the checker solids of its own. OpenCascade objects are not safe to share between threads:
    a Boolean (the overlap check) may rework the edges of its inputs while the bot meshes the same
    solid, and the numbers then come out wrong. Copied under the mesh lock, so no mesh is half made.
    """
    from . import kernel

    with kernel._MESH_LOCK:
        parts, copies = {}, {}
        for k, p in snap.parts.items():
            q = copy.copy(p)
            w = p.shape.wrapped
            # Equal parts are one solid placed many times, and stay so: copied once, placed again.
            key = (w.TShape(), int(w.Orientation()))
            if key not in copies:
                copies[key] = (copy.deepcopy(p.shape), p.shape.location.inverse())
                q.shape = copies[key][0]
            else:
                first, back = copies[key]
                q.shape = first.moved(p.shape.location * back)
            parts[k] = q
    snap.parts = parts
    snap.kinds = kernel.Kinds()  # its own meshes too


def _snapshot(bench):
    """The bench as it stands, for the checker: its own lists and dicts; the solids are shared (never changed in place)."""
    s = copy.copy(bench)
    s.parts = dict(bench.parts)
    s.annotations = list(bench.annotations)
    s.rules = list(bench.rules)
    s.notes = [dict(n) for n in bench.notes]
    s.groups = copy.deepcopy(bench.groups)
    s.writers = list(bench.writers)
    s.extras = copy.deepcopy(bench.extras)
    return s


class Live:
    def __init__(self, bench, out_dir: str, who: str = "Bot"):
        self.bench = bench
        self.out_dir = out_dir
        self.who = who
        self.rev = 0
        self.state = "working"
        self.checking = False
        self.events: list[dict] = []
        self.t0 = time.time()
        self.last: dict | None = None
        self._lock = threading.RLock()
        self._wake = threading.Condition(self._lock)
        self._want: tuple | None = None  # (snapshot, rev) waiting to be checked
        self._busy = False
        self._worker: threading.Thread | None = None
        self._shown = 0.0  # when the last preview went out
        self.gap = 0.35  # automatic steps show at most this often (s) ...
        self._cost = 0.0  # ... and showing never takes more than a third of the time: the last preview took this long
        self._stepping = False
        self.settle = 1.5  # the full check starts once nothing new was shown for this long (s)
        self.pace = 0.0  # for a demo: pause this long after each step shown, so it can be watched (s)
        bench._live = self  # from now on every change the bench makes shows itself (see step)
        os.makedirs(out_dir, exist_ok=True)
        self._write()

    def _event(self, text: str, kind: str) -> None:
        self.events.append({"t": round(time.time() - self.t0, 2), "text": str(text), "kind": kind})
        self.events = self.events[-200:]

    def say(self, text: str, kind: str = "step") -> None:
        """A line in the activity feed: what the bot is doing now (kind: step, check, warn)."""
        with self._lock:
            self._event(text, kind)
            self._write()

    def step(self, text: str | None = None, *, force: bool = False, before=None) -> None:
        """
        A change on the bench, shown live without the bot asking: parts as they are added,
        a board as it is placed and routed, each result as it comes. Shown at most every
        `gap` seconds (the next step or force shows what was held back). `before` is called
        just before showing, to bring derived state (e.g. the tracks routed so far) up to date.
        """
        with self._lock:
            if self.state != "working" or self._stepping:  # a step inside a step: the outer one shows it
                return
            if text:
                self._event(text, "step")
            # Demo pace: every step shown, slowly. At full speed: at most every gap, and showing
            # never more than a third of the time.
            if not force and not self.pace and time.time() - self._shown < max(self.gap, 2 * self._cost):
                if text:
                    self._write()
                return
            self._stepping = True
            try:
                if before is not None:
                    before()
                self.preview(quiet=True)
            finally:
                self._stepping = False
        if self.pace:
            time.sleep(self.pace)

    def preview(self, text: str | None = None, *, quiet: bool = False) -> dict:
        """
        Show the bench as it stands now, fast; the full check follows behind. Showing is never
        worth stopping the work for: if the preview cannot be written, the feed says so and the
        work goes on (the next preview or publish shows it).
        """
        from .export import write_bundle

        with self._lock:
            if text:
                self._event(text, "publish")
            t0 = time.time()
            try:
                scene = write_bundle(self.bench, self.out_dir, preview=True)
            except Exception as e:  # noqa: BLE001
                self._event(f"Could not show this step: {e}", "warn")
                self._write()
                return self.last or {}
            self._shown = time.time()
            self._cost = self._shown - t0
            self.rev += 1
            pend = scene["checks"]["summary"].get("pending", 0)
            if pend and not quiet:
                self._event(f"Checking {pend} more in the background", "pending")
            self._want = (_snapshot(self.bench), self.rev)
            self.checking = True
            self.last = scene
            self._write()
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._check_loop, name="provebench-check", daemon=True)
                self._worker.start()
            self._wake.notify_all()
        return scene

    def _check_loop(self) -> None:
        from .export import replace_file, write_bundle

        while True:
            with self._lock:
                while self._want is None:
                    self._wake.wait(timeout=30)
                    if self._want is None and not self._busy:
                        self._worker = None
                        return
                # While the bot is still showing step after step, the full check would only take its
                # time and be outdated at once: it waits for a pause (or the end).
                while self._want is not None and self.state == "working" and time.time() - self._shown < self.settle:
                    self._wake.wait(timeout=self.settle)
                if self._want is None:
                    continue
                snap, rev = self._want
                self._want = None
                self._busy = True
            stage = os.path.join(self.out_dir, ".checking")
            try:
                shutil.rmtree(stage, ignore_errors=True)
                _detach(snap)
                scene, err = write_bundle(snap, stage), None
            except Exception as e:  # noqa: BLE001 — reported in the feed; the preview stays, marked pending
                scene, err = None, e
            with self._lock:
                self._busy = False
                if err is not None:
                    self._event(f"The background check failed: {err}", "error")
                elif rev == self.rev:  # nothing newer meanwhile: the checked bundle replaces the preview
                    try:
                        for n in sorted(os.listdir(stage), key=lambda n: n == "scene.json"):  # scene.json last
                            replace_file(os.path.join(stage, n), os.path.join(self.out_dir, n))
                    except OSError as e:
                        self._event(f"Could not put the checked result in place: {e}", "warn")
                    else:
                        self.rev += 1
                        self.last = scene
                        s = scene["checks"]["summary"]
                        self._event(f"Checked: {s['passed']} passed, {s['failed']} failed", "check")
                shutil.rmtree(stage, ignore_errors=True)
                self.checking = self._want is not None
                self._write()
                self._wake.notify_all()

    def wait(self, timeout: float | None = None) -> bool:
        """Wait until the background check has caught up. False on timeout."""
        end = None if timeout is None else time.time() + timeout
        with self._lock:
            while self._want is not None or self._busy:
                left = 1.0 if end is None else end - time.time()
                if left <= 0:
                    return False
                self._wake.wait(timeout=min(left, 1.0))
        return True

    def publish(self, text: str | None = None) -> dict:
        """Save the bundle as it stands, checked in full, and show it."""
        with self._lock:
            self._want = None  # superseded: this state is checked now
            if text:
                self._event(text, "publish")
            self.last = self.bench.save(self.out_dir)
            self.rev += 1
            self.checking = self._busy
            s = self.last["checks"]["summary"]
            self._event(f"Checked: {s['passed']} passed, {s['failed']} failed", "check")
            self._write()
        return self.last

    def done(self, text: str = "Done") -> dict:
        """The last publish, checked in full: the work is finished."""
        with self._lock:
            self._want = None  # superseded: the publish below checks the final state in full
            self._wake.notify_all()
        self.wait()
        scene = self.publish(text) if self.bench.parts or self.bench.extras or self.bench.notes else self.last
        with self._lock:
            self.state = "done"
            self.checking = False
            self._write()
        return scene or {}

    def fail(self, text: str) -> None:
        """The work stopped on an error; the viewer shows it."""
        with self._lock:
            self._event(text, "error")
            self.state = "failed"
            self._write()

    def _write(self) -> None:
        data = {"format": "provebench.live/1", "who": self.who, "state": self.state, "rev": self.rev,
                "checking": self.checking, "updated": time.strftime("%Y-%m-%dT%H:%M:%S"), "events": self.events}
        path = os.path.join(self.out_dir, "live.json")
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        from .export import replace_file

        replace_file(tmp, path)
