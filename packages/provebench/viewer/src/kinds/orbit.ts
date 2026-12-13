import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { clamp01, disposeTree, ease, esc, glowTexture, num, textSprite, type Kind, type KindHost, type KindView, type TourApi } from './kit.ts';
import { C, shown } from './theme.ts';

/**
 * Orbits: the body turning, every orbit as its ellipse, the satellites moving along the
 * integrated paths on one clock, and the transfers between orbits.
 */

interface Sat {
  name: string;
  a: number;
  e: number;
  i_deg: number;
  color: string | null;
  period_min: number;
  perigee_km: number;
  apogee_km: number;
  path: number[][];
  orbit: number[][];
  checks: string[];
}
interface Item {
  id: string;
  title: string;
  description: string;
  body: string;
  radius: number;
  color: string;
  day_s: number;
  times: number[];
  satellites: Sat[];
  transfers: { name: string; r1: number; r2: number; dv: number; tof_h: number; path: number[][]; checks: string[] }[];
}

function planetTexture(color: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const g = c.getContext('2d')!;
  const base = new THREE.Color(color);
  g.fillStyle = `#${base.getHexString()}`;
  g.fillRect(0, 0, 1024, 512);
  // Soft continents: a deterministic scatter of blobs, so the turning shows.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const land = base.clone().offsetHSL(-0.25, -0.1, -0.05);
  for (let k = 0; k < 70; k++) {
    const x = rnd() * 1024;
    const y = 90 + rnd() * 330;
    const r = 18 + rnd() * 60;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${(land.r * 255) | 0},${(land.g * 255) | 0},${(land.b * 255) | 0},0.9)`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.fillRect(0, 0, 1024, 26);
  g.fillRect(0, 486, 1024, 26);
  g.strokeStyle = 'rgba(255,255,255,0.12)';
  for (let k = 1; k < 12; k++) {
    g.beginPath();
    g.moveTo((k * 1024) / 12, 0);
    g.lineTo((k * 1024) / 12, 512);
    g.stroke();
  }
  for (let k = 1; k < 6; k++) {
    g.beginPath();
    g.moveTo(0, (k * 512) / 6);
    g.lineTo(1024, (k * 512) / 6);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export const orbitKind: Kind = {
  key: 'orbit',
  dark: true,
  mount(host: KindHost, data: { items: Item[] }, scene: SceneJson): KindView {
    const it = data.items[0];
    const g = new THREE.Group();
    const planet = new THREE.Mesh(
      new THREE.SphereGeometry(it.radius, 64, 40),
      new THREE.MeshStandardMaterial({ map: planetTexture(it.color), roughness: 0.75, metalness: 0 }),
    );
    planet.rotation.x = Math.PI / 2; // texture poles on z
    g.add(planet);
    const atmo = new THREE.Mesh(
      new THREE.SphereGeometry(it.radius * 1.025, 48, 32),
      new THREE.MeshBasicMaterial({ color: C().f, transparent: true, opacity: 0.12, side: THREE.BackSide }),
    );
    g.add(atmo);
    const sats = it.satellites.map((s, k) => {
      const color = shown(s.color) ?? [C().b, C().c, C().d, C().f][k % 4];
      const line = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(s.orbit.map((p) => new THREE.Vector3(p[0], p[1], p[2]))),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75 }),
      );
      g.add(line);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), new THREE.MeshBasicMaterial({ color }));
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      glow.scale.setScalar(4.5);
      dot.add(glow);
      const label = textSprite(s.name, { size: 2.2, color });
      label.position.set(0, 0, 2.2);
      label.userData.base = label.scale.clone();
      dot.add(label);
      g.add(dot);
      return { s, line, dot, label };
    });
    const transfers = it.transfers.map((tr) => {
      const l = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(tr.path.map((p) => new THREE.Vector3(p[0], p[1], p[2]))),
        new THREE.LineDashedMaterial({ color: C().ink, dashSize: 0.8, gapSize: 0.5, transparent: true, opacity: 0.8 }),
      );
      l.computeLineDistances();
      g.add(l);
      return { tr, l };
    });
    host.addObject(g);
    const times = it.times;
    const T = times[times.length - 1];
    const setTime = (k: number) => {
      const f = k * (times.length - 1);
      const i = Math.min(times.length - 2, Math.floor(f));
      const u = f - i;
      for (const o of sats) {
        const A = o.s.path[i];
        const B = o.s.path[i + 1];
        o.dot.position.set(A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, A[2] + (B[2] - A[2]) * u);
      }
      planet.rotation.y = ((k * T) / it.day_s) * Math.PI * 2;
      clock.textContent = `t = ${(k * T / 3600).toFixed(2)} h`;
      range.value = String(k);
    };

    const status = (id: string) => {
      const c = scene.checks.items.find((i) => i.id === id);
      return c ? `<i class="${c.ok ? 'pb-ok' : 'pb-bad'}" title="${esc(c.method)}: ${esc(c.detail ?? '')}">${c.ok ? '✓' : '✗'}</i>` : '';
    };
    const panel = host.panel();
    panel.classList.add('pb-sim-panel', 'pb-orbit-panel');
    panel.innerHTML = `<h5>${esc(it.title)}, propagated twice</h5>
      <div class="pb-sim-clock"><button class="pb-btn" data-s="play">▶</button><input type="range" min="0" max="1" step="0.0005" value="0"><span></span></div>
      <div class="pb-kbody pb-sim-list">${it.satellites
        .map(
          (s, k) => `<section data-k="${k}"><header><b style="color:${esc(shown(sats[k].s.color) ?? '')}">${esc(s.name)}</b></header>
          <dl><dt>Altitude</dt><dd>${s.e > 0.01 ? `${num(s.perigee_km, 4)} – ${num(s.apogee_km, 5)} km` : `${num(s.perigee_km, 4)} km`}</dd>
          <dt>Inclination · e</dt><dd>${num(s.i_deg, 3)}° · ${num(s.e, 3)}</dd>
          <dt>Period</dt><dd>${num(s.period_min, 6)} min ${status(s.checks[1])}</dd>
          <dt>Kepler vs integrated</dt><dd>${status(s.checks[0])}${status(s.checks[3])}</dd></dl></section>`,
        )
        .join('')}${it.transfers
        .map((tr) => `<section><header><b>${esc(tr.name)}</b></header><dl><dt>Total Δv</dt><dd>${num(tr.dv, 4)} km/s ${status(tr.checks[0])}</dd>
          <dt>Time of flight</dt><dd>${num(tr.tof_h, 3)} h ${status(tr.checks[1])}</dd></dl></section>`)
        .join('')}</div>`;
    const range = panel.querySelector<HTMLInputElement>('input')!;
    const clock = panel.querySelector<HTMLElement>('.pb-sim-clock span')!;
    const play = panel.querySelector<HTMLButtonElement>('[data-s="play"]')!;
    let playing: { t0: number; k0: number } | null = null;
    const stop = host.onFrame(() => {
      if (!playing) return;
      const k = playing.k0 + (host.now() - playing.t0) / 24000;
      if (k >= 1) {
        playing = null;
        play.textContent = '▶';
      }
      setTime(Math.min(k, 1));
    });
    play.addEventListener('click', () => {
      playing = playing ? null : { t0: host.now(), k0: Number(range.value) >= 1 ? 0 : Number(range.value) };
      play.textContent = playing ? '❚❚' : '▶';
    });
    range.addEventListener('input', () => {
      playing = null;
      play.textContent = '▶';
      setTime(Number(range.value));
    });
    setTime(0.08);
    g.updateMatrixWorld(true);
    const all = new THREE.Box3();
    for (const o of sats) all.expandByObject(o.line);
    const near = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1).multiplyScalar(it.radius * 3.4));
    return {
      box: () => all.clone(),
      tour(t: TourApi) {
        const dir = new THREE.Vector3(0.7, -1, 0.55);
        const scale = (on: number) =>
          sats.forEach((o) => {
            o.label.scale.copy(o.label.userData.base).multiplyScalar(on);
            o.label.position.z = 2.2 * on;
          });
        const secs = [...panel.querySelectorAll<HTMLElement>('section')];
        const focus = (ks: number[]) => secs.forEach((s, i) => s.classList.toggle('pb-on', ks.includes(i)));
        t.step({
          dur: 6.5,
          move: 0.1,
          shot: () => t.frame(all, dir, 1.05),
          enter: () => {
            t.heading(it.title, it.description);
            t.prompt('Propagate every orbit twice: Kepler, and numerical integration');
            focus(secs.map((_, i) => i));
            for (const tr of transfers) tr.l.visible = false;
          },
          update: (k) => setTime(0.3 * k),
        });
        t.step({
          dur: 6,
          move: 3,
          shot: () => t.frame(near, new THREE.Vector3(0.9, -0.6, 0.45), 1.1),
          enter: () => {
            t.heading('Low orbits', 'Space station and imager: 93 and 99 minutes a turn, both checked two ways');
            t.prompt('');
            scale(0.2);
            focus([0, 1]);
          },
          update: (k) => setTime(0.3 + 0.12 * k),
        });
        t.step({
          dur: 6,
          move: 2.6,
          shot: () => t.frame(all, new THREE.Vector3(0.15, -0.35, 1), 1.0),
          enter: () => {
            scale(1);
            focus([secs.length - 1, sats.length - 1]);
            for (const tr of transfers) tr.l.visible = true;
            const tr = it.transfers[0];
            if (tr) t.heading(tr.name, `Two burns, ${num(tr.dv, 4)} km/s in all, ${num(tr.tof_h, 3)} h on the way — the coast integrated to the target`);
          },
          update: (k) => {
            setTime(0.42 + 0.58 * ease(k));
            for (const tr of transfers) (tr.l.material as THREE.LineDashedMaterial).opacity = 0.9 * clamp01(k * 3);
          },
        });
        t.step({
          dur: 3.6,
          shot: () => t.frame(all, dir, 1.05),
          enter: () => {
            t.heading('');
            t.card(t.checksCard(scene, 'Every orbit propagated twice'));
          },
          leave: () => t.hideCard(),
        });
        t.cleanup(() => {
          for (const tr of transfers) tr.l.visible = true;
          scale(1);
          setTime(0.08);
        });
      },
      dispose() {
        stop();
        host.removeObject(g);
        disposeTree(g);
      },
    };
  },
};
