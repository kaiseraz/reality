import * as THREE from 'three';
import type { FlexJson, FlexStripJson } from './types.ts';

/**
 * Folding a flex circuit in the browser, with the same walk as core/provebench/flex.py:
 * between bends a strip is rigid, so a run (and everything mounted on it) moves as one; a
 * bend keeps its neutral length and folds to the fraction k of its angle. At k = 1 this
 * gives the checked model exactly; in between it is an illustration of the motion.
 */

const EPS = 1e-6;

export class Frame {
  constructor(
    public p: THREE.Vector3,
    public t: THREE.Vector3,
    public n: THREE.Vector3,
  ) {}

  get b(): THREE.Vector3 {
    return new THREE.Vector3().crossVectors(this.n, this.t);
  }

  clone(): Frame {
    return new Frame(this.p.clone(), this.t.clone(), this.n.clone());
  }

  /** Walk through a bend folded to the fraction k; returns the centre, or null when flat. */
  bend(deg: number, r: number, h: number, k: number): THREE.Vector3 | null {
    const R = r + h / 2;
    const phi = THREE.MathUtils.degToRad(deg) * k;
    if (Math.abs(phi) < 1e-9) {
      this.p.addScaledVector(this.t, R * Math.abs(THREE.MathUtils.degToRad(deg)));
      return null;
    }
    const Rk = R / k;
    const c = this.p.clone().addScaledVector(this.n, Math.sign(phi) * Rk);
    const axis = new THREE.Vector3().crossVectors(this.t, this.n).normalize();
    this.p = c.clone().add(this.p.clone().sub(c).applyAxisAngle(axis, phi));
    this.t.applyAxisAngle(axis, phi);
    this.n.applyAxisAngle(axis, phi);
    return c;
  }

  turn(deg: number): void {
    this.t.applyAxisAngle(this.n.clone().normalize(), THREE.MathUtils.degToRad(deg));
  }

  /** Columns t, b, n at p: the strip's local frame as a matrix. */
  matrix(): THREE.Matrix4 {
    return new THREE.Matrix4().makeBasis(this.t, this.b, this.n).setPosition(this.p);
  }
}

export interface FoldState {
  /** Rigid transform from the folded model (k = 1) to fraction k, per run part. */
  runs: Map<string, THREE.Matrix4>;
  /** Where each bend starts, folded to k. */
  bends: Map<string, { start: Frame; deg: number; r: number; width: number }>;
}

function startFrame(flex: FlexJson, strip: FlexStripJson, cache: Map<string, (s: number) => Frame>): Frame {
  if (!strip.parent) {
    const a = THREE.MathUtils.degToRad(strip.heading);
    return new Frame(
      new THREE.Vector3(strip.start[0], strip.start[1], 0),
      new THREE.Vector3(Math.cos(a), Math.sin(a), 0),
      new THREE.Vector3(0, 0, 1),
    );
  }
  const parent = flex.strips.find((s) => s.id === strip.parent)!;
  const f = cache.get(parent.id)!(strip.at);
  const side = strip.side === 'left' ? 1 : -1;
  const b = f.b;
  return new Frame(f.p.clone().addScaledVector(b, (side * parent.width) / 2), b.multiplyScalar(side), f.n.clone());
}

/** Walk every strip folded to k: run start frames, bend start frames, and frame_at(s). */
function walk(flex: FlexJson, k: number) {
  const h = flex.thickness;
  const at = new Map<string, (s: number) => Frame>();
  const runStarts = new Map<string, Frame>();
  const bendStarts = new Map<string, { start: Frame; deg: number; r: number; width: number }>();
  for (const strip of flex.strips) {
    const start = startFrame(flex, strip, at);
    // frame_at(s) for branches of this strip
    at.set(strip.id, (s: number) => {
      const f = start.clone();
      for (const op of strip.ops) {
        if (op.op === 'straight') {
          if (s <= op.s0 + op.length + EPS) {
            f.p.addScaledVector(f.t, Math.max(0, s - op.s0));
            return f;
          }
          f.p.addScaledVector(f.t, op.length);
        } else if (op.op === 'turn') f.turn(op.deg);
        else f.bend(op.deg, op.r, h, k);
      }
      return f;
    });
    const f = start.clone();
    let run = 0;
    runStarts.set(`${strip.id}#0`, f.clone());
    for (const op of strip.ops) {
      if (op.op === 'straight') f.p.addScaledVector(f.t, op.length);
      else if (op.op === 'turn') f.turn(op.deg);
      else {
        bendStarts.set(op.part!, { start: f.clone(), deg: op.deg, r: op.r, width: strip.width });
        f.bend(op.deg, op.r, h, k);
        run += 1;
        runStarts.set(`${strip.id}#${run}`, f.clone());
      }
    }
  }
  return { runStarts, bendStarts };
}

export function foldState(flex: FlexJson, k: number): FoldState {
  const folded = walk(flex, 1);
  const now = walk(flex, k);
  const runs = new Map<string, THREE.Matrix4>();
  for (const strip of flex.strips) {
    for (const r of strip.runs) {
      const key = `${strip.id}#${r.index}`;
      const a = now.runStarts.get(key)!.matrix();
      const b = folded.runStarts.get(key)!.matrix().invert();
      runs.set(r.part, a.multiply(b));
    }
  }
  for (const m of flex.mounts) {
    const t = runs.get(m.run_part);
    if (t) for (const p of m.parts) runs.set(p, t);
  }
  return { runs, bends: now.bendStarts };
}

/** A bend as a mesh: the strip's cross-section swept along the arc (or straight when flat). */
export function bendGeometry(
  bend: { start: Frame; deg: number; r: number; width: number },
  h: number,
  k: number,
  segments = 32,
): THREE.BufferGeometry {
  const rings: THREE.Vector3[][] = [];
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  for (let i = 0; i <= segments; i++) {
    const f = bend.start.clone();
    f.bend((bend.deg * i) / segments, bend.r, h, k);
    // A partial bend of the same arc: scale both the angle and the neutral length.
    const b = f.b;
    rings.push(
      corners.map(([u, v]) =>
        f.p.clone().addScaledVector(b, (u * bend.width) / 2).addScaledVector(f.n, (v * h) / 2),
      ),
    );
  }
  const pos: number[] = [];
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
    for (const v of [a, b, c, a, c, d]) pos.push(v.x, v.y, v.z);
  };
  for (let i = 0; i < segments; i++) {
    const A = rings[i];
    const B = rings[i + 1];
    for (let e = 0; e < 4; e++) {
      const e2 = (e + 1) % 4;
      quad(A[e], B[e], B[e2], A[e2]);
    }
  }
  const [s, e] = [rings[0], rings[segments]];
  quad(s[0], s[3], s[2], s[1]);
  quad(e[0], e[1], e[2], e[3]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
