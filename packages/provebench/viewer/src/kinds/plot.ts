import { esc, num } from './kit.ts';
import { C, palette, shown, theme } from './theme.ts';

/**
 * Small SVG plots for the kinds: lines, points, bars and steps on linear or log axes, with
 * marks (a resonance, a cut-off, a fitted line), drawn in by `reveal(k)` for presentations.
 * Sized by its container; no library.
 */
export interface Series {
  name: string;
  x: number[];
  y: number[];
  color?: string;
  kind?: 'line' | 'scatter' | 'bar' | 'area';
  dash?: boolean;
  width?: number;
}

export interface Mark {
  x?: number;
  y?: number;
  label: string;
  color?: string;
  /** A point mark (x and y) gets a ring; an x or y alone draws a line across. */
  ok?: boolean;
}

export interface PlotOpts {
  title?: string;
  xLabel?: string;
  yLabel?: string;
  xLog?: boolean;
  yLog?: boolean;
  xRange?: [number, number];
  yRange?: [number, number];
  legend?: boolean;
  /** Category names under bars (x = 0, 1, 2…). */
  categories?: string[];
  dark?: boolean;
}

const NS = 'http://www.w3.org/2000/svg';
/** The series colours of the current theme. */
export const PALETTE = new Proxy([] as string[], { get: (_, k) => (palette() as any)[k] });

function niceTicks(lo: number, hi: number, n = 5): number[] {
  const span = hi - lo || Math.abs(hi) || 1;
  const step0 = span / n;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
    const v = Math.pow(10, e);
    if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v);
  }
  return out;
}

export class Plot {
  readonly el: SVGSVGElement;
  private series: Series[] = [];
  private marks: Mark[] = [];
  private paths: SVGGeometryElement[] = [];
  private k = 1;
  private ro: ResizeObserver;
  private fx: ((v: number) => number) | null = null;
  private frameY: [number, number] = [0, 0];
  private cur: SVGLineElement | null = null;
  private curX: number | null = null;

  constructor(
    private host: HTMLElement,
    private opts: PlotOpts = {},
  ) {
    this.el = document.createElementNS(NS, 'svg');
    this.el.classList.add('pb-plot');
    host.appendChild(this.el);
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(host);
  }

  set(series: Series[], marks: Mark[] = []): this {
    this.series = series;
    this.marks = marks;
    this.draw();
    return this;
  }

  /** A vertical line at x (the time now), or none. */
  cursor(x: number | null): void {
    this.curX = x;
    if (!this.fx) return;
    if (!this.cur) {
      this.cur = document.createElementNS(NS, 'line');
      this.cur.setAttribute('stroke', C().cursor);
      this.cur.setAttribute('stroke-opacity', '0.55');
      this.cur.setAttribute('stroke-width', '1.5');
    }
    if (!this.cur.isConnected) this.el.appendChild(this.cur);
    this.cur.style.display = x == null ? 'none' : '';
    if (x == null) return;
    const px = this.fx(x);
    this.cur.setAttribute('x1', String(px));
    this.cur.setAttribute('x2', String(px));
    this.cur.setAttribute('y1', String(this.frameY[0]));
    this.cur.setAttribute('y2', String(this.frameY[1]));
  }

  /** 0…1: how much of the lines is drawn, and how much of the marks shown. */
  reveal(k: number): void {
    this.k = k;
    for (const p of this.paths) {
      const len = Number(p.dataset.len || 0);
      if (p.tagName === 'path' && len) {
        p.style.strokeDasharray = `${len}`;
        p.style.strokeDashoffset = `${len * (1 - k)}`;
      } else p.style.opacity = String(k >= Number(p.dataset.at ?? 0) ? 1 : 0);
    }
  }

  dispose(): void {
    this.ro.disconnect();
    this.el.remove();
  }

  private draw(): void {
    const W = Math.max(this.host.clientWidth, 120);
    const H = Math.max(this.host.clientHeight, 90);
    this.el.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.el.innerHTML = '';
    this.paths = [];
    const o = this.opts;
    const fs = Math.max(11, Math.min(15, W / 48));
    const L = fs * 4.4;
    const R = fs * 1.2;
    const T = o.title ? fs * 2.6 : fs * 1.2;
    const B = fs * (o.categories ? 3.6 : 3.4);
    const all = this.series.filter((s) => s.x.length);
    const xs = all.flatMap((s) => s.x).filter((v) => !o.xLog || v > 0);
    const ys = all.flatMap((s) => s.y).filter((v) => !o.yLog || v > 0);
    for (const m of this.marks) {
      if (m.x != null) xs.push(m.x);
      if (m.y != null) ys.push(m.y);
    }
    let [x0, x1] = o.xRange ?? [Math.min(...xs), Math.max(...xs)];
    let [y0, y1] = o.yRange ?? [Math.min(...ys), Math.max(...ys)];
    if (!Number.isFinite(x0)) [x0, x1] = [0, 1];
    if (!Number.isFinite(y0)) [y0, y1] = [0, 1];
    if (x0 === x1) [x0, x1] = [x0 - 1, x1 + 1];
    if (y0 === y1) [y0, y1] = [y0 - 1, y1 + 1];
    if (!o.yRange && !o.yLog) {
      const pad = (y1 - y0) * 0.08;
      y0 -= pad;
      y1 += pad;
      if (all.some((s) => s.kind === 'bar') && y0 > 0) y0 = 0;
    }
    if (o.categories) [x0, x1] = [-0.6, o.categories.length - 0.4];
    const fx = (v: number) => L + ((o.xLog ? Math.log10(v) - Math.log10(x0) : v - x0) / (o.xLog ? Math.log10(x1) - Math.log10(x0) : x1 - x0)) * (W - L - R);
    const fy = (v: number) => H - B - ((o.yLog ? Math.log10(v) - Math.log10(y0) : v - y0) / (o.yLog ? Math.log10(y1) - Math.log10(y0) : y1 - y0)) * (H - T - B);
    const ink = o.dark === false || theme.light ? '#1b2230' : C().text2;
    const faint = o.dark === false || theme.light ? 'rgba(20,30,50,0.1)' : C().grid;
    const parts: string[] = [];
    if (o.title) parts.push(`<text x="${L}" y="${fs * 1.5}" font-size="${fs * 1.15}" font-weight="600" fill="${ink}">${esc(o.title)}</text>`);
    const xt = o.categories ? o.categories.map((_, i) => i) : o.xLog ? logTicks(x0, x1) : niceTicks(x0, x1, Math.max(3, Math.floor(W / 110)));
    const yt = o.yLog ? logTicks(y0, y1) : niceTicks(y0, y1, Math.max(3, Math.floor(H / 60)));
    // Tick labels with as many decimals as the tick step needs (1549.5, 1550, 1550.5).
    const tickText = (v: number, ticks: number[], log?: boolean) => {
      if (log || ticks.length < 2) return num(v, 3);
      const step = Math.abs(ticks[1] - ticks[0]);
      const a = Math.abs(v);
      if (a >= 1e5 || (a < 1e-3 && a > 0)) return num(v, 3);
      // Enough decimals that the step itself is exact (2.5 → 1, 0.25 → 2, 5 → 0).
      let d = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
      while (d < 6 && Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) > 1e-6) d++;
      return v.toFixed(d);
    };
    for (const v of yt) {
      const y = fy(v);
      parts.push(`<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="${faint}"/>`);
      parts.push(`<text x="${L - fs * 0.5}" y="${y + fs * 0.35}" font-size="${fs * 0.85}" text-anchor="end" fill="${ink}" opacity="0.7">${tickText(v, yt, o.yLog)}</text>`);
    }
    for (const v of xt) {
      const x = fx(v);
      if (!o.categories) parts.push(`<line y1="${T}" y2="${H - B}" x1="${x}" x2="${x}" stroke="${faint}"/>`);
      const label = o.categories ? o.categories[v] : tickText(v, xt, o.xLog);
      parts.push(`<text x="${x}" y="${H - B + fs * 1.3}" font-size="${fs * 0.85}" text-anchor="middle" fill="${ink}" opacity="0.7">${esc(label)}</text>`);
    }
    parts.push(`<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="${ink}" opacity="0.4"/>`);
    parts.push(`<line x1="${L}" x2="${L}" y1="${T}" y2="${H - B}" stroke="${ink}" opacity="0.4"/>`);
    if (o.xLabel) parts.push(`<text x="${(L + W - R) / 2}" y="${H - fs * 0.6}" font-size="${fs * 0.9}" text-anchor="middle" fill="${ink}" opacity="0.85">${esc(o.xLabel)}</text>`);
    if (o.yLabel)
      parts.push(`<text transform="translate(${fs * 1.1} ${(T + H - B) / 2}) rotate(-90)" font-size="${fs * 0.9}" text-anchor="middle" fill="${ink}" opacity="0.85">${esc(o.yLabel)}</text>`);
    this.el.innerHTML = parts.join('');
    const clipId = `clip${Math.random().toString(36).slice(2)}`;
    const defs = document.createElementNS(NS, 'defs');
    defs.innerHTML = `<clipPath id="${clipId}"><rect x="${L}" y="${T - 2}" width="${W - L - R}" height="${H - T - B + 4}"/></clipPath>`;
    this.el.appendChild(defs);
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('clip-path', `url(#${clipId})`);
    this.el.appendChild(g);
    all.forEach((s, si) => {
      const color = shown(s.color) ?? PALETTE[si % PALETTE.length];
      const pts = s.x.map((x, i) => [x, s.y[i]] as const).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y) && (!o.xLog || x > 0) && (!o.yLog || y > 0));
      if (s.kind === 'scatter') {
        pts.forEach(([x, y], i) => {
          const c = document.createElementNS(NS, 'circle');
          c.setAttribute('cx', String(fx(x)));
          c.setAttribute('cy', String(fy(y)));
          c.setAttribute('r', String(fs * 0.28));
          c.setAttribute('fill', color);
          c.dataset.at = String(i / Math.max(1, pts.length));
          g.appendChild(c);
          this.paths.push(c);
        });
      } else if (s.kind === 'bar') {
        const bw = ((W - L - R) / Math.max(1, x1 - x0)) * 0.62;
        pts.forEach(([x, y], i) => {
          const r = document.createElementNS(NS, 'rect');
          const ya = fy(Math.max(y0, 0));
          const yb = fy(y);
          r.setAttribute('x', String(fx(x) - bw / 2));
          r.setAttribute('y', String(Math.min(ya, yb)));
          r.setAttribute('width', String(bw));
          r.setAttribute('height', String(Math.abs(ya - yb)));
          r.setAttribute('rx', String(Math.min(4, bw / 6)));
          r.setAttribute('fill', color);
          r.dataset.at = String(i / Math.max(1, pts.length));
          g.appendChild(r);
          this.paths.push(r);
        });
      } else {
        const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${fx(x).toFixed(1)} ${fy(y).toFixed(1)}`).join(' ');
        if (s.kind === 'area' && pts.length) {
          const a = document.createElementNS(NS, 'path');
          a.setAttribute('d', `${d} L${fx(pts[pts.length - 1][0])} ${fy(Math.max(y0, o.yLog ? y0 : 0))} L${fx(pts[0][0])} ${fy(Math.max(y0, o.yLog ? y0 : 0))} Z`);
          a.setAttribute('fill', color);
          a.setAttribute('fill-opacity', '0.16');
          a.dataset.at = '0.6';
          g.appendChild(a);
          this.paths.push(a as SVGGeometryElement);
        }
        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', d);
        p.setAttribute('fill', 'none');
        p.setAttribute('stroke', color);
        p.setAttribute('stroke-width', String((s.width ?? 2) * (fs / 12)));
        p.setAttribute('stroke-linejoin', 'round');
        p.setAttribute('stroke-linecap', 'round');
        if (s.dash) p.setAttribute('stroke-dasharray', `${fs * 0.5} ${fs * 0.4}`);
        g.appendChild(p);
        if (!s.dash) {
          p.dataset.len = String(p.getTotalLength?.() || 0);
          this.paths.push(p);
        }
      }
    });
    for (const m of this.marks) {
      const color = m.color ?? (m.ok === false ? C().bad : C().ok);
      const el = document.createElementNS(NS, 'g');
      if (m.x != null && m.y != null) {
        el.innerHTML = `<circle cx="${fx(m.x)}" cy="${fy(m.y)}" r="${fs * 0.55}" fill="none" stroke="${color}" stroke-width="2"/>
          <text x="${fx(m.x) + fs * 0.9}" y="${fy(m.y) - fs * 0.7}" font-size="${fs * 0.85}" fill="${color}" font-weight="600">${esc(m.label)}</text>`;
      } else if (m.x != null) {
        el.innerHTML = `<line x1="${fx(m.x)}" x2="${fx(m.x)}" y1="${T}" y2="${H - B}" stroke="${color}" stroke-dasharray="4 4"/>
          <text x="${fx(m.x) + 5}" y="${T + fs}" font-size="${fs * 0.85}" fill="${color}" font-weight="600">${esc(m.label)}</text>`;
      } else if (m.y != null) {
        el.innerHTML = `<line x1="${L}" x2="${W - R}" y1="${fy(m.y)}" y2="${fy(m.y)}" stroke="${color}" stroke-dasharray="4 4"/>
          <text x="${W - R - 4}" y="${fy(m.y) - 5}" font-size="${fs * 0.85}" text-anchor="end" fill="${color}" font-weight="600">${esc(m.label)}</text>`;
      }
      el.dataset.at = '0.85';
      this.el.appendChild(el);
      this.paths.push(el as unknown as SVGGeometryElement);
    }
    if (o.legend !== false && all.length > 1) {
      const lg = document.createElementNS(NS, 'g');
      // Right-aligned on the title line (or over the frame without a title).
      const widths = all.map((s) => fs * 1.6 + s.name.length * fs * 0.5);
      let x = W - R - widths.reduce((a, b) => a + b, 0);
      const ly = o.title ? fs * 1.5 - fs * 0.45 - 4 : T + 4;
      lg.innerHTML = all
        .map((s, i) => {
          const color = shown(s.color) ?? PALETTE[i % PALETTE.length];
          const t = `<rect x="${x}" y="${ly}" width="${fs * 0.9}" height="${fs * 0.3}" rx="1.5" fill="${color}"/><text x="${x + fs * 1.2}" y="${ly + fs * 0.45}" font-size="${fs * 0.8}" fill="${ink}">${esc(s.name)}</text>`;
          x += widths[i];
          return t;
        })
        .join('');
      this.el.appendChild(lg);
    }
    this.fx = fx;
    this.frameY = [T, H - B];
    this.reveal(this.k);
    this.cursor(this.curX);
  }
}
