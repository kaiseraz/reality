import * as THREE from 'three';
import type { KindView, TourApi } from './kinds/kit.ts';
import type { FlexJson, PcbJson } from './types.ts';
import { NetTrace, layerTitle, showNet } from './pcb.ts';

/**
 * The presentation of a flex circuit, as an engineer would show it: the folded part, close-ups
 * of the return and the connector stack, the unfold to the flat pattern, top and bottom view
 * with callouts, and the files for the layout team. Every shape on screen is the checked model
 * (or, while folding, the same walk at another fold).
 */

/** What the tour needs from the viewer. */
export interface TourHost {
  scene?: { flex?: FlexJson; pcb?: PcbJson; files: { extra?: { label: string; file: string }[] } };
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: { enabled: boolean; target: THREE.Vector3 };
  readonly stage: HTMLElement;
  readonly fold: number;
  readonly studio: boolean;
  setStudio(on: boolean): void;
  setFold(k: number): void;
  setExplode(t: number): void;
  setCamera(pos: THREE.Vector3, target: THREE.Vector3): void;
  boxNow(ids?: string[]): THREE.Box3;
  fileUrl(name: string): string;
  onFrame(fn: () => void): () => void;
  fit(view: 'iso', animate?: boolean): void;
  now(): number;
  partMesh(id: string): THREE.Mesh | undefined;
  addObject(o: THREE.Object3D): void;
  removeObject(o: THREE.Object3D): void;
  setOffsets(fn: (id: string) => THREE.Vector3 | null): void;
  setPartVisible(id: string, on: boolean): void;
  readonly kindViews: KindView[];
  readonly viewAspect?: number;
}

type Callout = { title: string; subtitle: string; view: string; part: string };

interface Step {
  /** Seconds. */
  dur: number;
  /** Where the camera ends up, decided when the step starts. */
  shot: () => { pos: THREE.Vector3; target: THREE.Vector3 };
  /** Called every frame with the time into the step (s). */
  update?: (t: number) => void;
  enter?: () => void;
  leave?: () => void;
  /** Seconds the camera takes to get there. */
  move?: number;
}

const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Camera position that frames a box seen from `dir`, using the stage's aspect ratio. */
export function frameBox(
  box: THREE.Box3,
  dir: THREE.Vector3,
  camera: THREE.PerspectiveCamera,
  margin = 1.15,
): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const target = box.getCenter(new THREE.Vector3());
  const z = dir.clone().normalize();
  const up = Math.abs(z.z) > 0.98 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  const x = new THREE.Vector3().crossVectors(up, z).normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  let ex = 0;
  let ey = 0;
  let ez = 0;
  const v = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    v.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(target);
    ex = Math.max(ex, Math.abs(v.dot(x)));
    ey = Math.max(ey, Math.abs(v.dot(y)));
    ez = Math.max(ez, v.dot(z));
  }
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const tanH = tanV * camera.aspect;
  const dist = Math.max(ex / tanH, ey / tanV, 1) * margin + ez;
  return { pos: target.clone().addScaledVector(z, dist), target };
}

export class Tour {
  private steps: Step[] = [];
  private stopFrame: () => void;
  private el: HTMLElement;
  private i = -1;
  private t0 = 0;
  private from = { pos: new THREE.Vector3(), target: new THREE.Vector3() };
  private to = { pos: new THREE.Vector3(), target: new THREE.Vector3() };
  private callouts: { view: string; items: { c: Callout; el: HTMLDivElement; leader: SVGPathElement; dot: SVGCircleElement }[] } | null =
    null;
  private wasStudio: boolean;
  private stopped = false;
  private cleanup: (() => void)[] = [];
  private typing: { text: string; t0: number } | null = null;
  private interrupt = () => this.stop();

  constructor(
    private v: TourHost,
    private done: () => void,
  ) {
    const flex = v.scene?.flex;
    const pcb = v.scene?.pcb;
    const kinds = v.kindViews.filter((k) => k.tour);
    if (!flex && !pcb && !kinds.length) throw new Error('The tour needs a scene with something to present.');
    this.el = v.stage.querySelector<HTMLElement>('[data-el="show"]')!;
    this.wasStudio = v.studio;
    v.setStudio(true);
    v.stage.closest('.pb-root')!.classList.add('pb-touring');
    v.controls.enabled = false;
    v.setExplode(0);
    v.setFold(1);
    this.el.innerHTML = `
      <div class="pb-show-title" data-s="title"></div>
      <div class="pb-show-legend" data-s="legend"><i></i><span></span></div>
      <svg class="pb-show-leaders" data-s="leaders"></svg>
      <div class="pb-show-callouts" data-s="callouts"></div>
      <div class="pb-show-prompt" data-s="prompt"><span></span><i></i></div>
      <div class="pb-show-card" data-s="card"></div>
      <button class="pb-show-stop" data-s="stop" title="Stop the tour">✕</button>`;
    this.q('stop').addEventListener('click', this.interrupt);
    v.stage.addEventListener('wheel', this.interrupt, { passive: true });
    v.stage.querySelector('canvas')?.addEventListener('pointerdown', this.interrupt);
    if (flex) this.build(flex);
    else if (pcb) this.buildPcb(pcb);
    else for (const k of kinds) k.tour!(this.api());
    this.stopFrame = v.onFrame(() => this.tick());
    this.next();
  }

  private q(k: string): HTMLElement {
    return this.el.querySelector<HTMLElement>(`[data-s="${k}"]`)!;
  }

  // ── the script ─────────────────────────────────────────────────────────────

  private build(flex: FlexJson): void {
    const v = this.v;
    const cam = v.camera;
    const bends = flex.strips.flatMap((s) => s.ops.filter((o) => o.op === 'bend'));
    const ret = bends.find((o) => Math.abs(o.deg) === 180);
    const conn = flex.mounts.find((m) => m.kind === 'connector');
    const connStack = conn ? flex.mounts.filter((m) => m.strip === conn.strip && m.run === conn.run).flatMap((m) => m.parts) : [];
    const iso = new THREE.Vector3(0.9, -1.25, 0.85);
    // The flat pattern's box, measured once: unfold, measure, fold back.
    const keep = v.fold;
    v.setFold(0);
    const flatBox = v.boxNow();
    v.setFold(keep);
    const thickness = `${flex.thickness} mm`;

    this.steps.push({
      dur: 3.2,
      move: 0.01,
      shot: () => frameBox(v.boxNow(), iso, cam, 0.9),
      update: (t) => {
        // A slow turn around the folded part.
        const a = THREE.MathUtils.degToRad(-10 + 20 * (t / 3.2));
        const d = iso.clone().applyAxisAngle(new THREE.Vector3(0, 0, 1), a);
        const s = frameBox(v.boxNow(), d, cam, 0.9);
        v.setCamera(s.pos, s.target);
      },
    });
    if (ret?.part) {
      this.steps.push({
        dur: 2.8,
        shot: () => {
          const b = v.boxNow([ret.part!]);
          return frameBox(b.expandByScalar(b.getSize(new THREE.Vector3()).length() * 0.35), new THREE.Vector3(0.25, -1, 0.42), cam, 1);
        },
      });
    }
    if (conn) {
      this.steps.push({
        dur: 3.6,
        shot: () => {
          v.setExplode(1);
          const b = v.boxNow(connStack);
          v.setExplode(0);
          return frameBox(b.expandByScalar(b.getSize(new THREE.Vector3()).length() * 0.12), new THREE.Vector3(0.7, -1, 0.55), cam, 1.05);
        },
        update: (t) => v.setExplode(ease(clamp01((t - 0.9) / 1.4))),
      });
    }
    const unfoldShot = () => {
      const b = v.boxNow().union(flatBox);
      return frameBox(b, iso, cam, 1.0);
    };
    this.steps.push({
      dur: 4.0,
      move: 1.0,
      shot: unfoldShot,
      enter: () => this.prompt('Generate a flat pattern'),
      update: (t) => {
        v.setExplode(1 - ease(clamp01(t / 0.7)));
        v.setFold(1 - ease(clamp01((t - 1.1) / 2.6)));
      },
      leave: () => this.prompt(''),
    });
    const flatShot = (dir: THREE.Vector3) => () => frameBox(flatBox, dir, cam, 1.42);
    this.steps.push({
      dur: 4.2,
      move: 1.1,
      shot: flatShot(new THREE.Vector3(0, -0.0001, 1)),
      enter: () => this.heading('Top view', bends.length),
      update: (t) => t > 1.15 && this.showCallouts('top'),
      leave: () => this.showCallouts(null),
    });
    this.steps.push({
      dur: 4.2,
      move: 1.3,
      shot: flatShot(new THREE.Vector3(0, 0.0001, -1)),
      enter: () => this.heading('Bottom view', bends.length),
      update: (t) => t > 1.35 && this.showCallouts('bottom'),
      leave: () => this.showCallouts(null),
    });
    this.steps.push({
      dur: 2.6,
      move: 1.1,
      shot: () => frameBox(flatBox, new THREE.Vector3(0, -1, 0.06), cam, 1.05),
      enter: () => this.heading('Side view', 0, `${thickness}, ${flex.stackup.filter((l) => l.material === 'copper').length} copper layers`),
    });
    this.steps.push({
      dur: 5.0,
      move: 1.0,
      shot: flatShot(new THREE.Vector3(0, -0.0001, 1)),
      enter: () => {
        this.heading('', 0);
      },
      update: (t) => t > 0.5 && !this.q('card').classList.contains('pb-in') && this.card(flex),
      leave: () => this.q('card').classList.remove('pb-in'),
    });
    this.steps.push({
      dur: 3.0,
      move: 1.6,
      shot: () => frameBox(v.boxNow().union(flatBox), iso, cam, 1.0),
      update: (t) => v.setFold(ease(clamp01((t - 0.3) / 2.2))),
    });
  }

  // ── the board ──────────────────────────────────────────────────────────────

  /**
   * A board as in a launch video: assembled, the stack fanned out with every layer named, one
   * net traced through the layers, back together with the parts set in, top and bottom with
   * callouts, and what was checked, with the files.
   */
  private buildPcb(pcb: PcbJson): void {
    const v = this.v;
    const cam = v.camera;
    const L = pcb.layers.length;
    const layerIds = new Set(pcb.layers.map((l) => l.part));
    const top = pcb.components.filter((c) => c.side === 'top').flatMap((c) => [c.part, `${c.part}_pins`]);
    const bottom = pcb.components.filter((c) => c.side === 'bottom').flatMap((c) => [c.part, `${c.part}_pins`]);
    const topSet = new Set(top);
    const botSet = new Set(bottom);
    const gap = pcb.spread * 1.25;
    // Parts rise a little and fade, rather than fly out of the picture.
    const away = Math.max(...pcb.size) * 0.22;
    let fanK = 0;
    let compK = 0;
    const place = () =>
      v.setOffsets((id) => {
        const i = pcb.layers.findIndex((l) => l.part === id);
        if (i >= 0) return new THREE.Vector3(0, 0, fanK * gap * (L - 1 - i));
        if (topSet.has(id)) return new THREE.Vector3(0, 0, fanK * gap * (L - 1) + compK * away);
        if (botSet.has(id)) return new THREE.Vector3(0, 0, -compK * away);
        return null;
      });
    const fadeable: THREE.Mesh[] = [];
    for (const id of [...top, ...bottom]) v.partMesh(id)?.traverse((o) => o instanceof THREE.Mesh && fadeable.push(o));
    const originals = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    const fade = (k: number) => {
      for (const m of fadeable) {
        if (k <= 0) {
          const o = originals.get(m);
          if (o) m.material = o;
          originals.delete(m);
          continue;
        }
        if (!originals.has(m)) {
          originals.set(m, m.material);
          const c = (m.material as THREE.Material).clone();
          c.transparent = true;
          m.material = c;
        }
        const c = m.material as THREE.Material;
        c.opacity = 1 - k;
        c.depthWrite = k < 0.3;
        m.visible = k < 1;
      }
    };
    const showComps = (on: boolean) => [...top, ...bottom].forEach((id) => v.setPartVisible(id, on));
    this.cleanup.push(() => {
      fade(0);
      fadeable.forEach((m) => (m.visible = true));
      showComps(true);
      fanK = compK = 0;
      place();
    });
    place();
    const boxOf = (ids?: Set<string>) => v.boxNow(ids ? [...ids] : undefined);
    const hero = new THREE.Vector3(0.62, -1.05, 1.05);
    const fanDir = new THREE.Vector3(1.0, -1.25, 0.62);
    const title = `${pcb.title}`;
    const sub = `${pcb.size[0]} × ${pcb.size[1]} mm · ${L} layers · ${pcb.stats.components} parts`;

    // Layer names beside the fanned stack.
    const labels = this.layerLabels(pcb);
    this.cleanup.push(() => labels.remove());

    this.steps.push({
      dur: 2.6,
      move: 0.01,
      shot: () => frameBox(boxOf(), hero, cam, 1.25),
      enter: () => this.heading(title, 0, sub),
      update: (t) => {
        const a = THREE.MathUtils.degToRad(-12 + 18 * (t / 2.6));
        const s = frameBox(boxOf(), hero.clone().applyAxisAngle(new THREE.Vector3(0, 0, 1), a), cam, 1.25);
        v.setCamera(s.pos, s.target);
      },
    });
    // The stack's box when fanned, measured once.
    fanK = 1;
    place();
    const fanBox = boxOf(layerIds);
    fanK = 0;
    place();
    this.steps.push({
      dur: 4.4,
      move: 1.8,
      shot: () => frameBox(fanBox, fanDir, cam, 1.32),
      enter: () => {
        this.heading('', 0);
        this.prompt('Show the layer stack');
      },
      update: (t) => {
        compK = ease(clamp01(t / 0.8));
        fade(compK);
        if (compK >= 1) showComps(false);
        fanK = ease(clamp01((t - 0.4) / 1.8));
        place();
        labels.layout(t > 2.0 ? clamp01((t - 2.0) / 0.5) : 0);
      },
      leave: () => this.prompt(''),
    });
    const net = showNet(pcb);
    let trace: NetTrace | null = null;
    if (net) {
      this.steps.push({
        dur: 3.8,
        move: 1.2,
        shot: () => frameBox(fanBox, new THREE.Vector3(0.75, -1.3, 0.85), cam, 1.3),
        enter: () => {
          trace = new NetTrace(v, pcb, net);
          this.cleanup.push(() => trace?.dispose());
          const nv = pcb.vias.filter((x) => x[0] === net).length;
          this.heading(`Net ${net}`, 1, `${trace.layers.join(' → ')} · ${nv} vias · ${trace.length.toFixed(1)} mm`,
            `${pcb.stats.nets} nets routed`);
        },
        update: (t) => {
          trace?.update(ease(clamp01((t - 0.3) / 0.7)));
          labels.layout(1);
        },
      });
    }
    this.steps.push({
      dur: 3.0,
      move: 1.8,
      shot: () => frameBox(boxOf(layerIds), hero, cam, 1.2),
      enter: () => {
        this.heading('', 0);
        showComps(true);
      },
      update: (t) => {
        trace?.update(1 - clamp01(t / 0.4));
        labels.layout(1 - clamp01(t / 0.4));
        fanK = 1 - ease(clamp01((t - 0.15) / 1.3));
        compK = 1 - ease(clamp01((t - 1.0) / 1.3));
        fade(compK);
        place();
      },
    });
    const callouts = pcb.callouts.map((c) => ({ ...c, view: c.view }));
    const nTop = pcb.components.filter((c) => c.side === 'top').length;
    const nBot = pcb.components.length - nTop;
    this.steps.push({
      dur: 3.4,
      move: 1.1,
      shot: () => frameBox(boxOf(), new THREE.Vector3(0.12, -0.42, 1), cam, 1.5),
      enter: () => this.heading('Top side', 1, '', `${nTop} components`),
      update: (t) => t > 0.9 && this.showCallouts('top', callouts),
      leave: () => this.showCallouts(null),
    });
    this.steps.push({
      dur: 3.0,
      move: 1.2,
      shot: () => frameBox(boxOf(), new THREE.Vector3(0.0001, 0.42, -1), cam, 1.5),
      enter: () => this.heading('Bottom side', 1, '', `${nBot} components`),
      update: (t) => t > 1.0 && this.showCallouts('bottom', callouts),
      leave: () => this.showCallouts(null),
    });
    this.steps.push({
      dur: 4.2,
      move: 1.0,
      shot: () => frameBox(boxOf(), new THREE.Vector3(0.0, -0.0001, 1), cam, 1.25),
      enter: () => {
        this.heading('', 0);
      },
      update: (t) => t > 0.4 && !this.q('card').classList.contains('pb-in') && this.pcbCard(pcb),
      leave: () => this.q('card').classList.remove('pb-in'),
    });
    this.steps.push({
      dur: 2.0,
      move: 1.4,
      shot: () => frameBox(boxOf(), hero, cam, 1.25),
    });
  }

  /** Names of the layers beside the fanned stack, each with a leader to its edge. */
  private layerLabels(pcb: PcbJson) {
    const box = document.createElement('div');
    box.className = 'pb-show-layers';
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.classList.add('pb-show-leaders', 'pb-in');
    svg.style.opacity = '0';
    this.el.append(svg, box);
    const n = pcb.layers.length;
    const items = pcb.layers.map((l, i) => {
      const el = document.createElement('div');
      el.className = `pb-ly pb-ly-${l.kind}`;
      const t = layerTitle(l, i, n);
      el.innerHTML = `<i style="background:${l.ink}"></i><b>${esc(t.title)}</b><span>${esc(t.subtitle)}</span>`;
      box.appendChild(el);
      const path = document.createElementNS(ns, 'path');
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('r', '2.4');
      svg.append(path, dot);
      return { l, el, path, dot };
    });
    const [W, H] = pcb.size;
    return {
      remove: () => {
        box.remove();
        svg.remove();
      },
      layout: (k: number) => {
        box.style.opacity = String(k);
        svg.style.opacity = String(k);
        if (k <= 0) return;
        const w = this.v.stage.clientWidth;
        const h = this.v.stage.clientHeight;
        const cam = this.v.camera;
        const toScreen = (p: THREE.Vector3) => {
          const s = p.clone().project(cam);
          return { x: (s.x * 0.5 + 0.5) * w, y: (-s.y * 0.5 + 0.5) * h };
        };
        let right = -Infinity;
        const anchors = items.map((it) => {
          const z = it.l.top + (this.v.partMesh(it.l.part)?.matrix.elements[14] ?? 0);
          // The right-hand corner nearest the viewer.
          for (const [x, y] of [[W / 2, -H / 2], [W / 2, H / 2], [-W / 2, -H / 2]] as const) right = Math.max(right, toScreen(new THREE.Vector3(x, y, z)).x);
          return toScreen(new THREE.Vector3(W / 2, -H / 2, z));
        });
        let edge = -Infinity;
        items.forEach((it, i) => {
          const a = anchors[i];
          const lh = it.el.offsetHeight;
          const y = Math.max(a.y - lh / 2, edge + 6);
          edge = y + lh;
          const x = Math.min(right + 48, w - it.el.offsetWidth - 12);
          it.el.style.transform = `translate(${x}px, ${y}px)`;
          const ey = y + lh / 2;
          it.path.setAttribute('d', `M ${a.x} ${a.y} L ${x - 22} ${ey} L ${x - 6} ${ey}`);
          it.dot.setAttribute('cx', String(a.x));
          it.dot.setAttribute('cy', String(a.y));
        });
      },
    };
  }

  /** What was checked, by which methods, and the files for the layout team. */
  private pcbCard(pcb: PcbJson): void {
    const c = pcb.checks!; // the tour runs only on a built board (the viewer offers it only then)
    const mm = (x: number | null) => (x == null ? '–' : `${x} mm`);
    const open = c.open.geos.length + c.open.own.length + c.unrouted.length;
    const shorts = c.shorts.geos.length + c.shorts.own.length;
    const rows: [string, string, boolean][] = [
      [`Clearance ≥ ${c.clearance.rule} mm`, `${mm(c.clearance.geos)} GEOS · ${mm(c.clearance.own)} own`,
        (c.clearance.geos ?? 0) >= c.clearance.rule && (c.clearance.own ?? 0) >= c.clearance.rule],
      [`${pcb.stats.nets} nets connected`, open ? `${open} open` : 'all, by both methods', open === 0],
      ['No shorts', shorts ? `${shorts} found` : 'none, by both methods', shorts === 0],
      [`Drill spacing ≥ ${c.holes.rule} mm`, `${mm(c.holes.geos)} GEOS · ${mm(c.holes.own)} own`,
        (c.holes.geos ?? 0) >= c.holes.rule && (c.holes.own ?? 0) >= c.holes.rule],
    ];
    const files = this.v.scene?.files.extra ?? [];
    const kicad = files.find((f) => f.file.endsWith('.kicad_pcb'));
    const thumbs = pcb.layers
      .map((l) => `<figure><img src="${esc(this.v.fileUrl(l.art))}" style="background:${l.color}" alt=""><figcaption>${esc(l.name)}</figcaption></figure>`)
      .join('');
    const el = this.q('card');
    el.innerHTML = `<h3>Checked twice, ready for layout</h3>
      <div class="pb-card-checks">${rows
        .map(([a, b, ok]) => `<div class="${ok ? 'pb-ok' : 'pb-bad'}"><i>${ok ? '✓' : '✗'}</i><b>${esc(a)}</b><span>${esc(b)}</span></div>`)
        .join('')}</div>
      <div class="pb-card-stats">${pcb.stats.tracks} tracks · ${pcb.stats.vias} vias · ${pcb.stats.length_mm} mm of copper · ${pcb.stats.pins} pins</div>
      ${kicad ? `<a class="pb-card-row" href="${esc(this.v.fileUrl(kicad.file))}" download>
        <div class="pb-card-file"><svg viewBox="0 0 24 24"><path d="M6 2h8l4 4v16H6z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M14 2v4h4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
        <div><b>${esc(kicad.file)}</b><span>KiCad · ${pcb.layers.length} copper layers, footprints, tracks, vias, plane fills</span></div></div>
        <div class="pb-card-thumbs">${thumbs}</div></a>` : ''}`;
    el.classList.add('pb-in');
  }


  /** What a kind of result scripts its presentation with. */
  private api(): TourApi {
    const v = this.v;
    return {
      // A kind's update gets k from 0 to 1 over the step.
      step: (s) => this.steps.push({ ...s, update: s.update && ((t: number) => s.update!(clamp01(t / s.dur))) }),
      heading: (title, sub = '', legend = '') => this.heading(title, legend ? 1 : 0, sub, legend),
      prompt: (text) => this.prompt(text),
      card: (html) => {
        const el = this.q('card');
        el.innerHTML = html;
        el.classList.add('pb-in', 'pb-kc');
      },
      hideCard: () => this.q('card').classList.remove('pb-in'),
      frame: (box, dir, margin = 1.2) =>
        frameBox(box, dir, { fov: v.camera.fov, aspect: v.viewAspect ?? v.camera.aspect } as THREE.PerspectiveCamera, margin),
      stay: () => ({ pos: v.camera.position.clone(), target: v.controls.target.clone() }),
      cleanup: (fn) => this.cleanup.push(fn),
      checksCard: (scene, title, files = []) => {
        const items = scene.checks.items;
        const ok = items.filter((i) => i.ok).length;
        // One check of each thing first (ids start with its name), then more, up to eight.
        const withValues = items.filter((i) => (i as any).values);
        const seen = new Set<string>();
        const first = withValues.filter((i) => {
          const key = i.id.split('_')[0];
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        const rows = [...first, ...withValues.filter((i) => !first.includes(i))]
          .slice(0, 8)
          .map((i) => `<div class="${i.ok ? 'pb-ok' : 'pb-bad'}"><i>${i.ok ? '✓' : '✗'}</i><b>${esc(i.title)}</b><span>${esc(i.detail ?? '')}</span></div>`)
          .join('');
        const extra = scene.files.extra ?? [];
        const links = extra
          .filter((f) => !files.length || files.includes(f.file))
          .map((f) => `<a class="pb-kfile" href="${esc(v.fileUrl(f.file))}" download><div class="pb-card-file"><svg viewBox="0 0 24 24"><path d="M6 2h8l4 4v16H6z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M14 2v4h4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg><div><b>${esc(f.file)}</b><span>${esc(f.label)}</span></div></div></a>`)
          .join('');
        return `<h3>${esc(title)}</h3><div class="pb-card-stats">${ok} of ${items.length} checks passed, every number computed twice</div>
          <div class="pb-card-checks">${rows}</div>${links ? `<div class="pb-kfiles">${links}</div>` : ''}`;
      },
    };
  }

  // ── running ────────────────────────────────────────────────────────────────

  private next(): void {
    this.steps[this.i]?.leave?.();
    this.i += 1;
    const step = this.steps[this.i];
    if (!step) return this.stop(false);
    this.from = { pos: this.v.camera.position.clone(), target: this.v.controls.target.clone() };
    this.to = step.shot();
    step.enter?.();
    this.t0 = this.v.now();
  }

  private tick(): void {
    if (this.stopped) return;
    const step = this.steps[this.i];
    if (!step) return;
    const t = (this.v.now() - this.t0) / 1000;
    this.typePrompt();
    const m = step.move ?? 1.2;
    const k = ease(clamp01(t / m));
    if (k < 1 || t < m + 0.05) {
      const pos = this.from.pos.clone().lerp(this.to.pos, k);
      const target = this.from.target.clone().lerp(this.to.target, k);
      this.v.setCamera(pos, target);
    }
    step.update?.(t);
    if (this.callouts) this.layoutCallouts();
    if (t >= step.dur) this.next();
  }

  /** End the tour: back to the folded model and the normal tools. */
  stop(interrupted = true): void {
    if (this.stopped) return;
    this.stopped = true;
    this.stopFrame();
    this.v.stage.removeEventListener('wheel', this.interrupt);
    this.v.stage.querySelector('canvas')?.removeEventListener('pointerdown', this.interrupt);
    this.el.innerHTML = '';
    this.v.stage.closest('.pb-root')!.classList.remove('pb-touring');
    this.v.controls.enabled = true;
    for (const f of this.cleanup.splice(0)) f();
    if (interrupted || this.v.scene?.pcb) {
      this.v.setExplode(0);
      this.v.setFold(1);
    }
    this.v.setStudio(this.wasStudio || !interrupted);
    this.v.fit('iso', true);
    this.done();
  }

  // ── what is written on screen ──────────────────────────────────────────────

  private heading(title: string, bends: number, sub = '', legend = `${bends} bend areas`): void {
    const h = this.q('title');
    h.innerHTML = title ? `${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}` : '';
    h.classList.toggle('pb-in', !!title);
    const el = this.q('legend');
    el.querySelector('span')!.textContent = legend;
    el.classList.toggle('pb-in', bends > 0);
  }

  private prompt(text: string): void {
    const p = this.q('prompt');
    const span = p.querySelector('span')!;
    if (!text) {
      p.classList.remove('pb-in');
      return;
    }
    span.textContent = '';
    p.classList.add('pb-in');
    this.typing = { text, t0: this.v.now() + 250 };
  }

  /** The prompt types itself on the tour's clock, one character every 38 ms. */
  private typePrompt(): void {
    if (!this.typing) return;
    const n = Math.max(0, Math.floor((this.v.now() - this.typing.t0) / 38));
    this.q('prompt').querySelector('span')!.textContent = this.typing.text.slice(0, n);
    if (n >= this.typing.text.length) this.typing = null;
  }

  private showCallouts(view: 'top' | 'bottom' | null, list?: Callout[]): void {
    if (this.callouts?.view === view) return;
    const box = this.q('callouts');
    const svg = this.q('leaders');
    box.innerHTML = '';
    svg.innerHTML = '';
    this.callouts = null;
    if (!view) return;
    const all = (list ?? this.v.scene?.flex?.callouts ?? []).filter((c) => c.view === view);
    const ns = 'http://www.w3.org/2000/svg';
    const items = all.map((c) => {
      const el = document.createElement('div');
      el.className = 'pb-co';
      el.innerHTML = `<b>${esc(c.title)}</b><span>${esc(c.subtitle)}</span>`;
      box.appendChild(el);
      const leader = document.createElementNS(ns, 'path');
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('r', '2.6');
      svg.append(leader, dot);
      return { c, el, leader, dot };
    });
    this.callouts = { view, items };
    requestAnimationFrame(() => {
      box.classList.add('pb-in');
      svg.classList.add('pb-in');
    });
    box.classList.remove('pb-in');
    svg.classList.remove('pb-in');
  }

  /**
   * Callouts outside the part, like a drawing: each goes to the edge of the part nearest its
   * anchor (left, right, above, below), with a short leader; labels on one edge never overlap.
   */
  private layoutCallouts(): void {
    if (!this.callouts) return;
    const w = this.v.stage.clientWidth;
    const h = this.v.stage.clientHeight;
    const cam = this.v.camera;
    const toScreen = (p: THREE.Vector3) => {
      const s = p.clone().project(cam);
      return { x: (s.x * 0.5 + 0.5) * w, y: (-s.y * 0.5 + 0.5) * h };
    };
    const all = this.v.boxNow();
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      const s = toScreen(
        new THREE.Vector3(i & 1 ? all.max.x : all.min.x, i & 2 ? all.max.y : all.min.y, i & 4 ? all.max.z : all.min.z),
      );
      x0 = Math.min(x0, s.x);
      x1 = Math.max(x1, s.x);
      y0 = Math.min(y0, s.y);
      y1 = Math.max(y1, s.y);
    }
    type Placed = (typeof this.callouts.items)[number] & { ax: number; ay: number; side: string; lw: number; lh: number; x: number; y: number };
    const sides: Record<string, Placed[]> = { left: [], right: [], top: [], bottom: [] };
    for (const it of this.callouts.items) {
      const b = this.v.boxNow([it.c.part]);
      if (b.isEmpty()) continue;
      const a = toScreen(b.getCenter(new THREE.Vector3()));
      const u = (a.x - x0) / Math.max(x1 - x0, 1);
      const vv = (a.y - y0) / Math.max(y1 - y0, 1);
      const side = u < 0.07 ? 'left' : u > 0.93 ? 'right' : vv < 0.5 ? 'top' : 'bottom';
      sides[side].push({ ...it, ax: a.x, ay: a.y, side, lw: it.el.offsetWidth, lh: it.el.offsetHeight, x: 0, y: 0 });
    }
    const gap = 30;
    for (const [side, list] of Object.entries(sides)) {
      const horizontal = side === 'top' || side === 'bottom';
      list.sort((a, b) => (horizontal ? a.ax - b.ax : a.ay - b.ay));
      // Start each label centred on its anchor, then push apart.
      let edge = -Infinity;
      for (const p of list) {
        if (horizontal) {
          p.x = Math.max(p.ax - p.lw / 2, edge + 18);
          edge = p.x + p.lw;
          p.y = side === 'top' ? Math.min(y0, p.ay - 20) - gap - p.lh : Math.max(y1, p.ay + 20) + gap;
        } else {
          p.y = Math.max(p.ay - p.lh / 2, edge + 10);
          edge = p.y + p.lh;
          p.x = side === 'left' ? x0 - gap - p.lw : x1 + gap;
        }
      }
      for (const p of list) {
        p.x = Math.min(Math.max(p.x, 8), w - p.lw - 8);
        p.y = Math.min(Math.max(p.y, 8), h - p.lh - 8);
        p.el.style.transform = `translate(${p.x}px, ${p.y}px)`;
        p.el.dataset.side = side;
        // Leader: from the anchor straight out, then to the label's near edge.
        let ex: number;
        let ey: number;
        if (horizontal) {
          ex = Math.min(Math.max(p.ax, p.x + 6), p.x + p.lw - 6);
          ey = side === 'top' ? p.y + p.lh + 4 : p.y - 4;
        } else {
          ex = side === 'left' ? p.x + p.lw + 6 : p.x - 6;
          ey = Math.min(Math.max(p.ay, p.y + 6), p.y + p.lh - 6);
        }
        const mid = horizontal ? `L ${p.ax} ${(p.ay + ey) / 2} L ${ex} ${(p.ay + ey) / 2}` : `L ${(p.ax + ex) / 2} ${p.ay} L ${(p.ax + ex) / 2} ${ey}`;
        p.leader.setAttribute('d', `M ${p.ax} ${p.ay} ${mid} L ${ex} ${ey}`);
        p.dot.setAttribute('cx', String(p.ax));
        p.dot.setAttribute('cy', String(p.ay));
      }
    }
  }

  /** The files for the electrical and layout teams, each with its drawing. */
  private card(flex: FlexJson): void {
    const flat = flex.flat;
    if (!flat) return;
    const xs = flat.outline.map((p) => p[0]);
    const ys = flat.outline.map((p) => p[1]);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const pad = 3;
    const vb = `${minX - pad} ${-maxY - pad} ${maxX - minX + 2 * pad} ${maxY - minY + 2 * pad}`;
    const pts = (ps: [number, number][]) => ps.map((p) => `${p[0]},${-p[1]}`).join(' ');
    const colored =
      `<polygon points="${pts(flat.outline)}" fill="#bdbaf5" stroke="#8b87e6" stroke-width="0.4"/>` +
      (flat.bends ?? []).map((b) => `<polygon points="${pts(b.zone)}" fill="#f0a35e"/>`).join('') +
      (flat.mounts ?? [])
        .filter((m) => m.side === 'top')
        .map((m) => `<polygon points="${pts(m.outline)}" fill="${m.kind === 'contacts' ? '#d9a53f' : '#33353d'}"/>`)
        .join('');
    const outline = `<polygon points="${pts(flat.outline)}" fill="#effaf8" stroke="#3fb5a3" stroke-width="0.6"/>`;
    const files = this.v.scene?.files.extra ?? [];
    const idf = files.find((f) => f.file.endsWith('.emn'));
    const kicad = files.find((f) => f.file.endsWith('.kicad_pcb'));
    const nBends = (flat.bends ?? []).length;
    const nStiff = flex.mounts.filter((m) => m.kind === 'stiffener').length;
    const row = (file: { file: string } | undefined, sub: string, svg: string) =>
      file
        ? `<a class="pb-card-row" href="${esc(this.v.fileUrl(file.file))}" download>
            <div class="pb-card-file"><svg viewBox="0 0 24 24"><path d="M6 2h8l4 4v16H6z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M14 2v4h4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
              <div><b>${esc(file.file)}</b><span>${esc(sub)}</span></div></div>
            <svg class="pb-card-draw" viewBox="${vb}" preserveAspectRatio="xMidYMid meet">${svg}</svg></a>`
        : '';
    const c = this.q('card');
    c.innerHTML = `<h3>Share with your EE and layout teams</h3>
      ${row(idf, `IDF 3.0 · outline, ${nBends} bend areas, ${nStiff} stiffeners`, colored)}
      ${row(kicad, 'KiCad · board outline and cutout', outline)}`;
    c.classList.add('pb-in');
  }
}
