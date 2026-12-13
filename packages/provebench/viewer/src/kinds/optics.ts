import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { clamp01, disposeTree, ease, esc, num, textSprite, type Kind, type KindHost, type KindView, type TourApi } from './kit.ts';
import { Plot, type Mark, type Series } from './plot.ts';
import { C } from './theme.ts';

/**
 * Optics: a thin-film stack as its layers (pulled apart, coloured by index) with the light
 * that meets it, and a ring resonator on its chip that lights up on resonance; beside them,
 * the spectra with the second method's points on the first's line.
 */

interface Film {
  type: 'film';
  id: string;
  title: string;
  description: string;
  n0: number;
  ns: number;
  substrate: string;
  layers: { name: string; n: number; d: number }[];
  wl: number[];
  R: number[];
  T: number[];
  wl2: number[];
  R2: number[];
  marks: number[];
  band?: number[] | null;
  facts: { label: string; value: string; check: string | null }[];
}

interface Ring {
  type: 'ring';
  id: string;
  title: string;
  description: string;
  radius_um: number;
  wl: number[];
  T: number[];
  wl2: number[];
  T2: number[];
  resonances: number[];
  fine?: { wl: number[]; T: number[]; l0: number; fwhm: number };
  facts: { label: string; value: string; check: string | null }[];
}

type Item = Film | Ring;

interface Built {
  item: Item;
  group: THREE.Group;
  box: THREE.Box3;
  /** Spread the layers (films) or set the wavelength (rings); k from 0 to 1. */
  play(k: number): void;
  /** Wavelength shown now, nm. */
  wlAt(k: number): number;
}

function indexColor(n: number): THREE.Color {
  // Low index pale blue, high index amber.
  const t = clamp01((n - 1.3) / 1.2);
  return new THREE.Color().setHSL(0.58 - 0.47 * t, 0.55, 0.62 - 0.12 * t);
}

function interp(xs: number[], ys: number[], x: number): number {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++)
    if (x <= xs[i]) {
      const f = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
      return ys[i - 1] + f * (ys[i] - ys[i - 1]);
    }
  return ys[ys.length - 1];
}

function buildFilm(f: Film): Built {
  const g = new THREE.Group();
  const W = 8;
  const sub = new THREE.Mesh(
    new THREE.BoxGeometry(W, W, 1.6),
    new THREE.MeshPhysicalMaterial({ color: '#cfe3ef', roughness: 0.08, transmission: 0.6, thickness: 1.6, transparent: true, opacity: 0.55 }),
  );
  sub.position.z = -0.8;
  g.add(sub);
  const total = f.layers.reduce((s, l) => s + l.d, 0);
  // Real thicknesses are nanometres: scale the stack to about 2.4 units, each layer at least 0.08.
  const k = 2.4 / Math.max(total, 1);
  const slabs: THREE.Mesh[] = [];
  let z = 0;
  const labels: THREE.Sprite[] = [];
  f.layers.forEach((l, i) => {
    const h = Math.max(l.d * k, 0.08);
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(W, W, h),
      new THREE.MeshStandardMaterial({ color: indexColor(l.n), roughness: 0.35, metalness: 0.05, transparent: true, opacity: 0.92 }),
    );
    m.userData = { z: z + h / 2, i };
    m.position.z = z + h / 2;
    g.add(m);
    slabs.push(m);
    if (f.layers.length <= 4 || i < 2) {
      const s = textSprite(`${l.name}  n ${l.n} · ${num(l.d, 3)} nm`, { size: 0.6, color: C().ink });
      s.position.set(W / 2 + 0.4 + s.scale.x / 2, -W / 2, z + h / 2);
      s.userData.z = z + h / 2;
      labels.push(s);
      g.add(s);
    }
    z += h;
  });
  // Light: an incoming beam and the reflected one, its brightness the reflectance.
  const beamMat = new THREE.MeshBasicMaterial({ color: '#fff2a8', transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
  const refMat = beamMat.clone();
  const inc = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 9, 16), beamMat);
  const ref = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 9, 16), refMat);
  const ang = 0.45;
  g.add(inc, ref);
  const sz = new THREE.Vector3(0, 0, 1);
  const place = (m: THREE.Mesh, dir: THREE.Vector3, at: THREE.Vector3) => {
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    m.position.copy(at).addScaledVector(dir.clone().normalize(), 4.5);
  };
  void sz;
  const box = new THREE.Box3().setFromObject(g);
  const wlMid = f.marks[0] ?? (f.wl[0] + f.wl[f.wl.length - 1]) / 2;
  return {
    item: f,
    group: g,
    box,
    wlAt: () => wlMid,
    play(kk) {
      const spread = ease(clamp01(kk)) * 1.6;
      let top = 0;
      slabs.forEach((m, i) => {
        m.position.z = m.userData.z + spread * (i + 1) * (6 / Math.max(6, slabs.length)) * 0.35;
        top = Math.max(top, m.position.z);
      });
      labels.forEach((s, i) => (s.position.z = slabs[i < 2 ? i : 0].position.z));
      const hit = new THREE.Vector3(0, 0, top + 0.05);
      place(inc, new THREE.Vector3(-Math.sin(ang), 0, Math.cos(ang)), hit);
      place(ref, new THREE.Vector3(Math.sin(ang), 0, Math.cos(ang)), hit);
      const R = interp(f.wl, f.R, wlMid);
      refMat.opacity = 0.08 + 0.85 * Math.sqrt(R);
    },
  };
}

function buildRing(r: Ring): Built {
  const g = new THREE.Group();
  const RR = 3.2;
  const chip = new THREE.Mesh(new THREE.BoxGeometry(11, 9, 0.5), new THREE.MeshStandardMaterial({ color: '#1d2433', roughness: 0.6 }));
  chip.position.z = -0.25;
  g.add(chip);
  const wg = new THREE.MeshStandardMaterial({ color: '#9aa7bd', roughness: 0.3, metalness: 0.2, emissive: '#ff4d6d', emissiveIntensity: 0 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(RR, 0.16, 16, 160), wg);
  ring.position.set(0, 0.6, 0.16);
  g.add(ring);
  const busMat = new THREE.MeshStandardMaterial({ color: '#9aa7bd', roughness: 0.3, metalness: 0.2, emissive: '#ff4d6d', emissiveIntensity: 0.6 });
  const bus = new THREE.Mesh(new THREE.BoxGeometry(11, 0.3, 0.3), busMat);
  bus.position.set(0, 0.6 - RR - 0.42, 0.15);
  g.add(bus);
  const glow = new THREE.PointLight('#ff4d6d', 0, 14);
  glow.position.set(0, 0.6, 1.5);
  g.add(glow);
  const out = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.32, 0.32), busMat.clone());
  out.position.set(2.75, bus.position.y, 0.15);
  g.add(out);
  const lbl = textSprite(`R ${r.radius_um} µm`, { size: 0.5, color: C().text2 });
  lbl.position.set(0, 0.6 + RR + 0.9, 0.3);
  g.add(lbl);
  const box = new THREE.Box3().setFromObject(g);
  const fine = r.fine;
  const w0 = r.wl[0];
  const w1 = r.wl[r.wl.length - 1];
  return {
    item: r,
    group: g,
    box,
    wlAt: (k) => (fine ? fine.wl[0] + k * (fine.wl[fine.wl.length - 1] - fine.wl[0]) : w0 + k * (w1 - w0)),
    play(k) {
      const wl = this.wlAt(k);
      const T = fine ? interp(fine.wl, fine.T, wl) : interp(r.wl, r.T, wl);
      wg.emissiveIntensity = 2.2 * (1 - T);
      glow.intensity = 60 * (1 - T);
      (out.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.6 * T;
    },
  };
}

export const opticsKind: Kind = {
  key: 'optics',
  dark: true,
  mount(host: KindHost, data: { items: Item[] }, scene: SceneJson): KindView {
    const built = data.items.map((it) => (it.type === 'ring' ? buildRing(it) : buildFilm(it)));
    let x = 0;
    for (const b of built) {
      const w = b.box.max.x - b.box.min.x;
      b.group.position.set(x - b.box.min.x, 0, 0);
      x += w + 3;
    }
    for (const b of built) {
      b.group.position.x -= x / 2 - 1.5;
      host.addObject(b.group);
      b.play(b.item.type === 'film' ? 1 : 0.5);
      b.group.updateMatrixWorld(true);
      b.box = new THREE.Box3().setFromObject(b.group);
    }

    const panel = host.panel();
    panel.classList.add('pb-sim-panel', 'pb-opt-panel');
    const status = (id: string | null) => {
      if (!id) return '<i class="pb-na" title="Reported, not checked">·</i>';
      const c = scene.checks.items.find((i) => i.id === id);
      return c ? `<i class="${c.ok ? 'pb-ok' : 'pb-bad'}" title="${esc(c.method)}">${c.ok ? '✓' : '✗'}</i>` : '';
    };
    panel.innerHTML = `<h5>Spectra, computed twice</h5><div class="pb-kbody pb-sim-list" style="inset:36px 14px 12px">${built
      .map(
        ({ item }) => `<section data-id="${esc(item.id)}"><header><b>${esc(item.title)}</b></header><p>${esc(item.description)}</p>
        <dl>${item.facts.map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(f.value)} ${status(f.check)}</dd>`).join('')}</dl>
        <div class="pb-sim-plot"></div></section>`,
      )
      .join('')}</div>`;
    const plots = built.map(({ item }) => {
      const el = panel.querySelector<HTMLElement>(`[data-id="${CSS.escape(item.id)}"] .pb-sim-plot`)!;
      if (item.type === 'film') {
        const p = new Plot(el, { xLabel: 'wavelength (nm)', yLabel: 'reflectance (%)' });
        const s: Series[] = [
          { name: 'Abelès matrices', x: item.wl, y: item.R.map((v) => v * 100), color: C().a, width: 2.2, kind: 'area' },
          { name: 'Rouard', x: item.wl2, y: item.R2.map((v) => v * 100), color: C().b, kind: 'scatter' },
        ];
        const marks: Mark[] = item.marks.map((w) => ({ x: w, label: `${w} nm` }));
        p.set(s, marks);
        return p;
      }
      const p = new Plot(el, { xLabel: 'wavelength (nm)', yLabel: 'transmission' });
      p.set(
        [
          { name: 'closed form', x: item.wl, y: item.T, color: C().a, width: 1.8 },
          { name: 'summed round trips', x: item.wl2, y: item.T2, color: C().b, kind: 'scatter' },
        ],
        item.resonances.slice(0, 3).map((w) => ({ x: w, label: `${num(w, 6)}` })),
      );
      return p;
    });
    const all = new THREE.Box3();
    for (const b of built) all.union(b.box);

    return {
      box: () => all.clone(),
      tour(t: TourApi) {
        const dir = new THREE.Vector3(0.6, -1, 0.75);
        t.step({ dur: 0.1, shot: () => t.frame(all, dir, 1.2) });
        built.forEach((b, i) => {
          const sec = panel.querySelector<HTMLElement>(`[data-id="${CSS.escape(b.item.id)}"]`);
          const isRing = b.item.type === 'ring';
          t.step({
            dur: isRing ? 7.5 : 5.6,
            move: 1.5,
            shot: () => t.frame(b.box, isRing ? new THREE.Vector3(0.25, -0.8, 1) : dir, 1.35),
            enter: () => {
              for (const o of built) o.group.visible = o === b;
              panel.querySelectorAll('section').forEach((s) => s.classList.toggle('pb-on', s === sec));
              plots[i].reveal(0);
              t.heading(b.item.title, b.item.description);
              t.prompt(isRing ? 'Sweep the laser across a resonance' : `Stack the ${b.item.title.toLowerCase()} and take its spectrum`);
              if (isRing && b.item.type === 'ring' && b.item.fine) {
                const fine = b.item.fine;
                plots[i].set(
                  [{ name: 'closed form, around one resonance', x: fine.wl, y: fine.T, color: C().a, width: 2.2, kind: 'area' }],
                  [{ x: fine.l0, label: `${num(fine.l0, 7)} nm · FWHM ${num(fine.fwhm * 1000, 3)} pm` }],
                );
              }
            },
            update: (k) => {
              if (isRing) {
                const v = ease(clamp01((k - 0.1) / 0.85));
                b.play(v);
                plots[i].reveal(1);
                plots[i].cursor(b.wlAt(v));
              } else {
                b.play(ease(clamp01((k - 0.15) / 0.5)));
                plots[i].reveal(ease(clamp01((k - 0.35) / 0.55)));
              }
            },
          });
        });
        t.step({
          dur: 3.8,
          move: 1.6,
          shot: () => t.frame(all, dir, 1.15),
          enter: () => {
            for (const o of built) o.group.visible = true;
            t.heading('');
            t.card(t.checksCard(scene, 'Spectra checked, data ready'));
          },
          leave: () => t.hideCard(),
        });
        t.cleanup(() => {
          for (const o of built) {
            o.group.visible = true;
            o.play(o.item.type === 'film' ? 1 : 0.5);
          }
          panel.querySelectorAll('section').forEach((s) => s.classList.remove('pb-on'));
          plots.forEach((p) => {
            p.reveal(1);
            p.cursor(null);
          });
        });
      },
      dispose() {
        plots.forEach((p) => p.dispose());
        for (const b of built) {
          host.removeObject(b.group);
          disposeTree(b.group);
        }
      },
    };
  },
};
