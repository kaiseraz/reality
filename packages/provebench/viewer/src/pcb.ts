import * as THREE from 'three';
import type { PcbJson, PcbLayerJson } from './types.ts';

/**
 * Circuit boards in the viewer: the artwork of each layer on its slab (so the stack can fan
 * out and every layer shows its copper), a net traced through the stack, and the board tour.
 */

const ART_PX = 2048;
/** Without a graphics card every pixel of every layer is worked out by the processor. */
const ART_PX_LITE = 1280;
const GROW_MS = 900;

function rasterize(url: string, w: number, h: number, px = ART_PX): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const s = px / Math.max(w, h);
      const c = document.createElement('canvas');
      c.width = Math.round(w * s);
      c.height = Math.round(h * s);
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      resolve(c);
    };
    img.onerror = () => reject(new Error(`Could not load ${url}`));
    img.src = url;
  });
}

/**
 * A layer's copper drawn straight from the scene: used while a bot builds the board live
 * (the artwork files come with the full check) and whenever a file cannot be loaded.
 * The net routed last glows in the accent colour.
 */
/** A track or via, as a key: to tell what is new since the last revision. */
export function copperKeys(pcb: PcbJson | undefined): Set<string> {
  const out = new Set<string>();
  for (const t of pcb?.tracks ?? []) out.add(`t|${t.net}|${t.layer}|${t.pts.join(';')}`);
  for (const v of pcb?.vias ?? []) out.add(`v|${v.join('|')}`);
  return out;
}

/** The first k (0..1) of a polyline, by length. */
function partOf(pts: [number, number][], k: number): [number, number][] {
  if (k >= 1) return pts;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let left = total * k;
  const out: [number, number][] = [pts[0]];
  for (let i = 1; i < pts.length && left > 0; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const d = Math.hypot(bx - ax, by - ay);
    const f = Math.min(1, left / (d || 1));
    out.push([ax + (bx - ax) * f, ay + (by - ay) * f]);
    left -= d;
  }
  return out;
}

/**
 * Draw the layer's copper; what is not in `seen` is new and drawn as far as k (0..1) along
 * its way, so a fresh track grows from its start pin to its end.
 */
function drawCopper(pcb: PcbJson, i: number, W: number, H: number, into?: HTMLCanvasElement,
  seen?: Set<string>, k = 1): HTMLCanvasElement {
  const s = ART_PX / Math.max(W, H);
  const c = into ?? document.createElement('canvas');
  c.width = Math.round(W * s);
  c.height = Math.round(H * s);
  const g = c.getContext('2d')!;
  const fresh = (key: string) => !!seen && !seen.has(key);
  const X = (x: number) => (x + W / 2) * s;
  const Y = (y: number) => (H / 2 - y) * s;
  const layer = pcb.layers[i];
  const hot = pcb.live?.stage === 'routing' ? pcb.live.net : undefined;
  if (layer.kind === 'plane') {
    g.globalAlpha = 0.35;
    g.fillStyle = layer.ink;
    g.fillRect(0, 0, c.width, c.height);
    g.globalAlpha = 1;
  }
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const t of pcb.tracks) {
    if (t.layer !== layer.name || t.pts.length < 2) continue;
    const isNew = fresh(`t|${t.net}|${t.layer}|${t.pts.join(';')}`);
    const pts = isNew ? partOf(t.pts, k) : t.pts;
    if (pts.length < 2) continue;
    g.strokeStyle = t.net === hot || (isNew && k < 1) ? '#ffb547' : layer.ink;
    g.lineWidth = Math.max(t.w * s, 1.5) * (t.net === hot ? 1.8 : 1);
    g.beginPath();
    g.moveTo(X(pts[0][0]), Y(pts[0][1]));
    for (const [x, y] of pts.slice(1)) g.lineTo(X(x), Y(y));
    g.stroke();
  }
  g.fillStyle = layer.ink;
  for (const [li, x, y, w, h] of pcb.pads ?? []) {
    if (li === i) g.fillRect(X(x - w / 2), Y(y + h / 2), w * s, h * s);
  }
  for (const v of pcb.vias) {
    const [net, x, y] = v;
    const isNew = fresh(`v|${v.join('|')}`);
    const r = (pcb.via_d / 2) * s * (isNew ? Math.max(0, Math.min(1, k * 1.6 - 0.6)) : 1); // a via drills through after its track
    if (r <= 0) continue;
    g.fillStyle = net === hot || (isNew && k < 1) ? '#ffb547' : layer.ink;
    g.beginPath();
    g.arc(X(x), Y(y), r, 0, Math.PI * 2);
    g.fill();
  }
  return c;
}

/**
 * An outer layer as it is made: the lacquer deep, the gold pads and rings bare metal, the print
 * white. The artwork is drawn flat, so which is which is read off the picture's own colours. Deepens
 * the lacquer in place and answers roughness (green) and metalness (blue), as three.js wants them.
 */
function finishMask(art: HTMLCanvasElement): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = art.width;
  c.height = art.height;
  const ink = art.getContext('2d', { willReadFrequently: true })!;
  const img = ink.getImageData(0, 0, c.width, c.height);
  const g = c.getContext('2d')!;
  const out = g.createImageData(c.width, c.height);
  const d = img.data;
  const o = out.data;
  for (let i = 0; i < d.length; i += 4) {
    const gold = d[i] > 150 && d[i] > d[i + 1] * 1.15 && d[i + 1] > d[i + 2] * 1.3;
    if (!gold && d[i] < 120) {
      d[i] *= 0.4;
      d[i + 1] *= 0.66;
      d[i + 2] *= 0.54;
    }
    o[i + 1] = gold ? 95 : 150;
    o[i + 2] = gold ? 140 : 0;
    o[i + 3] = 255;
  }
  ink.putImageData(img, 0, 0);
  g.putImageData(out, 0, 0);
  return new THREE.CanvasTexture(c);
}

/** The board outline with its mounting holes, as a flat shape in board coordinates. */
function boardShape(pcb: PcbJson): THREE.Shape {
  const [W, H] = pcb.size;
  const r = pcb.corner;
  const s = new THREE.Shape();
  const x0 = -W / 2;
  const y0 = -H / 2;
  s.moveTo(x0 + r, y0);
  s.lineTo(x0 + W - r, y0);
  s.absarc(x0 + W - r, y0 + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x0 + W, y0 + H - r);
  s.absarc(x0 + W - r, y0 + H - r, r, 0, Math.PI / 2, false);
  s.lineTo(x0 + r, y0 + H);
  s.absarc(x0 + r, y0 + H - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x0, y0 + r);
  s.absarc(x0 + r, y0 + r, r, Math.PI, 1.5 * Math.PI, false);
  for (const [hx, hy] of pcb.holes) {
    const hole = new THREE.Path();
    hole.absarc(hx, hy, pcb.hole_d / 2, 0, Math.PI * 2, true);
    s.holes.push(hole);
  }
  return s;
}

export interface ArtHost {
  partMesh(id: string): THREE.Mesh | undefined;
  fileUrl(name: string): string;
  requestRender?(): void;
  /** Drawn without a graphics card. */
  readonly lite?: boolean;
}

/** Put each layer's artwork on its slab: on top, and for the bottom layer also underneath. */
export async function addArtwork(host: ArtHost, pcb: PcbJson, seen?: Set<string>): Promise<void> {
  const [W, H] = pcb.size;
  const geo = new THREE.ShapeGeometry(boardShape(pcb), 24);
  const pos = geo.getAttribute('position');
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[2 * i] = (pos.getX(i) + W / 2) / W;
    uv[2 * i + 1] = (pos.getY(i) + H / 2) / H;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const last = pcb.layers.length - 1;
  await Promise.all(
    pcb.layers.map(async (layer, i) => {
      const mesh = host.partMesh(layer.part);
      if (!mesh) return;
      const canvas = pcb.live
        ? drawCopper(pcb, i, W, H, undefined, seen, seen ? 0 : 1)
        : await rasterize(host.fileUrl(layer.art), W, H, host.lite ? ART_PX_LITE : ART_PX).catch(() => drawCopper(pcb, i, W, H));
      // The outer layers wear solder mask under a clear coat. The inner ones, seen only fanned
      // out, keep a little light of their own so their copper reads.
      const outer = (i === 0 || i === last) && !pcb.live;
      const metal = outer ? finishMask(canvas) : null;
      if (metal) metal.anisotropy = 8;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      if (pcb.live && seen) {
        // The new copper grows along its way.
        const t0 = performance.now();
        const grow = () => {
          const k = Math.min(1, (performance.now() - t0) / GROW_MS);
          drawCopper(pcb, i, W, H, canvas, seen, k);
          tex.needsUpdate = true;
          host.requestRender?.();
          if (k < 1 && canvas.isConnected !== undefined && mesh.parent) requestAnimationFrame(grow);
        };
        requestAnimationFrame(grow);
      }
      tex.anisotropy = 8;
      const paint = {
        map: tex,
        transparent: true,
        roughness: metal ? 1 : 0.42,
        metalness: metal ? 1 : 0.15,
        roughnessMap: metal,
        metalnessMap: metal,
        color: outer || pcb.live ? 0xffffff : 0xa8a8a8,
        emissive: 0xffffff,
        emissiveMap: tex,
        emissiveIntensity: pcb.live ? 0.22 : outer ? 0.05 : 0.08,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        side: THREE.DoubleSide,
        // Flat artwork needs no back-then-front pass, which would set the material up anew every frame.
        forceSinglePass: true,
      };
      const mat =
        outer && !host.lite
          ? new THREE.MeshPhysicalMaterial({ ...paint, specularIntensity: 0.45, clearcoat: 0.22, clearcoatRoughness: 0.12 })
          : new THREE.MeshStandardMaterial(paint);
      const top = new THREE.Mesh(geo, mat);
      top.position.z = layer.top + 0.004;
      top.name = `${layer.part}_art`;
      top.raycast = () => {};
      top.renderOrder = 2;
      mesh.add(top);
      if (i === last) {
        const under = top.clone();
        under.position.z = layer.bottom - 0.004;
        mesh.add(under);
      }
    }),
  );
  markParts(host, pcb);
  host.requestRender?.();
}

/** Laser marking on the packages: value, reference and package, and the pin-1 dot. */
function markParts(host: ArtHost, pcb: PcbJson): void {
  for (const c of pcb.components) {
    if (c.kind === 'chip') continue;
    const mesh = host.partMesh(c.part);
    if (!mesh) continue;
    mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox!;
    const w = b.max.x - b.min.x;
    const h = b.max.y - b.min.y;
    const px = 768;
    const canvas = document.createElement('canvas');
    canvas.width = px;
    canvas.height = Math.max(32, Math.round((px * h) / w));
    const g = canvas.getContext('2d')!;
    const ink = c.kind === 'connector' ? 'rgba(40, 42, 48, 0.85)' : 'rgba(214, 218, 226, 0.78)';
    g.fillStyle = ink;
    const H = canvas.height;
    // The marking: its first line large, the rest small, as a maker lasers it.
    const lines = c.mark ? c.mark.split('\n') : [c.value || c.ref, `${c.ref} · ${c.package}`];
    const longest = Math.max(lines[0].length, ...lines.slice(1).map((l) => l.length * 0.55));
    const big = Math.min(H * 0.2, (px * 0.8) / Math.max(4, longest * 0.62));
    const small = big * 0.55;
    const total = big + (lines.length - 1) * small * 1.35;
    let y = H / 2 - total / 2 + big / 2;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `600 ${big}px Helvetica, Arial, sans-serif`;
    g.fillText(lines[0], px / 2, y);
    y += big / 2 + small * 0.85;
    g.font = `400 ${small}px Helvetica, Arial, sans-serif`;
    for (const l of lines.slice(1)) {
      g.fillText(l, px / 2, y);
      y += small * 1.35;
    }
    if (c.kind === 'qfn') {
      g.beginPath();
      g.arc(px * 0.09, H * 0.09, Math.min(px, H) * 0.035, 0, Math.PI * 2);
      g.fill();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 0.96, h * 0.96),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }),
    );
    decal.raycast = () => {};
    decal.name = `${c.part}_mark`;
    const cx = (b.min.x + b.max.x) / 2;
    const cy = (b.min.y + b.max.y) / 2;
    if (c.side === 'top') {
      decal.position.set(cx, cy, b.max.z + 0.003);
    } else {
      // Seen from below: face down, and mirrored so it reads the right way round.
      decal.position.set(cx, cy, b.min.z - 0.003);
      decal.rotation.y = Math.PI;
    }
    mesh.add(decal);
  }
}

/** The parts of a net, for tracing it: tracks by layer and the vias. */
export function netGeometry(pcb: PcbJson, net: string) {
  return {
    tracks: pcb.tracks.filter((t) => t.net === net),
    vias: pcb.vias.filter((v) => v[0] === net).map((v) => [v[1], v[2]] as [number, number]),
  };
}

/** The signal net that is the best show: crosses the most layers, then the longest. */
export function showNet(pcb: PcbJson): string | null {
  const planes = new Set(pcb.layers.filter((l) => l.kind === 'plane').map((l) => l.net));
  const by = new Map<string, { layers: Set<string>; len: number }>();
  for (const t of pcb.tracks) {
    if (planes.has(t.net)) continue;
    const e = by.get(t.net) ?? { layers: new Set(), len: 0 };
    e.layers.add(t.layer);
    for (let i = 1; i < t.pts.length; i++) e.len += Math.hypot(t.pts[i][0] - t.pts[i - 1][0], t.pts[i][1] - t.pts[i - 1][1]);
    by.set(t.net, e);
  }
  let best: string | null = null;
  let score = -1;
  for (const [n, e] of by) {
    // Through at least two layers, then the longest: a long run reads best in the fanned stack.
    const s = (e.layers.size >= 2 ? 1e6 : 0) + e.len;
    if (s > score) (score = s), (best = n);
  }
  return best;
}

/**
 * A net drawn bright through the stack: its tracks ride on their layers, its vias stretch
 * between the top and bottom layer wherever those are.
 */
export class NetTrace {
  readonly length: number;
  readonly layers: string[];
  private objs: THREE.Object3D[] = [];
  private vias: { mesh: THREE.Mesh; x: number; y: number }[] = [];
  private mat: THREE.MeshBasicMaterial;

  constructor(
    private host: ArtHost & { addObject(o: THREE.Object3D): void; removeObject(o: THREE.Object3D): void },
    private pcb: PcbJson,
    readonly net: string,
    color = '#8ff3ff',
  ) {
    const g = netGeometry(pcb, net);
    this.mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthTest: false });
    let len = 0;
    const layers = new Set<string>();
    for (const t of g.tracks) {
      const layer = pcb.layers.find((l) => l.name === t.layer)!;
      const mesh = host.partMesh(layer.part);
      if (!mesh) continue;
      layers.add(t.layer);
      const w = Math.max(t.w * 4, 0.5);
      for (let i = 1; i < t.pts.length; i++) {
        const [ax, ay] = t.pts[i - 1];
        const [bx, by] = t.pts[i];
        const d = Math.hypot(bx - ax, by - ay);
        len += d;
        const seg = new THREE.Mesh(new THREE.BoxGeometry(d + w, w, 0.08), this.mat);
        seg.position.set((ax + bx) / 2, (ay + by) / 2, layer.top + 0.04);
        seg.rotation.z = Math.atan2(by - ay, bx - ax);
        seg.renderOrder = 10;
        mesh.add(seg);
        this.objs.push(seg);
      }
    }
    for (const [x, y] of g.vias) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(pcb.via_d * 0.45, pcb.via_d * 0.45, 1, 20), this.mat);
      m.rotation.x = Math.PI / 2;
      m.renderOrder = 10;
      host.addObject(m);
      this.vias.push({ mesh: m, x, y });
    }
    this.length = len;
    this.layers = [...layers];
  }

  /**
   * 0 hidden, 1 shown: the net glows and the layers turn to glass so it can be followed
   * through the stack. Call every frame while the stack moves, so the vias follow.
   */
  update(k: number): void {
    this.mat.opacity = k;
    for (const l of this.pcb.layers) {
      const mesh = this.host.partMesh(l.part);
      if (!mesh) continue;
      const slab = mesh.material as THREE.MeshStandardMaterial;
      slab.transparent = k > 0.001;
      slab.opacity = 1 - 0.62 * k;
      slab.depthWrite = k <= 0.001;
      for (const c of mesh.children) {
        if (c.name.endsWith('_art')) ((c as THREE.Mesh).material as THREE.Material).opacity = 1 - 0.45 * k;
      }
    }
    const top = this.host.partMesh(this.pcb.layers[0].part);
    const bot = this.host.partMesh(this.pcb.layers[this.pcb.layers.length - 1].part);
    if (!top || !bot) return;
    const zt = this.pcb.layers[0].top + top.matrix.elements[14];
    const zb = this.pcb.layers[this.pcb.layers.length - 1].bottom + bot.matrix.elements[14];
    for (const v of this.vias) {
      v.mesh.visible = k > 0.01;
      v.mesh.position.set(v.x, v.y, (zt + zb) / 2);
      v.mesh.scale.set(1, Math.max(zt - zb, 0.01), 1);
    }
  }

  dispose(): void {
    for (const o of this.objs) {
      o.removeFromParent();
      (o as THREE.Mesh).geometry.dispose();
    }
    for (const v of this.vias) {
      this.host.removeObject(v.mesh);
      v.mesh.geometry.dispose();
    }
    this.mat.dispose();
  }
}

export function layerTitle(l: PcbLayerJson, i: number, n: number): { title: string; subtitle: string } {
  const where = i === 0 ? 'top' : i === n - 1 ? 'bottom' : 'inner';
  const cu = `${Math.round(l.copper * 1000 * 10) / 10} µm Cu`;
  return l.kind === 'plane'
    ? { title: `${l.name} · ${l.net} plane`, subtitle: `${cu} · ${l.dielectric} mm below` }
    : { title: `${l.name} · signal (${where})`, subtitle: `${cu}${l.dielectric ? ` · ${l.dielectric} mm below` : ''}` };
}
