import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { clamp01, disposeTree, ease, esc, num, type Kind, type KindHost, type KindView, type TourApi } from './kit.ts';
import { Plot } from './plot.ts';
import { C } from './theme.ts';

/**
 * Simulations over time: a field as a surface that moves, particles in their box, a mass on
 * its spring, and the curves under them with a cursor at the time shown. One clock for all;
 * play, scrub, or let the tour run it.
 */

interface SimItem {
  id: string;
  title: string;
  description: string;
  time_unit?: string;
  times: number[];
  field?: { x: number[]; y: number[]; frames: number[][][]; range: [number, number]; unit: string; label: string; scale_z: number };
  particles?: { frames: number[][][]; speed: number[][]; box: number[] | null; radius: number; color_by: string };
  spring?: { anchor: number[] };
  series: { name: string; t: number[]; y: number[]; unit: string; color?: string | null; group: string }[];
  facts: { label: string; value: string; check: string | null }[];
  /** Live: the run so far, still computing; its checks come when it is done. */
  running?: boolean;
}

interface Built {
  item: SimItem;
  group: THREE.Group;
  box: THREE.Box3;
  set(k: number): void;
}

const SIZE = 10;

/** Cold to hot: deep blue, cyan, yellow, red. */
function heat(v: number, c: THREE.Color): THREE.Color {
  const stops: [number, number, number, number][] = [
    [0, 0.08, 0.14, 0.45],
    [0.3, 0.1, 0.55, 0.85],
    [0.55, 0.45, 0.85, 0.6],
    [0.75, 0.98, 0.8, 0.25],
    [1, 0.93, 0.25, 0.2],
  ];
  const x = clamp01(v);
  for (let i = 1; i < stops.length; i++)
    if (x <= stops[i][0]) {
      const [a, b] = [stops[i - 1], stops[i]];
      const t = (x - a[0]) / (b[0] - a[0]);
      return c.setRGB(a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t);
    }
  return c.setRGB(0.93, 0.25, 0.2);
}

function frameAt(times: number[], k: number): { i: number; j: number; f: number } {
  const n = times.length;
  if (n < 2) return { i: 0, j: 0, f: 0 };
  const t = times[0] + k * (times[n - 1] - times[0]);
  let i = 0;
  while (i < n - 2 && times[i + 1] < t) i++;
  const f = clamp01((t - times[i]) / (times[i + 1] - times[i] || 1));
  return { i, j: i + 1, f };
}

function buildField(item: SimItem, g: THREE.Group): (k: number) => void {
  const F = item.field!;
  const nx = F.x.length;
  const ny = F.y.length;
  const span = F.x[nx - 1] - F.x[0];
  const s = SIZE / span;
  const geo = new THREE.PlaneGeometry(span * s, (F.y[ny - 1] - F.y[0]) * s, nx - 1, ny - 1);
  const colors = new Float32Array(nx * ny * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, envMapIntensity: 0.35, side: THREE.DoubleSide }),
  );
  mesh.castShadow = true;
  g.add(mesh);
  const wire = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(span * s, (F.y[ny - 1] - F.y[0]) * s, 0.01)),
    new THREE.LineBasicMaterial({ color: C().line }),
  );
  g.add(wire);
  const [lo, hi] = F.range;
  const zs = (F.scale_z * s) / (hi - lo || 1);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const c = new THREE.Color();
  return (k) => {
    const { i, j, f } = frameAt(item.times, k);
    const A = F.frames[i];
    const B = F.frames[j] ?? A;
    // PlaneGeometry rows run from +y down to −y.
    for (let r = 0; r < ny; r++)
      for (let q = 0; q < nx; q++) {
        const v = A[ny - 1 - r][q] * (1 - f) + B[ny - 1 - r][q] * f;
        const idx = r * nx + q;
        pos.setZ(idx, (v - lo) * zs);
        heat((v - lo) / (hi - lo || 1), c);
        colors[idx * 3] = c.r;
        colors[idx * 3 + 1] = c.g;
        colors[idx * 3 + 2] = c.b;
      }
    pos.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
  };
}

function buildParticles(item: SimItem, g: THREE.Group): (k: number) => void {
  const P = item.particles!;
  const n = P.frames[0].length;
  const box = P.box;
  const span = box ? Math.max(...box) : 2;
  const s = item.spring ? 2 : SIZE / span;
  const sphere = new THREE.SphereGeometry(P.radius * s, 20, 14);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.1, color: item.spring ? C().a : '#ffffff' });
  const inst = new THREE.InstancedMesh(sphere, mat, n);
  inst.castShadow = true;
  g.add(inst);
  if (box) {
    const e = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(box[0] * s, box[1] * s, box[2] * s)),
      new THREE.LineBasicMaterial({ color: C().f, transparent: true, opacity: 0.6 }),
    );
    e.position.set((box[0] * s) / 2, (box[1] * s) / 2, (box[2] * s) / 2);
    g.add(e);
  }
  let coil: THREE.Line | undefined;
  if (item.spring) {
    const a = item.spring.anchor.map((v) => v * s) as [number, number, number];
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.25, 2.4, 2.4), new THREE.MeshStandardMaterial({ color: '#5a6478', roughness: 0.6 }));
    wall.position.set(a[0] - 0.125, a[1], a[2]);
    g.add(wall);
    coil = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: C().spring }));
    g.add(coil);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(a[0]) * 2 + 3, 0.06, 0.6), new THREE.MeshStandardMaterial({ color: '#2d3546' }));
    rail.position.set(0, 0, -P.radius * s - 0.03);
    g.add(rail);
  }
  let vmax = 0;
  for (const fr of P.speed) for (const v of fr) vmax = Math.max(vmax, v);
  const m = new THREE.Matrix4();
  const c = new THREE.Color();
  const p = new THREE.Vector3();
  return (k) => {
    const { i, j, f } = frameAt(item.times, k);
    const A = P.frames[i];
    const B = P.frames[j] ?? A;
    for (let q = 0; q < n; q++) {
      p.set(A[q][0], A[q][1], A[q][2]);
      // Paths are wrapped into the box: do not slide across it when one wraps.
      const b = B[q];
      if (Math.abs(b[0] - A[q][0]) + Math.abs(b[1] - A[q][1]) + Math.abs(b[2] - A[q][2]) < span / 2)
        p.lerp(new THREE.Vector3(b[0], b[1], b[2]), f);
      p.multiplyScalar(s);
      m.makeTranslation(p.x, p.y, p.z);
      inst.setMatrixAt(q, m);
      if (!item.spring) inst.setColorAt(q, heat(0.15 + 0.85 * ((P.speed[i][q] ?? 0) / (vmax || 1)), c));
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    if (coil && item.spring) {
      const a = item.spring.anchor[0] * s;
      const x1 = p.x - P.radius * s;
      const pts: THREE.Vector3[] = [];
      const turns = 12;
      for (let t = 0; t <= turns * 16; t++) {
        const u = t / (turns * 16);
        const ang = u * turns * Math.PI * 2;
        pts.push(new THREE.Vector3(a + (x1 - a) * u, 0.35 * Math.sin(ang), 0.35 * Math.cos(ang)));
      }
      coil.geometry.dispose();
      coil.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    }
  };
}

export const simKind: Kind = {
  key: 'sim',
  dark: true,
  mount(host: KindHost, data: { items: SimItem[] }, scene: SceneJson): KindView {
    const built: Built[] = [];
    let x = 0;
    for (const item of data.items) {
      const g = new THREE.Group();
      const sets: ((k: number) => void)[] = [];
      if (item.field) sets.push(buildField(item, g));
      if (item.particles) sets.push(buildParticles(item, g));
      const set = (k: number) => sets.forEach((f) => f(k));
      set(1);
      host.addObject(g);
      const box0 = new THREE.Box3().setFromObject(g);
      const c = box0.getCenter(new THREE.Vector3());
      g.position.set(x - box0.min.x, -c.y, -box0.min.z);
      x += box0.max.x - box0.min.x + 4;
      g.updateMatrixWorld(true);
      built.push({ item, group: g, box: new THREE.Box3().setFromObject(g), set });
    }
    // Centre the row on x = 0.
    const shift = -x / 2 + 2;
    for (const b of built) {
      b.group.position.x += shift;
      b.group.updateMatrixWorld(true);
      b.box = new THREE.Box3().setFromObject(b.group);
    }

    // The panel: per item, its facts and curves; one clock with play and scrub.
    const panel = host.panel();
    panel.classList.add('pb-sim-panel');
    const status = (id: string | null) => {
      if (!id) return '<i class="pb-na" title="Reported, not checked">·</i>';
      const ck = scene.checks.items.find((i) => i.id === id);
      return ck ? `<i class="${ck.ok ? 'pb-ok' : 'pb-bad'}" title="${esc(ck.method)}">${ck.ok ? '✓' : '✗'}</i>` : '';
    };
    panel.innerHTML = `<h5>Over time</h5>
      <div class="pb-sim-clock"><button class="pb-btn" data-s="play">▶</button><input type="range" min="0" max="1" step="0.001" value="1" data-s="scrub"><span data-s="time"></span></div>
      <div class="pb-kbody pb-sim-list">${built
        .map(
          ({ item }) => `<section data-id="${esc(item.id)}"><header><b>${esc(item.title)}</b>${item.running ? '<span class="pb-running">running…</span>' : ''}</header>
          <p>${esc(item.description)}</p>
          <dl>${item.facts.map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(f.value)} ${status(f.check)}</dd>`).join('')}</dl>
          <div class="pb-sim-plot"></div></section>`,
        )
        .join('')}</div>`;
    const plots = built.map((b) => {
      const el = panel.querySelector<HTMLElement>(`[data-id="${CSS.escape(b.item.id)}"] .pb-sim-plot`)!;
      const groups = [...new Set(b.item.series.map((s) => s.group))];
      const ser = b.item.series.filter((s) => s.group === groups[0]);
      const p = new Plot(el, { xLabel: `time (${b.item.time_unit ?? 's'})`, yLabel: ser[0] ? `${ser[0].group === ser[0].unit ? '' : ser[0].group + ' '}(${ser[0].unit})` : '' });
      p.set(ser.map((s) => ({ name: s.name, x: s.t, y: s.y, color: s.color ?? undefined, width: 1.6 })));
      return p;
    });
    const timeEl = panel.querySelector<HTMLElement>('[data-s="time"]')!;
    const scrub = panel.querySelector<HTMLInputElement>('[data-s="scrub"]')!;
    const playBtn = panel.querySelector<HTMLButtonElement>('[data-s="play"]')!;
    let k = 1;
    const setK = (v: number, only?: Built) => {
      k = v;
      scrub.value = String(v);
      built.forEach((b, i) => {
        if (only && b !== only) return;
        b.set(v);
        const t = b.item.times;
        const now = t[0] + v * (t[t.length - 1] - t[0]);
        plots[i].cursor(now);
        if (b === (only ?? built[0])) timeEl.textContent = `t = ${num(now, 3)} ${b.item.time_unit ?? 's'}`;
      });
    };
    // A run still computing shows its newest frame.
    setK(data.items.some((i: SimItem) => i.running) ? 1 : 0.22);
    let playing: { t0: number; k0: number } | null = null;
    const stopFrame = host.onFrame(() => {
      if (!playing) return;
      const v = playing.k0 + (host.now() - playing.t0) / 8000;
      if (v >= 1) {
        playing = null;
        playBtn.textContent = '▶';
        setK(1);
      } else setK(v);
    });
    playBtn.addEventListener('click', () => {
      if (playing) {
        playing = null;
        playBtn.textContent = '▶';
      } else {
        playing = { t0: host.now(), k0: k >= 1 ? 0 : k };
        playBtn.textContent = '❚❚';
      }
    });
    scrub.addEventListener('input', () => {
      playing = null;
      playBtn.textContent = '▶';
      setK(Number(scrub.value));
    });

    const all = new THREE.Box3();
    for (const b of built) all.union(b.box);
    return {
      box: () => all.clone(),
      tour(t: TourApi) {
        const dir = new THREE.Vector3(0.5, -1, 0.7);
        t.step({
          dur: 0.1,
          shot: () => t.frame(all, dir, 1.2),
          enter: () => setK(0),
        });
        built.forEach((b, i) => {
          const sec = panel.querySelector<HTMLElement>(`[data-id="${CSS.escape(b.item.id)}"]`);
          t.step({
            dur: 6.2,
            move: 1.6,
            shot: () => {
              const f = t.frame(b.box, dir, 1.35);
              return f;
            },
            enter: () => {
              for (const o of built) o.group.visible = o === b;
              panel.querySelectorAll('section').forEach((s) => s.classList.toggle('pb-on', s === sec));
              plots[i].reveal(0);
              t.heading(b.item.title, b.item.description.split(',')[0]);
              t.prompt(i === 0 ? `Run the ${b.item.title.toLowerCase()} and check it a second way` : `Run the ${b.item.title.toLowerCase()}`);
            },
            update: (q) => {
              const v = ease(clamp01((q - 0.12) / 0.8));
              setK(v, b);
              plots[i].reveal(v);
            },
          });
        });
        t.step({
          dur: 3.8,
          move: 1.6,
          shot: () => t.frame(all, dir, 1.15),
          enter: () => {
            for (const o of built) o.group.visible = true;
            setK(1);
            t.heading('');
            t.card(t.checksCard(scene, 'Every run checked a second way'));
          },
          leave: () => t.hideCard(),
        });
        t.cleanup(() => {
          for (const o of built) o.group.visible = true;
          panel.querySelectorAll('section').forEach((s) => s.classList.remove('pb-on'));
          plots.forEach((p) => p.reveal(1));
          setK(1);
        });
      },
      dispose() {
        stopFrame();
        plots.forEach((p) => p.dispose());
        for (const b of built) {
          host.removeObject(b.group);
          disposeTree(b.group);
        }
      },
    };
  },
};
