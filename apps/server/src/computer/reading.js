/* global document, window, NodeFilter, innerHeight, innerWidth, getComputedStyle,
   addEventListener, removeEventListener */
/* eslint-disable @typescript-eslint/no-unused-expressions -- reading.ts calls the function it is. */
// Reading a page as a person watches it: once down at a glide, so that all of it loads, then from
// the top at a reading pace with a line where the reading is, and a frame round every place that was
// taken from it. Runs in the page of the bot's browser. No model in here; it changes nothing of the
// page itself: the frames lie over it and let every click through.
(mode, places) => {
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const doc = document.scrollingElement || document.documentElement;
  const high = (e) => e.scrollHeight - e.clientHeight;
  /** What scrolls: the page, or the one big box in it that many sites scroll instead. */
  const scroller = () => {
    if (high(doc) > 60) return doc;
    let best = doc;
    for (const e of document.querySelectorAll('main, article, section, div')) {
      if (high(e) < 200 || e.clientHeight < innerHeight * 0.5) continue;
      if (e.clientWidth < innerWidth * 0.4 || e.clientWidth <= best.clientWidth * 0.5) continue;
      if (/auto|scroll|overlay/.test(getComputedStyle(e).overflowY) && high(e) > high(best))
        best = e;
    }
    return best;
  };
  const words = () => (document.body?.innerText || '').length;

  window.__realityReading?.stop();
  let on = true;
  const stop = () => {
    on = false;
    for (const k of TAKEN) removeEventListener(k, byPerson, true);
  };
  /** Whoever takes the mouse or the keys has the page: nothing moves under their hand. */
  const byPerson = (e) => e.isTrusted && window.__realityReading?.stop();
  const TAKEN = ['wheel', 'mousedown', 'touchstart', 'keydown'];
  for (const k of TAKEN) addEventListener(k, byPerson, { capture: true, passive: true });
  window.__realityReading = { stop };

  const glide = async (box, to, ms) => {
    const from = box.scrollTop;
    const t0 = performance.now();
    for (;;) {
      if (!on) return;
      const k = Math.min(1, (performance.now() - t0) / ms);
      const e = k < 0.5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2;
      box.scrollTo({ top: from + (to - from) * e, behavior: 'instant' });
      if (k >= 1) return;
      await wait(16);
    }
  };

  const skim = async () => {
    const before = words();
    const box = scroller();
    const end = Date.now() + 6000;
    // A list without an end gives a few screens more, not all it has.
    const most = Math.max(high(box) * 3, innerHeight * 12);
    while (on && Date.now() < end) {
      const to = Math.min(high(box), most);
      if (to - box.scrollTop < 4) break;
      const screens = (to - box.scrollTop) / innerHeight;
      await glide(box, to, Math.min(1400, 250 + screens * 130));
      await wait(250);
    }
    const grew = words() - before;
    // Up again by itself: the answer does not wait for it.
    if (on) void glide(box, 0, 500).then(() => on && stop());
    return { grew, high: high(box) + box.clientHeight };
  };

  /* ---------- The frames ---------- */

  const letters = (s) =>
    s
      .toLowerCase()
      .normalize('NFKC')
      .replace(/[^\p{L}\p{N}]+/gu, '');

  /** All the page says, letters only, and for each letter where it stands. */
  const index = () => {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, (n) => {
      const e = n.parentElement;
      if (!e || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(e.tagName)) return 2;
      return n.data.trim() && (!e.checkVisibility || e.checkVisibility()) ? 1 : 2;
    });
    let all = '';
    const at = [];
    for (let n = walk.nextNode(); n && all.length < 2e6; n = walk.nextNode()) {
      const s = n.data;
      for (let i = 0; i < s.length; i++) {
        const l = letters(s[i]);
        for (let k = 0; k < l.length; k++) at.push([n, i]);
        all += l;
      }
    }
    return { all, at };
  };

  const dark = (e) => {
    for (let x = e; x; x = x.parentElement) {
      const c = getComputedStyle(x)
        .backgroundColor.match(/[\d.]+/g)
        ?.map(Number);
      if (!c || (c[3] ?? 1) < 0.5) continue;
      return c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11 < 110;
    }
    return false;
  };

  const ABOVE = '2147483646';
  const SVG = 'http://www.w3.org/2000/svg';

  /** One outline round lines that stand below each other, as the text runs. */
  const outline = (rows) => {
    const groups = [];
    for (const r of rows) {
      const g = groups.at(-1);
      const up = g?.at(-1);
      const below = up && r.t - up.b < (r.b - r.t) * 0.9 && r.t > up.t;
      if (below && Math.min(up.r, r.r) - Math.max(up.l, r.l) > 12) {
        up.b = r.t = (up.b + r.t) / 2;
        g.push(r);
      } else groups.push([r]);
    }
    return groups
      .map((g) => {
        const right = g.map((r) => `${r.r} ${r.t} L${r.r} ${r.b}`).join(' L');
        const left = g
          .toReversed()
          .map((r) => `${r.l} ${r.b} L${r.l} ${r.t}`)
          .join(' L');
        return `M${right} L${left} Z`;
      })
      .join(' ');
  };

  const show = async () => {
    document.querySelectorAll('[data-reality-reading]').forEach((e) => e.remove());
    const host = document.createElement('div');
    host.setAttribute('data-reality-reading', '');
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, {
      all: 'initial',
      position: 'absolute',
      left: '0',
      top: '0',
      width: '0',
      height: '0',
      pointerEvents: 'none',
    });
    document.documentElement.append(host);
    const line = document.createElement('div');
    Object.assign(line.style, {
      position: 'fixed',
      left: '0',
      right: '0',
      top: '45vh',
      height: '1px',
      opacity: '0',
      transition: 'opacity .3s',
      pointerEvents: 'none',
      zIndex: ABOVE,
      background: dark(document.body) ? '#fff' : '#111',
    });
    host.append(line);

    const { all, at } = index();
    let from = 0;
    const found = [];
    for (const p of places) {
      let range;
      if (p.sheet !== undefined) range = document.querySelectorAll('[data-place]')[p.sheet];
      else {
        const whole = letters(p.find);
        // Written a little differently further on: the beginning finds it as well.
        for (const s of [whole, whole.slice(0, 48)]) {
          if (s.length < 3) continue;
          let i = all.indexOf(s, from);
          if (i < 0) i = all.indexOf(s);
          if (i < 0) continue;
          let end = i + s.length;
          if (s !== whole) {
            // A fraction or a footnote in the middle: it goes on to where the place ends.
            const tail = whole.slice(-12);
            const j = all.slice(end, i + whole.length * 1.4).indexOf(tail);
            if (j >= 0) end += j + tail.length;
            // Never in the middle of a word.
            else while (at[end]?.[0] === at[end - 1][0] && at[end][1] === at[end - 1][1] + 1) end++;
          }
          const [a, b] = [at[i], at[end - 1]];
          range = document.createRange();
          range.setStart(a[0], a[1]);
          range.setEnd(b[0], Math.min(b[0].length, b[1] + 1));
          from = end;
          break;
        }
      }
      if (range) found.push({ range, best: p.best, mark: null, shown: false });
    }

    const box = scroller();
    /** One box a line of the text; the cells of a table's row are one line. */
    const lines = (f) => {
      const out = [];
      for (const r of f.range.getClientRects()) {
        if (r.width < 2 || r.height < 4) continue;
        const same = out.find(
          (o) => Math.min(o.b, r.bottom) - Math.max(o.t, r.top) > Math.min(o.b - o.t, r.height) / 2,
        );
        if (same) {
          same.l = Math.min(same.l, r.left);
          same.r = Math.max(same.r, r.right);
          same.t = Math.min(same.t, r.top);
          same.b = Math.max(same.b, r.bottom);
        } else out.push({ l: r.left, r: r.right, t: r.top, b: r.bottom });
      }
      return out.sort((a, b) => a.t - b.t).slice(0, 12);
    };
    const place = (f) => {
      const o = host.getBoundingClientRect();
      const rows = lines(f).map((r) => ({
        l: r.l - o.left - 4,
        r: r.r - o.left + 4,
        t: r.t - o.top - 2,
        b: r.b - o.top + 2,
      }));
      if (!f.mark) {
        const night = dark(f.range.startContainer?.parentElement ?? f.range);
        const svg = document.createElementNS(SVG, 'svg');
        Object.assign(svg.style, {
          position: 'absolute',
          left: '0',
          top: '0',
          width: '1px',
          height: '1px',
          overflow: 'visible',
          pointerEvents: 'none',
          zIndex: ABOVE,
          // On paper the grey goes under the letters like a marker.
          mixBlendMode: night ? 'normal' : 'multiply',
        });
        const [fill, line] = [0, 1].map(() =>
          svg.appendChild(document.createElementNS(SVG, 'path')),
        );
        Object.assign(fill.style, {
          fill: night ? 'rgba(255,255,255,.16)' : '#ececec',
          clipPath: 'inset(0 100% 0 0)',
          transition: 'clip-path .6s ease-out',
        });
        Object.assign(line.style, {
          fill: 'none',
          stroke: night ? '#fff' : '#111',
          strokeWidth: '1.5px',
          strokeLinejoin: 'round',
          opacity: '0',
          transition: 'opacity .4s .5s',
        });
        host.append(svg);
        f.mark = [fill, line];
        setTimeout(() => {
          fill.style.clipPath = 'inset(0 0 0 0)';
          line.style.opacity = '1';
        }, 40);
      }
      const d = outline(rows);
      for (const p of f.mark) if (p.getAttribute('d') !== d) p.setAttribute('d', d);
    };
    const again = () => found.forEach((f) => f.shown && place(f));
    if (box !== doc) box.addEventListener('scroll', again, { passive: true });
    addEventListener('resize', again);
    // The page may still move what it shows, or put something else in its place.
    const keep = setInterval(() => (host.isConnected ? again() : clearInterval(keep)), 1000);

    const top = (f) => {
      const r = lines(f)[0];
      return r && r.t + box.scrollTop - (box === doc ? 0 : box.getBoundingClientRect().top);
    };
    const seen = box.clientHeight;
    const readable = found.filter((f) => top(f) !== undefined);
    const centre = (f) => Math.max(0, Math.min(high(box), top(f) - seen * 0.45));
    const spots = readable.map(centre);
    // Between the places the whole page goes by, in at most ten steps however long it is.
    const steps = Math.min(10, Math.max(1, Math.ceil(high(box) / (seen * 0.8))));
    for (let i = 0; i <= steps; i++) {
      const y = (high(box) * i) / steps;
      if (!spots.some((s) => Math.abs(s - y) < seen * 0.4)) spots.push(y);
    }
    spots.sort((a, b) => a - b);

    await glide(box, 0, 400);
    line.style.opacity = '.3';
    let last = -Infinity;
    for (const y of spots) {
      // What already stands there to be read needs no scrolling of its own.
      if (y - last < seen * 0.3) continue;
      last = y;
      if (Math.abs(box.scrollTop - y) > 2) await glide(box, y, 900);
      if (!on) break;
      for (const f of readable) {
        const t = top(f);
        if (f.shown || t === undefined || t < y || t > y + seen * 0.85) continue;
        f.shown = true;
        place(f);
        await wait(450);
      }
      await wait(350);
    }
    line.style.opacity = '0';
    // Taken over on the way: what was found is still framed, only nothing scrolls any more.
    for (const f of readable) {
      f.shown = true;
      place(f);
    }
    const best = readable.find((f) => f.best) ?? readable[0];
    if (on && best) await glide(box, centre(best), 900);
    stop();
  };

  if (mode === 'skim') return skim();
  void show().catch(() => stop());
  return { ok: true };
};
