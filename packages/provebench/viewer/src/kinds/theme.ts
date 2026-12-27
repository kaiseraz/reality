/**
 * Colours for the kinds' plots and 3D marks, by theme. Light (the default) follows the
 * "Komplexe Bauteile" film: ink on white, violet, orange and teal as the few accents; dark is
 * bright on graphite. The viewer sets `theme.light` before it mounts the kinds.
 */
export const theme = { light: true };

const DARK = {
  ink: '#eceef1', text2: '#cdd2d9', muted: '#a0a7b1', faint: '#717984', line: '#3a3f47', accent: '#6cc9d4',
  a: '#72bfff', b: '#f2b766', c: '#5fd3a6', d: '#ff7b8a', e: '#a99cff', f: '#7fe3f0', g: '#ff9f6e', h: '#c9d8e8',
  ok: '#5fd3a6', bad: '#ff7b8a', grid: 'rgba(200,215,235,0.10)', cursor: '#ffffff', bar: 'rgba(114,191,255,0.55)',
  surface: '#16191d', spring: '#c0c8d6',
};
const LIGHT: typeof DARK = {
  ink: '#181c27', text2: '#3d4250', muted: '#6c6c78', faint: '#a4a7b1', line: '#c9ccd4', accent: '#196c77',
  a: '#6962b0', b: '#f08c1e', c: '#1f9a8a', d: '#d23f5a', e: '#9a8ee8', f: '#3f86d1', g: '#e86f3c', h: '#7d8494',
  ok: '#1d8a68', bad: '#d23f5a', grid: 'rgba(20,30,50,0.08)', cursor: '#181c27', bar: 'rgba(105,98,176,0.28)',
  surface: '#ffffff', spring: '#7d8494',
};

/** The colours of the current theme. */
export function C(): typeof DARK {
  return theme.light ? LIGHT : DARK;
}

/** Series colours, in order. */
export function palette(): string[] {
  const c = C();
  return [c.a, c.b, c.c, c.d, c.e, c.f, c.g, c.h];
}

// A colour a bundle carries (picked for the dark look) shown in the current theme.
const SERIES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const KNOWN: Record<string, (typeof SERIES)[number]> = {};
for (const k of SERIES) KNOWN[DARK[k]] = k;
Object.assign(KNOWN, { '#7aa2f7': 'a', '#e0af68': 'b', '#9ece6a': 'c', '#f7768e': 'd', '#bb9af7': 'e', '#7dcfff': 'f', '#ff9e64': 'g', '#c0caf5': 'h' });

export function shown(color: string | null | undefined): string | null | undefined {
  if (!color) return color;
  const k = KNOWN[color.toLowerCase()];
  return k ? C()[k] : color;
}
