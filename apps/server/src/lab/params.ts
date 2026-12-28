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
    // A choice that says itself what it takes needs no list of all its ways.
    if (i.message !== 'Invalid input') return i.message;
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
 * The same value where only its wrapping is wrong: "2" for 2, one thing where a list of things is
 * asked for, a list or an object sent as its JSON text. What it says stays what it says.
 */
function unwrapped(value: unknown, issues: Issue[]): unknown {
  const out = structuredClone(value);
  for (const i of issues) {
    if (i.code !== 'invalid_type' || !i.path.length) continue;
    let at = out as Record<PropertyKey, unknown>;
    for (const p of i.path.slice(0, -1)) at = at?.[p] as Record<PropertyKey, unknown>;
    const last = i.path.at(-1) as PropertyKey;
    const v = at?.[last];
    if (v === undefined || v === null) continue;
    const text = typeof v === 'string' ? v.trim() : '';
    if (i.expected === 'number' || i.expected === 'int') {
      if (text && Number.isFinite(Number(text))) at[last] = Number(text);
    } else if (/^[[{]/.test(text)) {
      try {
        at[last] = JSON.parse(text);
      } catch {
        // Not JSON after all: the fault stands.
      }
    } else if (i.expected === 'array' && !Array.isArray(v)) at[last] = [v];
  }
  return out;
}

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
  const mended = schema.safeParse(unwrapped(given(value), bare.error.issues));
  if (mended.success) return { data: mended.data };
  return { why: problems(bare.error) };
}

/** A sentence for people to read. A long one is cut, not sent back: nothing hangs on its end. */
export const prose = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .transform((s) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`));

type JsonSchema = Record<string, unknown>;

/**
 * One object where a list of them is asked for: the only entry, when it has what an entry needs;
 * or the list by its names, {"VIN": ["J1.1"]} for [{name: "VIN", pins: ["J1.1"]}]. Undefined when
 * it is neither.
 */
function entries(items: JsonSchema, one: Record<string, unknown>): unknown[] | undefined {
  const needs = Array.isArray(items.required) ? (items.required as string[]) : [];
  if (needs.every((k) => k in one)) return [one];
  const [name, other, ...rest] = needs;
  if (!name || !['id', 'name', 'key', 'ref'].includes(name) || name in one) return undefined;
  const all = Object.entries(one);
  if (all.every(([, v]) => v && typeof v === 'object' && !Array.isArray(v)))
    return all.map(([k, v]) => ({ [name]: k, ...(v as object) }));
  return other && !rest.length ? all.map(([k, v]) => ({ [name]: k, [other]: v })) : undefined;
}

/**
 * A tool's input as its schema asks for it, where only the wrapping is wrong: a list sent as its
 * JSON text, "3" for 3, 3 for "3", "true" for true, one thing for a list of things. Every tool
 * reads its input after this, so none has to. What does not fit stays as it was, for the tool
 * itself to answer.
 */
export function fitted(schema: JsonSchema | undefined, value: unknown): unknown {
  if (!schema || value === null || value === undefined) return value;
  const text = typeof value === 'string' ? value.trim() : '';
  // One type or nothing: null was answered above.
  const types = [schema.type].flat().filter((t) => t !== 'null');
  switch (types.length === 1 ? types[0] : undefined) {
    case 'array': {
      let list: unknown = value;
      if (text.startsWith('[')) {
        try {
          list = JSON.parse(text) as unknown;
        } catch {
          return value;
        }
      }
      const items = schema.items as JsonSchema | undefined;
      if (Array.isArray(list)) return list.map((v) => fitted(items, v));
      if (items?.type === 'object' && list && typeof list === 'object')
        return (
          entries(items, list as Record<string, unknown>)?.map((v) => fitted(items, v)) ?? value
        );
      return items?.type === typeof list && list !== '' ? [fitted(items, list)] : value;
    }
    case 'object': {
      let thing: unknown = value;
      if (text.startsWith('{')) {
        try {
          thing = JSON.parse(text) as unknown;
        } catch {
          return value;
        }
      }
      if (!thing || typeof thing !== 'object' || Array.isArray(thing)) return value;
      const known = (schema.properties ?? {}) as Record<string, JsonSchema>;
      return Object.fromEntries(
        Object.entries(thing).map(([k, v]) => [
          k,
          Object.hasOwn(known, k) ? fitted(known[k], v) : v,
        ]),
      );
    }
    case 'number':
    case 'integer':
      return text && Number.isFinite(Number(text)) ? Number(text) : value;
    case 'boolean':
      return text === 'true' ? true : text === 'false' ? false : value;
    case 'string':
      return typeof value === 'number' ? String(value) : value;
    default:
      return value;
  }
}
