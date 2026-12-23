import * as THREE from 'three';
import type { SceneJson } from '../types.ts';
import { clamp01, disposeTree, ease, esc, num, textSprite, type Kind, type KindHost, type KindView, type TourApi } from './kit.ts';
import { PALETTE, Plot } from './plot.ts';
import { C } from './theme.ts';

/**
 * Data: a fit with two predictors as points in 3D around their plane (residuals as sticks),
 * groups compared as bars with their points and intervals, a distribution as a histogram.
 */

interface Coef {
  name: string;
  value: number;
  se: number;
  check: string;
}
interface Regression {
  type: 'regression';
  names: string[];
  y_name: string;
  x: Record<string, number[]>;
  y: number[];
  coefs: Coef[];
  r2: number;
  r2_check: string;
  n: number;
}
interface Compare {
  type: 'compare';
  test: string;
  stat: number;
  p: number;
  p_check: string;
  alpha: number;
  significant: boolean;
  y_name: string;
  groups: { name: string; n: number; mean: number; sd: number; ci: number; values: number[] }[];
}
interface Histogram {
  type: 'histogram';
  name: string;
  counts: number[];
  edges: number[];
  mean: number;
  sd: number;
  n: number;
  checks: string[];
}
interface Ranking {
  type: 'ranking';
  question: string;
  hypothesis: string;
  supported: boolean | null;
  measures: string;
  unit: string;
  best: 'max' | 'min';
  /** Whether every number rested on two different things, and not one looked at twice. */
  independent?: boolean;
  /** The files the references were read from, as they were when they were read. */
  files?: { file: string; rows: number; sha256: string; source: string }[];
  rows: {
    name: string;
    value: number;
    err: number;
    status: string;
    why: string;
    check: string;
    models?: string[];
    independent?: boolean;
    methods?: string[];
    refs: { kind: string; value: number; err: number; agrees: boolean; source: string }[];
  }[];
}
type View = Regression | Compare | Histogram | Ranking;
interface Item {
  id: string;
  title: string;
  description: string;
  views: View[];
}

const S = 10;

function buildRegression(r: Regression): { group: THREE.Group; play(k: number): void } | null {
  if (r.names.length !== 2) return null;
  const g = new THREE.Group();
  const [xa, xb] = r.names.map((n) => r.x[n]);
  const rng = (v: number[]) => [Math.min(...v), Math.max(...v)];
  const [a0, a1] = rng(xa);
  const [b0, b1] = rng(xb);
  const [y0, y1] = rng(r.y);
  const fx = (v: number) => ((v - a0) / (a1 - a0 || 1)) * S;
  const fy = (v: number) => ((v - b0) / (b1 - b0 || 1)) * S;
  const fz = (v: number) => ((v - y0) / (y1 - y0 || 1)) * S * 0.6;
  const [c0, c1, c2] = r.coefs.map((c) => c.value);
  const pred = (a: number, b: number) => c0 + c1 * a + c2 * b;
  // The fitted plane, as a grid over the data's range.
  const plane = new THREE.PlaneGeometry(S, S, 12, 12);
  const pos = plane.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const u = (pos.getX(i) + S / 2) / S;
    const v = (pos.getY(i) + S / 2) / S;
    pos.setXYZ(i, u * S, v * S, fz(pred(a0 + u * (a1 - a0), b0 + v * (b1 - b0))));
  }
  plane.computeVertexNormals();
  const pm = new THREE.MeshStandardMaterial({ color: C().a, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false });
  const planeMesh = new THREE.Mesh(plane, pm);
  const wire = new THREE.LineSegments(new THREE.WireframeGeometry(plane), new THREE.LineBasicMaterial({ color: C().a, transparent: true, opacity: 0.35 }));
  g.add(planeMesh, wire);
  const sph = new THREE.SphereGeometry(0.16, 16, 12);
  const dots: THREE.Mesh[] = [];
  const sticks: THREE.Line[] = [];
  for (let i = 0; i < r.y.length; i++) {
    const above = r.y[i] >= pred(xa[i], xb[i]);
    const m = new THREE.Mesh(sph, new THREE.MeshStandardMaterial({ color: above ? C().b : C().e, roughness: 0.4 }));
    m.position.set(fx(xa[i]), fy(xb[i]), fz(r.y[i]));
    g.add(m);
    dots.push(m);
    const l = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([m.position.clone(), new THREE.Vector3(fx(xa[i]), fy(xb[i]), fz(pred(xa[i], xb[i])))]),
      new THREE.LineBasicMaterial({ color: above ? C().b : C().e, transparent: true, opacity: 0.7 }),
    );
    g.add(l);
    sticks.push(l);
  }
  // Axes with their names.
  const ax = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(S, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, S, 0),
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, S * 0.6),
    ]),
    new THREE.LineBasicMaterial({ color: C().muted }),
  );
  g.add(ax);
  const lab = (t: string, p: THREE.Vector3) => {
    const s = textSprite(t, { size: 0.55, color: C().text2 });
    s.position.copy(p);
    g.add(s);
  };
  lab(r.names[0], new THREE.Vector3(S / 2, -1.1, 0));
  lab(r.names[1], new THREE.Vector3(S + 1.6, S / 2, 0));
  lab(r.y_name, new THREE.Vector3(-0.6, -0.6, S * 0.6 + 0.6));
  return {
    group: g,
    play(k) {
      const n = dots.length;
      dots.forEach((d, i) => d.scale.setScalar(ease(clamp01(k * 2.2 - (i / n) * 1.2))));
      const pk = ease(clamp01((k - 0.45) / 0.3));
      pm.opacity = 0.28 * pk;
      (wire.material as THREE.LineBasicMaterial).opacity = 0.35 * pk;
      const sk = clamp01((k - 0.7) / 0.25);
      sticks.forEach((s) => ((s.material as THREE.LineBasicMaterial).opacity = 0.7 * sk));
    },
  };
}

export const dataKind: Kind = {
  key: 'data',
  dark: true,
  mount(host: KindHost, data: { items: Item[] }, scene: SceneJson): KindView {
    const groups: THREE.Group[] = [];
    const players: ((k: number) => void)[] = [];
    let x = 0;
    for (const it of data.items)
      for (const v of it.views) {
        if (v.type !== 'regression') continue;
        const r = buildRegression(v);
        if (!r) continue;
        r.group.position.x = x;
        x += S + 4;
        host.addObject(r.group);
        groups.push(r.group);
        players.push(r.play);
        r.play(1);
      }
    const status = (id: string | null) => {
      if (!id) return '';
      const c = scene.checks.items.find((i) => i.id === id);
      return c ? `<i class="${c.ok ? 'pb-ok' : 'pb-bad'}" title="${esc(c.method)}">${c.ok ? '✓' : '✗'}</i>` : '';
    };
    const panel = host.panel({ wide: true });
    panel.classList.add('pb-sim-panel', 'pb-data-panel');
    const blocks: string[] = [];
    data.items.forEach((it) =>
      it.views.forEach((v, j) => {
        const key = `${it.id}-${j}`;
        if (v.type === 'regression')
          blocks.push(`<section data-v="${key}" data-t="regression"><header><b>${esc(it.title)}: fit</b></header><p>${esc(v.y_name)} = ${v.coefs
            .map((c, i) => (i ? `${c.value >= 0 ? '+' : '−'} ${num(Math.abs(c.value), 4)} · ${esc(c.name)}` : num(c.value, 4)))
            .join(' ')}</p><dl>${v.coefs.map((c) => `<dt>${esc(c.name)}</dt><dd>${num(c.value, 4)} ± ${num(c.se, 2)} ${status(c.check)}</dd>`).join('')}
            <dt>R² · n</dt><dd>${v.r2.toFixed(4)} · ${v.n} ${status(v.r2_check)}</dd></dl>${v.names.length === 1 ? '<div class="pb-sim-plot"></div>' : ''}</section>`);
        else if (v.type === 'compare')
          blocks.push(`<section data-v="${key}" data-t="compare"><header><b>${esc(it.title)}: ${esc(v.test)}</b></header>
            <p>${v.significant ? `The groups differ (p = ${num(v.p, 3)} < ${v.alpha}).` : `No difference shown (p = ${num(v.p, 3)} ≥ ${v.alpha}).`}</p>
            <dl><dt>${v.test.includes('ANOVA') ? 'F' : 't'} · p</dt><dd>${num(v.stat, 4)} · ${num(v.p, 3)} ${status(v.p_check)}</dd></dl><div class="pb-sim-plot"></div></section>`);
        else if (v.type === 'ranking') {
          const lead = v.rows[0];
          const said =
            v.supported === null
              ? 'The guess was written in words only, so the bench does not judge it.'
              : v.supported
                ? 'The guess held.'
                : 'The guess did not hold.';
          blocks.push(`<section data-v="${key}" data-t="ranking"><header><b>${esc(v.question)}</b></header>
            <p>${esc(lead.name)} ${v.best === 'max' ? 'leads' : 'is lowest'} at ${num(lead.value, 5)} ± ${num(lead.err, 2)} ${esc(v.unit)}. ${esc(said)}</p>
            ${v.independent === false ? '<p class="pb-rank-warn">Both numbers of at least one variant rest on the same model, or name none. Two searches of one model find the same answer and the same mistake, so nothing here can be a candidate.</p>' : ''}
            <table class="pb-rank"><tbody>${v.rows
              .map(
                (r) =>
                  `<tr><th>${esc(r.name)}</th><td class="pb-rank-n">${num(r.value, 5)} ± ${num(r.err, 2)}</td>
                    <td>${status(r.check)}</td><td class="pb-rank-s" title="${esc(r.why)}${(r.models ?? []).length === 2 ? ` · ${esc((r.models ?? []).join(' vs '))}` : ''}">${esc(r.status)}</td>
                    <td class="pb-rank-r">${r.refs
                      .map(
                        (c) =>
                          `<span title="${esc(c.source)}">${c.kind === 'literature' ? 'published' : 'measured'} ${num(c.value, 5)} <i class="${c.agrees ? 'pb-ok' : 'pb-bad'}">${c.agrees ? '✓' : '✗'}</i></span>`,
                      )
                      .join('')}</td></tr>`,
              )
              .join('')}</tbody></table>
            ${(v.files ?? []).length > 0 ? `<ul class="pb-rank-files">${(v.files ?? []).map((d) => `<li title="${esc(d.source)}"><b>${esc(d.file)}</b> ${d.rows} rows · sha256 ${esc(d.sha256)}…</li>`).join('')}</ul>` : ''}
            <div class="pb-sim-plot"></div></section>`);
        } else
          blocks.push(`<section data-v="${key}" data-t="histogram"><header><b>${esc(it.title)}: ${esc(v.name)}</b></header>
            <dl><dt>mean · sd · n</dt><dd>${num(v.mean, 4)} · ${num(v.sd, 3)} · ${v.n} ${status(v.checks[0])}${status(v.checks[1])}</dd></dl><div class="pb-sim-plot"></div></section>`);
      }),
    );
    panel.innerHTML = `<h5>Statistics, computed twice</h5><div class="pb-kbody pb-sim-list" style="inset:36px 14px 12px">${blocks.join('')}</div>`;
    const plots: Plot[] = [];
    data.items.forEach((it) =>
      it.views.forEach((v, j) => {
        const el = panel.querySelector<HTMLElement>(`[data-v="${it.id}-${j}"] .pb-sim-plot`);
        if (!el) return;
        if (v.type === 'compare') {
          const p = new Plot(el, { categories: v.groups.map((g) => g.name), yLabel: v.y_name });
          const pts = v.groups.flatMap((g, i) => g.values.map((y, k) => [i + ((k % 7) - 3) * 0.045, y]));
          p.set([
            { name: 'mean', x: v.groups.map((_, i) => i), y: v.groups.map((g) => g.mean), kind: 'bar', color: C().bar },
            { name: 'coupons', x: pts.map((q) => q[0]), y: pts.map((q) => q[1]), kind: 'scatter', color: C().b },
            ...v.groups.map((g, i) => ({ name: '', x: [i, i], y: [g.mean - g.ci, g.mean + g.ci], color: C().cursor, width: 2.4 })),
          ]);
          (p as any).opts.legend = false;
          (p as any).opts.yRange = [Math.min(...pts.map((q) => q[1])) - 2, Math.max(...pts.map((q) => q[1])) + 2];
          p.set((p as any).series, []);
          plots.push(p);
        } else if (v.type === 'histogram') {
          const p = new Plot(el, { xLabel: v.name, yLabel: 'count' });
          const mids = v.edges.slice(0, -1).map((e, i) => (e + v.edges[i + 1]) / 2);
          const w = v.edges[1] - v.edges[0];
          const xs = Array.from({ length: 120 }, (_, i) => v.edges[0] + (i / 119) * (v.edges[v.edges.length - 1] - v.edges[0]));
          p.set(
            [
              { name: 'count', x: mids, y: v.counts, kind: 'bar', color: PALETTE[2] },
              { name: 'normal, same mean and sd', x: xs, y: xs.map((t) => ((v.n * w) / (v.sd * Math.sqrt(2 * Math.PI))) * Math.exp(-((t - v.mean) ** 2) / (2 * v.sd * v.sd))), color: '#ff7b8a', width: 2 },
            ],
            [{ x: v.mean, label: `mean ${num(v.mean, 4)}` }],
          );
          plots.push(p);
        } else if (v.type === 'ranking') {
          const p = new Plot(el, { categories: v.rows.map((r) => r.name), yLabel: `${v.measures}${v.unit ? ` (${v.unit})` : ''}` });
          const refs = v.rows.flatMap((r, i) => r.refs.map((c) => [i, c.value] as const));
          p.set([
            { name: 'computed', x: v.rows.map((_, i) => i), y: v.rows.map((r) => r.value), kind: 'bar', color: C().bar },
            ...v.rows.map((r, i) => ({ name: '', x: [i, i], y: [r.value - r.err, r.value + r.err], color: C().cursor, width: 2.4 })),
            ...(refs.length ? [{ name: 'published or measured', x: refs.map((q) => q[0]), y: refs.map((q) => q[1]), kind: 'scatter' as const, color: C().b }] : []),
          ]);
          plots.push(p);
        } else if (v.type === 'regression' && v.names.length === 1) {
          const p = new Plot(el, { xLabel: v.names[0], yLabel: v.y_name });
          const xs = v.x[v.names[0]];
          const lo = Math.min(...xs);
          const hi = Math.max(...xs);
          p.set([
            { name: 'data', x: xs, y: v.y, kind: 'scatter', color: C().b },
            { name: 'fit', x: [lo, hi], y: [lo, hi].map((t) => v.coefs[0].value + v.coefs[1].value * t), color: C().a, width: 2.4 },
          ]);
          plots.push(p);
        }
      }),
    );
    const all = new THREE.Box3();
    for (const g of groups) all.expandByObject(g);
    const sections = [...panel.querySelectorAll<HTMLElement>('section')];
    return {
      box: () => (all.isEmpty() ? null : all.clone()),
      tour(t: TourApi) {
        const dir = new THREE.Vector3(0.9, -1.2, 0.8);
        const focus = (s: HTMLElement | null) => sections.forEach((x) => x.classList.toggle('pb-on', x === s));
        t.step({ dur: 0.1, shot: () => (all.isEmpty() ? t.stay() : t.frame(all, dir, 1.3)), enter: () => players.forEach((p) => p(0)) });
        sections.forEach((s) => {
          const type = s.dataset.t;
          t.step({
            dur: type === 'regression' ? 6.4 : type === 'ranking' ? 5.2 : 4.4,
            move: 2.4,
            shot: () => {
              if (all.isEmpty()) return t.stay();
              const f = t.frame(all, dir, 1.3);
              const c = all.getCenter(new THREE.Vector3());
              f.pos.sub(c).applyAxisAngle(new THREE.Vector3(0, 0, 1), type === 'regression' ? -0.35 : 0.25).add(c);
              return f;
            },
            enter: () => {
              focus(s);
              t.heading(s.querySelector('header b')?.textContent ?? '', s.querySelector('p')?.textContent ?? '');
              t.prompt(type === 'regression' ? 'Fit strength to temperature and time' : type === 'compare' ? 'Do the suppliers differ?' : 'How is the roughness spread?');
              plots.forEach((p) => p.reveal(0));
            },
            update: (k) => {
              if (type === 'regression') players.forEach((p) => p(clamp01(k / 0.85)));
              plots.forEach((p) => p.reveal(ease(clamp01((k - 0.1) / 0.6))));
            },
          });
        });
        t.step({
          dur: 3.6,
          shot: () => (all.isEmpty() ? t.stay() : t.frame(all, dir, 1.2)),
          enter: () => {
            t.heading('');
            t.card(t.checksCard(scene, 'Statistics checked, data ready'));
          },
          leave: () => t.hideCard(),
        });
        t.cleanup(() => {
          focus(null);
          players.forEach((p) => p(1));
          plots.forEach((p) => p.reveal(1));
        });
      },
      dispose() {
        plots.forEach((p) => p.dispose());
        for (const g of groups) {
          host.removeObject(g);
          disposeTree(g);
        }
      },
    };
  },
};
