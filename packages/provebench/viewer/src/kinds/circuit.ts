import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { clamp01, ease, esc, num, type Kind, type KindHost, type KindView, type TourApi } from './kit.ts';
import { Plot, type Mark, type Series } from './plot.ts';
import { C } from './theme.ts';

/**
 * Circuits: the schematic, drawn as a ladder from the netlist, the frequency response and the
 * step response — the bench's own solution as a line, ngspice's as points on it.
 */

interface Part {
  kind: 'R' | 'C' | 'L' | 'V' | 'I';
  name: string;
  a: string;
  b: string;
  value: number;
  label: string;
  ac?: number;
  pulse?: number[] | null;
}

interface Item {
  id: string;
  title: string;
  description: string;
  nodes: string[];
  parts: Part[];
  ac: { node: string; f: number[]; db: number[]; phase: number[]; spice?: { f: number[]; db: number[] }; cutoff?: number; gap_db?: number }[];
  tran: { node: string; t: number[]; v: number[]; spice?: { t: number[]; v: number[] }; gap_v?: number }[];
  facts: { label: string; value: string; check: string | null }[];
}

const SP = 150;
const TOP = 70;
const GND = 230;

/** A two-terminal symbol from (x1,y1) to (x2,y2): leads, then the body in the middle 40 px. */
function symbol(p: Part, x1: number, y1: number, x2: number, y2: number): string {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const ang = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
  const body = 44;
  const l = (len - body) / 2;
  let s = `<line x1="0" y1="0" x2="${l}" y2="0"/><line x1="${l + body}" y1="0" x2="${len}" y2="0"/>`;
  const m = l + body / 2;
  switch (p.kind) {
    case 'R': {
      const pts = [[l, 0]];
      for (let i = 0; i < 6; i++) pts.push([l + (i + 0.5) * (body / 6), i % 2 ? 7 : -7]);
      pts.push([l + body, 0]);
      s += `<polyline points="${pts.map((q) => q.join(',')).join(' ')}" fill="none"/>`;
      break;
    }
    case 'C':
      s = `<line x1="0" y1="0" x2="${m - 5}" y2="0"/><line x1="${m + 5}" y1="0" x2="${len}" y2="0"/>
        <line x1="${m - 5}" y1="-13" x2="${m - 5}" y2="13" stroke-width="3"/><line x1="${m + 5}" y1="-13" x2="${m + 5}" y2="13" stroke-width="3"/>`;
      break;
    case 'L': {
      let d = `M${l} 0`;
      for (let i = 0; i < 4; i++) d += ` a${body / 8} ${body / 8} 0 0 1 ${body / 4} 0`;
      s += `<path d="${d}" fill="none"/>`;
      break;
    }
    case 'V':
    case 'I':
      s += `<circle cx="${m}" cy="0" r="17" style="fill:var(--pb-surface)"/>`;
      s +=
        p.kind === 'V'
          ? `<text x="${m + 9}" y="5" transform="rotate(${-ang} ${m + 9} 0)" class="pb-sch-pm">+</text><text x="${m - 9}" y="5" transform="rotate(${-ang} ${m - 9} 0)" class="pb-sch-pm">−</text>`
          : `<path d="M${m - 9} 0 L${m + 9} 0 M${m + 3} -5 L${m + 9} 0 L${m + 3} 5" fill="none"/>`;
      if (p.pulse) s += `<path d="M${m - 7} 9 h5 v-10 h9" fill="none" stroke-width="1.2" transform="rotate(${-ang} ${m} 0)" opacity="0.7"/>`;
      break;
  }
  // The label stays upright, beside the body.
  const vertical = Math.abs(Math.abs(ang) - 90) < 1;
  const text = p.pulse ? `step ${num(p.pulse[0], 3)}→${num(p.pulse[1], 3)} V` : p.kind === 'V' && p.ac && !p.value ? `AC ${num(p.ac, 3)} V` : p.label;
  const lx = vertical ? m : m;
  const ly = vertical ? 0 : -18;
  const label = `<g transform="rotate(${-ang} ${lx} ${ly})"><text x="${lx + (vertical ? 24 : 0)}" y="${ly + (vertical ? -3 : 0)}" class="pb-sch-name" text-anchor="${vertical ? 'start' : 'middle'}">${esc(p.name)}</text>
    <text x="${lx + (vertical ? 24 : 0)}" y="${ly + (vertical ? 13 : 14)}" class="pb-sch-val" text-anchor="${vertical ? 'start' : 'middle'}" ${vertical ? '' : `dy="${-30}"`}>${esc(text)}</text></g>`;
  return `<g class="pb-sch-part" data-part="${esc(p.name)}" transform="translate(${x1} ${y1}) rotate(${ang})">${s}${label}</g>`;
}

/** The netlist as a ladder: nodes along the top, ground along the bottom. */
function schematic(item: Item): { svg: string; w: number; h: number } {
  const xs = new Map<string, number>();
  item.nodes.forEach((n, i) => xs.set(n, 60 + i * SP));
  const shuntCount = new Map<string, number>();
  const parts: string[] = [];
  const wires: string[] = [];
  let gx0 = Infinity;
  let gx1 = -Infinity;
  for (const p of item.parts) {
    const ga = p.a === '0';
    const gb = p.b === '0';
    if (ga || gb) {
      const n = ga ? p.b : p.a;
      const k = shuntCount.get(n) ?? 0;
      shuntCount.set(n, k + 1);
      const x = xs.get(n)! + k * 100;
      if (k) wires.push(`<line x1="${xs.get(n)}" y1="${TOP}" x2="${x}" y2="${TOP}"/>`);
      // Sources point up (+ at the node), the rest hang down.
      if (p.kind === 'V' || p.kind === 'I') parts.push(symbol(p, x, ga ? TOP : GND, x, ga ? GND : TOP).replace('rotate(', 'rotate('));
      else parts.push(symbol(p, x, TOP, x, GND));
      gx0 = Math.min(gx0, x);
      gx1 = Math.max(gx1, x);
    } else {
      const xa = xs.get(p.a)!;
      const xb = xs.get(p.b)!;
      const gap = Math.abs(xa - xb) / SP;
      if (gap <= 1.01) parts.push(symbol(p, Math.min(xa, xb), TOP, Math.max(xa, xb), TOP));
      else {
        const y = TOP - 46 * Math.ceil(gap - 1);
        wires.push(`<polyline points="${xa},${TOP} ${xa},${y}" fill="none"/><polyline points="${xb},${TOP} ${xb},${y}" fill="none"/>`);
        parts.push(symbol(p, Math.min(xa, xb), y, Math.max(xa, xb), y));
      }
    }
  }
  const w = Math.max(...[...xs.values()].map((x) => x + 100 * Math.max(0, (shuntCount.get([...xs].find(([, v]) => v === x)?.[0] ?? '') ?? 1) - 1))) + 70;
  if (gx0 < gx1) {
    wires.push(`<line x1="${gx0}" y1="${GND}" x2="${gx1}" y2="${GND}"/>`);
    const gx = (gx0 + gx1) / 2;
    wires.push(`<path d="M${gx} ${GND} v12 M${gx - 14} ${GND + 12} h28 M${gx - 9} ${GND + 17} h18 M${gx - 4} ${GND + 22} h8" fill="none"/>`);
  }
  const dots = item.nodes
    .map((n) => `<circle cx="${xs.get(n)}" cy="${TOP}" r="3.5" class="pb-sch-dot"/><text x="${xs.get(n)! + 7}" y="${TOP + 18}" class="pb-sch-node" text-anchor="start">${esc(n)}</text>`)
    .join('');
  return { svg: `<g class="pb-sch-wires">${wires.join('')}</g>${parts.join('')}${dots}`, w, h: GND + 40 };
}

export const circuitKind: Kind = {
  key: 'circuit',
  dark: true,
  mount(host: KindHost, data: { items: Item[] }, scene: SceneJson): KindView {
    const panel = host.panel({ full: true });
    panel.classList.add('pb-cir-panel');
    const status = (id: string | null) => {
      if (!id) return '';
      const c = scene.checks.items.find((i) => i.id === id);
      return c ? `<i class="${c.ok ? 'pb-ok' : 'pb-bad'}" title="${esc(c.method)}">${c.ok ? '✓' : '✗'}</i>` : '';
    };
    const checkOk = (prefix: string) => {
      const c = scene.checks.items.filter((i) => i.id.startsWith(prefix));
      return c.length ? c.every((i) => i.ok) : null;
    };
    panel.innerHTML = `<nav class="pb-cir-tabs">${data.items.map((it, i) => `<button data-i="${i}">${esc(it.title)}</button>`).join('')}</nav>
      <div class="pb-cir-body">
        <div class="pb-cir-left"><div class="pb-cir-title"></div><svg class="pb-cir-sch"></svg><dl class="pb-cir-facts"></dl></div>
        <div class="pb-cir-right"><div class="pb-cir-plot" data-p="ac"></div><div class="pb-cir-plot" data-p="tran"></div></div>
      </div>`;
    const sch = panel.querySelector<SVGSVGElement>('.pb-cir-sch')!;
    const acPlot = new Plot(panel.querySelector<HTMLElement>('[data-p="ac"]')!, { xLog: true, xLabel: 'frequency (Hz)', yLabel: 'gain (dB)', title: 'Frequency response' });
    const trPlot = new Plot(panel.querySelector<HTMLElement>('[data-p="tran"]')!, { xLabel: 'time (s)', yLabel: 'volts', title: 'Step response' });
    let cur = -1;
    const show = (i: number) => {
      cur = i;
      const it = data.items[i];
      panel.querySelectorAll('.pb-cir-tabs button').forEach((b, k) => b.classList.toggle('pb-on', k === i));
      panel.querySelector('.pb-cir-title')!.innerHTML = `<b>${esc(it.title)}</b><span>${esc(it.description)}</span>`;
      const s = schematic(it);
      sch.setAttribute('viewBox', `0 0 ${s.w} ${s.h}`);
      sch.innerHTML = s.svg;
      const ac = it.ac[0];
      const tr = it.tran[0];
      const facts = [
        ...it.facts.map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(f.value)} ${status(f.check)}</dd>`),
        ac?.gap_db != null ? `<dt>Bench vs ngspice, gain</dt><dd>Δ ${num(ac.gap_db, 2)} dB ${status(`${it.id}_ac_${ac.node}`)}</dd>` : '',
        tr?.gap_v != null ? `<dt>Bench vs ngspice, step</dt><dd>Δ ${num(tr.gap_v, 2)} V ${status(`${it.id}_tran_${tr.node}`)}</dd>` : '',
        `<dt>Operating point</dt><dd>${checkOk(`${it.id}_op`) === false ? '✗' : ''} ${status(`${it.id}_op`)}</dd>`,
      ];
      panel.querySelector('.pb-cir-facts')!.innerHTML = facts.join('');
      if (ac) {
        const series: Series[] = [{ name: 'bench (MNA)', x: ac.f, y: ac.db, color: C().a, width: 2.4 }];
        if (ac.spice) {
          const step = Math.max(1, Math.round(ac.spice.f.length / 40));
          series.push({ name: 'ngspice', x: ac.spice.f.filter((_, k) => k % step === 0), y: ac.spice.db.filter((_, k) => k % step === 0), color: C().b, kind: 'scatter' });
        }
        const marks: Mark[] = ac.cutoff ? [{ x: ac.cutoff, label: `−3 dB at ${num(ac.cutoff, 5)} Hz` }] : [];
        const lo = Math.max(Math.min(...ac.db), Math.max(...ac.db) - 90);
        acPlot.set(series, marks);
        (acPlot as any).opts.yRange = [lo, Math.max(...ac.db) + 3];
        acPlot.set(series, marks);
      }
      if (tr) {
        const series: Series[] = [{ name: 'bench (trapezoidal)', x: tr.t, y: tr.v, color: C().c, width: 2.4 }];
        if (tr.spice) {
          const step = Math.max(1, Math.round(tr.spice.t.length / 50));
          series.push({ name: 'ngspice', x: tr.spice.t.filter((_, k) => k % step === 0), y: tr.spice.v.filter((_, k) => k % step === 0), color: C().b, kind: 'scatter' });
        }
        trPlot.set(series);
      }
    };
    panel.querySelectorAll<HTMLButtonElement>('.pb-cir-tabs button').forEach((b) => b.addEventListener('click', () => show(Number(b.dataset.i))));
    show(0);

    const drawIn = (k: number) => {
      const els = [...sch.querySelectorAll<SVGGElement>('.pb-sch-part, .pb-sch-wires, .pb-sch-dot, .pb-sch-node')];
      els.forEach((e, i) => (e.style.opacity = String(clamp01(k * (els.length + 2) - i))));
    };

    return {
      box: () => null,
      tour(t: TourApi) {
        data.items.forEach((it, i) => {
          t.step({
            dur: 6.6,
            shot: () => t.stay(),
            enter: () => {
              show(i);
              t.heading(it.title, it.description);
              t.prompt(i === 0 ? `Solve the ${it.title.toLowerCase()}, then ask ngspice` : `Now the ${it.title.toLowerCase()}`);
              drawIn(0);
              acPlot.reveal(0);
              trPlot.reveal(0);
            },
            update: (k) => {
              drawIn(ease(clamp01(k / 0.3)));
              acPlot.reveal(ease(clamp01((k - 0.25) / 0.35)));
              trPlot.reveal(ease(clamp01((k - 0.55) / 0.35)));
            },
          });
        });
        t.step({
          dur: 3.8,
          shot: () => t.stay(),
          enter: () => {
            t.heading('');
            t.card(t.checksCard(scene, 'Solved twice, netlists ready for SPICE'));
          },
          leave: () => t.hideCard(),
        });
        t.cleanup(() => {
          show(Math.max(0, cur));
          drawIn(1);
          acPlot.reveal(1);
          trPlot.reveal(1);
        });
      },
      dispose() {
        acPlot.dispose();
        trPlot.dispose();
      },
    };
  },
};

void THREE;
