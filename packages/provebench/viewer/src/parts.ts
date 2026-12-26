import type { PartJson, SceneJson } from './types.ts';
import { esc } from './kinds/kit.ts';
import { shown } from './kinds/theme.ts';
import { slotStand, slotsOfParts } from './sketch.ts';

/**
 * The parts of a model as the tree they are put together in: sub-assemblies inside each other,
 * equal parts as one row with their number. A row is only made when what holds it is opened, so a
 * model of thousands of parts opens as fast as one of ten.
 */

export interface PartsHost {
  highlight(ids: string[] | null): void;
  show(ids: string[], on: boolean): void;
  shown(id: string): boolean;
  open(id: string): void;
}

/** One thing in the tree: a sub-assembly, a row of equal parts, or a part. */
interface Node {
  key: string;
  name: string;
  note: string;
  color?: string;
  ids: string[];
  kids: Node[];
  part?: string;
  up?: Node;
  el?: HTMLElement;
  filled?: boolean;
  wanted?: boolean;
}

/** Up to this many parts, everything is open from the start. */
const ALL_OPEN = 60;

const grams = (g: number) => (g >= 1e6 ? `${+(g / 1e6).toPrecision(3)} t` : g >= 1000 ? `${+(g / 1000).toPrecision(3)} kg` : `${+g.toFixed(1)} g`);

export class PartsTree {
  private byPart = new Map<string, Node>();
  private byKey = new Map<string, Node>();
  private roots: Node[];
  private selected?: HTMLElement;
  /** In a sketch: whose slot a part stands in. */
  private slots: ReturnType<typeof slotsOfParts>;

  /** `open`: what was open in the tree this one takes the place of. */
  constructor(
    root: HTMLElement,
    private scene: SceneJson,
    private host: PartsHost,
    was?: Set<string>,
  ) {
    this.slots = slotsOfParts(scene.sketch);
    this.roots = this.build();
    root.innerHTML = '';
    for (const n of this.roots) root.append(this.row(n));
    const all = scene.parts.length <= ALL_OPEN;
    const open = (n: Node, depth: number) => {
      if (n.part || (!all && depth > 0)) return;
      if (all && n.key.startsWith('=')) return;
      this.toggle(n, true);
      for (const k of n.kids) open(k, depth + 1);
    };
    if (was) for (const n of this.byKey.values()) n.wanted = was.has(n.key);
    const again = (n: Node) => {
      if (!n.wanted) return;
      this.toggle(n, true);
      n.kids.forEach(again);
    };
    for (const n of this.roots) if (was) again(n); else open(n, 0);
    root.onclick = (e) => this.click(e);
    root.onchange = (e) => this.check(e);
    root.onmouseover = (e) => {
      const n = this.at(e);
      host.highlight(n ? n.ids : null);
    };
    root.onmouseleave = () => host.highlight(null);
  }

  /** What is open now, for the tree that comes after a live change. */
  openKeys(): Set<string> {
    return new Set([...this.byKey.values()].filter((n) => n.el?.classList.contains('pb-open')).map((n) => n.key));
  }

  private build(): Node[] {
    const { groups, parts } = this.scene;
    const inGroup = new Map<string, PartJson[]>();
    for (const p of parts) {
      const list = inGroup.get(p.group);
      if (list) list.push(p);
      else inGroup.set(p.group, [p]);
    }
    const known = new Set(groups.map((g) => g.id));
    const parentOf = (g: SceneJson['groups'][number]) => (g.parent && known.has(g.parent) && g.parent !== g.id ? g.parent : undefined);
    const make = (g: SceneJson['groups'][number], seen: Set<string>): Node | null => {
      if (seen.has(g.id)) return null; // a loop: its check says so
      const way = new Set(seen).add(g.id);
      const kids = groups
        .filter((c) => parentOf(c) === g.id)
        .map((c) => make(c, way))
        .filter((n): n is Node => !!n);
      const own = this.rows(inGroup.get(g.id) ?? []);
      const all = [...kids, ...own];
      if (!all.length) return null;
      return this.keep({ key: `@${g.id}`, name: g.name, note: '', color: shown(g.color) ?? undefined, ids: all.flatMap((n) => n.ids), kids: all });
    };
    const top = groups.filter((g) => !parentOf(g)).map((g) => make(g, new Set())).filter((n): n is Node => !!n);
    // What hangs in a loop is still listed, flat.
    const listed = new Set(top.flatMap((n) => n.ids));
    const left = parts.filter((p) => !listed.has(p.id));
    return left.length ? [...top, ...this.rows(left)] : top;
  }

  /** The parts of one sub-assembly, equal ones as one row. */
  private rows(parts: PartJson[]): Node[] {
    const kinds = new Map<string, PartJson[]>();
    for (const p of parts) {
      const slot = this.slots.get(p.id);
      const key = slot ? `slot ${slot.id}` : `${p.like ?? p.id} ${p.name}`;
      const list = kinds.get(key);
      if (list) list.push(p);
      else kinds.set(key, [p]);
    }
    return [...kinds.values()].map((same) => {
      const one = (p: PartJson, name: string) =>
        this.keep({ key: p.id, name, note: `${p.material}${p.mass_g != null ? ` · ${grams(p.mass_g)}` : ''}`, ids: [p.id], kids: [], part: p.id });
      if (same.length === 1) return one(same[0], same[0].name);
      // The copies of a slot are one part to build: one row for all of them.
      const slot = this.slots.get(same[0].id);
      if (slot) {
        const n = this.keep({ key: `=${same[0].id}`, name: `${same.length} × ${slot.name}`, note: '', ids: same.map((p) => p.id), kids: [], part: same[0].id });
        for (const p of same) this.byPart.set(p.id, n);
        return n;
      }
      const mass = same.reduce((s, p) => s + (p.mass_g ?? 0), 0);
      return this.keep({
        key: `=${same[0].id}`,
        name: `${same.length} × ${same[0].name}`,
        note: `${same[0].material}${mass ? ` · ${grams(mass)}` : ''}`,
        ids: same.map((p) => p.id),
        kids: same.map((p, i) => one(p, `No. ${i + 1}`)),
      });
    });
  }

  private keep(n: Node): Node {
    for (const k of n.kids) k.up = n;
    this.byKey.set(n.key, n);
    if (n.part) this.byPart.set(n.part, n);
    return n;
  }

  private row(n: Node): HTMLElement {
    const el = document.createElement('div');
    const head = document.createElement('div');
    const group = n.key.startsWith('@');
    el.className = 'pb-node';
    head.className = group ? 'pb-ghead' : 'pb-part';
    head.dataset.node = n.key;
    if (n.part) head.dataset.part = n.part;
    head.innerHTML = `<button type="button" class="pb-fold${n.kids.length ? '' : ' pb-leaf'}" aria-label="Open or close" aria-expanded="false"></button><input type="checkbox" aria-label="Show ${esc(n.name)}">${
      n.color ? `<span class="pb-swatch" style="background:${esc(n.color)}"></span>` : ''
    }<span class="pb-nname">${esc(n.name)}</span>${
      this.slots.size ? slotStand(n.ids.flatMap((id) => this.slots.get(id) ?? []), group) : `<span class="pb-muted">${group ? n.ids.length.toLocaleString('en') : esc(n.note)}</span>`
    }`;
    el.append(head);
    n.el = el;
    this.mark(n);
    return el;
  }

  /** The tick of a row: all shown, none, or some. */
  private mark(n: Node): void {
    const box = n.el?.querySelector<HTMLInputElement>(':scope > div > input');
    if (!box) return;
    const on = n.ids.filter((id) => this.host.shown(id)).length;
    box.checked = on > 0;
    box.indeterminate = on > 0 && on < n.ids.length;
  }

  private toggle(n: Node, open: boolean): void {
    if (!n.el || !n.kids.length) return;
    if (open && !n.filled) {
      const box = document.createElement('div');
      box.className = 'pb-kids';
      for (const k of n.kids) box.append(this.row(k));
      n.el.append(box);
      n.filled = true;
    }
    n.el.classList.toggle('pb-open', open);
    n.el.querySelector('button')!.setAttribute('aria-expanded', String(open));
  }

  private at(e: Event): Node | undefined {
    const key = (e.target as HTMLElement).closest<HTMLElement>('[data-node]')?.dataset.node;
    return key === undefined ? undefined : this.byKey.get(key);
  }

  private click(e: Event): void {
    const n = this.at(e);
    if (!n || (e.target as HTMLElement).tagName === 'INPUT') return;
    if (n.part) this.host.open(n.part);
    else this.toggle(n, !n.el!.classList.contains('pb-open'));
  }

  private check(e: Event): void {
    const n = this.at(e);
    if (!n) return;
    this.host.show(n.ids, (e.target as HTMLInputElement).checked);
    for (const k of this.byKey.values()) if (k.el) this.mark(k);
  }

  /** Mark a part in the tree, opening what it lies in. */
  select(id: string | null): void {
    this.selected?.classList.remove('pb-sel');
    this.selected = undefined;
    const n = id ? this.byPart.get(id) : undefined;
    if (!n) return;
    const way: Node[] = [];
    for (let u = n.up; u; u = u.up) way.unshift(u);
    for (const u of way) this.toggle(u, true);
    this.selected = n.el!.firstElementChild as HTMLElement;
    this.selected.classList.add('pb-sel');
    this.selected.scrollIntoView({ block: 'nearest' });
  }
}
