import { z } from 'zod';

/**
 * Parts nobody makes: a motor, a bearing, a board from a shop. They are drawn with the sizes the
 * maker gives, and screwed through the holes they really have. A hole somebody made up passes every
 * check of the sketch and fits no screw in the workshop. So the lead says of each part whether it
 * is bought, and where its sizes stand, word for word; Reality looks the words up in the page that
 * was read, or in what the person wrote, and holds the numbers in them against the sketch.
 */
const Words = z.string().trim().min(3).max(300);
export const BoughtShape = z.union([
  z.literal(false),
  z
    .object({
      /** Maker and type, as it is ordered. */
      product: z.string().trim().min(2).max(120),
      /** The page or data sheet that was read, or "person" for what the person measured and wrote. */
      source: z.string().trim().min(1).max(2000),
      size: Words,
      holes: Words.optional(),
      holes_source: z.string().trim().min(1).max(2000).optional(),
    })
    .strict(),
]);
export type Bought = z.infer<typeof BoughtShape>;

/** The text of a page the team has read, or of what the person wrote; null when nobody has. */
export type Reads = (source: string) => Promise<string | null>;

type Json = Record<string, unknown>;
interface Drawn {
  slots: (Json & { id: string })[];
  interfaces: (Json & { id: string })[];
}

/** Words as they count: no matter how a page writes ×, a decimal comma, spaces and bold type. */
export const plain = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(\d),(?=\d)/g, '$1.')
    .replace(/[×✕*]/g, 'x')
    .replace(/[^\p{L}\p{N}.]/gu, '')
    // Bold type and a times sign both end up as x: between letters and signs they say nothing.
    .replace(/x+/g, 'x');

/** The lengths a text names, in mm, each also read as inches where it speaks of them. */
export function lengths(s: string): number[] {
  const t = s.normalize('NFKC');
  const all = [...t.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => Number(m[0].replace(',', '.')));
  const by = [
    /\d\s*cm\b/i.test(t) && !/\d\s*mm\b/i.test(t) ? 10 : 1,
    ...(/\d\s*(?:"|″|in\b|inch)/i.test(t) ? [25.4] : []),
  ];
  return all.flatMap((n) => by.map((k) => n * k)).filter((n) => n > 0);
}

/** Every length a shape is drawn with. */
function drawnWith(shape: unknown): number[] {
  if (!shape || typeof shape !== 'object') return [];
  const s = shape as Json;
  const own = ['d', 'h', 'd1', 'd2', 'bore']
    .map((k) => s[k])
    .concat(Array.isArray(s.size) ? (s.size as unknown[]) : []);
  const outline = Array.isArray(s.outline) ? (s.outline as number[][]) : [];
  const wide = [0, 1].map((k) => {
    const v = outline.map((p) => Number(p?.[k]));
    return v.length ? Math.max(...v) - Math.min(...v) : 0;
  });
  return [...own, ...wide].filter((n): n is number => typeof n === 'number' && n > 0);
}

/** How far apart the screws of an interface are: along either side, straight across, on a circle. */
function spacings(i: Json): number[] {
  if (typeof i.d === 'number' && i.d > 0 && !i.points) return [i.d];
  const p = Array.isArray(i.points) ? (i.points as number[][]) : [];
  return p
    .flatMap(([x = 0, y = 0], n) =>
      p
        .slice(n + 1)
        .flatMap(([a = 0, b = 0]) => [Math.abs(a - x), Math.abs(b - y), Math.hypot(a - x, b - y)]),
    )
    .filter((x) => x > 0.5);
}

const near = (a: number[], b: number[], by: number) =>
  a.some((x) => b.some((y) => x > 0.5 && Math.abs(x - y) <= by));
const nameOf = (d: Drawn, id: string) => String(d.slots.find((s) => s.id === id)?.name ?? id);

/**
 * What is still open about the bought parts of a sketch, a line for each; none when all of it
 * stands on something that was read.
 */
export async function boughtOpen(d: Drawn, reads: Reads): Promise<string[]> {
  const divided = new Set(d.slots.map((s) => s.in).filter(Boolean));
  const built = d.slots.filter((s) => !divided.has(s.id));
  const out: string[] = [];
  const silent = built.filter((s) => s.bought === undefined);
  if (silent.length)
    out.push(
      `Say of each whether it is bought (bought: false, or product, source and its sizes word for word): ${silent.map((s) => s.id).join(', ')}.`,
    );
  const pages = new Map<string, string | null>();
  const says = async (source: string, words: string): Promise<string> => {
    if (!pages.has(source)) {
      const text = await reads(source);
      pages.set(source, text === null ? null : plain(text));
    }
    const page = pages.get(source);
    const who = source === 'person' ? 'what the person wrote' : source;
    if (page == null)
      return source === 'person' ? 'the person wrote nothing of it' : `nobody has read ${who} yet`;
    return page.includes(plain(words)) ? '' : `"${words}" does not stand in ${who}`;
  };
  for (const s of built) {
    if (!s.bought) continue;
    const name = `${nameOf(d, s.id)} (${s.id})`;
    const got = BoughtShape.safeParse(s.bought);
    if (!got.success || !got.data) {
      out.push(`${name}: bought is false, or {product, source, size, holes?, holes_source?}.`);
      continue;
    }
    const b = got.data;
    const no = await says(b.source, b.size);
    if (no) out.push(`${name}: its size is not looked up: ${no}.`);
    else if (!near(lengths(b.size), drawnWith(s.shape), 1))
      out.push(`${name}: it is drawn with none of the lengths its source gives ("${b.size}").`);
    const screwed = d.interfaces.filter(
      (i) =>
        i.kind === 'bolts' && Array.isArray(i.between) && (i.between as unknown[]).includes(s.id),
    );
    if (!screwed.length) continue;
    const hold =
      'Take the holes from a source, ask the person to measure them, choose a product whose maker gives them, or hold it by its body (a pocket it sits in and a clamp over it) with no screw into it.';
    if (!b.holes) {
      out.push(
        `${name}: ${screwed.map((i) => i.id).join(', ')} screws into it, but nothing says where it has holes (holes, word for word). ${hold}`,
      );
      continue;
    }
    const wrong = await says(b.holes_source ?? b.source, b.holes);
    if (wrong) {
      out.push(`${name}: its holes are not looked up: ${wrong}. ${hold}`);
      continue;
    }
    for (const i of screwed) {
      const apart = spacings(i);
      if (apart.length && !near(apart, lengths(b.holes), 0.5))
        out.push(
          `${name}: the screws of ${i.id} are ${[...new Set(apart.map((x) => +x.toFixed(1)))].slice(0, 6).join(', ')} mm apart, its source says "${b.holes}".`,
        );
    }
  }
  return out;
}
