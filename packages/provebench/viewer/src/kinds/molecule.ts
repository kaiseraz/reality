import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { clamp01, disposeTree, ease, esc, num, textSprite, type Kind, type KindHost, type KindView, type TourApi } from './kit.ts';
import { C as TC } from './theme.ts';

/**
 * Molecules and crystals: ball and stick, the unit cell, and the measured bonds, angles and
 * torsions drawn on the model with their values (each computed twice in Python).
 */

interface Measure {
  kind: 'bond' | 'distance' | 'angle' | 'dihedral' | 'nn';
  atoms: number[];
  to?: [number, number, number] | null;
  value: number;
  unit: string;
  label: string;
  check: string;
  coordination?: number;
}

interface Item {
  type: 'molecule' | 'crystal';
  id: string;
  title: string;
  formula: string;
  structure?: string;
  atoms: [string, number, number, number][];
  names: string[];
  bonds?: [number, number, number][];
  cell?: number[][];
  repeat?: number[];
  measures: Measure[];
  props: { label: string; value: string; check: string | null }[];
  colors: Record<string, string>;
  radii: Record<string, number>;
}

interface Built {
  item: Item;
  group: THREE.Group;
  atoms: THREE.Mesh[];
  bonds: THREE.Mesh[];
  cell?: THREE.LineSegments;
  marks: THREE.Group[];
  box: THREE.Box3;
}

const SPHERE = new THREE.SphereGeometry(1, 32, 20);
const CYL = new THREE.CylinderGeometry(1, 1, 1, 16, 1);
const UP = new THREE.Vector3(0, 1, 0);
SPHERE.userData.shared = CYL.userData.shared = true;

function atomRadius(r: number): number {
  return 0.2 + 0.28 * r;
}

function cylinder(a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(CYL, mat);
  const d = b.clone().sub(a);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(UP, d.clone().normalize());
  m.scale.set(r, d.length(), r);
  m.userData.len = d.length();
  m.userData.r = r;
  return m;
}

function buildItem(item: Item, offset: THREE.Vector3): Built {
  const group = new THREE.Group();
  group.position.copy(offset);
  const mats = new Map<string, THREE.MeshStandardMaterial>();
  const mat = (el: string) => {
    if (!mats.has(el))
      mats.set(el, new THREE.MeshStandardMaterial({ color: item.colors[el] ?? '#c0c0c0', roughness: 0.32, metalness: 0.05, envMapIntensity: 0.9 }));
    return mats.get(el)!;
  };
  const bondMat = new THREE.MeshStandardMaterial({ color: '#9aa3b2', roughness: 0.45, metalness: 0.1 });
  const pos: THREE.Vector3[] = [];
  const els: string[] = [];
  let cell: THREE.LineSegments | undefined;

  if (item.type === 'crystal' && item.cell) {
    const [A, B, C] = item.cell.map((v) => new THREE.Vector3(...(v as [number, number, number])));
    const [na, nb, nc] = item.repeat ?? [2, 2, 2];
    const eps = 1e-3;
    const seen = new Set<string>();
    // Every image of every atom inside the repeated block (faces included, so the block is whole).
    for (let i = -1; i <= na; i++)
      for (let j = -1; j <= nb; j++)
        for (let k = -1; k <= nc; k++)
          item.atoms.forEach(([el, x, y, z]) => {
            const p = new THREE.Vector3(x, y, z).addScaledVector(A, i).addScaledVector(B, j).addScaledVector(C, k);
            // Fractional coordinates in the block.
            const m = new THREE.Matrix3().set(A.x, B.x, C.x, A.y, B.y, C.y, A.z, B.z, C.z).invert();
            const f = p.clone().applyMatrix3(m);
            if (f.x < -eps || f.y < -eps || f.z < -eps || f.x > na + eps || f.y > nb + eps || f.z > nc + eps) return;
            const key = `${el}${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`;
            if (seen.has(key)) return;
            seen.add(key);
            pos.push(p);
            els.push(el);
          });
    // Cell edges: the block, and the first cell brighter.
    const edges = (o: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((n) =>
        o.clone().addScaledVector(a, n & 1).addScaledVector(b, (n >> 1) & 1).addScaledVector(c, (n >> 2) & 1),
      );
      const pairs = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
      return pairs.flatMap(([p, q]) => [corners[p], corners[q]]);
    };
    const g = new THREE.BufferGeometry().setFromPoints([
      ...edges(new THREE.Vector3(), A, B, C),
      ...edges(new THREE.Vector3(), A.clone().multiplyScalar(na), B.clone().multiplyScalar(nb), C.clone().multiplyScalar(nc)),
    ]);
    cell = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: TC().f, transparent: true, opacity: 0.85 }));
    group.add(cell);
  } else {
    item.atoms.forEach(([el, x, y, z]) => {
      pos.push(new THREE.Vector3(x, y, z));
      els.push(el);
    });
  }

  const atoms = pos.map((p, i) => {
    const m = new THREE.Mesh(SPHERE, mat(els[i]));
    const r = atomRadius(item.radii[els[i]] ?? 0.8) * (item.type === 'crystal' ? 1.25 : 1);
    m.position.copy(p);
    m.scale.setScalar(r);
    m.userData.r = r;
    m.castShadow = true;
    group.add(m);
    return m;
  });

  // Bonds: a molecule's own; in a crystal, every pair at the nearest-neighbour distances.
  const bonds: THREE.Mesh[] = [];
  const pairs: [number, number, number][] = [];
  if (item.type === 'molecule') for (const [i, j, o] of item.bonds ?? []) pairs.push([i, j, o]);
  else {
    const nn = item.measures.filter((m) => m.kind === 'nn').map((m) => m.value);
    for (let i = 0; i < pos.length; i++)
      for (let j = i + 1; j < pos.length; j++) {
        const d = pos[i].distanceTo(pos[j]);
        if (nn.some((v) => Math.abs(d - v) < 0.02)) pairs.push([i, j, 1]);
      }
  }
  for (const [i, j, o] of pairs) {
    const a = pos[i];
    const b = pos[j];
    const r = item.type === 'crystal' ? 0.13 : 0.11;
    if (o >= 1.5 && o < 3) {
      // A double (or aromatic) bond: two thinner sticks side by side.
      const d = b.clone().sub(a).normalize();
      const side = new THREE.Vector3().crossVectors(d, Math.abs(d.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0)).normalize();
      const off = o === 1.5 ? 0.09 : 0.1;
      for (const s of [-1, 1]) {
        const c = cylinder(a.clone().addScaledVector(side, s * off), b.clone().addScaledVector(side, s * off), r * (o === 1.5 && s > 0 ? 0.45 : 0.6), bondMat);
        bonds.push(c);
        group.add(c);
      }
    } else {
      const c = cylinder(a, b, r, bondMat);
      bonds.push(c);
      group.add(c);
    }
  }

  // The measurements: a dashed line (or arc) and the value, as a label in 3D.
  const marks: THREE.Group[] = [];
  for (const m of item.measures) {
    const g = new THREE.Group();
    const P = m.atoms.map((k) => new THREE.Vector3(...(item.atoms[k].slice(1) as [number, number, number])));
    let at: THREE.Vector3;
    if (m.kind === 'nn' && m.to && P[0]) {
      const q = new THREE.Vector3(...m.to);
      P.push(q);
    }
    const dash = new THREE.LineDashedMaterial({ color: '#ffd36b', dashSize: 0.12, gapSize: 0.08, depthTest: false, transparent: true });
    if (m.kind === 'angle' && P.length === 3) {
      const [a, b, c] = P;
      const u = a.clone().sub(b).normalize();
      const v = c.clone().sub(b).normalize();
      const r = 0.55;
      const pts: THREE.Vector3[] = [];
      for (let t = 0; t <= 24; t++) pts.push(b.clone().add(u.clone().lerp(v, t / 24).normalize().multiplyScalar(r)));
      g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#ffd36b', depthTest: false, transparent: true })));
      at = b.clone().add(u.clone().add(v).normalize().multiplyScalar(r + 0.55));
    } else if (m.kind === 'dihedral' && P.length === 4) {
      const pts = [P[0], P[1], P[2], P[3]];
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), dash);
      l.computeLineDistances();
      g.add(l);
      at = P[1].clone().add(P[2]).multiplyScalar(0.5).add(new THREE.Vector3(0, 0, 0.9));
    } else {
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([P[0], P[1]]), dash);
      l.computeLineDistances();
      g.add(l);
      const mid = P[0].clone().add(P[1]).multiplyScalar(0.5);
      at = mid.add(new THREE.Vector3(0, 0, 0.55));
    }
    const text = `${m.kind === 'angle' || m.kind === 'dihedral' ? num(m.value, 4) : m.value.toFixed(3)} ${m.unit} ✓`;
    const s = textSprite(text, { size: 0.5, color: '#10141c', bg: '#ffd36b', weight: 700 });
    s.position.copy(at);
    g.add(s);
    g.renderOrder = 30;
    g.visible = false;
    group.add(g);
    marks.push(g);
  }

  group.updateMatrixWorld(true);
  const box = new THREE.Box3();
  for (const a of atoms) box.expandByObject(a);
  return { item, group, atoms, bonds, cell, marks, box };
}

export const moleculeKind: Kind = {
  key: 'molecule',
  dark: true,
  mount(host: KindHost, data: { items: Item[] }, scene: SceneJson): KindView {
    const built: Built[] = data.items.map((item) => buildItem(item, new THREE.Vector3()));
    // Molecules in the front row, crystals behind, each row centred on x.
    const rows = [built.filter((b) => b.item.type === 'molecule'), built.filter((b) => b.item.type === 'crystal')].filter((r) => r.length);
    const size = (b: Built) => b.box.getSize(new THREE.Vector3());
    let y = 0;
    for (const row of rows) {
      const gap = 2.5;
      const width = row.reduce((s, b) => s + size(b).x, 0) + gap * (row.length - 1);
      const depth = Math.max(...row.map((b) => size(b).y));
      let x = -width / 2;
      for (const b of row) {
        const c = b.box.getCenter(new THREE.Vector3());
        b.group.position.set(x + size(b).x / 2 - c.x, y + depth / 2 - c.y, -b.box.min.z);
        b.group.updateMatrixWorld(true);
        x += size(b).x + gap;
      }
      y += depth + 4;
    }
    for (const b of built) {
      b.box = new THREE.Box3();
      for (const a of b.atoms) b.box.expandByObject(a);
      host.addObject(b.group);
    }
    for (const b of built) for (const m of b.marks) m.visible = true;

    // The side panel: per item, its formula and the properties, each with its check.
    const panel = host.panel();
    const status = (id: string | null) => {
      if (!id) return '';
      const c = scene.checks.items.find((i) => i.id === id);
      return c ? `<i class="${c.ok ? 'pb-ok' : 'pb-bad'}" title="${esc(c.method)}">${c.ok ? '✓' : '✗'}</i>` : '';
    };
    panel.classList.add('pb-mol-panel');
    panel.innerHTML = `<h5>Measured twice</h5><div class="pb-kbody pb-mol-list">${built
      .map(
        ({ item }) => `<section data-id="${esc(item.id)}"><header><b>${esc(item.title)}</b><span>${esc(item.structure ?? item.formula)}</span></header>
        <dl>${item.props.map((p) => `<dt>${esc(p.label)}</dt><dd>${esc(p.value)} ${status(p.check)}</dd>`).join('')}
        ${item.measures.filter((m) => m.kind !== 'nn').map((m) => `<dt>${esc(m.label)}</dt><dd>${m.kind === 'angle' || m.kind === 'dihedral' ? num(m.value, 4) : m.value.toFixed(3)} ${esc(m.unit)} ${status(m.check)}</dd>`).join('')}</dl></section>`,
      )
      .join('')}</div>`;

    const all = new THREE.Box3();
    for (const b of built) all.union(b.box);

    return {
      box: () => all.clone(),
      tour(t: TourApi) {
        const dir = new THREE.Vector3(0.35, -1, 0.55);
        const show = (b: Built, k: number, bonds: number, marks: number, cell: number) => {
          const n = b.atoms.length;
          b.atoms.forEach((a, i) => a.scale.setScalar(a.userData.r * ease(clamp01((k - (i / n) * 0.7) / 0.3))));
          b.bonds.forEach((c, i) => {
            const s = ease(clamp01(bonds * 1.4 - (i / Math.max(1, b.bonds.length)) * 0.4));
            c.scale.set(c.userData.r * (s > 0 ? 1 : 0), c.userData.len * s, c.userData.r * (s > 0 ? 1 : 0));
          });
          b.marks.forEach((m, i) => (m.visible = marks * b.marks.length > i + 0.2));
          if (b.cell) (b.cell.material as THREE.LineBasicMaterial).opacity = 0.85 * cell;
        };
        t.step({
          dur: 0.1,
          shot: () => t.frame(all, dir, 1.25),
          enter: () => {
            panel.style.opacity = '0';
            for (const b of built) show(b, 0, 0, 0, 0);
          },
        });
        built.forEach((b) => {
          const isC = b.item.type === 'crystal';
          const sec = panel.querySelector<HTMLElement>(`[data-id="${CSS.escape(b.item.id)}"]`);
          t.step({
            dur: 3.2,
            move: 1.4,
            shot: () => t.frame(b.box, isC ? new THREE.Vector3(1, -1.3, 0.8) : dir, 1.3),
            enter: () => {
              for (const o of built) o.group.visible = o === b;
              panel.style.opacity = '1';
              panel.querySelectorAll('section').forEach((s) => s.classList.toggle('pb-on', s === sec));
              t.heading(b.item.title, isC ? `${b.item.structure} · ${b.item.formula}` : b.item.formula);
              t.prompt(isC ? `Build the ${b.item.title.toLowerCase()} cell` : `Build ${b.item.title.toLowerCase()} in 3D`);
            },
            update: (k) => {
              if (isC) show(b, clamp01(k * 1.4), clamp01(k * 1.6 - 0.5), 0, clamp01(k * 3));
              else show(b, clamp01(k * 1.5), clamp01(k * 1.8 - 0.6), 0, 0);
            },
          });
          t.step({
            dur: 2.9,
            shot: () => {
              const f = t.frame(b.box, isC ? new THREE.Vector3(1, -1.3, 0.8) : dir, 1.3);
              const c = b.box.getCenter(new THREE.Vector3());
              f.pos.sub(c).applyAxisAngle(new THREE.Vector3(0, 0, 1), 0.5).add(c);
              return f;
            },
            move: 2.9,
            enter: () => t.prompt(''),
            update: (k) => show(b, 1, 1, clamp01(k * 1.6), 1),
          });
        });
        t.step({
          dur: 3.6,
          shot: () => t.frame(all, dir, 1.2),
          move: 1.6,
          enter: () => {
            for (const o of built) o.group.visible = true;
            panel.style.opacity = '0';
            t.heading('');
            t.card(t.checksCard(scene, 'Structures checked, files ready'));
          },
          leave: () => t.hideCard(),
        });
        t.cleanup(() => {
          panel.style.opacity = '';
          panel.querySelectorAll('section').forEach((s) => s.classList.remove('pb-on'));
          for (const b of built) {
            b.group.visible = true;
            show(b, 1, 1, 1, 1);
          }
        });
      },
      dispose() {
        for (const b of built) {
          host.removeObject(b.group);
          disposeTree(b.group);
        }
      },
    };
  },
};
