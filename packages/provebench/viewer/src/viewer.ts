import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { bendGeometry, foldState } from './flex.ts';
import { Look, dress, edgeLight, looksOf, partPalette, smoothNormals, surface } from './look.ts';
import { CROWD, Crowd, HANDFUL, coarse, shadowOnly, triangles } from './crowd.ts';
import { PartsTree } from './parts.ts';
import { Ghosts, PICKED, disposeMarks, jointMarks, typicalEdge, sketchColors, sketchGeometry, sketchLines, slotCard } from './sketch.ts';
import { Tour } from './studio.ts';
import { DrawingPanel } from './drawing.ts';
import { addArtwork, copperKeys } from './pcb.ts';
import { KINDS } from './kinds/index.ts';
import type { KindView } from './kinds/kit.ts';
import { esc as escK } from './kinds/kit.ts';
import { shown, theme as kindTheme } from './kinds/theme.ts';
import type { AnnotationJson, CheckItem, LabelStatus, PartJson, SceneJson, SketchSlotJson, Vec3 } from './types.ts';

/**
 * The provebench viewer: a scene bundle in 3D. Orbit, explode in stages, cut it open, hide
 * groups, and read labels whose numbers were measured twice; hover one to see the face it
 * measures. three.js only; nothing is loaded from anywhere but the bundle.
 */

export interface ViewerOptions {
  /** URL of the bundle folder (with scene.json), or of scene.json itself. */
  src?: string;
  /** Show the side panel with checks and parts. Default true. */
  panel?: boolean;
  /** The look to start in, for a page that has its own. Default: the one picked here last, else dark. */
  theme?: 'light' | 'dark';
}

/** Triangles in a model from which on shadows are drawn from simpler shapes. */
const HEAVY = 1_000_000;
const WHITE = new THREE.Color(0xffffff);

type ViewName = 'iso' | 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right';

interface PartView {
  json: PartJson;
  mesh: THREE.Mesh;
  /** Absent for a part drawn with its equals (crowd.ts). */
  cap?: THREE.Mesh;
  edges?: THREE.LineSegments;
  /** What its shadow is drawn from, in a heavy model. */
  shade?: THREE.Mesh;
  capColor: THREE.Color;
  /** Where its mesh lies in the assembled model: equal parts share one mesh. */
  base: THREE.Matrix4;
  /** How far it has moved from there: exploded, folded, arriving. */
  move: THREE.Matrix4;
  /** How big it is (mm), corner to corner. */
  size: number;
  material: THREE.MeshStandardMaterial;
  offset: THREE.Vector3;
  visible: boolean;
  /** Rigid motion from the folded model to the current fold (flex runs and what is on them). */
  fold: THREE.Matrix4;
  /** A bend drawn at the current fold, while the checked mesh is hidden. */
  foldMesh?: THREE.Mesh;
  /**
   * Live: a part that just arrived is set in place: it comes down from `from` (an extra offset
   * that shrinks to zero, settling with a little give), fading in. Waits until t0 (one after another).
   */
  arrive?: { t0: number; from: THREE.Vector3 };
  /** Live: new or changed, it glows for a moment. */
  glow?: number;
  /** Not built yet: the slot it is drawn for, white with its triangles on it. */
  slot?: SketchSlotJson;
  /** How long the lines on it are, typically (mm), and how strong they are drawn from near. */
  grid?: { edge: number; strength: number };
}

const ARRIVE_MS = 1100;
/** So long after the person moved the view, a live change does not move it. */
const HANDS_OFF_MS = 15_000;
/** More than this between two frames does not count for what moves. */
const LONG_FRAME_MS = 200;
/** Below this width the panel no longer stands beside the model but over it. */
const SMALL_WINDOW = 720;

/** 1 → 0 with a little give at the end: what is left of the way down at k (0..1). */
function settle(k: number): number {
  const c = 1.4; // ease-out-back: overshoots by a few per cent, then comes to rest
  const e = 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2);
  return 1 - e;
}

interface LabelView {
  json: AnnotationJson;
  el: HTMLDivElement;
  line: SVGLineElement;
  dot: SVGCircleElement;
  screen: { x: number; y: number; lx: number; ly: number; visible: boolean };
  /** Where it points instead when its measured point is out of sight: a spot on the same part that is not. */
  spot?: THREE.Vector3;
  /** Spots tried since the camera last moved. */
  tries: number;
  /** Whether the model hid it when last looked. */
  out: boolean;
}

/** Spots of a part to try, and how many of them a frame may look at. */
const SPOTS = 36;
const SPOT_RAYS = 6;

const STATUS_COLOR: Record<LabelStatus, string> = {
  verified: '#5fd3a6',
  mismatch: '#ff7b8a',
  unconfirmed: '#f2b766',
  error: '#93a8bc',
  note: '#72bfff',
  pending: '#93a8bc',
};
const STATUS_TEXT: Record<LabelStatus, string> = {
  verified: 'verified twice',
  mismatch: 'claim does not match the model',
  unconfirmed: 'the two measurements disagree',
  error: 'could not be measured',
  note: 'note',
  pending: 'not checked yet',
};
const STATUS_ICON: Record<LabelStatus, string> = {
  verified: '✓',
  mismatch: '✗',
  unconfirmed: '?',
  error: '!',
  note: 'i',
  pending: '…',
};
const VIEW_DIR: Record<ViewName, Vec3> = {
  iso: [1, -1.25, 0.9],
  top: [0, -0.0001, 1],
  bottom: [0, -0.0001, -1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
};

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function trimNum(v: number, digits = 3): string {
  return Number(v.toFixed(digits)).toString();
}

/** A value as an engineer writes it: Ø18, R5.7, 107.2 g, 12.4 cm³, 90°. */
export function formatValue(a: Pick<AnnotationJson, 'kind' | 'unit'>, v: number | null): string {
  if (v == null || !Number.isFinite(v)) return '—';
  switch (a.kind) {
    case 'diameter':
      return `Ø${trimNum(v)} mm`;
    case 'radius':
      return `R${trimNum(v)} mm`;
    case 'angle':
      return `${trimNum(v, 1)}°`;
    case 'mass':
      return v >= 1000 ? `${trimNum(v / 1000, 3)} kg` : `${trimNum(v, 1)} g`;
    case 'volume':
      return v >= 1000 ? `${trimNum(v / 1000, 2)} cm³` : `${trimNum(v, 1)} mm³`;
    case 'count':
      return `${Math.round(v)}×`;
    default:
      return `${trimNum(v)} ${a.unit}`.trim();
  }
}

export class ProvebenchViewer {
  readonly root: HTMLDivElement;
  scene?: SceneJson;
  private base = '';
  /** Set while mounting: nothing of this bench is in 3D, so its panels are all there is. */
  private panelHolds = false;
  private renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private look: Look;
  private studioOn = false;
  private src = '';
  /** Focus: only the model and its callouts; checks and cards wait until asked for. */
  private focusOn = readPref('pb-focus', true);
  private awakeTimer = 0;
  /** Dark (the default: a bright model on graphite) or light; kept per browser. */
  private theme: 'light' | 'dark' = readTheme();
  private frameHooks = new Set<() => void>();
  /** A clock that only moves when told to (recording); null = real time. */
  private manualClock: number | null = null;
  private world = new THREE.Scene();
  private model = new THREE.Group();
  private grid?: THREE.GridHelper;
  private parts = new Map<string, PartView>();
  private crowds: Crowd[] = [];
  private tree?: PartsTree;
  private labels: LabelView[] = [];
  private highlights: THREE.Object3D[] = [];
  private clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  /** A sketch opens the shells that lie round other slots, and leaves what is inside whole. */
  private shellClip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e9);
  private opened = false;
  private shells = new Set<string>();
  private marks?: THREE.Group;
  private section: { axis: 'x' | 'y' | 'z'; at: number; flip: boolean } | null = null;
  private explodeT = 0;
  private foldK = 1;
  private playing = 0;
  private tour?: Tour;
  private drawing?: DrawingPanel;
  /** 'auto': as made, with a touch of a colour per kind of part while it is pulled apart. */
  private colorBy: 'auto' | 'material' | 'parts' | 'group' = 'auto';
  private partColors = new Map<string, THREE.Color>();
  /** What bought parts of a sketch look like, where the bench only knows them as 'generic'. */
  private looks = new Map<string, { material: string; color: string }>();
  private showLabels = true;
  private hovered: string | null = null;
  private selected: string | null = null;
  private center = new THREE.Vector3();
  private lastEye = new THREE.Vector3();
  private lookedAt = 0;
  private seeking = false;
  private radius = 50;
  private raycaster = new THREE.Raycaster();
  private anim?: { from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3]; t0: number };
  /** The camera is where the last fit put it: a resize fits again (the person has not moved it). */
  private fitted = false;
  private frame = 0;
  private resize: ResizeObserver;
  private disposed = false;
  private els: Record<string, HTMLElement> = {};
  /** The kinds of result in the scene besides solids (a molecule, a chart…), as mounted. */
  private kinds: { key: string; view: KindView; dark: boolean }[] = [];
  /** Live: how many 3D objects each kind put up last time, to tell what is new; and what is growing in. */
  private kindObjects = new Map<string, number>();
  private mounting: { key: string; n: number; live: boolean; t0: number } | null = null;
  private appearing: { o: THREE.Object3D; t0: number; base: THREE.Vector3 }[] = [];
  /** The white bodies that fade where real parts come in. */
  private ghosts = new Ghosts();
  private lastFrame = 0;
  /** When the person last moved the view: a live change leaves the camera alone for a while after. */
  private touched = -1e9;
  /** Where the camera goes back to after it showed a part that came in. */
  private goBack = 0;
  private shownTab = 'checks';
  private liveHtml = '';
  private live: { timer: number; rev: number; src: string; state: string } | null = null;

  constructor(
    host: HTMLElement,
    opts: ViewerOptions = {},
  ) {
    if (opts.theme) this.theme = opts.theme;
    this.root = document.createElement('div');
    this.root.className = 'pb-root';
    if (opts.panel === false) this.root.classList.add('pb-nopanel');
    this.root.innerHTML = TEMPLATE;
    host.appendChild(this.root);
    for (const el of this.root.querySelectorAll<HTMLElement>('[data-el]')) this.els[el.dataset.el!] = el;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    this.els.stage.prepend(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.addEventListener('start', () => {
      this.fitted = false;
      this.touched = this.now();
      clearTimeout(this.goBack);
    });
    this.controls.dampingFactor = 0.12;
    this.controls.autoRotateSpeed = 1.2;

    this.look = new Look(this.renderer, this.world);
    this.root.classList.toggle('pb-lite', this.look.lite);
    this.world.add(this.model);

    this.bindUi();
    this.resize = new ResizeObserver(() => this.onResize());
    this.resize.observe(this.els.stage);
    this.onResize();
    this.applyTheme(); // from the first frame: also the page that waits for a live job's first result
    this.loop();
    if (opts.src) void this.load(opts.src);
  }

  // ── loading ────────────────────────────────────────────────────────────────

  async load(src: string, keepView = false): Promise<void> {
    const sceneUrl = src.endsWith('.json') ? src : src.replace(/\/?$/, '/') + 'scene.json';
    const base = sceneUrl.slice(0, sceneUrl.lastIndexOf('/') + 1);
    if (!keepView) this.stopLive();
    this.base = base;
    this.src = src;
    kindTheme.light = this.theme === 'light';
    if (!keepView) this.setStatus('Loading…');
    try {
      const res = await fetch(sceneUrl, { cache: 'no-store' });
      // Not there yet (a 404, or a dev server answering with its page): a live job that has not
      // published yet is waited for.
      const scene = res.ok ? ((await res.json().catch(() => null)) as SceneJson | null) : null;
      if (!scene) {
        if (!keepView && (await this.startLive(src, base))) return this.setStatus('Waiting for the first result…');
        throw new Error(res.ok ? 'scene.json is not JSON' : `${res.status} ${res.statusText}`);
      }
      if (scene.format !== 'provebench.scene/1') throw new Error(`Unknown format "${scene.format}"`);
      // A sketch brings what it is drawn with; only a real part needs the model file.
      const real = scene.sketch?.slots.some((x) => x.state === 'real') ?? true;
      const gltf = scene.files.glb && real ? (await new GLTFLoader().loadAsync(this.base + scene.files.glb)).scene : new THREE.Group();
      const keep = keepView && this.scene ? { pos: this.camera.position.clone(), target: this.controls.target.clone() } : null;
      const old = keepView ? this.scene?.sketch : undefined;
      const wasReal = new Set(old?.slots.filter((x) => x.state === 'real').flatMap((x) => x.parts));
      const nowReal = old ? (scene.sketch?.slots.filter((x) => x.state === 'real').flatMap((x) => x.parts) ?? []).filter((id) => !wasReal.has(id)) : [];
      const before = keepView && this.scene
        ? { vol: new Map(this.scene.parts.map((p) => [p.id, p.volume_mm3])), preview: !!this.scene.checks.summary.preview, nowReal }
        : null;
      const ui = old
        ? { selected: this.selected, tab: this.shownTab, opened: this.opened, tree: this.tree?.openKeys(), hidden: [...this.parts.values()].filter((p) => !p.visible).map((p) => p.json.id) }
        : null;
      const copperBefore = keepView && this.scene?.pcb ? copperKeys(this.scene.pcb) : undefined;
      this.clear();
      this.scene = scene;
      this.build(scene, gltf);
      // The parts tree says who builds what and how it stands: beside a sketch it is open.
      // In a small window it would leave no room for the model, which comes first there.
      if (!keepView && scene.sketch && this.focusOn && this.root.clientWidth >= SMALL_WINDOW) this.setFocus(false, false, false);
      if (!keepView && scene.parts.length && this.root.clientWidth < SMALL_WINDOW) {
        this.root.classList.add('pb-panel-closed');
        this.setFocus(true, false, false);
      }
      if (!keepView) this.kindObjects.clear();
      this.mountKinds(scene, !!before);
      this.applyTheme();
      if (scene.pcb) void addArtwork(this, scene.pcb, copperBefore);
      this.renderUi(ui?.tree);
      if (ui && old) {
        // The person goes on where they were: only the parts under their eyes changed.
        // The last part is in: the thing closes, and stands there as it will be.
        const closes = nowReal.length > 0 && this.finished();
        this.setOpened(ui.opened && this.shells.size > 0 && !closes);
        if (ui.hidden.length) this.setVisible(ui.hidden, false);
        if (ui.selected !== null && this.parts.has(ui.selected)) this.select(ui.selected);
        this.tab(ui.tab);
        this.ghosts.add(this.model, old, nowReal, this.theme === 'light', [this.clip, this.shellClip], this.now());
      }
      if (keep) this.setCamera(keep.pos, keep.target);
      else this.fit('iso', false);
      if (before) this.showChanges(before);
      this.setStatus('');
      if (!keepView) void this.startLive(src, base);
    } catch (e) {
      this.setStatus(`Could not load the bundle: ${(e as Error).message}`);
    }
  }

  // ── kinds of result besides solids ─────────────────────────────────────────

  private mountKinds(scene: SceneJson, live = false): void {
    const t0 = this.now();
    this.appearing = [];
    for (const kind of KINDS) {
      const data = (scene as any)[kind.key];
      if (!data) continue;
      this.mounting = { key: kind.key, n: 0, live, t0 };
      try {
        this.kinds.push({ key: kind.key, view: kind.mount(this, data, scene), dark: !!kind.dark });
      } catch (e) {
        console.error(`The ${kind.key} view failed:`, e);
      }
      this.kindObjects.set(kind.key, this.mounting.n);
      this.mounting = null;
    }
    if (!scene.parts.length) {
      // No solids: frame what the kinds put in 3D.
      const box = new THREE.Box3();
      for (const k of this.kinds) {
        const b = k.view.box();
        if (b && !b.isEmpty()) box.union(b);
      }
      if (!box.isEmpty()) this.placeGrid(box.min, box.max);
      this.root.classList.toggle('pb-flat', box.isEmpty());
      this.panelHolds = this.panelHolds || box.isEmpty();
    } else this.root.classList.remove('pb-flat');
    // An experiment's answer is the ranking, and a bench with nothing in 3D is all panel: focus
    // would show an empty window, so it steps aside here — what the person chose still stands.
    if (
      this.focusOn &&
      this.root.classList.contains('pb-has-kpanel') &&
      (this.panelHolds || 'experiments' in scene)
    )
      this.setFocus(false, true, false);
    this.applyViewOffset();
  }

  /** The views of the kinds in the scene (for the tour). */
  get kindViews(): KindView[] {
    return this.kinds.map((k) => k.view);
  }

  /** A panel for a kind, beside the 3D view (or over all of it). */
  panel(opts: { full?: boolean; wide?: boolean } = {}): HTMLElement {
    const el = document.createElement('div');
    el.className = `pb-kpanel${opts.full ? ' pb-kfull' : ''}${opts.wide ? ' pb-kwide' : ''}`;
    this.els.kpanels.appendChild(el);
    this.root.classList.toggle('pb-has-kpanel', true);
    this.root.classList.toggle('pb-kfull-on', !!this.els.kpanels.querySelector('.pb-kfull'));
    requestAnimationFrame(() => this.applyViewOffset());
    return el;
  }

  get isLive(): boolean {
    return !!this.live && this.live.state === 'working';
  }

  // ── live: the scene as a bot builds it ────────────────────────────────────

  private async startLive(src: string, base: string): Promise<boolean> {
    const r = await fetch(base + 'live.json', { cache: 'no-store' }).catch(() => null);
    if (!r?.ok) return false;
    const first = (await r.json().catch(() => null)) as LiveJson | null;
    if (first?.format !== 'provebench.live/1') return false;
    this.live = { timer: 0, rev: first.rev, src, state: first.state };
    this.renderLive(first);
    const poll = async () => {
      if (!this.live || this.disposed) return;
      const res = await fetch(base + 'live.json', { cache: 'no-store' }).catch(() => null);
      if (res?.ok) {
        const j = (await res.json().catch(() => null)) as LiveJson | null;
        if (j && this.live) {
          this.renderLive(j);
          const changed = j.rev !== this.live.rev;
          this.live.rev = j.rev;
          this.live.state = j.state;
          if (changed && !this.tour) await this.load(src, true);
        }
      }
      if (this.live) this.live.timer = window.setTimeout(poll, this.live.state !== 'working' ? 4000 : this.scene?.sketch ? 2000 : 700); // a sketch grows over hours
    };
    this.live.timer = window.setTimeout(poll, 700);
    return true;
  }

  private stopLive(): void {
    if (this.live) clearTimeout(this.live.timer);
    this.live = null;
    this.els.live.innerHTML = '';
    this.root.classList.remove('pb-live-on');
  }

  private renderLive(j: LiveJson): void {
    this.root.classList.add('pb-live-on');
    const state = j.state === 'working' ? 'LIVE' : j.state === 'done' ? 'FINISHED' : 'STOPPED';
    if (j.sketch) {
      const { real, of, version } = j.sketch;
      const all = real === of && of > 0;
      this.showLive(`<div class="pb-live-head${all ? ' pb-live-done' : ''}"><i></i>${all ? 'ALL REAL' : 'LIVE'}<span>${real} of ${of} parts real</span><em>version ${version}</em></div>
        <div class="pb-slot-bar${all ? ' pb-slot-full' : ''}"><i style="width:${of ? (100 * real) / of : 0}%"></i></div>
        <ol>${j.events.slice(-5).map((e) => `<li class="pb-ev-${escK(e.kind)}"><b>${ago(e.at)}</b>${escK(e.text)}</li>`).join('')}</ol>`);
      return;
    }
    const ev = j.events.slice(-6);
    this.showLive(`<div class="pb-live-head pb-live-${escK(j.state)}"><i></i>${state}<span>${escK(j.who)}</span>${j.checking ? '<s>checking…</s>' : ''}<em>rev ${j.rev}</em></div>
      <ol>${ev.map((e, i) => `<li class="pb-ev-${escK(e.kind)}" style="opacity:${0.45 + (0.55 * (i + 1)) / ev.length}"><b>${fmtT(e.t)}</b>${escK(e.text)}</li>`).join('')}</ol>
      ${this.boardProgress()}
      <div class="pb-live-note">The bot's own words; numbers count only as checked.</div>`);
  }

  /** Asked every other second, mostly with nothing new: then nothing is drawn again. */
  private showLive(html: string): void {
    if (html === this.liveHtml && this.els.live.childElementCount) return;
    this.liveHtml = html;
    this.els.live.innerHTML = html;
  }

  /** How far a board built live has got: placing, then each routing pass net by net. */
  private boardProgress(): string {
    const p = this.scene?.pcb;
    const l = p?.live;
    if (!p || !l) return '';
    if (l.stage === 'placing') return `<div class="pb-live-prog"><span>Placing parts · ${p.components.length} on the board</span></div>`;
    if (l.stage === 'routed') return `<div class="pb-live-prog"><span>Routed · ${p.tracks.length} tracks, ${p.vias.length} vias · checking the copper</span><b style="width:100%"></b></div>`;
    const k = l.total ? (l.done ?? 0) / l.total : 0;
    return `<div class="pb-live-prog"><span>Routing · pass ${l.pass} of up to ${l.passes} · ${l.done} / ${l.total}${l.failed ? ` · ${l.failed} left over` : ''}${l.net ? ` · <i>${escK(l.net)}</i>` : ''}</span><b style="width:${(k * 100).toFixed(1)}%"></b></div>`;
  }

  private clear(): void {
    this.clearHighlight();
    this.ghosts.clear();
    for (const k of this.kinds) k.view.dispose();
    this.kinds = [];
    this.els.kpanels.innerHTML = '';
    this.root.classList.remove('pb-has-kpanel', 'pb-kfull-on');
    for (const p of this.parts.values()) {
      if (p.foldMesh) {
        p.foldMesh.geometry.dispose();
        (p.foldMesh.material as THREE.Material).dispose();
      }
      p.mesh.geometry.dispose();
      p.material.dispose();
      p.edges?.geometry.dispose();
      (p.edges?.material as THREE.Material | undefined)?.dispose();
      p.shade?.geometry.dispose();
      (p.shade?.material as THREE.Material | undefined)?.dispose();
      (p.cap?.material as THREE.Material | undefined)?.dispose();
    }
    for (const c of this.crowds) c.dispose();
    this.crowds = [];
    this.model.clear();
    this.parts.clear();
    this.labels = [];
    this.els.labels.innerHTML = '';
    this.els.leaders.innerHTML = '';
    if (this.grid) this.world.remove(this.grid);
    if (this.marks) disposeMarks(this.marks);
    this.marks = undefined;
    this.selected = null;
    this.opened = false;
    this.looks.clear();
  }

  private build(scene: SceneJson, gltfRoot: THREE.Object3D): void {
    const byName = new Map<string, THREE.Mesh>();
    gltfRoot.updateMatrixWorld(true);
    gltfRoot.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const name = o.name || o.parent?.name || '';
        byName.set(name, o as THREE.Mesh);
      }
    });
    // Equal parts share a mesh; many of them are drawn together. A board's parts carry artwork of
    // their own, so there each stays by itself.
    const byId = new Map(scene.parts.map((p) => [p.id, p]));
    const uses = new Map<THREE.BufferGeometry, number>();
    for (const part of scene.parts) {
      if (part.like) part.faces = byId.get(part.like)?.faces ?? [];
      const g = byName.get(part.id)?.geometry;
      if (g) uses.set(g, (uses.get(g) ?? 0) + 1);
    }
    const alone = !!(scene.pcb || scene.flex || scene.sketch);
    const slots = new Map<string, SketchSlotJson>();
    for (const x of scene.sketch?.slots ?? [])
      for (const id of x.parts) {
        const part = byId.get(id);
        const looks = part?.material === 'generic' ? looksOf(x.material ?? '', x.name) : null;
        if (part && looks) this.looks.set(id, looks);
        if (x.state !== 'real') slots.set(id, x);
      }
    this.shells = new Set(scene.sketch?.shells ?? []);
    this.root.classList.toggle('pb-sketch', !!scene.sketch);
    let load = 0;
    for (const [g, n] of uses) load += triangles(g) * n;
    const shade = (g: THREE.BufferGeometry) => (!alone && load > HEAVY && triangles(g) > 6000 ? coarse(g, 48) : undefined);
    const crowds = new Map<string, PartView[]>();
    const whole = scene.bounds ? new THREE.Vector3(...scene.bounds.min).distanceTo(new THREE.Vector3(...scene.bounds.max)) : 0;
    for (const part of scene.parts) {
      const slot = slots.get(part.id);
      if (slot) {
        this.addSlot(scene, part, slot);
        continue;
      }
      const src = byName.get(part.id);
      if (!src) continue;
      const together = !alone && uses.get(src.geometry)! >= CROWD;
      if (!src.geometry.getAttribute('normal')) smoothNormals(src.geometry); // once for all that share it
      const geometry = together ? src.geometry : src.geometry.clone();
      if (!together) geometry.applyMatrix4(src.matrixWorld);
      const material = surface(this.looks.get(part.id) ?? part, this.madeColor(part), geometry, this.clip, this.look.lite);
      // A real housing opens like the drawn one did: what it was built for lies inside it.
      const clips = this.clipsOf(part.id);
      material.clippingPlanes = clips;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = part.id;
      mesh.userData.part = part.id;
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = mesh.receiveShadow = true;
      const view: PartView = {
        json: part,
        mesh,
        material,
        capColor: new THREE.Color(),
        base: together ? src.matrixWorld.clone() : new THREE.Matrix4(),
        move: new THREE.Matrix4(),
        size: new THREE.Vector3(...part.bounds.min).distanceTo(new THREE.Vector3(...part.bounds.max)),
        offset: new THREE.Vector3(),
        visible: true,
        fold: new THREE.Matrix4(),
      };
      this.parts.set(part.id, view);
      if (together) {
        const key = `${geometry.id} ${part.material} ${part.color ?? ''}`;
        if (!crowds.has(key)) crowds.set(key, []);
        crowds.get(key)!.push(view);
        continue;
      }
      const cap = (view.cap = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({ color: 0xe8b45a, side: THREE.BackSide, clippingPlanes: clips }),
      ));
      cap.visible = false;
      cap.raycast = () => {};
      const edges = (view.edges = edgeLight(geometry, material.color, this.clip));
      (edges.material as THREE.Material).clippingPlanes = clips;
      mesh.add(cap, edges);
      const plain = shade(geometry);
      if (plain) {
        view.shade = new THREE.Mesh(plain, shadowOnly(this.clip));
        view.shade.raycast = () => {};
        view.shade.castShadow = true;
        mesh.castShadow = false;
        mesh.add(view.shade);
      }
      this.model.add(mesh);
    }
    for (const members of crowds.values()) {
      const { json, mesh, size } = members[0];
      const small = size < whole * 0.03;
      for (let i = 0; i < members.length; i += HANDFUL) {
        const material = surface(json, new THREE.Color(), mesh.geometry, this.clip, this.look.lite);
        const crowd = new Crowd(members.slice(i, i + HANDFUL), mesh.geometry, material, this.clip, small, small ? undefined : shade(mesh.geometry));
        this.model.add(...crowd.objects);
        this.crowds.push(crowd);
      }
    }

    this.partColors = partPalette(scene.parts.map((p) => p.id));
    this.paint();

    const b = scene.bounds ?? { min: [-50, -50, -50] as Vec3, max: [50, 50, 50] as Vec3 };
    this.placeGrid(new THREE.Vector3(...b.min), new THREE.Vector3(...b.max));

    for (const a of scene.annotations) if (a.on_model !== false) this.labels.push(this.makeLabel(a));
    this.opened = !!scene.sketch && this.shells.size > 0 && !this.finished();
    this.applyExplode();
    this.applySection();
  }

  /** Every slot of the sketch has its real part. */
  private finished(): boolean {
    const slots = this.scene?.sketch?.slots.filter((x) => !x.divided) ?? [];
    return slots.length > 0 && slots.every((x) => x.state === 'real');
  }

  private clipsOf(id: string): THREE.Plane[] {
    return this.shells.has(id) ? [this.clip, this.shellClip] : [this.clip];
  }

  /** A slot of a sketch: a plain white body, its triangles drawn on it. */
  private addSlot(scene: SceneJson, part: PartJson, slot: SketchSlotJson): void {
    const g = sketchGeometry(scene.sketch!, part.id);
    if (!g) return;
    const clips = this.clipsOf(part.id);
    const material = dress(new THREE.MeshStandardMaterial({
      roughness: 0.46,
      metalness: 0.1,
      clippingPlanes: clips,
      clipShadows: true,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 2,
    }), 'sketch');
    material.userData.finish = { metalness: 0.1, roughness: 0.46, opacity: 1 };
    const mesh = new THREE.Mesh(g.body, material);
    mesh.name = part.id;
    mesh.userData.part = part.id;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = mesh.receiveShadow = true;
    const cap = new THREE.Mesh(g.body, new THREE.MeshBasicMaterial({ side: THREE.BackSide, clippingPlanes: clips }));
    cap.visible = false;
    cap.raycast = () => {};
    const edges = sketchLines(g.lines, clips);
    mesh.add(cap, edges);
    this.model.add(mesh);
    part.faces ??= [];
    this.parts.set(part.id, {
      json: part,
      mesh,
      material,
      cap,
      edges,
      capColor: new THREE.Color(),
      base: new THREE.Matrix4(),
      move: new THREE.Matrix4(),
      size: new THREE.Vector3(...part.bounds.min).distanceTo(new THREE.Vector3(...part.bounds.max)),
      offset: new THREE.Vector3(),
      visible: true,
      fold: new THREE.Matrix4(),
      slot,
      grid: { edge: typicalEdge(g.lines), strength: 1 },
    });
  }

  /** From afar the lines of a slot would run together into grey: they fade as they come close to each other. */
  private fadeLines(): void {
    const perPx = (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / Math.max(this.els.stage.clientHeight, 1);
    const at = new THREE.Vector3();
    for (const p of this.parts.values()) {
      if (!p.slot) continue;
      const { min, max } = p.json.bounds;
      at.set(min[0] + max[0], min[1] + max[1], min[2] + max[2]).multiplyScalar(0.5).add(p.offset);
      const px = p.grid!.edge / (perPx * Math.max(this.camera.position.distanceTo(at), 1e-6));
      (p.edges!.material as THREE.LineBasicMaterial).opacity = p.grid!.strength * THREE.MathUtils.clamp((px - 1) / 13, 0.3, 1);
    }
  }

  /** White on white, white on grey in the dark; orange lines where somebody is at work. */
  private paintSlot(p: PartView, picked: number): void {
    const c = sketchColors(this.theme === 'light');
    const accent = new THREE.Color(PICKED);
    p.material.color.set(c.body).lerp(accent, picked * 0.45);
    p.material.emissive.set(0x000000);
    const m = p.edges!.material as THREE.LineBasicMaterial;
    m.color.set(p.slot!.state === 'working' ? c.working : c.line).lerp(accent, picked);
    p.grid!.strength = Math.max(p.slot!.state === 'working' ? 0.95 : c.opacity, picked * 0.95);
    p.capColor.set(c.cut).lerp(accent, picked * 0.45);
    (p.cap!.material as THREE.MeshBasicMaterial).color.copy(p.capColor);
  }

  /** The profile of the slot picked, or what the sketch comes to, and where it meets its neighbours. */
  private showSlot(): void {
    const sk = this.scene?.sketch;
    if (this.marks) disposeMarks(this.marks);
    this.marks = undefined;
    this.els.slot.style.display = sk ? '' : 'none';
    if (!sk) return;
    const slot = sk.slots.find((x) => this.selected !== null && x.parts.includes(this.selected));
    this.els.slot.innerHTML = slotCard(sk, slot);
    if (!slot) return;
    this.marks = jointMarks(sk, slot.id);
    this.marks.visible = this.explodeT < 0.01;
    this.model.add(this.marks);
  }

  /** Every copy of the slot that this part is one of. */
  private slotParts(id: string | null): string[] {
    return id === null ? [] : (this.parts.get(id)?.slot?.parts ?? [id]);
  }

  private placeGrid(min: THREE.Vector3, max: THREE.Vector3): void {
    if (this.grid) this.world.remove(this.grid);
    this.center.copy(min).add(max).multiplyScalar(0.5);
    this.radius = Math.max(min.distanceTo(max) / 2, 1);

    const size = Math.pow(10, Math.ceil(Math.log10(this.radius * 6)));
    this.grid = new THREE.GridHelper(size, 40, 0x2a4256, 0x1a2c3d);
    this.grid.rotation.x = Math.PI / 2;
    this.grid.position.set(this.center.x, this.center.y, min.z - this.radius * 0.02);
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = 0.45;
    this.world.add(this.grid);
  }

  /**
   * The colour each part shows now. Pulled apart, the parts of an assembly keep their real
   * surfaces with a touch of a colour per kind, so every piece is told from its neighbours; a board
   * keeps its own.
   */
  private paint(): void {
    const board = !!(this.scene?.pcb || this.scene?.flex || this.scene?.sketch);
    const t = this.colorBy === 'parts' || this.colorBy === 'group' ? 1 : this.colorBy === 'auto' && !board && this.parts.size > 3 ? Math.min(PULLED_TINT, this.explodeT) : 0;
    const picked = new Set(this.slotParts(this.selected));
    for (const p of this.parts.values()) {
      if (p.slot) {
        this.paintSlot(p, picked.has(p.json.id) ? 1 : 0);
        continue;
      }
      const own = p.material.userData.finish as { metalness: number; roughness: number };
      const to = this.colorBy === 'group' ? this.partColor(p.json) : (this.partColors.get(p.json.id) ?? this.partColor(p.json));
      p.material.color.copy(this.madeColor(p.json)).lerp(to, t);
      p.material.metalness = own.metalness * (1 - t);
      p.material.roughness = own.roughness + (0.5 - own.roughness) * t;
      const grain = p.material.userData.grain as { value: number } | undefined;
      if (grain) grain.value = 1 - t;
      // Cut open, each part shows its own colour, so neighbours can be told apart.
      if (this.scene?.sketch) p.capColor.copy(this.madeColor(p.json)).multiplyScalar(0.42);
      else p.capColor.copy(this.partColors.get(p.json.id) ?? to).lerp(WHITE, 0.12);
      if (p.cap) (p.cap.material as THREE.MeshBasicMaterial).color.copy(p.capColor);
    }
    if (this.colorBy !== 'group') this.tintBends();
  }

  /** The colour a part has as made. */
  private madeColor(p: PartJson): THREE.Color {
    return new THREE.Color(this.looks.get(p.id)?.color ?? p.color ?? '#b4bcc8');
  }

  private partColor(p: PartJson): THREE.Color {
    if (this.colorBy === 'group') {
      const g = this.scene?.groups.find((x) => x.id === p.group);
      return new THREE.Color(shown(g?.color) ?? '#b4bcc8');
    }
    return new THREE.Color(p.color ?? '#b4bcc8');
  }

  // ── explode, section, views ────────────────────────────────────────────────

  /**
   * Live: what changed since the last revision. New parts fly in and glow, changed ones glow,
   * the camera pulls back to take in what grew, and checks that just came in flash.
   */
  private showChanges(before: { vol: Map<string, number>; preview: boolean; nowReal: string[] }): void {
    const came = new Set(before.nowReal);
    const t0 = this.now();
    const center = this.center.clone();
    const fresh: PartView[] = [];
    const n = [...this.parts.values()].filter((p) => !before.vol.has(p.json.id) || came.has(p.json.id)).length;
    const stagger = n > 1 ? Math.min(220, 4000 / n) : 0; // several at once: one after another, in the order they were made
    for (const p of this.parts.values()) {
      const was = before.vol.get(p.json.id);
      if (was === undefined || came.has(p.json.id)) {
        // Set in place like a part placed by hand: down onto its spot from above (from below
        // for what sits underneath), a little to the side it lies on.
        const box = this.partBox(p);
        const size = box.getSize(new THREE.Vector3());
        const c = box.getCenter(new THREE.Vector3());
        const below = c.z < center.z - size.z && (p.json.explode?.dir?.[2] ?? 1) < 0;
        const side = c.clone().sub(center).setZ(0);
        const lift = Math.max(size.z * 3, this.radius * 0.45);
        const from = side.lengthSq() > 1e-9 ? side.normalize().multiplyScalar(lift * 0.25) : new THREE.Vector3();
        from.z = below ? -lift : lift;
        const at = t0 + fresh.length * stagger;
        p.arrive = { t0: at, from };
        p.glow = at + 650;
        p.material.transparent = true;
        p.material.opacity = 0;
        fresh.push(p);
      } else if (Math.abs(was - p.json.volume_mm3) > 1e-6 * Math.max(1, Math.abs(was))) p.glow = t0;
    }
    if (this.scene!.sketch) this.showArrival(before.nowReal, fresh.length > before.nowReal.length);
    else if (fresh.length) this.fit('current', true);
    const sum = this.scene!.checks.summary;
    if (before.preview && !sum.preview) {
      this.els.badge.classList.add('pb-flash');
      this.els.checks.classList.add('pb-flash');
      window.setTimeout(() => {
        this.els.badge.classList.remove('pb-flash');
        this.els.checks.classList.remove('pb-flash');
      }, 1800);
    }
  }

  /**
   * The camera goes to a part that came into the sketch and back again, unless the person is
   * looking around themself.
   */
  private showArrival(parts: string[], grown: boolean): void {
    if (this.now() - this.touched < HANDS_OFF_MS) return;
    clearTimeout(this.goBack);
    const slots = this.scene!.sketch!.slots.filter((x) => !x.divided && x.parts.some((id) => parts.includes(id)));
    if (slots.length === 1 && this.parts.has(parts[0])) {
      this.flyTo(parts[0]);
      this.goBack = window.setTimeout(() => {
        if (!this.disposed && this.now() - this.touched >= HANDS_OFF_MS) this.fit('current', true);
      }, ARRIVE_MS + 4500);
    } else if (parts.length || grown) this.fit('current', true);
  }

  /** Arrivals and glows of live changes, frame by frame. */
  private animateChanges(): void {
    let moving = false;
    const now = this.now();
    // A machine that needs long for a frame (the first with a new part most of all) does not
    // skip the arrival: the time it lost is given back.
    const lost = now - this.lastFrame - LONG_FRAME_MS;
    this.lastFrame = now;
    if (lost > 0) {
      const later = (t0: number) => Math.max(t0, Math.min(now, t0 + lost));
      for (const p of this.parts.values()) {
        if (p.arrive) p.arrive.t0 = later(p.arrive.t0);
        if (p.glow !== undefined) p.glow = later(p.glow);
      }
      for (const a of this.appearing) a.t0 = later(a.t0);
      this.ghosts.shift(later);
    }
    for (const p of this.parts.values()) {
      if (p.arrive) {
        const k = (now - p.arrive.t0) / ARRIVE_MS;
        p.material.opacity = Math.min(1, Math.max(0, k / 0.35));
        if (k >= 1) {
          p.arrive = undefined;
          p.material.opacity = (p.material.userData.finish as { opacity: number }).opacity;
          p.material.transparent = p.material.opacity < 1;
        }
        moving = true;
      }
      if (p.glow !== undefined) {
        if (now < p.glow) continue;
        const k = (now - p.glow) / 2200;
        if (k >= 1) {
          p.glow = undefined;
          p.material.emissive.setRGB(0, 0, 0);
        } else p.material.emissive.setRGB(0.25, 0.42, 0.9).multiplyScalar(0.55 * (1 - k) * (1 - k));
      }
    }
    this.ghosts.fade(now);
    if (this.appearing.length) {
      for (const a of this.appearing) a.o.scale.copy(a.base).multiplyScalar(Math.max(1e-3, 1 - settle(Math.min(1, Math.max(0, (now - a.t0) / ARRIVE_MS)))));
      this.appearing = this.appearing.filter((a) => now - a.t0 < ARRIVE_MS);
    }
    if (moving) this.applyTransforms();
  }

  /** 0 = assembled, 1 = fully exploded. Parts move in stages by their explode order. */
  setExplode(t: number): void {
    this.explodeT = Math.min(1, Math.max(0, t));
    (this.els.explode as HTMLInputElement).value = String(this.explodeT);
    this.applyExplode();
  }

  private applyExplode(): void {
    const orders = [...this.parts.values()].map((p) => p.json.explode?.order ?? 0);
    const stages = orders.length ? Math.max(...orders) + 1 : 1;
    for (const p of this.parts.values()) {
      const e = p.json.explode;
      if (!e) continue;
      const s = e.order ?? 0;
      const k = Math.min(1, Math.max(0, this.explodeT * stages - s));
      const eased = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      p.offset.set(...e.dir).multiplyScalar(e.distance * eased);
    }
    this.applyTransforms();
    this.paint();
    if (this.marks) this.marks.visible = this.explodeT < 0.01;
    this.placeLights();
  }

  /** 1 = folded as designed and checked, 0 = flat pattern. Only for scenes with a flex circuit. */
  setFold(k: number): void {
    const flex = this.scene?.flex;
    if (!flex) return;
    this.foldK = Math.min(1, Math.max(0, k));
    (this.els.fold as HTMLInputElement).value = String(this.foldK);
    const folded = this.foldK >= 0.999;
    const state = foldState(flex, folded ? 1 : this.foldK);
    for (const p of this.parts.values()) p.fold = state.runs.get(p.json.id)?.clone() ?? new THREE.Matrix4();
    for (const [id, bend] of state.bends) {
      const p = this.parts.get(id);
      if (!p) continue;
      if (folded) {
        if (p.foldMesh) {
          p.foldMesh.geometry.dispose();
          p.foldMesh.removeFromParent();
          p.foldMesh = undefined;
        }
        continue;
      }
      const geometry = bendGeometry(bend, flex.thickness, this.foldK);
      if (p.foldMesh) {
        p.foldMesh.geometry.dispose();
        p.foldMesh.geometry = geometry;
      } else {
        const m = p.material.clone();
        m.side = THREE.DoubleSide;
        p.foldMesh = new THREE.Mesh(geometry, m);
        p.foldMesh.castShadow = p.foldMesh.receiveShadow = true;
        p.foldMesh.matrixAutoUpdate = false;
        p.foldMesh.userData.part = p.json.id;
        this.model.add(p.foldMesh);
      }
    }
    this.applyTransforms();
    this.tintBends();
    this.placeLights();
  }

  get fold(): number {
    return this.foldK;
  }

  get studio(): boolean {
    return this.studioOn;
  }

  /** Drawn without a graphics card: whatever is added to the picture stays cheap. */
  get lite(): boolean {
    return this.look.lite;
  }

  /** The stage element the model is drawn in (for overlays). */
  /** The mesh of a part (its children move with it). */
  partMesh(id: string): THREE.Mesh | undefined {
    return this.parts.get(id)?.mesh;
  }

  addObject(o: THREE.Object3D): void {
    this.model.add(o);
    const m = this.mounting;
    if (m && ++m.n > (this.kindObjects.get(m.key) ?? 0) && m.live) {
      // Live, and new since the last revision: it grows into place.
      const base = o.scale.clone();
      o.scale.copy(base).multiplyScalar(1e-3);
      this.appearing.push({ o, t0: m.t0 + this.appearing.length * 140, base });
    }
  }

  removeObject(o: THREE.Object3D): void {
    this.model.remove(o);
  }

  /** Move parts by hand (a presentation): offset per part id, or null to leave it. */
  setOffsets(fn: (id: string) => THREE.Vector3 | null): void {
    for (const p of this.parts.values()) {
      const o = fn(p.json.id);
      if (o) p.offset.copy(o);
    }
    this.applyTransforms();
    this.placeLights();
  }

  setPartVisible(id: string, on: boolean): void {
    const p = this.parts.get(id);
    if (!p) return;
    p.visible = on;
    this.applyTransforms();
  }

  get stage(): HTMLElement {
    return this.els.stage;
  }

  /** The URL of a file of the bundle. */
  fileUrl(name: string): string {
    return this.base + name;
  }

  /** The part in the studio look from the iso view, as a PNG data URL (for thumbnails). */
  snapshot(): string {
    const was = this.studioOn;
    const pos = this.camera.position.clone();
    const target = this.controls.target.clone();
    this.setStudio(true);
    this.fit('iso', false);
    this.look.finish(this.camera, 32);
    const url = this.renderer.domElement.toDataURL('image/png');
    this.setStudio(was);
    this.setCamera(pos, target);
    return url;
  }

  /** Open the technical drawing of the bundle (if it has one). */
  openDrawing(play = false): void {
    if (!this.scene?.drawing) return;
    if (!this.drawing) {
      this.root.classList.add('pb-drawing-open');
      this.drawing = new DrawingPanel(this, () => {
        this.drawing = undefined;
        this.root.classList.remove('pb-drawing-open');
      });
    }
    if (play) setTimeout(() => this.drawing?.play(), 600);
  }

  /** Run fn after every frame; returns a function that stops it. */
  onFrame(fn: () => void): () => void {
    this.frameHooks.add(fn);
    return () => this.frameHooks.delete(fn);
  }

  /** Place the camera now (stops any running camera animation). */
  setCamera(pos: THREE.Vector3, target: THREE.Vector3): void {
    this.anim = undefined;
    this.fitted = false;
    this.controls.autoRotate = false;
    this.camera.position.copy(pos);
    this.controls.target.copy(target);
    const dist = pos.distanceTo(target);
    this.camera.near = Math.max(dist / 1000, 0.01);
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  /** Light theme: white stage and studio light; dark: graphite, the model bright in front of it. */
  private applyTheme(): void {
    const light = this.theme === 'light';
    this.root.classList.toggle('pb-light', light);
    this.root.classList.toggle('pb-dark', !light && (!!this.scene?.pcb || this.kinds.some((k) => k.dark)));
    this.els.studioBtn.textContent = light ? 'Dark' : 'Light';
    this.setStudio(light);
    // For the page round it, which may wear the same.
    this.root.dispatchEvent(new CustomEvent('pb-theme', { bubbles: true, detail: this.theme }));
  }

  /** Focus on or off: the panel and the side cards go, the model takes the room. */
  /** `remember` off: this bench alone leaves focus, and what the person chose still stands. */
  setFocus(on: boolean, refit = true, remember = true): void {
    this.focusOn = on;
    try {
      if (remember) localStorage.setItem('pb-focus', on ? '1' : '0');
    } catch {
      /* private mode */
    }
    this.root.classList.toggle('pb-focus', on);
    this.els.focusBtn.classList.toggle('pb-on', on);
    if (!refit) return;
    requestAnimationFrame(() => {
      this.onResize();
      if (this.scene) this.fit('current', true);
    });
  }

  /** Whether the light theme is on (kinds pick their colours by it). */
  get light(): boolean {
    return this.theme === 'light';
  }

  /** The white studio, or the dark one. */
  setStudio(on: boolean): void {
    this.studioOn = on;
    this.root.classList.toggle('pb-studio', on);
    this.look.setMode(on);
    // The grid is for what has no body to stand on the floor.
    if (this.grid) this.grid.visible = !on && !this.parts.size;
    if (this.scene?.sketch) this.paint();
    this.tintBends();
    this.placeLights();
  }

  /** In the studio a bend looks like the rest of the flex when folded and shows its zone as it opens. */
  private tintBends(): void {
    const flex = this.scene?.flex;
    if (!flex) return;
    const runPart = flex.strips[0]?.runs[0]?.part;
    const base = runPart && this.parts.get(runPart) ? this.partColor(this.parts.get(runPart)!.json) : null;
    for (const p of this.parts.values()) {
      if (p.json.group !== `${flex.id}_bends`) continue;
      const own = this.partColor(p.json);
      const c = this.studioOn && base ? base.clone().lerp(own, 1 - this.foldK) : own;
      p.material.color.copy(c);
      if (p.foldMesh) (p.foldMesh.material as THREE.MeshStandardMaterial).color.copy(c);
    }
  }

  /** The lights and the floor follow the model as it is now. */
  private placeLights(): void {
    const box = this.boxNow();
    if (box.isEmpty()) box.set(this.center.clone().subScalar(this.radius), this.center.clone().addScalar(this.radius));
    this.look.place(box, this.parts.size > 0);
  }

  /** Unfold to the flat pattern, hold, and fold again. */
  playFold(): void {
    if (!this.scene?.flex) return;
    const token = ++this.playing;
    const t0 = performance.now();
    const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
    const step = () => {
      if (token !== this.playing || this.disposed) return;
      const t = (performance.now() - t0) / 1000;
      // 1.8 s unfold, 0.8 s flat, 1.8 s fold.
      const k = t < 1.8 ? 1 - ease(t / 1.8) : t < 2.6 ? 0 : t < 4.4 ? ease((t - 2.6) / 1.8) : 1;
      this.setFold(k);
      if (t < 4.4) requestAnimationFrame(step);
    };
    this.fit('current');
    requestAnimationFrame(step);
  }

  /** Explode offset after the fold, for every part; bends being folded show their drawn mesh. */
  private applyTransforms(): void {
    for (const p of this.parts.values()) {
      let { x, y, z } = p.offset;
      if (p.arrive) {
        const rest = settle(Math.min(1, Math.max(0, (this.now() - p.arrive.t0) / ARRIVE_MS)));
        x += p.arrive.from.x * rest;
        y += p.arrive.from.y * rest;
        z += p.arrive.from.z * rest;
      }
      p.move.makeTranslation(x, y, z).multiply(p.fold);
      p.mesh.matrix.multiplyMatrices(p.move, p.base);
      if (p.cap) p.mesh.matrixWorldNeedsUpdate = true;
      else p.mesh.matrixWorld.copy(p.mesh.matrix); // not on the stage: nobody else keeps it
      p.mesh.visible = p.visible && !p.foldMesh;
      if (p.foldMesh) {
        p.foldMesh.matrix.makeTranslation(p.offset.x, p.offset.y, p.offset.z);
        p.foldMesh.matrixWorldNeedsUpdate = true;
        p.foldMesh.visible = p.visible;
      }
    }
  }

  /** Where the named parts (or all) are now. */
  partsBox(ids?: string[]): THREE.Box3 {
    const box = new THREE.Box3();
    const only = ids && new Set(ids);
    for (const p of this.parts.values()) if (!only || only.has(p.json.id)) box.union(this.partBox(p));
    return box;
  }

  /** Where a part's box is now: folded, exploded. */
  private partBox(p: PartView): THREE.Box3 {
    if (p.foldMesh) {
      p.foldMesh.geometry.computeBoundingBox();
      return p.foldMesh.geometry.boundingBox!.clone().translate(p.offset);
    }
    return new THREE.Box3(new THREE.Vector3(...p.json.bounds.min), new THREE.Vector3(...p.json.bounds.max)).applyMatrix4(
      p.move,
    );
  }

  /** Cut the model open along an axis; `at` runs from 0 to 1 across the model. */
  setSection(axis: 'x' | 'y' | 'z' | null, at = 0.5, flip = false): void {
    this.section = axis ? { axis, at, flip } : null;
    this.opened = false;
    (this.els.sectionAxis as HTMLSelectElement).value = axis ?? '';
    (this.els.sectionAt as HTMLInputElement).value = String(at);
    this.els.sectionAt.toggleAttribute('disabled', !axis);
    this.applySection();
  }

  /** Open the shells of a sketch: the half towards the camera's side goes, what is inside stays whole. */
  setOpened(on: boolean): void {
    this.setSection(null);
    this.opened = on;
    this.applySection();
  }

  private applySection(): void {
    const s = this.section;
    const b = this.scene?.bounds;
    if (this.opened && b) {
      this.shellClip.set(new THREE.Vector3(0, 1, 0), -(b.min[1] + b.max[1]) / 2);
      this.clip.set(new THREE.Vector3(0, 0, -1), 1e9);
      (this.els.sectionAxis as HTMLSelectElement).value = 'open';
      for (const [id, p] of this.parts) if (p.cap) p.cap.visible = p.visible && this.shells.has(id);
      return;
    }
    this.shellClip.set(new THREE.Vector3(0, 0, -1), 1e9);
    if (!s || !b) {
      this.clip.set(new THREE.Vector3(0, 0, -1), 1e9);
      for (const p of this.parts.values()) if (p.cap) p.cap.visible = false;
      return;
    }
    const k = 'xyz'.indexOf(s.axis);
    const pos = b.min[k] + (b.max[k] - b.min[k]) * s.at;
    const n = new THREE.Vector3();
    n.setComponent(k, s.flip ? 1 : -1);
    this.clip.set(n, s.flip ? -pos : pos);
    for (const p of this.parts.values()) if (p.cap) p.cap.visible = p.visible;
  }

  /** Where the visible parts (or the given ones) are now: folded, exploded. */
  boxNow(ids?: string[]): THREE.Box3 {
    const box = new THREE.Box3();
    const only = ids && new Set(ids);
    for (const p of this.parts.values()) {
      if (p.visible && (!only || only.has(p.json.id))) box.union(this.partBox(p));
    }
    return box;
  }

  /** The visible parts as they sit now (exploded or not): centre and radius. */
  private extent(): { center: THREE.Vector3; radius: number } {
    const box = this.boxNow();
    if (box.isEmpty()) return { center: this.center.clone(), radius: this.radius };
    return { center: box.getCenter(new THREE.Vector3()), radius: Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1) };
  }

  /** Move the camera to a standard view of the model as it is now; 'current' keeps the direction. */
  fit(view: ViewName | 'current' = 'iso', animate = true): void {
    this.fitted = true;
    const { center, radius } = this.extent();
    const dir =
      view === 'current'
        ? this.camera.position.clone().sub(this.controls.target).normalize()
        : new THREE.Vector3(...VIEW_DIR[view]).normalize();
    const box = this.boxNow();
    const size = box.getSize(new THREE.Vector3());
    // Something tall is looked at from its own height, not from above.
    if (view === 'iso' && size.z > 2.2 * Math.max(size.x, size.y)) dir.setZ(0.36).normalize();
    const half = Math.min(THREE.MathUtils.degToRad(this.camera.fov / 2), Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.viewAspect));
    const dist = this.root.classList.contains('pb-touring')
      ? (radius / Math.sin(half)) * (this.studioOn ? 0.92 : 1.1)
      : box.isEmpty()
        ? (radius / Math.sin(half)) * 1.12
        : this.distanceFor(box, center, dir);
    const pos = center.clone().add(dir.multiplyScalar(dist));
    this.camera.near = Math.max(dist / 1000, 0.01);
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    if (!animate) {
      this.camera.position.copy(pos);
      this.controls.target.copy(center);
      this.controls.update();
      return;
    }
    this.anim = {
      from: [this.camera.position.clone(), this.controls.target.clone()],
      to: [pos, center],
      t0: this.now(),
    };
  }

  /** How far off the whole box just fits, with room for the title, the toolbar and the labels at the sides. */
  private distanceFor(box: THREE.Box3, center: THREE.Vector3, dir: THREE.Vector3): number {
    const up = Math.abs(dir.z) > 0.999 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    const right = up.clone().cross(dir).normalize();
    const top = dir.clone().cross(right);
    const h = Math.max(this.els.stage.clientHeight, 1);
    const w = this.viewW || this.els.stage.clientWidth;
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const freeY = Math.max(0.55, 1 - 170 / h);
    // Something flat, a board, runs to a point at both sides: labels fit beside that point.
    const size = box.getSize(new THREE.Vector3());
    const flat = size.z < 0.2 * Math.min(size.x, size.y) && Math.abs(dir.z) < 0.9;
    const freeX = Math.max(0.5, 1 - (this.labels.length && this.showLabels ? (flat ? 230 : 420) : 120) / Math.max(w, 1));
    let dist = 0;
    for (let i = 0; i < 8; i++) {
      const c = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
      const near = c.dot(dir);
      dist = Math.max(dist, near + Math.abs(c.dot(top)) / (tan * freeY), near + Math.abs(c.dot(right)) / (tan * this.viewAspect * freeX));
    }
    return dist;
  }

  private flyTo(partId: string): void {
    const p = this.parts.get(partId);
    if (!p) return;
    const box = this.partBox(p);
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const dist = (r / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 2.8;
    this.anim = {
      from: [this.camera.position.clone(), this.controls.target.clone()],
      to: [c.clone().add(dir.multiplyScalar(dist)), c],
      t0: this.now(),
    };
  }

  // ── highlights ─────────────────────────────────────────────────────────────

  /** Highlight what refs point at: faces (part#i), parts, or groups (@group). */
  highlight(refs: string[], color = '#72bfff'): void {
    this.clearHighlight();
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.55,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      clippingPlanes: [this.clip],
    });
    for (const ref of refs) {
      if (ref.startsWith('@')) {
        for (const p of this.parts.values()) if (p.json.group === ref.slice(1)) this.tintPart(p, color);
        continue;
      }
      const [pid, fi] = ref.split('#');
      const p = this.parts.get(pid);
      if (!p) continue;
      if (fi === undefined) {
        this.tintPart(p, color);
        continue;
      }
      const face = p.json.faces[Number(fi)];
      const index = p.mesh.geometry.getIndex();
      if (!face || !index) continue;
      const sub = new THREE.BufferGeometry();
      sub.setAttribute('position', p.mesh.geometry.getAttribute('position'));
      sub.setAttribute('normal', p.mesh.geometry.getAttribute('normal'));
      sub.setIndex(Array.from(index.array.slice(face.start * 3, (face.start + face.count) * 3)));
      const m = new THREE.Mesh(sub, mat);
      m.raycast = () => {};
      if (p.cap) p.mesh.add(m);
      else {
        m.matrixAutoUpdate = false;
        m.matrix.copy(p.mesh.matrix);
        this.model.add(m);
      }
      this.highlights.push(m);
    }
  }

  private tintPart(p: PartView, color: string): void {
    if (p.slot) {
      this.paintSlot(p, 0.6);
      this.highlights.push(p.mesh);
      return;
    }
    p.material.emissive.set(color);
    p.material.emissiveIntensity = 0.35;
    this.highlights.push(p.mesh);
  }

  clearHighlight(): void {
    for (const h of this.highlights) {
      if (h.userData.part) {
        const p = this.parts.get(h.userData.part as string);
        if (p?.slot) this.paintSlot(p, this.slotParts(this.selected).includes(p.json.id) ? 1 : 0);
        else if (p) p.material.emissive.set(0x000000);
      } else {
        (h as THREE.Mesh).geometry.dispose();
        h.removeFromParent();
      }
    }
    this.highlights = [];
    if (this.selected) {
      const p = this.parts.get(this.selected);
      if (p && !p.slot) {
        p.material.emissive.set('#72bfff');
        p.material.emissiveIntensity = 0.18;
      }
    }
  }

  private setVisible(partIds: string[], visible: boolean): void {
    for (const id of partIds) {
      const p = this.parts.get(id);
      if (!p) continue;
      p.visible = visible;
      if (p.cap) p.cap.visible = visible && (!!this.section || (this.opened && this.shells.has(id)));
    }
    this.applyTransforms();
  }

  // ── labels ─────────────────────────────────────────────────────────────────

  private makeLabel(a: AnnotationJson): LabelView {
    const el = document.createElement('div');
    el.className = `pb-label pb-${a.status}`;
    const value = a.kind === 'note' ? '' : formatValue(a, a.kernel);
    const claim =
      a.status === 'mismatch' && a.claim != null ? `<span class="pb-claim">claimed ${formatValue(a, a.claim)}</span>` : '';
    el.innerHTML = `<span class="pb-icon">${STATUS_ICON[a.status]}</span><span class="pb-ltext"><b>${esc(a.label)}</b>${
      value ? `<span class="pb-val">${esc(value)}</span>` : ''
    }${claim}${a.kind === 'note' && a.note ? `<span class="pb-val">${esc(a.note)}</span>` : ''}</span>`;
    el.title = `${STATUS_TEXT[a.status]}${a.reason ? ` — ${a.reason}` : ''}`;
    el.addEventListener('mouseenter', () => this.highlight(a.refs, STATUS_COLOR[a.status]));
    el.addEventListener('mouseleave', () => this.clearHighlight());
    el.addEventListener('click', () => this.showCheck(`ann_${a.id}`));
    this.els.labels.appendChild(el);
    const ns = 'http://www.w3.org/2000/svg';
    const line = document.createElementNS(ns, 'line');
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('r', '3.5');
    line.setAttribute('class', `pb-${a.status}`);
    dot.setAttribute('class', `pb-${a.status}`);
    this.els.leaders.append(line, dot);
    return { json: a, el, line, dot, screen: { x: 0, y: 0, lx: 0, ly: 0, visible: false }, tries: 0, out: false };
  }

  /** Where the visible model sits on screen, exploded as it is now. */
  private screenBox(w: number, h: number): { x0: number; x1: number; y0: number; y1: number } {
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    const v = new THREE.Vector3();
    // Of thousands of parts the big ones give the outline.
    const small = this.parts.size > 400 ? this.radius * 0.1 : 0;
    for (const p of this.parts.values()) {
      if (!p.visible || p.size < small) continue;
      const { min, max } = this.partBox(p);
      for (let i = 0; i < 8; i++) {
        v.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z);
        v.project(this.camera);
        if (v.z > 1) continue;
        const sx = (v.x * 0.5 + 0.5) * w;
        const sy = (-v.y * 0.5 + 0.5) * h;
        x0 = Math.min(x0, sx);
        x1 = Math.max(x1, sx);
        y0 = Math.min(y0, sy);
        y1 = Math.max(y1, sy);
      }
    }
    return { x0, x1, y0, y1 };
  }

  /**
   * Callouts in two columns beside the model, like an engineering presentation: each label
   * goes to the side its anchor is on, in the order of the anchors from top to bottom, and
   * a leader line runs from the label to the point it measures.
   */
  private layoutLabels(): void {
    const w = this.els.stage.clientWidth;
    const h = this.els.stage.clientHeight;
    const meshes = this.pickables();
    const box = this.screenBox(w, h);
    const mid = Number.isFinite(box.x0) ? (box.x0 + box.x1) / 2 : w / 2;
    const columns: Record<'left' | 'right', LabelView[]> = { left: [], right: [] };
    const eye = this.camera.position;
    const resting = eye.distanceTo(this.lastEye) < this.radius * 1e-4;
    this.lastEye.copy(eye);
    let rays = SPOT_RAYS;
    // What hides what is looked up a few times a second, not every frame: it costs more than the drawing.
    const at = performance.now();
    const look = this.manualClock !== null || this.seeking || at - this.lookedAt > 160;
    if (look) {
      this.lookedAt = at;
      this.seeking = false;
    }
    const hidden = (at: THREE.Vector3, own?: string) => {
      const to = at.clone().sub(eye);
      const dist = to.length();
      this.raycaster.set(eye, to.normalize());
      this.raycaster.far = dist - this.radius * 0.01;
      const front = this.raycaster.intersectObjects(meshes, false)[0];
      // Measured on an axis, a point lies inside its own part: seeing the part is enough.
      return !!front && (own === undefined || front.object.userData.part !== own);
    };
    for (const l of this.labels) {
      const p = this.parts.get(l.json.anchor.part);
      // A bend's label belongs to its checked, folded shape: hide it while the bend is redrawn.
      if (!this.showLabels || (p && (!p.visible || p.foldMesh))) {
        l.screen.visible = false;
        continue;
      }
      if (!resting) l.tries = 0;
      const world = l.spot?.clone() ?? new THREE.Vector3(...l.json.anchor.point);
      if (p) world.applyMatrix4(l.spot ? p.mesh.matrix : p.move);
      const ndc = world.clone().project(this.camera);
      const x = (ndc.x * 0.5 + 0.5) * w;
      const y = (-ndc.y * 0.5 + 0.5) * h;
      // Out of sight: once the camera rests, look for a spot of the part that is in sight.
      const out = look ? hidden(world, l.spot ? undefined : l.json.anchor.part) : l.out;
      l.out = out;
      if (!look) {
        /* as it was */
      } else if (out && l.spot) l.spot = undefined;
      else if (out && resting && p) {
        const pos = p.mesh.geometry.getAttribute('position');
        for (; rays > 0 && l.tries < SPOTS; rays--) {
          const k = Math.floor((((0.5 + ++l.tries * 0.618034) % 1) * pos.count));
          const spot = new THREE.Vector3().fromBufferAttribute(pos as THREE.BufferAttribute, k);
          if (hidden(spot.clone().applyMatrix4(p.mesh.matrix))) continue;
          l.spot = spot;
          break;
        }
        if (!l.spot && l.tries < SPOTS) this.seeking = true;
      }
      l.el.classList.toggle('pb-occluded', out);
      // What the section took away has nothing left to point at.
      const cut = !!this.section && this.clip.distanceToPoint(world) < 0;
      l.screen = { x, y, lx: 0, ly: y, visible: ndc.z <= 1 && !cut };
      if (l.screen.visible) columns[x < mid ? 'left' : 'right'].push(l);
    }
    // Balance the columns: move the anchors nearest the middle to the shorter side. One further out
    // stays, or its line would run across the model, unless its side has no room left.
    const room = Math.max(1, Math.floor((h - 150) / 46));
    const near = Number.isFinite(box.x0) ? (box.x1 - box.x0) * 0.25 : w * 0.1;
    while (Math.abs(columns.left.length - columns.right.length) > 1) {
      const [from, to] =
        columns.left.length > columns.right.length ? [columns.left, columns.right] : [columns.right, columns.left];
      from.sort((a, b) => Math.abs(b.screen.x - mid) - Math.abs(a.screen.x - mid));
      if (from.length <= room && Math.abs(from[from.length - 1].screen.x - mid) > near) break;
      to.push(from.pop()!);
    }
    const gap = 46;
    const top = 70;
    const bottom = h - 80;
    for (const side of ['left', 'right'] as const) {
      const col = columns[side].sort((a, b) => a.screen.y - b.screen.y);
      const edge = side === 'left' ? Math.max(box.x0 - 40, 12) : Math.min(box.x1 + 40, w - 12);
      // Spread down from each anchor's height, then pull back up if the column runs off the bottom.
      let y = top - gap;
      for (const l of col) {
        y = Math.max(l.screen.y, y + gap, top);
        l.screen.ly = y;
      }
      let limit = bottom;
      for (let i = col.length - 1; i >= 0; i--) {
        col[i].screen.ly = Math.min(col[i].screen.ly, limit);
        limit = col[i].screen.ly - gap;
      }
      for (const l of col) l.screen.lx = edge;
    }
    for (const l of this.labels) {
      const s = l.screen;
      l.el.style.display = s.visible ? '' : 'none';
      l.line.style.display = s.visible ? '' : 'none';
      l.dot.style.display = s.visible ? '' : 'none';
      if (!s.visible) continue;
      const right = s.lx >= s.x;
      const lw = l.el.offsetWidth;
      const left = right ? Math.min(s.lx, w - lw - 8) : Math.max(s.lx - lw, 8);
      s.lx = right ? left : left + lw;
      l.el.style.transform = `translate(${left}px, ${s.ly - 16}px)`;
      l.line.setAttribute('x1', String(s.x));
      l.line.setAttribute('y1', String(s.y));
      l.line.setAttribute('x2', String(s.lx));
      l.line.setAttribute('y2', String(s.ly));
      l.dot.setAttribute('cx', String(s.x));
      l.dot.setAttribute('cy', String(s.y));
      const dim = !l.el.classList.contains('pb-occluded') ? '0.9' : this.focusOn ? '0' : '0.35';
      l.line.setAttribute('stroke-opacity', dim);
      l.dot.setAttribute('fill-opacity', dim);
    }
  }

  // ── UI ─────────────────────────────────────────────────────────────────────

  private bindUi(): void {
    const q = (k: string) => this.els[k];
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-view]'))
      b.addEventListener('click', () => this.fit(b.dataset.view as ViewName));
    q('explode').addEventListener('input', (e) => this.setExplode(Number((e.target as HTMLInputElement).value)));
    q('explode').addEventListener('change', () => this.fit('current'));
    q('fold').addEventListener('input', (e) => (this.playing++, this.setFold(Number((e.target as HTMLInputElement).value))));
    q('fold').addEventListener('change', () => this.fit('current'));
    q('foldPlay').addEventListener('click', () => this.playFold());
    q('drawingBtn').addEventListener('click', () => this.openDrawing(true));
    q('studioBtn').addEventListener('click', () => {
      this.theme = this.theme === 'light' ? 'dark' : 'light';
      try {
        localStorage.setItem('pb-theme', this.theme);
      } catch {
        /* private mode: the choice lasts this page */
      }
      this.applyTheme();
      // The kinds pick their colours when mounted: mount them again in the new theme.
      if (this.scene) void this.load(this.src, true);
    });
    q('tourBtn').addEventListener('click', () => (this.tour ? this.tour.stop() : (this.tour = new Tour(this, () => (this.tour = undefined)))));
    q('sectionAxis').addEventListener('change', (e) => {
      const v = (e.target as HTMLSelectElement).value as 'x' | 'y' | 'z' | 'open' | '';
      if (v === 'open') return this.setOpened(true);
      this.setSection(v || null, Number((q('sectionAt') as HTMLInputElement).value));
    });
    q('sectionAt').addEventListener('input', (e) => {
      if (this.section) this.setSection(this.section.axis, Number((e.target as HTMLInputElement).value), this.section.flip);
    });
    q('flip').addEventListener('click', () => {
      if (this.section) this.setSection(this.section.axis, this.section.at, !this.section.flip);
    });
    q('slot').addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-slot], [data-slot-close]');
      if (!t) return;
      const to = this.scene?.sketch?.slots.find((x) => x.id === t.dataset.slot)?.parts[0];
      this.select(to ?? null);
    });
    q('labelsBtn').addEventListener('click', () => {
      this.showLabels = !this.showLabels;
      q('labelsBtn').classList.toggle('pb-on', this.showLabels);
    });
    q('rotate').addEventListener('click', () => {
      this.controls.autoRotate = !this.controls.autoRotate;
      q('rotate').classList.toggle('pb-on', this.controls.autoRotate);
    });
    q('colorBtn').addEventListener('click', () => {
      const next = { auto: 'parts', parts: 'group', group: 'material', material: 'auto' } as const;
      this.colorBy = next[this.colorBy];
      q('colorBtn').textContent = { auto: 'Colours', parts: 'Parts', group: 'Groups', material: 'Material' }[this.colorBy];
      this.paint();
    });
    for (const t of this.root.querySelectorAll<HTMLButtonElement>('[data-tab]'))
      t.addEventListener('click', () => this.tab(t.dataset.tab!));
    q('panelToggle').addEventListener('click', () => this.root.classList.toggle('pb-panel-closed'));
    q('focusBtn').addEventListener('click', () => this.setFocus(!this.focusOn));
    this.setFocus(this.focusOn, false);
    // In focus the toolbar rests out of sight and comes back when the mouse moves.
    this.els.stage.addEventListener('pointermove', () => {
      this.root.classList.add('pb-awake');
      clearTimeout(this.awakeTimer);
      this.awakeTimer = window.setTimeout(() => this.root.classList.remove('pb-awake'), 2400);
    });
    window.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (this.disposed || !this.root.isConnected || e.key.toLowerCase() !== 'f' || t.isContentEditable || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(t.tagName)) return;
      this.setFocus(!this.focusOn);
    });

    const canvas = this.renderer.domElement;
    let down: { x: number; y: number } | null = null;
    canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
    canvas.addEventListener('pointerup', (e) => {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) this.select(this.pick(e));
      down = null;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.buttons) return;
      const id = this.pick(e);
      if (id === this.hovered) return;
      this.hovered = id;
      const tip = q('tip');
      if (id) {
        const p = this.parts.get(id)!.json;
        const slot = this.parts.get(id)!.slot;
        tip.textContent = slot ? p.name : `${p.name} · ${p.material}`;
        tip.style.display = '';
      } else tip.style.display = 'none';
      canvas.style.cursor = id ? 'pointer' : '';
    });
    canvas.addEventListener('pointermove', (e) => {
      const r = this.els.stage.getBoundingClientRect();
      q('tip').style.transform = `translate(${e.clientX - r.left + 14}px, ${e.clientY - r.top + 14}px)`;
    });
    canvas.addEventListener('dblclick', (e) => {
      const id = this.pick(e);
      if (id) this.flyTo(id);
      else this.fit('iso');
    });
  }

  /** The meshes on screen now (checked meshes, or bends drawn while folding). */
  private pickables(): THREE.Mesh[] {
    return [...this.parts.values()]
      .filter((p) => p.visible)
      .map((p) => p.foldMesh ?? p.mesh);
  }

  private pick(e: { clientX: number; clientY: number }): string | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.far = Infinity;
    this.raycaster.setFromCamera(ndc, this.camera);
    for (const hit of this.raycaster.intersectObjects(this.pickables(), false)) {
      if (this.section && this.clip.distanceToPoint(hit.point) < 0) continue;
      if (this.opened && this.shells.has(hit.object.userData.part as string) && this.shellClip.distanceToPoint(hit.point) < 0) continue;
      return (hit.object.userData.part as string) ?? null;
    }
    return null;
  }

  private select(id: string | null): void {
    this.selected = id;
    this.clearHighlight();
    for (const p of this.parts.values()) if (p.json.id !== id) p.material.emissive.set(0x000000);
    if (this.scene?.sketch) {
      this.paint();
      this.showSlot();
    }
    this.tree?.select(id);
    this.renderInfo();
    if (id) this.tab('parts');
  }

  private tab(name: string): void {
    this.shownTab = name;
    for (const t of this.root.querySelectorAll<HTMLElement>('[data-tab]'))
      t.classList.toggle('pb-on', t.dataset.tab === name);
    for (const p of this.root.querySelectorAll<HTMLElement>('[data-pane]'))
      p.style.display = p.dataset.pane === name ? '' : 'none';
  }

  private showCheck(id: string): void {
    this.tab('checks');
    const row = this.root.querySelector<HTMLElement>(`[data-check="${id}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    row.classList.add('pb-flash');
    setTimeout(() => row.classList.remove('pb-flash'), 900);
  }

  private renderUi(open?: Set<string>): void {
    const s = this.scene!;
    const sum = s.checks.summary;
    const total = sum.passed + sum.failed;
    this.els.title.textContent = s.title;
    this.els.desc.textContent = s.description ?? '';
    const badge = this.els.badge;
    if (sum.preview) {
      badge.className = 'pb-badge pb-pending';
      badge.textContent = `Checking ${sum.pending ?? 0}…${sum.failed ? ` ${sum.failed} failed` : ''}${sum.passed ? ` ${sum.passed} passed` : ''}`;
    } else {
      badge.className = `pb-badge ${sum.failed ? 'pb-bad' : 'pb-good'}`;
      badge.textContent = sum.failed ? `${sum.failed} of ${total} checks failed` : `All ${total} checks passed`;
    }
    badge.onclick = () => {
      if (this.focusOn) this.setFocus(false);
      this.root.classList.remove('pb-panel-closed');
      this.tab('checks');
    };

    const files = [
      ['STEP', s.files.step],
      ['GLB', s.files.glb],
      ...(s.files.extra ?? []).map((x) => [x.file, x.file]),
      ['scene.json', 'scene.json'],
    ].filter((f): f is [string, string] => !!f[1]);
    // Many files of one kind (a board's layer artwork) go into one menu.
    const link = ([n, f]: [string, string]) => `<a class="pb-btn" href="${esc(this.base + f)}" download>${esc(n)}</a>`;
    const layers = files.filter(([, f]) => /^layer_.+\.svg$/.test(f));
    const rest = files.filter((x) => !layers.includes(x));
    const menu = layers.length
      ? `<details class="pb-more"><summary class="pb-btn">Layer artwork (${layers.length}) ▴</summary><div>${layers
          .map(([n, f]) => link([n.replace(/^layer_|\.svg$/g, ''), f]))
          .join('')}</div></details>`
      : '';
    this.els.files.innerHTML = `<details class="pb-more pb-files"><summary class="pb-btn">Files (${files.length}) ▴</summary><div>${rest.map(link).join('')}${menu}</div></details>`;

    // Checks: labels first, then the part and assembly checks.
    const ann = new Map(s.annotations.map((a) => [`ann_${a.id}`, a]));
    const row = (i: CheckItem) => {
      const a = ann.get(i.id);
      const status: LabelStatus = a ? a.status : i.ok ? 'verified' : 'mismatch';
      const values = a
        ? `<div class="pb-vals"><span>claim <b>${formatValue(a, a.claim)}</b></span><span>kernel <b>${formatValue(
            a,
            a.kernel,
          )}</b></span><span>mesh <b>${formatValue(a, a.mesh)}</b></span></div>`
        : '';
      return `<div class="pb-check pb-${status}" data-check="${esc(i.id)}" data-refs="${esc(
        JSON.stringify(i.refs ?? []),
      )}"><span class="pb-icon">${STATUS_ICON[status]}</span><div><div class="pb-ctitle">${esc(
        i.title,
      )}</div>${values}${a && a.status === 'verified' ? '' : `<div class="pb-cdetail">${esc(i.detail ?? '')}</div>`}<div class="pb-method">${esc(
        i.method,
      )}</div></div></div>`;
    };
    const onSheet = (i: CheckItem) => ann.get(i.id)?.on_model === false;
    const labelItems = s.checks.items.filter((i) => i.id.startsWith('ann_') && !onSheet(i));
    const sheetItems = s.checks.items.filter((i) => i.id.startsWith('ann_') && onSheet(i));
    const ruleItems = s.checks.items.filter((i) => i.id.startsWith('rule_'));
    const otherAll = s.checks.items.filter((i) => !i.id.startsWith('ann_') && !i.id.startsWith('rule_'));
    // Routine checks every part gets fold into one line each; what failed stays in view, on top.
    const ROUTINE: [string, string][] = [['valid_', 'Every part a valid solid'], ['mesh_', 'Every mesh closed, its volume recomputed']];
    const routineOf = (i: CheckItem) => ROUTINE.find(([pre]) => i.id.startsWith(pre));
    const failedItems = s.checks.items.filter((i) => !i.ok && !(ann.get(i.id)?.status === 'unconfirmed'));
    const otherItems = otherAll.filter((i) => !routineOf(i) && i.ok);
    const routine = ROUTINE.map(([pre, title]) => {
      const its = otherAll.filter((i) => i.id.startsWith(pre));
      if (!its.length) return '';
      const ok = its.filter((i) => i.ok).length;
      return `<details class="pb-routine"><summary class="pb-check pb-${ok === its.length ? 'verified' : 'mismatch'}"><span class="pb-icon">${STATUS_ICON[ok === its.length ? 'verified' : 'mismatch']}</span><div><div class="pb-ctitle">${esc(title)}</div><div class="pb-method">${ok} of ${its.length} · ${esc(its[0].method)}</div></div></summary>${its.filter((i) => i.ok).map(row).join('')}</details>`;
    }).join('');
    const notFailed = (i: CheckItem) => !failedItems.includes(i);
    this.els.checks.innerHTML = `
      <div class="pb-sum">
        <div class="pb-bar"><span style="width:${total ? (100 * sum.passed) / total : 0}%"></span></div>
        <div>${sum.passed} passed · ${sum.failed} failed${
          sum.preview ? ` · <span class="pb-pend">${sum.pending ?? 0} being checked</span>` : ''
        }</div>${
          sum.preview
            ? '<div class="pb-muted">A preview: shown at once, the kernel and mesh checks still running. Grey means not checked yet.</div>'
            : ''
        }
        <div class="pb-muted">Labels: ${sum.verified ?? 0} verified · ${sum.mismatch ?? 0} mismatch · ${
          sum.unconfirmed ?? 0
        } unconfirmed</div>
      </div>
      ${failedItems.length ? `<h4 class="pb-h-bad">Failed</h4>${failedItems.map(row).join('')}` : ''}
      ${labelItems.filter(notFailed).length ? `<h4>Labels on the model</h4>${labelItems.filter(notFailed).map(row).join('')}` : ''}
      ${sheetItems.filter(notFailed).length ? `<h4>Dimensions on the drawing</h4>${sheetItems.filter(notFailed).map(row).join('')}` : ''}
      ${ruleItems.filter(notFailed).length ? `<h4>Design rules</h4>${ruleItems.filter(notFailed).map(row).join('')}` : ''}
      ${otherItems.length || routine ? `<h4>${s.parts.length ? 'Results and assembly' : 'Computed twice'}</h4>${otherItems.map(row).join('')}${routine}` : ''}`;
    for (const r of this.els.checks.querySelectorAll<HTMLElement>('[data-check]')) {
      const refs = JSON.parse(r.dataset.refs ?? '[]') as string[];
      r.addEventListener('mouseenter', () => refs.length && this.highlight(refs, '#72bfff'));
      r.addEventListener('mouseleave', () => this.clearHighlight());
    }

    this.tree = new PartsTree(this.els.parts, s, {
      highlight: (ids) => (ids ? this.highlight(ids) : this.clearHighlight()),
      show: (ids, on) => this.setVisible(ids, on),
      shown: (id) => this.parts.get(id)?.visible ?? true,
      open: (id) => {
        this.select(id);
        this.touched = this.now();
        this.flyTo(id);
      },
    }, open);
    this.renderInfo();
    this.showSlot();
    (this.els.sectionAxis as HTMLSelectElement).querySelector<HTMLOptionElement>('[value=open]')!.hidden = !s.sketch;
    this.els.colorBtn.style.display = s.sketch ? 'none' : '';
    this.tab(s.sketch ? 'parts' : 'checks');
    const hasExplode = s.parts.length > 1;
    this.els.explodeWrap.style.display = hasExplode ? '' : 'none';
    this.els.foldWrap.style.display = s.flex ? '' : 'none';
    this.els.tourBtn.style.display = s.flex || s.pcb?.checks || this.kinds.some((k) => k.view.tour) ? '' : 'none';
    this.els.drawingBtn.style.display = s.drawing ? '' : 'none';
    this.drawing?.close();
    this.foldK = 1;
    (this.els.fold as HTMLInputElement).value = '1';
  }

  private renderInfo(): void {
    const p = this.selected ? this.parts.get(this.selected)?.json : undefined;
    const info = this.els.info;
    if (this.scene?.sketch) {
      info.innerHTML = '<div class="pb-muted">Click a slot to see its profile. Double-click to fly to it.</div>';
      return;
    }
    if (!p) {
      info.innerHTML = `<div class="pb-muted">Click a part to see it here. Double-click to fly to it.</div>`;
      return;
    }
    const checks = this.scene!.checks.items.filter((i) => i.refs?.includes(p.id));
    info.innerHTML = `<div class="pb-ctitle">${esc(p.name)}</div>
      <dl>
        <dt>Material</dt><dd>${esc(p.material)}</dd>
        <dt>Volume</dt><dd>${trimNum(p.volume_mm3 / 1000, 3)} cm³</dd>
        ${p.mass_g != null ? `<dt>Mass</dt><dd>${trimNum(p.mass_g, 2)} g</dd>` : ''}
        <dt>Size</dt><dd>${p.bounds.max.map((v, k) => trimNum(v - p.bounds.min[k], 1)).join(' × ')} mm</dd>
        <dt>Faces</dt><dd>${p.faces.length}</dd>
        <dt>Solid</dt><dd>${p.valid === false ? '✗ invalid' : '✓ valid'}</dd>
      </dl>
      ${p.description ? `<p>${esc(p.description)}</p>` : ''}
      ${checks.map((c) => `<div class="pb-mini ${c.ok ? 'pb-verified' : 'pb-mismatch'}">${c.ok ? '✓' : '✗'} ${esc(c.title)}</div>`).join('')}`;
  }

  private setStatus(text: string): void {
    this.els.status.textContent = text;
    this.els.status.style.display = text ? '' : 'none';
  }

  // ── frame loop ─────────────────────────────────────────────────────────────

  private onResize(): void {
    this.root.classList.toggle('pb-small', this.root.clientWidth < SMALL_WINDOW);
    const w = Math.max(this.els.stage.clientWidth, 1);
    const h = Math.max(this.els.stage.clientHeight, 1);
    this.renderer.setSize(w, h, false);
    this.look.resize();
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.els.leaders.setAttribute('viewBox', `0 0 ${w} ${h}`);
    this.applyViewOffset();
    // A pane or window that changes size keeps the whole model in view, unless the camera was moved.
    if (this.fitted && this.scene && !this.anim && !this.root.classList.contains('pb-touring')) this.fit('current', false);
  }

  private viewW = 0;

  /** Width over height of the part of the stage the 3D view has (left of a kind's panel). */
  get viewAspect(): number {
    const h = Math.max(this.els.stage.clientHeight, 1);
    return (this.viewW || this.els.stage.clientWidth) / h;
  }

  /** With a kind's panel beside it, the 3D view centres in the space left of the panel. */
  private applyViewOffset(): void {
    const w = Math.max(this.els.stage.clientWidth, 1);
    const h = Math.max(this.els.stage.clientHeight, 1);
    const side =
      this.root.classList.contains('pb-has-kpanel') && !this.root.classList.contains('pb-kfull-on') && !this.focusOn;
    const pw = side ? this.els.kpanels.getBoundingClientRect().width + 16 : 0;
    if (pw > 0 && w > pw * 1.6) {
      this.camera.setViewOffset(w, h, pw / 2, 0, w, h);
      this.viewW = w - pw;
    } else {
      this.camera.clearViewOffset();
      this.viewW = 0;
    }
    this.camera.updateProjectionMatrix();
  }

  /** Milliseconds, from the recording clock when one is set. */
  now(): number {
    return this.manualClock ?? performance.now();
  }

  /** True while a tour plays. */
  get touring(): boolean {
    return !!this.tour || !!this.drawing?.playing;
  }

  /**
   * Play the tour on a clock that moves only with stepFrame(), so every frame of a video is
   * exactly where it belongs in time, however long each frame takes to capture.
   */
  startRecording(): boolean {
    const s = this.scene;
    const kindTour = this.kinds.some((k) => k.view.tour);
    if (!s || !(s.flex || s.pcb?.checks || s.drawing || kindTour) || this.tour) return false;
    this.manualClock = 0;
    cancelAnimationFrame(this.frame);
    this.root.classList.add('pb-recording');
    if (s.flex || s.pcb?.checks || kindTour) this.tour = new Tour(this, () => (this.tour = undefined));
    else {
      // A part with a drawing: the sheet built up beside the part.
      this.openDrawing(false);
      this.drawing?.play();
    }
    this.render();
    return true;
  }

  /** Move the recording clock on by ms and draw that frame. */
  stepFrame(ms: number): void {
    if (this.manualClock === null) return;
    this.manualClock += ms;
    this.render();
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.loop);
    this.render();
  };

  private render(): void {
    if (this.anim) {
      const k = Math.min(1, (this.now() - this.anim.t0) / 450);
      const e = 1 - Math.pow(1 - k, 3);
      this.camera.position.lerpVectors(this.anim.from[0], this.anim.to[0], e);
      this.controls.target.lerpVectors(this.anim.from[1], this.anim.to[1], e);
      if (k >= 1) this.anim = undefined;
    }
    this.animateChanges();
    this.controls.update();
    // A part that is faded out takes the light along its edges with it. Drawn without a graphics
    // card, the edges of inner parts would show through thin walls as specks: none there.
    for (const p of this.parts.values()) if (p.edges) p.edges.visible = (!!p.slot || !this.look.lite) && p.material.opacity > 0.3;
    if (this.scene?.sketch) this.fadeLines();
    for (const c of this.crowds) c.sync(!!this.section, !this.look.lite, this.camera, this.els.stage.clientHeight);
    if (this.manualClock !== null && this.parts.size) this.look.finish(this.camera, 24);
    else this.look.render(this.camera, !this.parts.size);
    this.layoutLabels();
    for (const fn of this.frameHooks) fn();
  };

  dispose(): void {
    clearTimeout(this.goBack);
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.clear();
    this.controls.dispose();
    this.look.dispose();
    this.renderer.dispose();
    this.root.remove();
  }
}

interface LiveJson {
  format: string;
  who: string;
  state: 'working' | 'done' | 'failed';
  rev: number;
  checking?: boolean;
  events: { t: number; text: string; kind: string; at?: string }[];
  /** The sketch of a team, and how much of it is real. */
  sketch?: { version: number; real: number; of: number };
}

function ago(at?: string): string {
  const s = (Date.now() - Date.parse(at ?? '')) / 1000;
  if (!(s >= 60)) return 'now';
  return s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 86400)} d`;
}

function fmtT(t: number): string {
  const s = Math.round(t);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function readPref(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

/** How far a part takes on the colour of its kind while the assembly is pulled apart. */
const PULLED_TINT = 0.12;

function readTheme(): 'light' | 'dark' {
  try {
    return localStorage.getItem('pb-theme') === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

const TEMPLATE = `
<div class="pb-stage" data-el="stage">
  <div class="pb-kpanels" data-el="kpanels"></div>
  <div class="pb-live" data-el="live"></div>
  <div class="pb-show" data-el="show"></div>
  <svg class="pb-leaders" data-el="leaders"></svg>
  <div class="pb-labels" data-el="labels"></div>
  <div class="pb-slot" data-el="slot" style="display:none"></div>
  <div class="pb-tip" data-el="tip" style="display:none"></div>
  <div class="pb-status" data-el="status" style="display:none"></div>
  <header class="pb-head">
    <div class="pb-titles"><div class="pb-title" data-el="title"></div><div class="pb-desc" data-el="desc"></div></div>
    <button class="pb-badge" data-el="badge"></button>
  </header>
  <div class="pb-toolbar">
    <div class="pb-grp">
      <button class="pb-btn" data-view="iso" title="Isometric">Iso</button>
      <button class="pb-btn" data-view="top" title="From above">Top</button>
      <button class="pb-btn" data-view="bottom" title="From below">Bottom</button>
      <button class="pb-btn" data-view="front" title="From the front">Front</button>
      <button class="pb-btn" data-view="right" title="From the right">Side</button>
    </div>
    <div class="pb-grp" data-el="foldWrap" title="Unfold to the flat pattern and fold it again" style="display:none">
      <span>Fold</span><input type="range" min="0" max="1" step="0.001" value="1" data-el="fold">
      <button class="pb-btn" data-el="foldPlay" title="Play: unfold and fold">▶</button>
    </div>
    <label class="pb-grp" data-el="explodeWrap" title="Pull the assembly apart, stage by stage">
      <span>Explode</span><input type="range" min="0" max="1" step="0.001" value="0" data-el="explode">
    </label>
    <div class="pb-grp" title="Cut the model open">
      <span>Section</span>
      <select data-el="sectionAxis"><option value="">off</option><option value="open" hidden>shells</option><option value="x">X</option><option value="y">Y</option><option value="z">Z</option></select>
      <input type="range" min="0" max="1" step="0.001" value="0.5" data-el="sectionAt" disabled>
      <button class="pb-btn" data-el="flip" title="Keep the other side">⇄</button>
    </div>
    <div class="pb-grp">
      <button class="pb-btn" data-el="focusBtn" title="Focus: only the model and its labels (F)">Focus</button>
      <button class="pb-btn pb-on" data-el="labelsBtn">Labels</button>
      <button class="pb-btn" data-el="colorBtn" title="Colours: as made (and by part when pulled apart), by part, by group, or always as made">Colours</button>
      <button class="pb-btn" data-el="rotate" title="Turntable">⟳</button>
      <button class="pb-btn" data-el="drawingBtn" title="The technical drawing, built up step by step" style="display:none">▦ Drawing</button>
      <button class="pb-btn" data-el="studioBtn" title="Switch between the light and the dark look">Dark</button>
      <button class="pb-btn" data-el="tourBtn" title="Play the presentation: folded, details, unfold, top and bottom view, export" style="display:none">▶ Tour</button>
    </div>
    <div class="pb-grp" data-el="files"></div>
  </div>
</div>
<aside class="pb-panel">
  <button class="pb-ptoggle" data-el="panelToggle" title="Show or hide the panel">⟩</button>
  <nav class="pb-tabs"><button data-tab="checks">Checks</button><button data-tab="parts">Parts</button></nav>
  <div class="pb-pane" data-pane="checks" data-el="checks"></div>
  <div class="pb-pane" data-pane="parts"><div data-el="parts"></div><div class="pb-info" data-el="info"></div></div>
</aside>`;
