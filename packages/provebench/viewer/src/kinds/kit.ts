import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { C } from './theme.ts';

/**
 * What a kind of result (a molecule, a simulation, a circuit, a chart…) gets from the viewer,
 * and what it gives back. A kind reads its own section of scene.json, puts 3D objects into the
 * scene and/or draws on a panel beside it, and can script a tour that plays (and records) like
 * the board's and the flex circuit's.
 */
export interface KindHost {
  readonly scene?: SceneJson;
  readonly camera: THREE.PerspectiveCamera;
  readonly stage: HTMLElement;
  readonly isLive: boolean;
  addObject(o: THREE.Object3D): void;
  removeObject(o: THREE.Object3D): void;
  /** A panel beside the 3D view (or over all of it, `full`), removed with the kind. */
  panel(opts?: { full?: boolean; wide?: boolean }): HTMLElement;
  fileUrl(name: string): string;
  now(): number;
  onFrame(fn: () => void): () => void;
  setCamera(pos: THREE.Vector3, target: THREE.Vector3): void;
  /** For kinds over the solids: the viewer's own explode, section and highlights. */
  setExplode?(t: number): void;
  setSection?(axis: 'x' | 'y' | 'z' | null, at?: number, flip?: boolean): void;
  highlight?(refs: string[], color?: string): void;
  clearHighlight?(): void;
  /** Where the named parts (or all) are now, exploded or not. */
  partsBox?(ids?: string[]): THREE.Box3;
}

export interface KindView {
  /** What to frame in 3D; null when the kind has no 3D part. */
  box(): THREE.Box3 | null;
  /** Steps of the presentation, added with the tour api. */
  tour?(t: TourApi): void;
  dispose(): void;
}

export interface Kind {
  /** Its key in scene.json. */
  key: string;
  /** Dark studio look (like the board). */
  dark?: boolean;
  mount(host: KindHost, data: any, scene: SceneJson): KindView;
}

export interface Step {
  dur: number;
  shot: () => { pos: THREE.Vector3; target: THREE.Vector3 };
  /** k runs from 0 to 1 over the step. */
  update?: (k: number) => void;
  enter?: () => void;
  leave?: () => void;
  move?: number;
}

export interface TourApi {
  step(s: Step): void;
  heading(title: string, sub?: string, legend?: string): void;
  prompt(text: string): void;
  /** A card over the stage: a title, rows of checks and files. */
  card(html: string): void;
  hideCard(): void;
  frame(box: THREE.Box3, dir: THREE.Vector3, margin?: number): { pos: THREE.Vector3; target: THREE.Vector3 };
  /** The camera where it is (for 2D-only steps). */
  stay(): { pos: THREE.Vector3; target: THREE.Vector3 };
  cleanup(fn: () => void): void;
  checksCard(scene: SceneJson, title: string, files?: string[]): string;
}

export const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const esc = (s: string) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A number the way a scientist writes it: 4 significant digits, no trailing noise. */
export function num(v: number, sig = 4): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) {
    const [m, e] = v.toExponential(sig - 1).split('e');
    return `${Number(m)}×10${sup(Number(e))}`;
  }
  return Number(v.toPrecision(sig)).toString();
}
const SUP: Record<string, string> = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
export const sup = (n: number) => String(n).split('').map((c) => SUP[c] ?? c).join('');

/** The checks of the scene whose id starts with a prefix, for a kind's side list. */
export function checksOf(scene: SceneJson, prefix: string) {
  return scene.checks.items.filter((i) => i.id.startsWith(prefix));
}

/** A check's two values (from bench.twice), if it has them. */
export function twiceValues(scene: SceneJson, id: string): { a: number; b: number; unit: string; ok: boolean } | null {
  const c = scene.checks.items.find((i) => i.id === id) as any;
  if (!c?.values) return null;
  return { a: c.values.a, b: c.values.b, unit: c.values.unit ?? '', ok: !!c.ok };
}

/** A soft round sprite texture, for glows. */
let glowTex: THREE.Texture | null = null;
export function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

/** Text drawn on a sprite that always faces the camera (labels in 3D). */
export function textSprite(text: string, opts: { size?: number; color?: string; bg?: string; weight?: number } = {}): THREE.Sprite {
  const size = opts.size ?? 1;
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const px = 48;
  g.font = `${opts.weight ?? 600} ${px}px Inter, Helvetica, Arial, sans-serif`;
  const w = Math.ceil(g.measureText(text).width) + 28;
  c.width = w;
  c.height = px + 24;
  g.font = `${opts.weight ?? 600} ${px}px Inter, Helvetica, Arial, sans-serif`;
  if (opts.bg) {
    g.fillStyle = opts.bg;
    const r = 14;
    g.beginPath();
    g.roundRect(0, 0, c.width, c.height, r);
    g.fill();
  }
  g.fillStyle = opts.color ?? C().ink;
  g.textBaseline = 'middle';
  g.fillText(text, 14, c.height / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set((size * c.width) / c.height, size, 1);
  s.renderOrder = 20;
  return s;
}

export function disposeTree(o: THREE.Object3D): void {
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (!m.geometry?.userData?.shared) m.geometry?.dispose?.();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((q) => q.dispose());
    else if (mat) {
      (mat as any).map?.dispose?.();
      mat.dispose();
    }
  });
}
