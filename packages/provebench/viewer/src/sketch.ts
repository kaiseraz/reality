import * as THREE from 'three';
import { smoothNormals } from './look.ts';
import { esc } from './kinds/kit.ts';
import type { SketchJson, SketchSlotJson } from './types.ts';

/**
 * A sketch: what is not built yet, drawn as a white body with its triangles on it. A slot somebody
 * works on has orange lines; a finished part has no mesh and wears its own material.
 */

export type SlotState = SketchSlotJson['state'];

const LIGHT = { body: '#e9ebee', line: '#6a717c', opacity: 0.42, working: '#ba7517', cut: '#c9ccd2' };
const DARK = { body: '#79818c', line: '#ffffff', opacity: 0.5, working: '#ef9f27', cut: '#43464d' };
export const sketchColors = (light: boolean) => (light ? LIGHT : DARK);
export const PICKED = '#d85a30';

/** The body of a slot in its place, and the edges of its triangles. */
export function sketchGeometry(sketch: SketchJson, part: string): { body: THREE.BufferGeometry; lines: THREE.BufferGeometry } | null {
  const place = sketch.place[part];
  const mesh = place && sketch.meshes[place[0]];
  if (!mesh) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(mesh.p, 3));
  g.setIndex(mesh.t);
  g.applyMatrix4(new THREE.Matrix4().fromArray(place[1]));
  const lines = new THREE.WireframeGeometry(g);
  const body = g.toNonIndexed(); // corners of their own, so that its edges stay sharp
  smoothNormals(body);
  g.dispose();
  return { body, lines };
}

export function sketchLines(geometry: THREE.BufferGeometry, clips: THREE.Plane[]): THREE.LineSegments {
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ transparent: true, clippingPlanes: clips }));
  lines.raycast = () => {};
  return lines;
}

/** The middle length of a slot's lines. */
export function typicalEdge(lines: THREE.BufferGeometry): number {
  const p = lines.getAttribute('position');
  const a = new THREE.Vector3();
  const all: number[] = [];
  for (let i = 0; i + 1 < p.count; i += 2) all.push(a.fromBufferAttribute(p, i).distanceTo(new THREE.Vector3().fromBufferAttribute(p, i + 1)));
  return all.sort((x, y) => x - y)[all.length >> 1] ?? 1;
}

let round: THREE.Texture | undefined;
function dot(): THREE.Texture {
  if (round) return round;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const x = c.getContext('2d')!;
  x.fillStyle = '#fff';
  x.arc(16, 16, 14, 0, Math.PI * 2);
  x.fill();
  return (round = new THREE.CanvasTexture(c));
}

/** Where a slot meets its neighbours: a dot at every hole, a line where something runs across. */
export function jointMarks(sketch: SketchJson, slot: string): THREE.Group {
  const out = new THREE.Group();
  const points: number[] = [];
  for (const j of sketch.interfaces) {
    if (!j.between.includes(slot)) continue;
    for (const p of j.points) points.push(...p);
    if (j.kind === 'cable' && j.points.length === 2) {
      const g = new THREE.BufferGeometry().setFromPoints(j.points.map((p) => new THREE.Vector3(...p)));
      out.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: PICKED, depthTest: false, transparent: true })));
    }
  }
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  const m = new THREE.PointsMaterial({ color: PICKED, size: 6, sizeAttenuation: false, map: dot(), alphaTest: 0.5, transparent: true, depthTest: false });
  out.add(new THREE.Points(g, m));
  for (const o of out.children) {
    o.raycast = () => {};
    o.renderOrder = 5;
  }
  return out;
}

export function disposeMarks(g: THREE.Group): void {
  for (const o of g.children as THREE.Points[]) {
    o.geometry.dispose();
    (o.material as THREE.Material).dispose();
  }
  g.removeFromParent();
}

/** Which slot each part of a sketch stands in; nothing for any other scene. */
export function slotsOfParts(sketch: SketchJson | undefined): Map<string, SketchSlotJson> {
  const out = new Map<string, SketchSlotJson>();
  for (const s of sketch?.slots ?? []) if (!s.divided) for (const p of s.parts) out.set(p, s);
  return out;
}

/** Where a slot stands, at the end of its row in the tree; for a sub-assembly, how many are real. */
export function slotStand(of: SketchSlotJson[], group: boolean): string {
  const slots = [...new Set(of)];
  const real = slots.filter((s) => s.state === 'real').length;
  if (group) return `<span class="pb-stand${real === slots.length ? ' pb-stand-real' : ''}">${real} of ${slots.length}</span>`;
  const [s] = slots;
  if (!s) return '';
  if (s.state === 'real') return '<span class="pb-stand pb-stand-real" title="The real part is in place">✓ real</span>';
  if (s.progress?.status === 'rejected')
    return `<span class="pb-stand pb-stand-back" title="${esc(count(s.progress))}">✗ back${s.builder ? ` to ${esc(s.builder)}` : ''}</span>`;
  if (s.state === 'working') return `<span class="pb-stand pb-stand-working">${esc(s.builder)} builds</span>`;
  return `<span class="pb-stand">${s.builder ? esc(s.builder) : 'sketch'}</span>`;
}

const STATE: Record<SlotState, string> = { sketch: 'Sketch', working: 'Being built', real: 'Real part' };
const mass = (g: number) => (g >= 1000 ? `${+(g / 1000).toPrecision(3)} kg` : `${+g.toFixed(1)} g`);
const chip = (s: SlotState) => `<span class="pb-slot-state pb-slot-${s}"><i></i>${STATE[s]}</span>`;

const count = (p: NonNullable<SketchSlotJson['progress']>) => `${p.passed} of ${p.total} checks passed`;

/** The parts that were handed in and are not in place yet: how far each is. */
function going(slots: SketchSlotJson[]): string {
  const rows = slots.filter((s) => s.state !== 'real' && s.progress);
  if (!rows.length) return '';
  return `<ul class="pb-slot-going">${rows
    .slice(0, 8)
    .map((s) => `<li><button data-slot="${esc(s.id)}"><b>${esc(s.name)}</b><span>${s.progress!.status === 'outdated' ? 'has to be built again' : count(s.progress!)}</span></button></li>`)
    .join('')}</ul>`;
}

/** What the part has to prove, and after it was handed in, what of that it did. */
function checklist(slot: SketchSlotJson): string {
  const p = slot.progress;
  const done = new Map((p?.status === 'outdated' ? [] : (p?.checks ?? [])).map((c) => [c.id, c]));
  const proofs = (slot.proofs ?? []).map((x) => ({ id: `proof_${x.id}`, title: x.what }));
  const known = new Set(proofs.map((x) => x.id));
  const all = [...proofs, ...[...done.values()].filter((c) => !known.has(c.id))];
  if (!all.length && !slot.fit_only) return '';
  const row = (x: { id: string; title: string }) => {
    const c = done.get(x.id);
    const mark = c ? (c.ok ? 'ok' : 'bad') : 'open';
    return `<li class="pb-check-${mark}" title="${esc(c?.detail ?? 'Not proven yet')}"><i>${c ? (c.ok ? '✓' : '✗') : '○'}</i><div>${esc(x.title)}${c && !c.ok ? `<span>${esc(c.detail)}</span>` : ''}</div></li>`;
  };
  return `<h5>Checklist${p && p.status !== 'outdated' ? `<em>${count(p)}</em>` : ''}</h5>
    ${p && p.total && p.status !== 'outdated' ? `<div class="pb-slot-bar${p.passed === p.total ? ' pb-slot-full' : ''}"><i style="width:${(100 * p.passed) / p.total}%"></i></div>` : ''}
    ${p?.status === 'outdated' ? `<p>Version ${p.version} came out again: ${esc(p.why)}</p>` : ''}
    ${p?.status === 'rejected' ? `<p>Version ${p.version} went back to its builder.</p>` : ''}
    ${slot.fit_only ? `<p>Only has to fit: ${esc(slot.fit_only)}</p>` : ''}
    <ul class="pb-slot-list">${all.map(row).join('')}</ul>`;
}

/** The slot's profile: where it is, how much room and mass it has, and what joins it to whom. */
export function slotCard(sketch: SketchJson, slot: SketchSlotJson | undefined): string {
  const name = new Map(sketch.slots.map((s) => [s.id, s.name]));
  if (!slot) {
    const open = sketch.slots.filter((s) => !s.divided);
    const n = (s: SlotState) => open.filter((x) => x.state === s).length;
    return `<div class="pb-slot-sum"><b>${open.length}</b> slots · <b>${sketch.interfaces.length}</b> interfaces · at most <b>${mass(sketch.mass_g)}</b></div>
      <div class="pb-slot-key">${(['sketch', 'working', 'real'] as const).filter((s) => n(s)).map((s) => `${chip(s)}<em>${n(s)}</em>`).join('')}</div>${going(open)}`;
  }
  const rows: [string, string][] = [
    ['Part of', slot.in ? (name.get(slot.in) ?? slot.in) : 'the whole'],
    ['Space', `${(slot.size ?? []).map((v) => +v.toFixed(1)).join(' × ')} mm`],
    ['At most', slot.max_mass_g ? `${mass(slot.max_mass_g)}${(slot.count ?? 1) > 1 ? ` each, ${slot.count} of them` : ''}` : '—'],
    ...(slot.mass_g ? [['Weighs', mass(slot.mass_g)] as [string, string]] : []),
    ['Material', slot.material ? slot.material.replace(/_/g, ' ') : 'open'],
    ['Built by', slot.builder || 'open'],
  ];
  const joints = sketch.interfaces.filter((j) => j.between.includes(slot.id));
  return `<div class="pb-slot-head"><strong>${esc(slot.name)}</strong>${chip(slot.state)}<button data-slot-close title="Close">✕</button></div>
    ${slot.job ? `<p>${esc(slot.job)}</p>` : ''}
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    ${checklist(slot)}
    <h5>Interfaces</h5>
    <ul>${joints
      .map((j) => {
        const other = j.between[0] === slot.id ? j.between[1] : j.between[0];
        return `<li><button data-slot="${esc(other)}"><b>${esc(name.get(other) ?? other)}</b><span>${esc(j.text)}${j.carries ? ` · ${esc(j.carries)}` : ''}</span></button>${j.ok ? '' : '<i title="The two sides do not meet">✗</i>'}</li>`;
      })
      .join('')}</ul>`;
}

/** The white bodies of slots whose real parts are on their way in: they fade while those arrive. */
export class Ghosts {
  private all: { o: THREE.Mesh; t0: number }[] = [];
  private static readonly MS = 1700;

  add(to: THREE.Object3D, old: SketchJson, parts: string[], light: boolean, clips: THREE.Plane[], t0: number): void {
    const c = sketchColors(light);
    for (const id of parts) {
      const g = sketchGeometry(old, id);
      if (!g) continue;
      const own = old.shells.includes(id) ? clips : clips.slice(0, 1);
      const o = new THREE.Mesh(g.body, new THREE.MeshStandardMaterial({ color: c.body, roughness: 0.82, transparent: true, depthWrite: false, clippingPlanes: own }));
      o.raycast = () => {};
      const lines = sketchLines(g.lines, own);
      (lines.material as THREE.LineBasicMaterial).color.set(c.working);
      o.add(lines);
      to.add(o);
      this.all.push({ o, t0 });
    }
    this.fade(t0);
  }

  /** Moves their start, where frames came late. */
  shift(later: (t0: number) => number): void {
    for (const g of this.all) g.t0 = later(g.t0);
  }

  fade(now: number): void {
    for (const g of this.all) {
      const k = Math.min(1, Math.max(0, (now - g.t0) / Ghosts.MS));
      (g.o.material as THREE.MeshStandardMaterial).opacity = 0.75 * (1 - k);
      ((g.o.children[0] as THREE.LineSegments).material as THREE.LineBasicMaterial).opacity = 1 - k;
      if (k >= 1) this.drop(g.o);
    }
    this.all = this.all.filter((g) => now - g.t0 < Ghosts.MS);
  }

  clear(): void {
    for (const g of this.all) this.drop(g.o);
    this.all = [];
  }

  private drop(o: THREE.Mesh): void {
    for (const x of [o, o.children[0] as THREE.LineSegments]) {
      x.geometry.dispose();
      (x.material as THREE.Material).dispose();
    }
    o.removeFromParent();
  }
}
