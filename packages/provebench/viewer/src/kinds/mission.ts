import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { clamp01, ease, esc, type Kind, type KindHost, type KindView, type TourApi } from './kit.ts';
import { Plot } from './plot.ts';
import { C } from './theme.ts';

/**
 * A mission, as it happened: the goal, the plan, each step with the bot's notes, the checks it
 * produced and a curve, then the result, where every claim shows whether a check backs it.
 */

interface Step {
  title: string;
  state: 'open' | 'working' | 'done' | 'failed';
  start: number | null;
  end: number | null;
  result: string;
  notes: { t: number; text: string }[];
  checks: string[];
  refs: string[];
  plot: { x: number[]; y: number[]; xLabel?: string; yLabel?: string; title?: string } | null;
}
interface MissionJson {
  title: string;
  goal: string;
  who: string;
  summary: string;
  steps: Step[];
  claims: { text: string; check: string | null }[];
  duration: number;
}

const fmtDur = (s: number) => (s < 90 ? `${s.toFixed(0)} s` : s < 5400 ? `${(s / 60).toFixed(0)} min` : `${(s / 3600).toFixed(1)} h`);

export const missionKind: Kind = {
  key: 'mission',
  mount(host: KindHost, m: MissionJson, scene: SceneJson): KindView {
    const check = (id: string) => scene.checks.items.find((c) => c.id === id);
    const mark = (id: string | null) => {
      const c = id ? check(id) : undefined;
      if (!c)
        return `<i class="pb-mis-mark pb-mis-un" title="${id ? `Names the check “${esc(id)}”, which is not in the bundle` : 'No check backs this'}">·</i>`;
      return `<i class="pb-mis-mark ${c.ok ? 'pb-ok' : 'pb-bad'}" title="${esc(c.title)}: ${esc(c.detail ?? '')}">${c.ok ? '✓' : '✗'}</i>`;
    };
    const state = m.steps.some((s) => s.state === 'failed') ? 'failed' : m.steps.every((s) => s.state === 'done') ? 'done' : 'working';
    const checked = m.claims.filter((c) => c.check && check(c.check)?.ok).length;
    const panel = host.panel({ wide: true });
    panel.classList.add('pb-mis-panel');
    panel.innerHTML = `<h5>Mission</h5>
      <header class="pb-mis-head"><b>${esc(m.title)}</b><p>${esc(m.goal)}</p>
        <div><span class="pb-mis-who">${esc(m.who)}</span><span class="pb-mis-state pb-mis-${state}">${state === 'done' ? 'Finished' : state === 'failed' ? 'Stopped' : 'Working'}</span><span>${m.steps.length} steps${m.duration >= 1 ? ` · ${fmtDur(m.duration)}` : ''}</span></div></header>
      <ol class="pb-mis-steps">${m.steps
        .map(
          (s, i) => `<li data-i="${i}" class="pb-mis-${s.state}"><i class="pb-mis-dot"></i><div><b>${i + 1} · ${esc(s.title)}</b>
          ${s.result ? `<p class="pb-mis-res">${esc(s.result)} ${s.checks.map((c) => mark(c)).join('')}</p>` : ''}
          ${s.notes.length ? `<ul class="pb-mis-notes">${s.notes.map((n) => `<li>${esc(n.text)}</li>`).join('')}</ul>` : ''}
          ${s.plot ? `<div class="pb-mis-plot"></div>` : ''}</div></li>`,
        )
        .join('')}</ol>
      <section class="pb-mis-result"><b>Result</b><p>${esc(m.summary)}</p>
        <ul>${m.claims.map((c) => `<li>${mark(c.check)}<span>${esc(c.text)}</span>${c.check ? '' : '<em>Reported, not checked</em>'}</li>`).join('')}</ul>
        <div class="pb-mis-tally">${checked} of ${m.claims.length} claims backed by a passing check</div></section>`;
    const lis = [...panel.querySelectorAll<HTMLElement>('.pb-mis-steps > li')];
    const plots = new Map<number, Plot>();
    m.steps.forEach((s, i) => {
      if (!s.plot) return;
      const el = lis[i].querySelector<HTMLElement>('.pb-mis-plot')!;
      const p = new Plot(el, { xLabel: s.plot.xLabel, yLabel: s.plot.yLabel, title: s.plot.title });
      p.set([{ name: s.plot.title ?? '', x: s.plot.x, y: s.plot.y, color: C().a, width: 2.2 }]);
      plots.set(i, p);
      el.style.display = 'none';
    });
    const open = (i: number | null) => {
      lis.forEach((li, k) => {
        li.classList.toggle('pb-on', k === i);
        const el = li.querySelector<HTMLElement>('.pb-mis-plot');
        if (el) el.style.display = k === i ? '' : 'none';
      });
      if (i !== null) lis[i].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    lis.forEach((li, i) => {
      li.addEventListener('click', () => open(li.classList.contains('pb-on') ? null : i));
      li.addEventListener('mouseenter', () => m.steps[i].refs.length && host.highlight?.(m.steps[i].refs));
      li.addEventListener('mouseleave', () => host.clearHighlight?.());
    });
    const result = panel.querySelector<HTMLElement>('.pb-mis-result')!;

    return {
      box: () => null,
      tour(t: TourApi) {
        const all = () => host.partsBox?.() ?? new THREE.Box3();
        const dir = new THREE.Vector3(1, -1.2, 0.9);
        const has3d = () => !all().isEmpty();
        const shot = (k = 1.5) => (has3d() ? t.frame(all(), dir, k) : t.stay());
        // Steps show as the tour reaches them: open until visited.
        const reveal = (upto: number) =>
          lis.forEach((li, k) => {
            li.classList.toggle('pb-mis-hidden', k > upto);
            li.classList.toggle('pb-mis-pending', k === upto + 1);
          });
        t.step({
          dur: 5,
          move: 0.1,
          shot: () => shot(1.6),
          enter: () => {
            reveal(-1);
            result.classList.add('pb-mis-hidden');
            open(null);
            t.heading(m.title, `${m.who} · ${m.steps.length} steps planned`);
            t.prompt(m.goal);
          },
        });
        m.steps.forEach((s, i) => {
          t.step({
            dur: s.plot ? 5.4 : 4,
            move: 1.8,
            shot: () => (s.refs.length && host.partsBox ? t.frame(host.partsBox(s.refs), dir, 1.4) : shot(1.5)),
            enter: () => {
              reveal(i);
              open(i);
              if (s.refs.length) host.highlight?.(s.refs);
              else host.clearHighlight?.();
              t.prompt('');
              t.heading(`${i + 1} · ${s.title}`, s.result);
              plots.get(i)?.reveal(0);
            },
            update: (k) => plots.get(i)?.reveal(ease(clamp01((k - 0.15) / 0.6))),
            leave: () => host.clearHighlight?.(),
          });
        });
        t.step({
          dur: 6,
          move: 1.6,
          shot: () => shot(1.5),
          enter: () => {
            open(null);
            result.classList.remove('pb-mis-hidden');
            result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            t.heading('');
            const rows = m.claims
              .map((c) => `<li>${mark(c.check)}<span>${esc(c.text)}</span>${c.check ? '' : '<em>Reported, not checked</em>'}</li>`)
              .join('');
            t.card(`<div class="pb-kc pb-mis-card"><b>Result</b><p>${esc(m.summary)}</p><ul>${rows}</ul>
              <div class="pb-mis-tally">${checked} of ${m.claims.length} claims backed by a passing check · ${scene.checks.summary.passed} checks passed, ${scene.checks.summary.failed} failed</div></div>`);
          },
          leave: () => t.hideCard(),
        });
        t.cleanup(() => {
          reveal(lis.length);
          result.classList.remove('pb-mis-hidden');
          open(null);
          host.clearHighlight?.();
        });
      },
      dispose() {
        plots.forEach((p) => p.dispose());
      },
    };
  },
};
