import * as THREE from 'three';
import { edgeLight } from './look.ts';

/**
 * Equal parts drawn together. A rocket has a thousand equal rivets: as a thousand meshes they
 * would cost thousands of draw calls a frame, as a crowd they cost one. Each part keeps its own
 * place, colour, glow and visibility in the viewer; the crowd only draws them. From far off, where
 * a part is a few pixels, a coarse mesh of it is enough, and always is for its shadow.
 */

/** From this many equal parts on they are drawn together. */
export const CROWD = 4;
/** Neighbours in the list lie near each other: in handfuls, each can be near or far by itself. */
export const HANDFUL = 160;
/** Drawn coarse when smaller than this on the screen (pixels). */
const FAR = 18;

/** The same shape with its points gathered on a grid: some dozens of triangles instead of thousands. */
export function coarse(g: THREE.BufferGeometry, cells = 7): THREE.BufferGeometry {
  const pos = g.getAttribute('position');
  const index = g.getIndex();
  g.computeBoundingBox();
  const { min } = g.boundingBox!;
  const size = g.boundingBox!.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z) || 1;
  // At least one cell across the thin way, so a washer keeps its two faces.
  const [sx, sy, sz] = size.toArray().map((d) => d / Math.max(1, Math.round((cells * d) / longest)) || 1);
  const cell = new Map<number, number>();
  const sum: number[] = [];
  const at = new Int32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    const key = Math.round((x - min.x) / sx) + 64 * (Math.round((y - min.y) / sy) + 64 * Math.round((z - min.z) / sz));
    let c = cell.get(key);
    if (c === undefined) {
      cell.set(key, (c = sum.length / 4));
      sum.push(0, 0, 0, 0);
    }
    sum[c * 4] += x;
    sum[c * 4 + 1] += y;
    sum[c * 4 + 2] += z;
    sum[c * 4 + 3]++;
    at[i] = c;
  }
  const out: number[] = [];
  const seen = new Set<string>();
  const n = index ? index.count : pos.count;
  for (let i = 0; i < n; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at[index ? index.getX(i + k) : i + k]);
    const key = [a, b, c].sort((p, q) => p - q).join();
    if (a === b || b === c || a === c || seen.has(key)) continue;
    seen.add(key);
    for (const v of [a, b, c]) out.push(sum[v * 4] / sum[v * 4 + 3], sum[v * 4 + 1] / sum[v * 4 + 3], sum[v * 4 + 2] / sum[v * 4 + 3]);
  }
  const low = new THREE.BufferGeometry();
  low.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  low.computeVertexNormals();
  return low;
}

export interface Member {
  /** Where the part is now; not on the stage itself, so nothing draws it twice. */
  mesh: THREE.Mesh;
  /** What it wears now: its colour, its glow, how solid it is. */
  material: THREE.MeshStandardMaterial;
  capColor: THREE.Color;
}

/** Triangles of a mesh. */
export const triangles = (g: THREE.BufferGeometry) => (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;

/** Drawn into the shadows alone: nothing of it is seen on the stage. */
export function shadowOnly(clip: THREE.Plane): THREE.Material {
  return new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, clippingPlanes: [clip], clipShadows: true });
}

export class Crowd {
  readonly body: THREE.InstancedMesh;
  readonly cap: THREE.InstancedMesh;
  readonly edges: THREE.LineSegments;
  /** The coarse one: draws the shadows, and the parts themselves from far off. */
  readonly far: THREE.InstancedMesh;
  private unseen: THREE.Material;
  private around = new THREE.Sphere();
  private size: number;
  private glow: THREE.InstancedBufferAttribute;
  private shell: THREE.BufferGeometry;
  private edgeAt: THREE.InstancedBufferAttribute;

  constructor(
    private members: Member[],
    geometry: THREE.BufferGeometry,
    private material: THREE.MeshStandardMaterial,
    clip: THREE.Plane,
    /** Small beside the whole model: then a coarse mesh serves for its shadow and from far off. */
    private small: boolean,
    /** The shape its shadow is drawn from instead, for a heavy model. */
    shade?: THREE.BufferGeometry,
  ) {
    const n = members.length;
    // Its own list of attributes over the shared numbers, since the glow is this crowd's alone.
    this.shell = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(geometry.attributes)) this.shell.setAttribute(name, a);
    this.shell.setIndex(geometry.getIndex());
    this.glow = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.shell.setAttribute('aGlow', this.glow);
    material.color.set(0xffffff); // each part brings its own
    const own = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.onBeforeCompile = (s, r) => {
      own.call(material, s, r);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aGlow;\nvarying vec3 vGlow;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGlow;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow;');
    };
    material.customProgramCacheKey = () => `crowd-${key}`;

    this.body = new THREE.InstancedMesh(this.shell, material, n);
    this.body.setColorAt(0, new THREE.Color());
    this.body.receiveShadow = true;
    this.body.boundingSphere = this.around;
    const low = small ? coarse(geometry) : (shade?.clone() ?? new THREE.BufferGeometry());
    low.setAttribute('aGlow', this.glow);
    this.far = new THREE.InstancedMesh(low, material, n);
    this.far.instanceMatrix = this.body.instanceMatrix;
    this.far.instanceColor = this.body.instanceColor;
    this.far.castShadow = this.far.receiveShadow = true;
    this.far.visible = small || !!shade;
    this.body.castShadow = !this.far.visible;
    this.unseen = shadowOnly(clip);
    geometry.computeBoundingSphere();
    this.size = geometry.boundingSphere!.radius * 2;
    this.cap = new THREE.InstancedMesh(
      this.shell,
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide, clippingPlanes: [clip] }),
      n,
    );
    this.cap.instanceMatrix = this.body.instanceMatrix;
    this.cap.setColorAt(0, new THREE.Color());
    this.cap.visible = false;
    // three.js draws any object instanced that says it is; it has no class for lines of that sort.
    this.edges = edgeLight(geometry, members[0].material.color, clip);
    this.edgeAt = this.body.instanceMatrix;
    Object.assign(this.edges, { isInstancedMesh: true, instanceMatrix: this.edgeAt, instanceColor: null, morphTexture: null, count: n });
    for (const o of this.objects) {
      o.raycast = () => {};
      o.frustumCulled = small && o === this.body; // the only one that knows how far the crowd reaches
      o.matrixAutoUpdate = false;
    }
  }

  get objects(): THREE.Object3D[] {
    return [this.body, this.far, this.cap, this.edges];
  }

  /** Bring what is drawn up to date with the parts. Cheap when nothing changed. */
  sync(section: boolean, edges: boolean, camera: THREE.PerspectiveCamera, height: number): void {
    const at = this.body.instanceMatrix.array as Float32Array;
    const color = this.body.instanceColor!.array as Float32Array;
    const caps = this.cap.instanceColor!.array as Float32Array;
    const glow = this.glow.array as Float32Array;
    let moved = false;
    let tinted = false;
    let lit = false;
    this.members.forEach((m, i) => {
      // Not there yet, or hidden: drawn as a point of no size.
      const on = m.mesh.visible && m.material.opacity > 0.02 ? 1 : 0;
      const e = m.mesh.matrix.elements;
      for (let k = 0; k < 16; k++) {
        const v = Math.fround(k === 15 ? 1 : e[k] * on);
        if (at[i * 16 + k] !== v) {
          at[i * 16 + k] = v;
          moved = true;
        }
      }
      const c = m.material.color;
      const g = m.material.emissive;
      const s = m.material.emissiveIntensity;
      const to = [c.r, c.g, c.b, m.capColor.r, m.capColor.g, m.capColor.b, g.r * s, g.g * s, g.b * s].map(Math.fround);
      for (let k = 0; k < 3; k++) {
        if (color[i * 3 + k] !== to[k] || caps[i * 3 + k] !== to[3 + k]) {
          color[i * 3 + k] = to[k];
          caps[i * 3 + k] = to[3 + k];
          tinted = true;
        }
        if (glow[i * 3 + k] !== to[6 + k]) {
          glow[i * 3 + k] = to[6 + k];
          lit = true;
        }
      }
    });
    if (moved) {
      this.body.instanceMatrix.needsUpdate = true;
      const box = new THREE.Box3();
      const v = new THREE.Vector3();
      const mid = this.body.geometry.boundingSphere ?? (this.body.geometry.computeBoundingSphere(), this.body.geometry.boundingSphere!);
      for (const m of this.members) if (m.mesh.visible) box.expandByPoint(v.copy(mid.center).applyMatrix4(m.mesh.matrix));
      box.getBoundingSphere(this.around);
      this.around.radius += this.size / 2;
    }
    if (tinted) this.body.instanceColor!.needsUpdate = this.cap.instanceColor!.needsUpdate = true;
    if (lit) this.glow.needsUpdate = true;
    const first = this.members[0].material;
    this.material.metalness = first.metalness;
    this.material.roughness = first.roughness;
    const grain = this.material.userData.grain as { value: number } | undefined;
    if (grain) grain.value = (first.userData.grain as { value: number }).value;
    const dist = Math.max(camera.position.distanceTo(this.around.center) - this.around.radius, camera.near);
    const pixels = ((this.size / dist) * height) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
    const near = !this.small || pixels > FAR;
    this.body.visible = near;
    this.far.material = near ? this.unseen : this.material;
    this.cap.visible = section && near;
    this.edges.visible = edges && near;
  }

  dispose(): void {
    this.body.dispose();
    this.cap.dispose();
    this.far.dispose();
    this.far.geometry.dispose();
    this.unseen.dispose();
    this.material.dispose();
    (this.cap.material as THREE.Material).dispose();
    this.edges.geometry.dispose();
    (this.edges.material as THREE.Material).dispose();
    this.shell.dispose();
  }
}
