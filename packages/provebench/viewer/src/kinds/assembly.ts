import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { clamp01, ease, esc, num, textSprite, type Kind, type KindHost, type KindView, type TourApi } from './kit.ts';
import { C, shown } from './theme.ts';

/**
 * Large assemblies, over the solids the viewer already shows: the parts list counted from the
 * model, the stages with their masses, the centre of gravity, and a tour that takes the
 * assembly apart stage by stage, cuts it open and weighs it.
 */

interface Row {
  name: string;
  material: string;
  qty: number;
  group: string;
  unit_mass: number;
  mass: number;
  parts: string[];
}
interface Item {
  id: string;
  title: string;
  description: string;
  unit: string;
  mass: number;
  cg: number[];
  cg_mesh: number[];
  parts: number;
  rows: Row[];
  stages: { name: string; groups: string[]; mass: number; cg: number[]; parts: string[]; check: string }[];
  checks: string[];
}

/** The usual centre-of-gravity symbol: a circle in four quarters, two dark, two light. */
function cgTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const q = (a0: number, fill: string) => {
    g.beginPath();
    g.moveTo(64, 64);
    g.arc(64, 64, 52, a0, a0 + Math.PI / 2);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  };
  q(0, '#111318');
  q(Math.PI / 2, '#f5f6f8');
  q(Math.PI, '#111318');
  q(1.5 * Math.PI, '#f5f6f8');
  g.lineWidth = 6;
  g.strokeStyle = '#111318';
  g.beginPath();
  g.arc(64, 64, 52, 0, Math.PI * 2);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export const assemblyKind: Kind = {
  key: 'assembly',
  mount(host: KindHost, data: { items: Item[] }, scene: SceneJson): KindView {
    const it = data.items[0];
    const groupColor = (g: string) => shown((scene as any).groups?.find?.((x: any) => x.id === g)?.color) ?? C().a;
    const size = host.partsBox?.().getSize(new THREE.Vector3()).length() ?? 1000;
    const marker = new THREE.Group();
    const sym = new THREE.Sprite(new THREE.SpriteMaterial({ map: cgTexture(), depthTest: false, transparent: true }));
    sym.scale.setScalar(size * 0.04);
    sym.renderOrder = 999;
    const lab = textSprite(`CG  z = ${num(it.cg[2], 4)} mm`, { size: size * 0.02, color: C().ink });
    (lab.material as THREE.SpriteMaterial).depthTest = false;
    lab.renderOrder = 999;
    // Beside the mark on the screen, whichever way the model is turned.
    (lab as THREE.Sprite).center.set(-0.18, 0.5);
    marker.add(sym, lab);
    marker.position.set(it.cg[0], it.cg[1], it.cg[2]);
    host.addObject(marker);

    const status = (id: string) => {
      const c = scene.checks.items.find((i) => i.id === id);
      return c ? `<i class="${c.ok ? 'pb-ok' : 'pb-bad'}" title="${esc(c.method)}: ${esc(c.detail ?? '')}">${c.ok ? '✓' : '✗'}</i>` : '';
    };
    const u = it.unit;
    const panel = host.panel({ wide: true });
    panel.classList.add('pb-asm-panel');
    const qty = it.rows.reduce((s, r) => s + r.qty, 0);
    panel.innerHTML = `<h5>Parts list, counted from the model</h5>
      <div class="pb-asm-sum"><div><b>${num(it.mass, 4)} ${u}</b><span>total mass ${status(it.checks[0])}</span></div>
      <div><b>${it.parts}</b><span>parts in ${it.rows.length} rows ${status(it.checks[2])}</span></div>
      <div><b>${num(it.cg[2], 4)} mm</b><span>centre of gravity ${status(it.checks[1])}</span></div></div>
      <div class="pb-asm-stages">${it.stages
        .map(
          (s) => `<div data-st="${esc(s.name)}"><span>${esc(s.name)}</span><i style="width:${((100 * s.mass) / it.mass).toFixed(1)}%;background:${groupColor(s.groups[0])}"></i><b>${num(s.mass, 4)} ${u} ${status(s.check)}</b></div>`,
        )
        .join('')}</div>
      <div class="pb-asm-table"><table><thead><tr><th>#</th><th>Part</th><th>Qty</th><th>Material</th><th>Mass (${u})</th></tr></thead><tbody>${it.rows
        .map(
          (r, k) => `<tr data-r="${k}"><td>${k + 1}</td><td><i style="background:${groupColor(r.group)}"></i>${esc(r.name)}</td><td>${r.qty}</td><td>${esc(r.material)}</td><td>${num(r.mass, 3)}</td></tr>`,
        )
        .join('')}</tbody><tfoot><tr><td></td><td>Total</td><td>${qty}</td><td></td><td>${num(it.mass, 4)}</td></tr></tfoot></table></div>`;
    const trs = [...panel.querySelectorAll<HTMLTableRowElement>('tbody tr')];
    trs.forEach((tr) => {
      const r = it.rows[Number(tr.dataset.r)];
      tr.addEventListener('mouseenter', () => host.highlight?.(r.parts));
      tr.addEventListener('mouseleave', () => host.clearHighlight?.());
    });
    const stEls = [...panel.querySelectorAll<HTMLElement>('.pb-asm-stages > div')];
    stEls.forEach((el, k) => {
      el.addEventListener('mouseenter', () => host.highlight?.(it.stages[k].parts, groupColor(it.stages[k].groups[0])));
      el.addEventListener('mouseleave', () => host.clearHighlight?.());
    });
    const focusRows = (parts: string[] | null) =>
      trs.forEach((tr) => tr.classList.toggle('pb-on', !!parts && it.rows[Number(tr.dataset.r)].parts.some((p) => parts.includes(p))));

    return {
      box: () => null,
      tour(t: TourApi) {
        const all = () => host.partsBox?.() ?? new THREE.Box3();
        const dir = new THREE.Vector3(1, -1.25, 0.55);
        const side = new THREE.Vector3(0.3, -1, 0.18);
        let rest: THREE.Box3 | null = null;
        t.step({
          dur: 4.2,
          move: 0.1,
          shot: () => t.frame(all(), dir, 1.15),
          enter: () => {
            rest = all();
            marker.visible = false;
            host.setExplode?.(0);
            t.heading(it.title, it.description);
            t.prompt(`Count the parts, weigh them twice, find the centre of gravity`);
          },
        });
        t.step({
          dur: 8,
          move: 3,
          shot: () => {
            host.setExplode?.(1);
            const b = all();
            host.setExplode?.(0);
            return t.frame(b, dir, 1.05);
          },
          enter: () => {
            t.heading('Taken apart, stage by stage', `${it.parts} parts in ${it.rows.length} kinds`);
            t.prompt('');
          },
          update: (k) => host.setExplode?.(ease(clamp01((k - 0.05) / 0.85))),
        });
        t.step({
          dur: 6.5,
          move: 2.6,
          shot: () => t.frame(rest ?? all(), side, 1.08),
          enter: () => t.heading('Cut open', 'Tanks with domes and ports, engines, the avionics ring'),
          update: (k) => {
            host.setExplode?.(1 - ease(clamp01(k / 0.45)));
            if (k > 0.45) host.setSection?.('y', 0.5, true);
          },
          leave: () => host.setSection?.(null),
        });
        for (const s of it.stages) {
          t.step({
            dur: 3.4,
            move: 1.6,
            shot: () => t.frame(host.partsBox?.(s.parts) ?? all(), dir, 1.6),
            enter: () => {
              host.highlight?.(s.parts, groupColor(s.groups[0]));
              focusRows(s.parts);
              stEls.forEach((el) => el.classList.toggle('pb-on', el.dataset.st === s.name));
              t.heading(s.name, `${num(s.mass, 4)} ${u}, ${num((100 * s.mass) / it.mass, 3)} % of the whole, weighed from B-rep and again from the mesh`);
            },
          });
        }
        t.step({
          dur: 4.6,
          move: 2,
          shot: () => t.frame(rest ?? all(), side, 1.05),
          enter: () => {
            host.clearHighlight?.();
            focusRows(null);
            stEls.forEach((el) => el.classList.remove('pb-on'));
            marker.visible = true;
            const gap = Math.hypot(...it.cg.map((v, i) => v - it.cg_mesh[i]));
            t.heading('Centre of gravity', `z = ${num(it.cg[2], 4)} mm from the base; B-rep and mesh ${num(gap, 2)} mm apart`);
          },
          update: (k) => sym.scale.setScalar(size * 0.04 * (1 + 0.25 * Math.sin(k * Math.PI * 3) * (1 - k))),
        });
        t.step({
          dur: 3.6,
          shot: () => t.frame(rest ?? all(), dir, 1.15),
          enter: () => {
            t.heading('');
            t.card(t.checksCard(scene, 'Counted, weighed, balanced', [`${it.id}_bom.csv`, 'model.step']));
          },
          leave: () => t.hideCard(),
        });
        t.cleanup(() => {
          host.setSection?.(null);
          host.setExplode?.(0);
          host.clearHighlight?.();
          focusRows(null);
          stEls.forEach((el) => el.classList.remove('pb-on'));
          marker.visible = true;
          sym.scale.setScalar(size * 0.04);
        });
      },
      dispose() {
        host.removeObject(marker);
        (sym.material as THREE.SpriteMaterial).map?.dispose();
        sym.material.dispose();
      },
    };
  },
};
