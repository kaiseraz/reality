import { z } from 'zod';

type Issue = z.core.$ZodIssue;

/** "parts[6].edge", the way the one who wrote it would name it. */
const place = (path: PropertyKey[]) =>
  path.reduce<string>(
    (at, p) => (typeof p === 'number' ? `${at}[${p}]` : at ? `${at}.${String(p)}` : String(p)),
    '',
  );

const sentence = (i: Issue): string => {
  if (i.code === 'unrecognized_keys') {
    return `${i.keys.map((k) => `"${k}"`).join(', ')} is not known here, leave it out`;
  }
  if (i.code === 'invalid_union') {
    const ways = [...new Set(i.errors.flatMap((e) => e.map(sentence)))].slice(0, 3);
    return ways.length ? `${i.message} (${ways.join(' or ')})` : i.message;
  }
  return i.message;
};

/**
 * What is wrong with an input, one line for each fault. The same fault in forty parts is one line
 * that names the places: a model pays for every word of it and has to find what to change.
 */
export function problems(error: { issues: Issue[] }, max = 12): string {
  const places = new Map<string, string[]>();
  for (const i of error.issues) {
    const said = sentence(i);
    places.set(said, [...(places.get(said) ?? []), place(i.path)]);
  }
  const lines = [...places].map(([said, at]) => {
    const named = at.filter(Boolean);
    if (!named.length) return `- ${said}`;
    const more = named.length > 4 ? ` and ${named.length - 4} more` : '';
    return `- ${named.slice(0, 4).join(', ')}${more}: ${said}`;
  });
  const rest = lines.length - max;
  return [...lines.slice(0, max), ...(rest > 0 ? [`- and ${rest} more faults`] : [])].join('\n');
}

/** Without the fields that say nothing: null is how a model writes "not given". */
const given = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(given);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, given(v)]),
  );
};

/**
 * Reads an input a model wrote: as it stands, else without its empty fields, else (some send the
 * whole object as text) out of its JSON. Never guesses a value, and reports the faults of what
 * was sent.
 */
export function readInput<T>(
  schema: z.ZodType<T>,
  raw: unknown,
): { data: T; why?: undefined } | { data?: undefined; why: string } {
  let value = raw;
  if (typeof raw === 'string' && /^\s*[[{]/.test(raw)) {
    try {
      value = JSON.parse(raw);
    } catch {
      return { why: '- the input is text, and not valid JSON: give it as an object' };
    }
  }
  const asIs = schema.safeParse(value);
  if (asIs.success) return { data: asIs.data };
  const bare = schema.safeParse(given(value));
  if (bare.success) return { data: bare.data };
  return { why: problems(bare.error) };
}

/** A sentence for people to read. A long one is cut, not sent back: nothing hangs on its end. */
export const prose = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .transform((s) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`));
