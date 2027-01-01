/* global document, requestAnimationFrame, window, NodeFilter, innerHeight, innerWidth, getComputedStyle,
   addEventListener, removeEventListener */
/* eslint-disable @typescript-eslint/no-unused-expressions -- reading.ts calls the function it is. */
// Reading a page as a person watches it: once down at a glide, so that all of it loads, then from
// the top to the very end at one steady pace: what has been read gets a black mark, paragraph by
// paragraph, and what is important a red one, which is every place that was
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
  const byPerson = (e) => {
    if (!e.isTrusted) return;
    window.__realityReading?.stop();
    // Who works on the page wants to see the page; what is important stays marked.
    document.querySelectorAll('[data-reality-read]').forEach((x) => x.remove());
  };
  const TAKEN = ['wheel', 'mousedown', 'touchstart', 'keydown'];
  for (const k of TAKEN) addEventListener(k, byPerson, { capture: true, passive: true });
  window.__realityReading = { stop };

  /** With every picture the screen gets; a tab nobody sees gets none. */
  const frame = () =>
    new Promise((ok) => {
      const late = setTimeout(ok, 50);
      requestAnimationFrame(() => {
        clearTimeout(late);
        ok();
      });
    });

  const glide = async (box, to, ms) => {
    const from = box.scrollTop;
    const t0 = performance.now();
    for (;;) {
      if (!on) return;
      const k = Math.min(1, (performance.now() - t0) / ms);
      const e = k < 0.5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2;
      box.scrollTo({ top: from + (to - from) * e, behavior: 'instant' });
      if (k >= 1) return;
      await frame();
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
  const BELOW = '2147483645';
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

  /** In pixels a second: the eye can follow, and a long page is through in under a minute. */
  const PACE = 600;
  const FASTEST = 1500;
  const MOST_MS = 42_000;

  /** Where a thing stands in the order of reading: of pages side by side, one after the other. */
  const order = (e, box) => {
    const r = e.getBoundingClientRect();
    const side = e.closest('section');
    const sheet = side && e.parentElement.getBoundingClientRect();
    const off = box.scrollTop - (box === doc ? 0 : box.getBoundingClientRect().top);
    if (!sheet || !e.parentElement.querySelector('[data-sheet]')) return r.top + off;
    const all = side.getBoundingClientRect();
    const along = (sheet.left - all.left) / all.width;
    return off + sheet.top + along * sheet.height + (r.top - sheet.top) * (sheet.width / all.width);
  };

  /** Every paragraph of the page, to be marked when the reading comes by. */
  const readBlocks = (host, box) => {
    const sheets = [...document.querySelectorAll('[data-sheet] ~ b')];
    if (sheets.length)
      return {
        blocks: sheets
          .map((e) => ({ y: order(e, box), mark: () => e.classList.add('read') }))
          .sort((a, b) => a.y - b.y),
        near: () => undefined,
      };
    // What stays in its place while the page goes by is not read with it.
    const kinds = new Map();
    const kind = (e) => {
      if (!e || e === document.documentElement) return { block: e, still: false };
      let k = kinds.get(e);
      if (!k) {
        const s = getComputedStyle(e);
        const up = kind(e.parentElement);
        const inner = /^(inline|contents|ruby|table-cell)/.test(s.display);
        k = { block: inner ? up.block : e, still: up.still || /fixed|sticky/.test(s.position) };
        kinds.set(e, k);
      }
      return k;
    };
    const runs = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t && runs.length < 4000; t = walk.nextNode()) {
      const e = t.parentElement;
      if (!t.data.trim() || !e || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(e.tagName)) continue;
      const sight = { checkOpacity: true, checkVisibilityCSS: true };
      if (e.checkVisibility && !e.checkVisibility(sight)) continue;
      const k = kind(e);
      if (k.still) continue;
      const last = runs.at(-1);
      if (last?.block === k.block) last.to = t;
      else runs.push({ block: k.block, from: t, to: t });
    }
    const off = () => box.scrollTop - (box === doc ? 0 : box.getBoundingClientRect().top);
    const reach = (r) => {
      const range = document.createRange();
      range.setStart(r.from, 0);
      range.setEnd(r.to, r.to.length);
      return range;
    };
    const rect = (r) => reach(r).getBoundingClientRect();
    const lay = (r) => {
      const at = rect(r);
      const o = host.getBoundingClientRect();
      Object.assign(r.div.style, {
        left: `${at.left - o.left - 5}px`,
        top: `${at.top - o.top - 3}px`,
        width: `${at.width + 10}px`,
        height: `${at.height + 6}px`,
      });
    };
    /** A menu that is folded away has its place as well, but something else is seen there. */
    const covered = (r) => {
      // Its first words: a picture may stand in the corner of a paragraph.
      const at = [...reach(r).getClientRects()].find((x) => x.width > 2 && x.height > 2);
      if (!at) return true;
      const [x, y] = [at.left + Math.min(at.width / 2, 20), at.top + at.height / 2];
      const e = document.elementFromPoint(x, y);
      return e && !r.block.contains(e) && !e.contains(r.block);
    };
    const blocks = runs
      .map((r) => ({ r, at: rect(r) }))
      .filter(({ at }) => at.width > 8 && at.height > 6)
      .map(({ r, at }) => ({
        y: at.top + off(),
        mark: () => {
          if (covered(r)) return;
          const night = dark(r.from.parentElement);
          r.div = document.createElement('div');
          r.div.setAttribute('data-reality-read', '');
          Object.assign(r.div.style, {
            position: 'absolute',
            boxSizing: 'border-box',
            border: `1.5px solid ${night ? '#fff' : '#111'}`,
            background: night ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.07)',
            pointerEvents: 'none',
            zIndex: BELOW,
          });
          host.append(r.div);
          lay(r);
        },
      }))
      .sort((a, b) => a.y - b.y);
    const near = () => {
      for (const r of runs) {
        if (!r.div) continue;
        const at = r.div.getBoundingClientRect();
        if (at.bottom > -innerHeight && at.top < innerHeight * 2) lay(r);
      }
    };
    return { blocks, near };
  };

  /** All of the page, from top to bottom. */
  const show = async (tour = false) => {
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
    const { all, at } = index();
    let from = 0;
    const found = [];
    for (const p of places) {
      let range;
      if (p.sheet !== undefined) range = document.querySelectorAll('[data-place]')[p.sheet];
      else if (p.src) {
        const name = (s) => decodeURI(s.split(/[?#]/)[0]).split('/').pop();
        const file = name(p.src).replace(/^\d+px-/, '');
        range = [...document.images].find(
          (i) => file && name(i.currentSrc || i.src).includes(file),
        );
      }
      if (!range && p.find) {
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
      // A line of a small page is a few pixels high; in a text that is a leftover.
      const least = f.range.startContainer ? 4 : 0.5;
      for (const r of f.range.getClientRects()) {
        if (r.width < 2 || r.height < least) continue;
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
        r: r.r - o.left + 3,
        t: r.t - o.top - 3,
        b: r.b - o.top + 3,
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
        });
        const [fill, line] = [0, 1].map(() =>
          svg.appendChild(document.createElementNS(SVG, 'path')),
        );
        Object.assign(fill.style, {
          // A drawing is left as it is.
          fill:
            f.range.startContainer || f.range.dataset?.words === ''
              ? 'rgba(229,20,30,.14)'
              : 'none',
        });
        Object.assign(line.style, {
          fill: 'none',
          stroke: night ? '#ff5a5a' : '#e5141e',
          strokeWidth: '2.5px',
          strokeLinejoin: 'round',
        });
        host.append(svg);
        f.mark = [fill, line];
      }
      // Ends that lie nearly below each other do so wholly: a quiet outline.
      for (const side of ['l', 'r'])
        for (const r of rows) {
          const all = rows.filter((x) => Math.abs(x[side] - r[side]) < 40).map((x) => x[side]);
          r[side] = side === 'l' ? Math.min(...all) : Math.max(...all);
        }
      const d = outline(rows);
      for (const p of f.mark) if (p.getAttribute('d') !== d) p.setAttribute('d', d);
    };
    const { blocks, near } = readBlocks(host, box);
    const again = () => {
      found.forEach((f) => f.shown && place(f));
      near();
    };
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
    for (const f of readable)
      if (!f.range.startContainer && f.range.dataset) f.y = order(f.range, box);
    const mark = (f) => {
      f.shown = true;
      place(f);
      // Among many small pages the whole one shows that something stands on it.
      if (f.range.dataset) f.range.parentElement.classList.add('hit');
    };

    box.scrollTo({ top: 0, behavior: 'instant' });
    // The sheets of a document are large pictures: the first ones are ready before it begins.
    const sheets = [...document.querySelectorAll('[data-sheet]')].slice(0, 3);
    await Promise.race([Promise.allSettled(sheets.map((i) => i.decode())), wait(3000)]);
    const began = performance.now();
    let last = began;
    /** How far down it has read. The page follows once the reading is below its middle. */
    let pos = 0;
    let n = 0;
    const AT = seen * 0.7;
    while (on) {
      const now = performance.now();
      // A page that grows is followed, but one without an end is left after a while.
      if (now - began > MOST_MS * 2) break;
      const pace = Math.min(FASTEST, Math.max(PACE, high(box) / (MOST_MS / 1000)));
      pos += (pace * Math.min(100, now - last)) / 1000;
      last = now;
      const to = Math.min(high(box), Math.max(0, pos - AT));
      if (Math.abs(box.scrollTop - to) > 0.1) box.scrollTo({ top: to, behavior: 'instant' });
      for (; n < blocks.length && blocks[n].y < pos; n++) blocks[n].mark();
      for (const f of readable) if (!f.shown && (f.y ?? top(f)) < pos) mark(f);
      if (pos > high(box) + seen) break;
      await frame();
    }
    const taken = !on;
    readable.forEach(mark);
    if (tour) await wait(700);
    else {
      // The bot goes on with this page: what it looked for stands there.
      const best = readable.find((f) => f.best) ?? readable[0];
      if (on && best)
        await glide(box, Math.min(high(box), Math.max(0, top(best) - seen * 0.4)), 700);
    }
    stop();
    return { marked: readable.length, taken };
  };

  if (mode === 'skim') return skim();
  if (mode === 'tour') return show(true);
  void show().catch(() => stop());
  return { ok: true };
};
