import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { clamp01, disposeTree, esc, num, textSprite, type Kind, type KindHost, type KindView, type TourApi } from './kit.ts';
import { Plot } from './plot.ts';
import { C } from './theme.ts';

/**
 * Quantum circuits: one Bloch sphere per qubit (the arrow shrinks as the qubit entangles), the
 * circuit diagram with the gate now applied, and the probabilities of every outcome.
 */

interface Step {
  label: string;
  probs: number[];
  bloch: number[][];
  purity: number[];
}
interface Item {
  id: string;
  title: string;
  description: string;
  n: number;
  gates: { name: string; q: number[]; param: number | null }[];
  steps: Step[];
  claims: { bits: string; p: number; check: string }[];
  fidelity: number;
}

const R = 1.6;

function sphere(): { g: THREE.Group; arrow: THREE.ArrowHelper; set(v: number[]): void } {
  const g = new THREE.Group();
  g.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(R, 40, 24),
      new THREE.MeshStandardMaterial({ color: C().a, transparent: true, opacity: 0.1, depthWrite: false, roughness: 0.2 }),
    ),
  );
  const ring = (rot: THREE.Euler) => {
    const c = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(Array.from({ length: 96 }, (_, i) => new THREE.Vector3(Math.cos((i / 96) * Math.PI * 2) * R, Math.sin((i / 96) * Math.PI * 2) * R, 0))),
      new THREE.LineBasicMaterial({ color: C().faint }),
    );
    c.rotation.copy(rot);
    g.add(c);
  };
  ring(new THREE.Euler(0, 0, 0));
  ring(new THREE.Euler(Math.PI / 2, 0, 0));
  ring(new THREE.Euler(0, Math.PI / 2, 0));
  const axes = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-R, 0, 0), new THREE.Vector3(R, 0, 0), new THREE.Vector3(0, -R, 0), new THREE.Vector3(0, R, 0),
      new THREE.Vector3(0, 0, -R), new THREE.Vector3(0, 0, R),
    ]),
    new THREE.LineBasicMaterial({ color: C().line }),
  );
  g.add(axes);
  for (const [t, p] of [['|0⟩', [0, 0, R + 0.4]], ['|1⟩', [0, 0, -R - 0.4]]] as const) {
    const s = textSprite(t, { size: 0.42, color: C().muted });
    s.position.set(...(p as [number, number, number]));
    g.add(s);
  }
  const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), R, C().b, 0.32, 0.2);
  g.add(arrow);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 8), new THREE.MeshBasicMaterial({ color: C().b }));
  g.add(dot);
  return {
    g,
    arrow,
    set(v) {
      const vec = new THREE.Vector3(v[0], v[1], v[2]);
      const len = vec.length();
      if (len > 1e-3) {
        arrow.visible = true;
        arrow.setDirection(vec.clone().normalize());
        arrow.setLength(Math.max(len * R, 0.35), 0.3 * Math.max(len, 0.4), 0.2 * Math.max(len, 0.4));
      } else arrow.visible = false;
      dot.position.copy(vec.multiplyScalar(R));
      // Entangled (mixed) qubit: the arrow fades with its length.
      ((arrow.line.material as THREE.LineBasicMaterial).color as THREE.Color).set(len > 0.99 ? C().b : C().d);
      (arrow.cone.material as THREE.MeshBasicMaterial).color.set(len > 0.99 ? C().b : C().d);
    },
  };
}

export const quantumKind: Kind = {
  key: 'quantum',
  dark: true,
  mount(host: KindHost, data: { items: Item[] }, scene: SceneJson): KindView {
    const rows = data.items.map((it, r) => {
      const g = new THREE.Group();
      const spheres = Array.from({ length: it.n }, (_, q) => {
        const s = sphere();
        s.g.position.set(q * (2 * R + 1.4), 0, 0);
        const l = textSprite(`q${q}`, { size: 0.5, color: C().accent });
        l.position.set(q * (2 * R + 1.4), -R - 0.9, -R);
        g.add(s.g, l);
        return s;
      });
      g.position.set(-((it.n - 1) * (2 * R + 1.4)) / 2, r * 7, 0);
      host.addObject(g);
      return { it, g, spheres, box: new THREE.Box3() };
    });
    for (const r of rows) {
      r.g.updateMatrixWorld(true);
      r.box = new THREE.Box3().setFromObject(r.g);
    }

    const status = (id: string) => {
      const c = scene.checks.items.find((i) => i.id === id);
      return c ? `<i class="${c.ok ? 'pb-ok' : 'pb-bad'}" title="${esc(c.method)}">${c.ok ? '✓' : '✗'}</i>` : '';
    };
    const panel = host.panel({ wide: true });
    panel.classList.add('pb-q-panel');
    panel.innerHTML = `<nav class="pb-cir-tabs">${data.items.map((it, i) => `<button data-i="${i}">${esc(it.title)}</button>`).join('')}</nav>
      <div class="pb-q-body"><div class="pb-cir-title"></div><svg class="pb-q-diag"></svg>
      <div class="pb-q-step"><input type="range" min="0" step="1" value="0"><span></span></div>
      <div class="pb-q-plot"></div><dl class="pb-cir-facts"></dl></div>`;
    const diag = panel.querySelector<SVGSVGElement>('.pb-q-diag')!;
    const range = panel.querySelector<HTMLInputElement>('.pb-q-step input')!;
    const stepLabel = panel.querySelector<HTMLElement>('.pb-q-step span')!;
    const plot = new Plot(panel.querySelector<HTMLElement>('.pb-q-plot')!, { yLabel: 'probability', yRange: [0, 1] });
    let cur = 0;
    const drawDiagram = (it: Item, at: number) => {
      const W = 70 + it.gates.length * 52 + 30;
      const Hh = 26 + it.n * 44;
      diag.setAttribute('viewBox', `0 0 ${Math.max(W, 300)} ${Hh}`);
      diag.setAttribute('preserveAspectRatio', 'xMinYMid meet');
      diag.style.height = `${Hh}px`;
      const y = (q: number) => 26 + q * 44;
      let s = '';
      for (let q = 0; q < it.n; q++) s += `<text x="8" y="${y(q) + 4}" class="pb-q-wire-l">q${q}</text><line x1="40" x2="${W}" y1="${y(q)}" y2="${y(q)}" class="pb-q-wire"/>`;
      it.gates.forEach((g, i) => {
        const x = 70 + i * 52;
        const on = i < at;
        const cls = `pb-q-g${on ? ' pb-q-done' : ''}${i === at - 1 ? ' pb-q-now' : ''}`;
        if (g.q.length === 2 && (g.name === 'CX' || g.name === 'CZ' || g.name === 'CP')) {
          const [c, t] = g.q;
          s += `<g class="${cls}"><line x1="${x}" x2="${x}" y1="${y(c)}" y2="${y(t)}"/><circle cx="${x}" cy="${y(c)}" r="5" class="pb-q-dotc"/>`;
          s +=
            g.name === 'CX'
              ? `<circle cx="${x}" cy="${y(t)}" r="11" class="pb-q-plus"/><line x1="${x - 11}" x2="${x + 11}" y1="${y(t)}" y2="${y(t)}"/><line x1="${x}" x2="${x}" y1="${y(t) - 11}" y2="${y(t) + 11}"/>`
              : g.name === 'CZ'
                ? `<circle cx="${x}" cy="${y(t)}" r="5" class="pb-q-dotc"/>`
                : `<rect x="${x - 17}" y="${y(t) - 13}" width="34" height="26" rx="5"/><text x="${x}" y="${y(t) + 4}">P</text>`;
          s += `</g>`;
        } else if (g.name === 'SWAP') {
          const [a, b] = g.q;
          s += `<g class="${cls}"><line x1="${x}" x2="${x}" y1="${y(a)}" y2="${y(b)}"/>${[a, b].map((q) => `<path d="M${x - 7} ${y(q) - 7} l14 14 M${x + 7} ${y(q) - 7} l-14 14"/>`).join('')}</g>`;
        } else {
          const q = g.q[0];
          s += `<g class="${cls}"><rect x="${x - 17}" y="${y(q) - 15}" width="34" height="30" rx="6"/><text x="${x}" y="${y(q) + 5}">${esc(g.name)}</text></g>`;
        }
      });
      diag.innerHTML = s;
    };
    const showStep = (k: number) => {
      const r = rows[cur];
      const it = r.it;
      const st = it.steps[Math.max(0, Math.min(it.steps.length - 1, k))];
      range.value = String(k);
      stepLabel.textContent = k === 0 ? 'start: all qubits |0⟩' : `after gate ${k} of ${it.gates.length}: ${st.label}`;
      st.bloch.forEach((v, q) => r.spheres[q].set(v));
      drawDiagram(it, k);
      const labels = st.probs.map((_, i) => i.toString(2).padStart(it.n, '0'));
      (plot as any).opts.categories = labels;
      plot.set([{ name: 'P', x: labels.map((_, i) => i), y: st.probs, kind: 'bar', color: C().a }]);
    };
    /** Between two steps: Bloch vectors interpolated (renormalised by the purity they pass through). */
    const blend = (k: number) => {
      const r = rows[cur];
      const i = Math.floor(k);
      const f = k - i;
      const A = r.it.steps[Math.min(i, r.it.steps.length - 1)];
      const B = r.it.steps[Math.min(i + 1, r.it.steps.length - 1)];
      A.bloch.forEach((a, q) => {
        const b = B.bloch[q];
        const v = new THREE.Vector3(...(a as [number, number, number])).lerp(new THREE.Vector3(...(b as [number, number, number])), f);
        const len = (1 - f) * new THREE.Vector3(...(a as [number, number, number])).length() + f * new THREE.Vector3(...(b as [number, number, number])).length();
        if (v.length() > 1e-6) v.setLength(len);
        r.spheres[q].set([v.x, v.y, v.z]);
      });
    };
    const select = (i: number) => {
      cur = i;
      const it = data.items[i];
      panel.querySelectorAll('.pb-cir-tabs button').forEach((b, k) => b.classList.toggle('pb-on', k === i));
      panel.querySelector('.pb-cir-title')!.innerHTML = `<b>${esc(it.title)}</b><span>${esc(it.description)}</span>`;
      range.max = String(it.gates.length);
      panel.querySelector('.pb-cir-facts')!.innerHTML =
        it.claims.map((c) => `<dt>P(|${esc(c.bits)}⟩)</dt><dd>${num(c.p, 4)} ${status(c.check)}</dd>`).join('') +
        `<dt>Two simulations agree</dt><dd>fidelity ${it.fidelity.toFixed(9)} ${status(`${it.id}_state`)}</dd>` +
        `<dt>Entanglement</dt><dd>${esc(scene.checks.items.find((c) => c.id === `${it.id}_purity`)?.detail ?? '')} ${status(`${it.id}_purity`)}</dd>`;
      showStep(it.gates.length);
    };
    panel.querySelectorAll<HTMLButtonElement>('.pb-cir-tabs button').forEach((b) => b.addEventListener('click', () => select(Number(b.dataset.i))));
    range.addEventListener('input', () => showStep(Number(range.value)));
    for (let i = rows.length - 1; i >= 0; i--) select(i);
    const all = new THREE.Box3();
    for (const r of rows) all.union(r.box);

    return {
      box: () => all.clone(),
      tour(t: TourApi) {
        const dir = new THREE.Vector3(0.35, -1, 0.45);
        rows.forEach((r, i) => {
          const ng = r.it.gates.length;
          t.step({
            dur: 2.4 + ng * 0.75,
            move: 1.4,
            shot: () => t.frame(r.box, dir, 1.25),
            enter: () => {
              rows.forEach((o) => (o.g.visible = o === r));
              select(i);
              showStep(0);
              t.heading(r.it.title, r.it.description);
              t.prompt(i === 0 ? `Run the ${r.it.title.toLowerCase()}, gate by gate, and again as one unitary` : `Now the ${r.it.title.toLowerCase()}`);
            },
            update: (k) => {
              const g = clamp01((k - 0.12) / 0.78) * ng;
              const whole = Math.floor(g);
              if (Number(range.value) !== whole) showStep(whole);
              blend(g);
            },
          });
        });
        t.step({
          dur: 3.6,
          move: 1.6,
          shot: () => t.frame(all, dir, 1.1),
          enter: () => {
            rows.forEach((o) => (o.g.visible = true));
            t.heading('');
            t.card(t.checksCard(scene, 'Simulated twice, circuits ready as OpenQASM'));
          },
          leave: () => t.hideCard(),
        });
        t.cleanup(() => {
          rows.forEach((o) => (o.g.visible = true));
          for (let i = rows.length - 1; i >= 0; i--) select(i);
        });
      },
      dispose() {
        plot.dispose();
        for (const r of rows) {
          host.removeObject(r.g);
          disposeTree(r.g);
        }
      },
    };
  },
};
