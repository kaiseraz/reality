import {
  KNOWLEDGE_KINDS as KINDS,
  type KnowledgeFinding,
  type KnowledgeKind,
} from '@reality/schemas';
import { SECTION, cutPage, reader, type Passage } from './passages.ts';
import { placeLink } from './values.ts';

/**
 * What a page holds for somebody who wants to build a thing, sorted by what it is good for: a
 * drawing, a file to load, a rule to keep, a formula, a figure, what went wrong for others, and how
 * it works. Told by signs in the page itself, without a model, and word for word: whoever builds on
 * a find can look it up where it stands.
 */
export interface Finding extends KnowledgeFinding {
  /** Where a drawing lies on the web; a page of a document has its number instead. */
  from?: string;
  /** What marks it on that page: its caption, or the number of an equation. */
  cut?: string;
  /** The best are kept. */
  score: number;
  /** Names the part itself, and does not only stand on a page about it. */
  own?: boolean;
}
type Kind = KnowledgeKind;

export interface ReadPage {
  url: string;
  title: string;
  text: string;
}

const DRAWN =
  /draw(ing|n to scale)|diagram|schematic|dimension|blueprint|cutaway|cross.?section|exploded|layout|geometry|assembly|wiring|pinout|circuit|cad model|section view|side view|top view|front view|technische zeichnung|zeichnung|bauplan|schaltplan|maße|abmessung|schnitt|aufbau|explosions/i;
const PLOT =
  /\b(plots?|contours?|graphs?|versus|vs|distribution|streamlines?|results?|convergence|curves?|velocity|pressure|verlauf|diagramm der)\b/i;
const PHOTO = /logo|icon|avatar|portrait|banner|photo of|flag of|sponsor|advert/i;
const CAD =
  /\.(step|stp|stl|iges|igs|dxf|dwg|f3d|f3z|fcstd|sldprt|sldasm|3mf|obj|scad|kicad_pcb)([?#]|$)/i;
const REGULATION =
  /regulation|\brules?\b|standard|directive|code of practice|requirements|specification for|reglement|regelwerk|vorschrift|verordnung|richtlinie|\b(iso|din|en|astm|iec|fia)[ -]?\d/i;
/** What a publisher says on every page about itself. */
const LEGAL = /copyright|©|creative commons|all rights reserved|licen[sc]ed under/i;
const MUST =
  /\b(must( not)?|shall( not)?|may not|not permitted|prohibited|mandatory|is required|are required|muss|müssen|darf nicht|dürfen nicht|verboten|vorgeschrieben|zulässig)\b/i;
const WRONG =
  /\b(fail(ed|ure|s|ures)?(?! to\b)|crack(ed|s|ing)?|broke|breakage|fracture|mistakes?|lessons? learned|pitfalls?|overheat(ed|ing|s)?|delaminat\w+|collapsed|burst|leak(ed|age)?|unstable|instability|flutter|stall(ed|s)?|porpoising|should have|too (weak|thin|thick|heavy|soft|small|hot)|common problem|fehler|versagen|gerissen|gebrochen|überhitz\w*|undicht)\b/i;
const MEASURE =
  /(?<![\p{L}\d])(?!(19|20)\d\ds)\d[\d.,]*(?:\s?(?:-|–|to|±|x|×)\s?\d[\d.,]*)*\s?(mm|cm|m|km|in|inch|ft|kg|g|lb|lbs|t|n|kn|nm|n·m|mpa|gpa|kpa|bar|psi|v|kv|a|ma|ah|w|kw|mw|hp|ps|kwh|mj|rpm|1\/min|°c|°f|k|°|km\/h|mph|m\/s|g\/cm³|kg\/m³|%|€|\$|l|ml|s|ms|hz|khz|mhz)(?![\p{L}\d])/iu;

const GREEK: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  Delta: 'Δ',
  epsilon: 'ε',
  eta: 'η',
  theta: 'θ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  Sigma: 'Σ',
  tau: 'τ',
  phi: 'φ',
  omega: 'ω',
  Omega: 'Ω',
  cdot: '·',
  times: '×',
  approx: '≈',
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  pm: '±',
  infty: '∞',
  sum: 'Σ',
  int: '∫',
  partial: '∂',
  quad: ' ',
  qquad: ' ',
  to: '→',
};
const HIGH: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  n: 'ⁿ',
  '-1': '⁻¹',
};

/** A formula as it is written by hand; null when it is more than a line can show. */
export function plainFormula(tex: string): string | null {
  let s = tex
    .replace(
      /\\(displaystyle|textstyle|left|right|,|;|!|:|limits|bigl?|bigr?|Bigl?|Bigr?)(?![a-z])/g,
      ' ',
    )
    .replace(
      /\\(mathrm|text|mathbf|mathit|operatorname|vec|hat|bar|dot|boldsymbol)\s*\{([^{}]*)\}/g,
      '$2',
    );
  for (let i = 0; i < 6; i++) {
    const was = s;
    s = s
      .replace(/_\s*\{([^{}]*)\}/g, (_, x: string) => `_${x.replace(/\s+/g, '')} `)
      .replace(/\^\s*\{?\s*(-1|[0-4n])\s*\}?/g, (_, x: string) => HIGH[x] ?? `^${x}`)
      .replace(/\^\s*\{([^{}]*)\}/g, '^($1)')
      .replace(
        /\\[dt]?frac\s*(?:\{([^{}]*)\}|(\d))\s*(?:\{([^{}]*)\}|(\d))/g,
        (_, a, a1, b, b1) => {
          const part = (x: string) =>
            /^[\p{L}\d_.\s²³]+$/u.test(x.trim()) && !/\s/.test(x.trim())
              ? x.trim()
              : `(${x.trim()})`;
          const [top, low] = [part(a ?? a1), part(b ?? b1)];
          return top === '1' && low === '2' ? '½ ' : `${top}/${low}`;
        },
      )
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
      .replace(
        /\\([A-Za-z]+)/g,
        (m, n: string) => GREEK[n] ?? (/^(sin|cos|tan|ln|log|exp|max|min)$/.test(n) ? n : m),
      );
    if (s === was) break;
  }
  s = s
    .replace(/[{}~]/g, ' ')
    .replace(/\s*=\s*/g, ' = ')
    .replace(/\s+/g, ' ')
    .replace(/\s*\.\s*$/, '')
    .trim();
  return /\\|&/.test(s) || s.length > 110 || !/=|≈|≤|≥/.test(s) ? null : s;
}

const TYPED = /(?:^|[\s:(])([\p{L}][\p{L}\d_]{0,8}\s?=\s?[^=\n.;|]{0,60}[·×*/^²³√][^=\n;|]{0,60})/u;
/** A line of a program, or a sentence with a stroke in it. */
const CODE = (text: string, typed: string) =>
  /\/\/|\/\*|->|[;{]\s*$|\b0x[\da-f]+|\d'[bhd]\d/i.test(text) ||
  (typed.split('=')[1]?.match(/\b\p{Ll}{4,}/gu)?.length ?? 0) > 3;
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')} …` : s;

const sentences = (text: string) => text.split(/(?<=[.!?])\s+(?=[\p{Lu}\d"„“(])/u);

/** The sentence that says it, and not the whole paragraph. */
function sentence(text: string, sign: RegExp, most = 320): string {
  const all = sentences(text);
  const at = all.findIndex((s) => sign.test(s));
  const own = all[at] ?? text;
  const next = all[at + 1];
  return clip(tidy(own.length < 90 && next ? `${own} ${next}` : own), most);
}

/** Entries of a list of sources speak of other papers, not of the thing. */
const CITED =
  /^\s*(\[\d+\]|\(\d+\)\s+\p{Lu}\.)|\bdoi[:.]|\bet al\.?,? \(?\d{4}|\bvol\. ?\d|\bpp\. ?\d/iu;
/** Something broke for a reason, and not only a driver failed to win. */
const WHY =
  /\b(because|due to|caused?( by)?|led to|as a result|resulting|therefore|too|under|during|when|since|weil|durch|wegen|da)\b/i;
/** A figure of the thing: "is 330 mm", "diameter: 330 mm". */
const GIVES =
  /(:|=|\b(is|are|was|were|be|of|to|has|weighs?|measures?|beträgt|wiegt|von))\s[^.;]{0,40}$/i;
/** "T3.16.3 Each attachment …": what a rule is called by everybody. */
const RULE_NUMBER = /^((?:Article |§ ?)?[A-Z]{0,3}\.? ?\d+(?:\.\d+)+)[.:)]?\s+(?=\p{Lu}|\[)/u;
/** Pieces of a diagram or of a formula are no name of a value. */
const named = (s: string) =>
  !/[=|]|^(fig|table|tab|note|caution|warning|tip|hinweis|achtung)\b|^\d|\b0x/i.test(s) &&
  wordCount(s.replace(/\d+/g, '')) > 0;
const wordCount = (s: string) => s.match(/[\p{L}\d]{2,}/gu)?.length ?? 0;

/**
 * What a page holds for one part of a project. `about`: the names the part goes by; `project`:
 * what gets built, because other things have wings and brakes as well.
 */
export function findings(p: ReadPage, about: readonly string[], project = ''): Finding[] {
  const names = about.map(reader);
  // All words of a name in one sentence: "front" alone is no front wing.
  const share = (s: string) =>
    s.split(/(?<=[.!?;])\s/).some((t) => names.some((n) => n.share(t) >= 0.99)) ? 1 : 0;
  const title = tidy(p.title)
    .replace(/^Microsoft Word - /i, '')
    .replace(/\.(pdf|html?|docx?)$/i, '');
  // A title that names five things is about none of them alone.
  const ofProject = reader(project);
  const own = title
    .split(/[^\p{L}\d-]+/u)
    .filter((w) => !project || ofProject.share(w) === 0)
    .join(' ');
  const least = Math.min(...about.map(wordCount));
  const ofPage = share(title) && least / (wordCount(own) || 1) >= 0.2 ? 1 : 0;
  if (!ofPage && project) {
    const begin = p.text.slice(0, 20_000).split(/(?<=[.!?])\s|\n/);
    const told = begin.filter((s) => ofProject.share(s) >= 0.6).length;
    if (ofProject.share(title) < 0.6 && told < 3) return [];
  }
  const source = tidy(title.split(/\s[|–—·»:]\s|\s-\s(?=[^-]{2,40}$)/)[0] ?? title).slice(0, 90);
  const rules = REGULATION.test(`${title} ${p.url}`);
  const out: Finding[] = [];
  const places = cutPage(p.text);
  const add = (
    kind: Kind,
    score: number,
    at: Pick<Passage, 'raw' | 'head'> | null,
    f: {
      title: string;
      text: string;
      value?: string;
      from?: string;
      cut?: string;
      page?: number;
      link?: string;
    },
  ) => {
    const page = f.page ?? (Number(/^Page (\d+)$/.exec(at?.head ?? '')?.[1]) || undefined);
    out.push({
      kind,
      score,
      title: clip(tidy(f.title), 90),
      text: f.text,
      url: p.url,
      source,
      link:
        f.link ??
        placeLink(p.url, {
          find: at?.raw.slice(0, 300) ?? '',
          value: f.value ?? '',
          ...(page ? { page } : {}),
        }),
      ...(page ? { page } : {}),
      ...(f.from ? { from: f.from } : {}),
      ...(f.cut ? { cut: f.cut } : {}),
    });
  };
  const headOf = (h: string) => (/^Page \d+$/.test(h) ? '' : h);

  // What stands on page after page is the head of the document, not something it says.
  const often = new Map<string, number>();
  for (const q of places) often.set(q.text, (often.get(q.text) ?? 0) + 1);

  /** The heading it stands under, where a document has numbers and no marks for them. */
  let section = '';

  for (const [n, q] of places.entries()) {
    if ((often.get(q.text) ?? 0) > 4) continue;
    // A word cut at the end of a line is one word.
    const text = tidy(q.text).replace(/(\p{Ll})- (?=\p{Ll})/gu, '$1');
    if (q.raw.startsWith('![') || q.text === q.head || CITED.test(text) || LEGAL.test(text))
      continue;
    // The list of what changed in a rule book names many rules and is none.
    if ((text.match(/\b[A-Z]{0,2}\d+\.\d+(\.\d+)?\b/g)?.length ?? 0) > 3 && !text.includes('='))
      continue;
    // An equation of a document is letters without order; it is kept as a picture.
    const number = /=.*(\(\d{1,3}([.-]\d{1,2})?[a-z]?\))$/.exec(text)?.[1];
    if (number && text.length < 260 && /^Page \d+$/.test(q.head)) {
      const before = tidy(
        places[n - 1]?.head === q.head ? (places[n - 1]?.text ?? '') : '',
      ).replace(/(\p{Ll})- (?=\p{Ll})/gu, '$1');
      const after = tidy(places[n + 1]?.head === q.head ? (places[n + 1]?.text ?? '') : '');
      const says = before.split(/(?<=[.!?])\s+(?=\p{Lu})/u).at(-1) ?? '';
      if (wordCount(says) > 3 && (ofPage || share(`${before} ${after}`)))
        add('formula', share(before) * 2 + ofPage - q.i / 5000, null, {
          title: /\||^where\b/.test(says) ? `Equation ${number}` : says.replace(/\s*[:,]$/, ''),
          text: `Equation ${number}. ${/\|/.test(after) ? '' : clip(after, 200)}`.trim(),
          page: Number(q.head.slice(5)),
          cut: number,
        });
      continue;
    }
    const near = share(text);
    if (SECTION.test(text)) {
      section = text.replace(/^[\d.]+\s+/, '');
      continue;
    }
    const under = Math.max(share(headOf(q.head)), headOf(q.head) ? 0 : share(section));
    // On a page about the part its places need not say its name again; elsewhere they do.
    const fits = Math.max(near, under * 0.9, ofPage * 0.7);
    if (fits < 0.45) continue;
    const base = near * 2 + under + ofPage - q.i / 5000;
    const name = headOf(q.head) || section || source;

    if (MUST.test(text) && text.length > 30 && (rules || REGULATION.test(text))) {
      // In a rule book the part is named by the rule or its heading, not by the book.
      if (!rules || Math.max(near, under) >= 0.45)
        add('rule', base + (rules ? 1.5 : 0) + (/\d/.test(text) ? 0.6 : 0), q, {
          title: RULE_NUMBER.test(text) ? `${RULE_NUMBER.exec(text)?.[1]}` : name,
          text: sentence(text.replace(RULE_NUMBER, ''), MUST),
        });
      continue;
    }
    const tex = [...text.matchAll(/\$\$?([^$]{3,300})\$\$?/g)]
      .map((m) => plainFormula(m[1] ?? ''))
      .find((f) => f !== null);
    const typed = tex ?? (text.length < 400 ? TYPED.exec(text)?.[1] : undefined);
    if (typed && /\p{L}/u.test(typed.split('=')[1] ?? '') && (tex || !CODE(text, typed))) {
      const words = tidy(text.replace(/\$[^$]*\$/g, ' ').replace(typed, ' '));
      add('formula', base + (tex ? 1 : 0), q, {
        title: clip(tidy(typed), 110),
        text: words.length > 12 ? clip(words, 220) : name,
      });
      continue;
    }
    const wrong = sentence(text, WRONG);
    if (WRONG.test(text) && WHY.test(wrong) && wrong.length > 60 && !q.key) {
      if (!ofPage && !share(wrong) && !under) continue;
      add('lesson', base + (/lesson|mistake|should have|fehler/i.test(text) ? 1.5 : 0), q, {
        title: name,
        text: wrong,
      });
      continue;
    }
    const measure = MEASURE.exec(text);
    // "320 mm | lowest point": the name stands second.
    // Only in a row, though: where one stands below the other it may be the value of the line above.
    if (measure?.index === 0 && q.key && measure[0].trim() === q.key) {
      if (!/^\s*\|/.test(text.slice(q.key.length))) continue;
      if (near + under + ofPage && named(text.slice(q.key.length + 2)))
        add('value', base + 0.5, q, {
          title: tidy(text.slice(q.key.length).replace(/^[\s:|]+/, '')),
          text: q.key,
          value: q.key,
        });
      continue;
    }
    if (measure && q.key && named(q.key) && q.text.length < 200 && near + under + ofPage >= 0.45) {
      add('value', base + 0.5, q, {
        title: q.key.replace(/^[•–*-]\s*/, ''),
        text: clip(tidy(text.slice(q.key.length).replace(/^[\s:|]+/, '')), 120),
        value: measure[0].trim(),
      });
      continue;
    }
    // In a long paragraph one sentence says it.
    const told = sentences(text).find((s) => {
      const m = MEASURE.exec(s);
      return (
        m &&
        s.length < 260 &&
        share(s) &&
        /^(\p{Lu}|\p{L}+_)/u.test(s) &&
        GIVES.test(s.slice(0, m.index))
      );
    });
    if (told) {
      add('value', base, q, {
        title: name,
        text: told,
        value: MEASURE.exec(told)?.[0].trim() ?? '',
      });
      continue;
    }
    if (
      ofPage >= 0.45 &&
      q.i < 40 &&
      text.length > 140 &&
      /\b(is|are|consists?|ist|sind|besteht)\b/.test(text)
    )
      add('basics', base + (q.i < 12 ? 1 : 0), q, { title: source, text: clip(text, 420) });
  }

  // Pictures, by what stands below them; a photo of the thing is no drawing.
  for (const m of p.text.matchAll(/^!\[([^\]\n]*)\]\((https?:[^)\s]+)\)$/gm)) {
    const said = tidy(m[1] ?? '');
    const file =
      decode(m[2] ?? '')
        .split('/')
        .pop() ?? '';
    const all = `${said} ${file.replace(/[_-]+/g, ' ')}`;
    if (!DRAWN.test(all) || PHOTO.test(all)) continue;
    const near = Math.max(share(all), ofPage * 0.7);
    if (near >= 0.45)
      add('drawing', near * 2 + 1, said ? { raw: said, head: '' } : null, {
        title: said || file,
        text: said,
        from: m[2] ?? '',
      });
  }
  if (/\.pdf([?#]|$)/i.test(p.url) || /^## Page 1$/m.test(p.text)) {
    let page = 0;
    for (const line of p.text.split('\n')) {
      page = Number(/^## Page (\d+)$/.exec(line)?.[1]) || page;
      const c =
        /^\s*((?:Fig(?:ure|\.)|Drawing|Abb(?:ildung|\.)|Zeichnung)\s?[\dA-Z][\d.\-A-Z]*)\s?[:.\-–]?\s+(\S.{8,200})$/i.exec(
          line,
        );
      // The colours of a simulation are no drawing.
      if (c && PLOT.test(c[2] ?? '') && !DRAWN.test(c[2] ?? '')) continue;
      // In a list of figures a row of dots leads to the page; the figure is elsewhere.
      if (!page || !c || !/^[\p{Lu}(\d]/u.test(c[2] ?? '') || /\.{4}|…\s*\d+$/.test(line)) continue;
      const near = Math.max(share(c[2] ?? ''), ofPage * 0.7);
      if (near < 0.45) continue;
      add('drawing', near * 2 + (DRAWN.test(c[2] ?? '') ? 1.5 : 0), null, {
        title: c[2] ?? '',
        text: tidy(line),
        page,
        cut: tidy(line),
      });
    }
  }
  for (const m of p.text.matchAll(/(?<!!)\[([^\]\n]*)\]\((https?:[^)\s]+)\)/g)) {
    const url = m[2] ?? '';
    if (!CAD.test(url)) continue;
    const file =
      decode(url.split(/[?#]/)[0] ?? '')
        .split('/')
        .pop() ?? '';
    const near = Math.max(share(`${m[1] ?? ''} ${file.replace(/[_-]+/g, ' ')}`), ofPage * 0.7);
    if (near >= 0.45)
      add('cad', near * 2, null, { title: tidy(m[1] ?? '') || file, text: file, link: url });
  }
  return out.map((f) => (share(`${f.title}. ${f.text}`) ? { ...f, own: true } : f));
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** How many of each kind a part keeps. More than that nobody reads, neither bot nor person. */
const MOST: Record<Kind, number> = {
  drawing: 6,
  cad: 4,
  rule: 12,
  formula: 6,
  value: 12,
  lesson: 6,
  basics: 2,
};
/** From one page, so that a part does not hang on one source; a document is many pages. */
const OF_ONE_PAGE: Record<Kind, number> = {
  drawing: 2,
  cad: 2,
  rule: 4,
  formula: 2,
  value: 3,
  lesson: 2,
  basics: 1,
};

/** The best of all that was found for a part, each said once. */
export function chosen(all: readonly Finding[], more = 1): Finding[] {
  return KINDS.flatMap((kind) => {
    const told = new Set<string>();
    const from = new Map<string, number>();
    const out: Finding[] = [];
    for (const f of all.filter((f) => f.kind === kind).sort((a, b) => b.score - a.score)) {
      const same = (
        kind === 'formula' || kind === 'drawing' || /^\D{0,3}\d+\./.test(f.title)
          ? f.title + (kind === 'formula' ? f.text.slice(0, 20) : '')
          : f.text
      )
        .toLowerCase()
        .replace(/[^\p{L}\d]+/gu, '')
        .slice(0, 120);
      const n = from.get(f.url) ?? 0;
      if (told.has(same) || n >= OF_ONE_PAGE[kind] * more * (f.page ? 3 : 1)) continue;
      told.add(same);
      from.set(f.url, n + 1);
      out.push(f);
      if (out.length >= MOST[kind] * more) break;
    }
    return out;
  });
}
