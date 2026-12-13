import type { CheckItem, SceneJson } from './types.ts';

/**
 * The technical drawing of a bundle, presented: the 3D input and the steps on the left, the
 * sheet on the right. Play builds the sheet up step by step and zooms to what each step adds.
 * Every dimension has a balloon coloured by its check (measured twice on the model); hover
 * one for its values.
 */

export interface DrawingHost {
  scene?: SceneJson;
  readonly stage: HTMLElement;
  fileUrl(name: string): string;
  snapshot(): string;
  now(): number;
  onFrame(fn: () => void): () => void;
}

const STATUS: Record<string, string> = {
  verified: '#2f9e44',
  mismatch: '#e03131',
  unconfirmed: '#e8590c',
  error: '#868e96',
  pending: '#868e96',
  note: '#1c7ed6',
};

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

type Box = { x: number; y: number; w: number; h: number };

/** How long the opening card stands before the sheet, ms. */
const INTRO = 2600;

/**
 * The sheet as an SVG element, parsed as SVG (not HTML) and stripped of anything active: scripts,
 * foreign HTML, event handlers and script links. The drawing comes from a bundle, which a bot's own
 * code wrote, so it is shown as a picture and nothing more.
 */
function cleanSvg(text: string): SVGSVGElement | null {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!(svg instanceof SVGSVGElement) || doc.querySelector('parsererror')) return null;
  for (const el of svg.querySelectorAll('script, foreignObject, iframe, object, embed')) el.remove();
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    for (const at of [...el.attributes]) {
      const v = at.value.trim().toLowerCase();
      if (at.name.toLowerCase().startsWith('on') || ((at.name === 'href' || at.name === 'xlink:href') && !v.startsWith('#') && !v.startsWith('data:image/')))
        el.removeAttribute(at.name);
    }
  }
  return document.importNode(svg, true) as SVGSVGElement;
}

export class DrawingPanel {
  readonly el: HTMLDivElement;
  private svg?: SVGSVGElement;
  private full: Box = { x: 0, y: 0, w: 420, h: 297 };
  private view: Box = { x: 0, y: 0, w: 420, h: 297 };
  private anim?: { from: Box; to: Box; t0: number; ms: number };
  private playback: { steps: number; i: number; next: number; end?: number; introOff?: number } | null = null;
  private stopFrame: () => void;
  private wantPlay = false;
  private drag?: { x: number; y: number; view: Box };
  private closed = false;

  constructor(
    private host: DrawingHost,
    private onClose: () => void,
  ) {
    const d = host.scene!.drawing!;
    this.el = document.createElement('div');
    this.el.className = 'pb-drawing';
    const steps = d.steps.map((s, i) => `<li data-i="${i + 1}"><span>${String(i + 1).padStart(2, '0')}</span>${esc(s)}</li>`).join('');
    const files = [d.pdf && ['PDF', d.pdf], d.file && ['SVG', d.file]].filter(Boolean) as [string, string][];
    this.el.innerHTML = `
      <aside class="pb-dr-side">
        <div class="pb-dr-kicker" data-d="kicker">3D INPUT</div>
        <img class="pb-dr-input" alt="" data-d="input">
        <div class="pb-dr-detail" data-d="detail"></div>
        <h2>Technical drawing<small>by provebench</small></h2>
        <ol class="pb-dr-steps" data-d="steps">${steps}</ol>
        <div class="pb-dr-summary" data-d="summary"></div>
        <div class="pb-dr-actions">
          <button class="pb-btn" data-d="play">▶ Play</button>
          <button class="pb-btn" data-d="fit" title="Whole sheet">Fit</button>
          ${files.map(([n, f]) => `<a class="pb-btn" href="${esc(host.fileUrl(f))}" download>${n}</a>`).join('')}
          <button class="pb-btn" data-d="close" title="Back to 3D">3D</button>
        </div>
      </aside>
      <div class="pb-dr-sheet" data-d="sheet"><div class="pb-dr-tip" data-d="tip" style="display:none"></div></div>`;
    host.stage.appendChild(this.el);
    const shot = host.snapshot();
    (this.q('input') as HTMLImageElement).src = shot;
    // The opening card of a presentation: the part, large, and what it is.
    const intro = document.createElement('div');
    intro.className = 'pb-dr-intro';
    intro.innerHTML = `<img alt="" src="${shot}"><div><div class="pb-dr-kicker">3D INPUT</div>
      <h1>${esc(d.title || host.scene!.title || 'Part')}</h1><p>${esc([d.number, d.sheet && `sheet ${d.sheet}`].filter(Boolean).join(' · '))}</p></div>`;
    this.el.appendChild(intro);
    this.stopFrame = host.onFrame(() => this.tick());
    this.q('play').addEventListener('click', () => this.play());
    this.q('fit').addEventListener('click', () => this.zoomTo(this.full));
    this.q('close').addEventListener('click', () => this.close());
    for (const li of this.el.querySelectorAll<HTMLLIElement>('.pb-dr-steps li')) {
      li.addEventListener('click', () => {
        this.playback = null;
        this.show(Number(li.dataset.i), true);
      });
    }
    this.summary();
    void this.load(d.file);
  }

  private q(k: string): HTMLElement {
    return this.el.querySelector<HTMLElement>(`[data-d="${k}"]`)!;
  }

  private async load(file: string): Promise<void> {
    const text = await fetch(this.host.fileUrl(file), { cache: 'no-store' }).then((r) => r.text());
    if (this.closed) return;
    const wrap = this.q('sheet');
    const sheet = cleanSvg(text);
    if (!sheet) return;
    wrap.prepend(sheet);
    this.svg = sheet;
    this.svg.removeAttribute('width');
    this.svg.removeAttribute('height');
    const vb = this.svg.viewBox.baseVal;
    this.full = { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
    this.view = { ...this.full };
    this.colour();
    this.bindSheet();
    this.show(this.host.scene!.drawing!.steps.length, false);
    if (this.wantPlay) this.play();
  }

  /** Balloons in the colour of their check; hover shows the values. */
  private colour(): void {
    const items = new Map<string, CheckItem>((this.host.scene?.checks.items ?? []).map((c) => [c.id, c]));
    const anns = new Map((this.host.scene?.annotations ?? []).map((a) => [`ann_${a.id}`, a]));
    for (const g of this.svg!.querySelectorAll<SVGGElement>('g[data-check]')) {
      const a = anns.get(g.dataset.check!);
      const status = a?.status ?? (items.get(g.dataset.check!)?.ok ? 'verified' : 'pending');
      const color = STATUS[status] ?? STATUS.pending;
      g.style.setProperty('--pb-status', color);
      g.classList.add('pb-dim', `pb-${status}`);
      // The balloon: the last circle with a number in the group.
      const balloon = g.querySelector('circle.pb-balloon');
      if (balloon) {
        balloon.setAttribute('stroke', color);
        balloon.setAttribute('fill', status === 'verified' ? '#ebfbee' : status === 'mismatch' ? '#fff5f5' : '#fff');
        balloon.setAttribute('stroke-width', '0.35');
      }
      g.addEventListener('mouseenter', (e) => this.tip(e, g, a, status));
      g.addEventListener('mousemove', (e) => this.moveTip(e));
      g.addEventListener('mouseleave', () => (this.q('tip').style.display = 'none'));
    }
  }

  private tip(e: MouseEvent, g: SVGGElement, a: SceneJson['annotations'][number] | undefined, status: string): void {
    const t = this.q('tip');
    const dim = this.host.scene!.drawing!.dimensions.find((d) => d.check === g.dataset.check);
    const v = (x: number | null | undefined) => (x == null ? '—' : String(Number(x.toFixed(4))));
    t.innerHTML = `<b>${esc(String(dim?.n ?? ''))} · ${esc(a?.label ?? dim?.label ?? '')}</b>
      <div>${esc(dim?.text ?? '').replace(/\{(\w+)\}/g, '')}</div>
      <table><tr><td>claim</td><td>${v(a?.claim)}</td></tr><tr><td>kernel</td><td>${v(a?.kernel)}</td></tr><tr><td>mesh</td><td>${v(a?.mesh)}</td></tr></table>
      <i style="color:${STATUS[status]}">${status === 'verified' ? 'measured twice, both agree' : esc(a?.reason || status)}</i>`;
    t.style.display = '';
    this.moveTip(e);
  }

  private moveTip(e: MouseEvent): void {
    const t = this.q('tip');
    const r = this.q('sheet').getBoundingClientRect();
    t.style.left = `${e.clientX - r.left + 14}px`;
    t.style.top = `${e.clientY - r.top + 14}px`;
  }

  private summary(): void {
    const dims = this.host.scene!.drawing!.dimensions;
    const anns = new Map((this.host.scene?.annotations ?? []).map((a) => [`ann_${a.id}`, a]));
    const ok = dims.filter((d) => anns.get(d.check)?.status === 'verified').length;
    this.q('summary').innerHTML = `<b>${ok} of ${dims.length}</b> dimensions measured twice on the model and verified`;
    this.q('summary').classList.toggle('pb-bad', ok < dims.length);
  }

  // ── steps ──────────────────────────────────────────────────────────────────

  /** Show the sheet up to step i (1-based); zoom to what step i adds. */
  private show(i: number, zoom: boolean): void {
    if (!this.svg) return;
    for (const g of this.svg.querySelectorAll<SVGGElement>('g[data-step]')) {
      const s = Number(g.dataset.step);
      g.classList.toggle('pb-hide', s > i);
      g.classList.toggle('pb-new', s === i && zoom);
    }
    for (const li of this.el.querySelectorAll<HTMLLIElement>('.pb-dr-steps li')) {
      const k = Number(li.dataset.i);
      li.classList.toggle('pb-done', k < i);
      li.classList.toggle('pb-cur', k === i);
    }
    if (zoom) {
      const box = this.stepBox(i);
      this.zoomTo(box ?? this.full);
    }
    this.detail(zoom ? i : 0);
  }

  /**
   * Beside the sheet, one callout of the step close up, light on the dark panel; with no step
   * (or a layout step) the 3D input again.
   */
  private detail(i: number): void {
    const box = this.q('detail');
    const kicker = this.q('kicker');
    const g = i > 2 && this.svg ? this.detailGroup(i) : null;
    if (!g) {
      this.el.classList.remove('pb-dr-zoomed');
      kicker.textContent = '3D INPUT';
      box.replaceChildren();
      return;
    }
    const b = g.getBBox();
    const aspect = 1.35;
    let w = Math.max(b.width + 10, 46);
    let h = Math.max(b.height + 10, 46 / aspect);
    if (w / h > aspect) h = w / aspect;
    else w = h * aspect;
    const c = this.svg!.cloneNode(true) as SVGSVGElement;
    c.setAttribute('viewBox', `${b.x + b.width / 2 - w / 2} ${b.y + b.height / 2 - h / 2} ${w} ${h}`);
    c.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    box.replaceChildren(c);
    kicker.textContent = (this.host.scene!.drawing!.steps[i - 1] ?? '').toUpperCase();
    this.el.classList.add('pb-dr-zoomed');
  }

  /** The step's most telling callout: the smallest checked group with text that is not a speck. */
  private detailGroup(i: number): SVGGElement | null {
    const all = [...this.svg!.querySelectorAll<SVGGElement>(`g[data-step="${i}"]`)].filter((g) => g.querySelector('text'));
    const scored = all
      .map((g) => ({ g, b: g.getBBox() }))
      .filter(({ b }) => Math.max(b.width, b.height) >= 8)
      .sort((x, y) => Number(!!y.g.dataset.check) - Number(!!x.g.dataset.check) || x.b.width * x.b.height - y.b.width * y.b.height);
    return scored[0]?.g ?? null;
  }

  private stepBox(i: number): Box | null {
    if (i <= 2) return null;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const g of this.svg!.querySelectorAll<SVGGElement>(`g[data-step="${i}"]`)) {
      const b = g.getBBox();
      if (!b.width && !b.height) continue;
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.width);
      y1 = Math.max(y1, b.y + b.height);
    }
    if (!Number.isFinite(x0)) return null;
    // Some room around it, in the sheet's aspect, never closer than a third of the sheet.
    const pad = 18;
    let w = x1 - x0 + 2 * pad;
    let h = y1 - y0 + 2 * pad;
    const aspect = this.full.w / this.full.h;
    if (w / h > aspect) h = w / aspect;
    else w = h * aspect;
    if (w < this.full.w / 2.4) {
      w = this.full.w / 2.4;
      h = w / aspect;
    }
    if (w > this.full.w * 0.92) return null;
    return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
  }

  /** Build the sheet up, step by step, like a draftsman would. */
  play(): void {
    if (!this.svg) {
      // Not loaded yet: play as soon as it is.
      this.wantPlay = true;
      return;
    }
    this.wantPlay = false;
    this.zoomTo(this.full, 1);
    this.show(0, false);
    this.detail(0);
    this.el.classList.add('pb-dr-intro-on');
    const now = this.host.now();
    this.playback = { steps: this.host.scene!.drawing!.steps.length, i: 0, next: now + INTRO, introOff: now + INTRO - 700 };
  }

  /** True while the sheet is being built up (for recording it). */
  get playing(): boolean {
    return !!this.playback || this.wantPlay;
  }

  /** Every frame, on the viewer's clock: the next step when it is due, and the zoom. */
  private tick(): void {
    if (this.closed) return;
    const now = this.host.now();
    const p = this.playback;
    if (p?.introOff !== undefined && now >= p.introOff) {
      this.el.classList.remove('pb-dr-intro-on');
      p.introOff = undefined;
    }
    if (p && p.end === undefined && now >= p.next) {
      p.i += 1;
      if (p.i > p.steps) {
        this.zoomTo(this.full);
        for (const li of this.el.querySelectorAll('.pb-dr-steps li')) li.classList.remove('pb-cur');
        this.detail(0);
        p.end = now + 2000;
      } else {
        this.show(p.i, true);
        p.next = now + (p.i <= 2 ? 1700 : 2600);
      }
    }
    if (p?.end !== undefined && now >= p.end) this.playback = null;
    if (this.anim) {
      const k = Math.min(1, (now - this.anim.t0) / this.anim.ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      const f = this.anim.from;
      const t = this.anim.to;
      this.setView({ x: f.x + (t.x - f.x) * e, y: f.y + (t.y - f.y) * e, w: f.w + (t.w - f.w) * e, h: f.h + (t.h - f.h) * e });
      if (k >= 1) this.anim = undefined;
    }
  }

  // ── zoom and pan ───────────────────────────────────────────────────────────

  private zoomTo(b: Box, ms = 900): void {
    this.anim = { from: { ...this.view }, to: b, t0: this.host.now(), ms };
  }

  private setView(b: Box): void {
    this.view = b;
    this.svg?.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h}`);
  }

  private bindSheet(): void {
    const wrap = this.q('sheet');
    wrap.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.anim = undefined;
        const r = this.svg!.getBoundingClientRect();
        const k = Math.exp(e.deltaY * 0.0012);
        // Zoom about the pointer (the SVG keeps its aspect, centred in its box).
        const s = Math.min(r.width / this.view.w, r.height / this.view.h);
        const ox = (r.width - this.view.w * s) / 2;
        const oy = (r.height - this.view.h * s) / 2;
        const px = this.view.x + (e.clientX - r.left - ox) / s;
        const py = this.view.y + (e.clientY - r.top - oy) / s;
        const w = Math.min(this.full.w * 1.2, Math.max(20, this.view.w * k));
        const h = (w * this.view.h) / this.view.w;
        this.setView({ x: px - ((px - this.view.x) * w) / this.view.w, y: py - ((py - this.view.y) * h) / this.view.h, w, h });
      },
      { passive: false },
    );
    wrap.addEventListener('pointerdown', (e) => {
      this.playback = null;
      this.drag = { x: e.clientX, y: e.clientY, view: { ...this.view } };
      wrap.setPointerCapture(e.pointerId);
    });
    wrap.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const r = this.svg!.getBoundingClientRect();
      const s = Math.min(r.width / this.view.w, r.height / this.view.h);
      this.setView({
        ...this.view,
        x: this.drag.view.x - (e.clientX - this.drag.x) / s,
        y: this.drag.view.y - (e.clientY - this.drag.y) / s,
      });
    });
    wrap.addEventListener('pointerup', () => (this.drag = undefined));
    wrap.addEventListener('dblclick', () => this.zoomTo(this.full));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.playback = null;
    this.stopFrame();
    this.el.remove();
    this.onClose();
  }
}
