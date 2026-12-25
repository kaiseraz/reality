/**
 * Arithmetic, and nothing else. A model that plans an experiment names the formula a known answer
 * comes from; the bench works the answer out itself rather than taking the model's word for it.
 * The text is read by hand: no variable but the ones given, no way to reach anything else.
 */

const FUNCTIONS: Record<string, (...x: number[]) => number> = {
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  exp: Math.exp,
  ln: Math.log,
  log10: Math.log10,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
};
/** Nested deeper than this, a formula is not one a person could check. */
const DEEPEST = 60;

export const FORMULA_WORDS = `+ - * / ^ ( ), pi, ${Object.keys(FUNCTIONS).join(', ')}; angles in radians`;

/** The value of a formula, or an error that says what is wrong with it. */
export function evaluate(text: string, given: Readonly<Record<string, number>>): number {
  const tokens = text.match(/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|\*\*|\S/g) ?? [];
  let at = 0;
  let deep = 0;
  const peek = () => tokens[at];
  const take = (want: string) => {
    if (tokens[at] !== want)
      throw new Error(`"${want}" was expected and "${tokens[at] ?? 'the end'}" is there`);
    at += 1;
  };

  const sum = (): number => {
    if (++deep > DEEPEST) throw new Error('it is nested too deeply');
    let v = product();
    while (peek() === '+' || peek() === '-')
      v = tokens[at++] === '+' ? v + product() : v - product();
    deep -= 1;
    return v;
  };
  const product = (): number => {
    let v = signed();
    while (peek() === '*' || peek() === '/') v = tokens[at++] === '*' ? v * signed() : v / signed();
    return v;
  };
  // A minus binds weaker than a power, as on paper: -x^2 is -(x^2).
  const signed = (): number => {
    let sign = 1;
    while (peek() === '-' || peek() === '+') if (tokens[at++] === '-') sign = -sign;
    return sign * power();
  };
  const power = (): number => {
    const base = atom();
    if (peek() !== '^' && peek() !== '**') return base;
    at += 1;
    if (++deep > DEEPEST) throw new Error('it is nested too deeply');
    const v = base ** signed();
    deep -= 1;
    return v;
  };
  const atom = (): number => {
    const t = tokens[at++];
    if (t === undefined) throw new Error('it ends too early');
    if (t === '(') {
      const v = sum();
      take(')');
      return v;
    }
    if (/^\d/.test(t)) return Number(t);
    const fn = Object.hasOwn(FUNCTIONS, t) ? FUNCTIONS[t] : undefined;
    if (fn && peek() === '(') {
      take('(');
      const args = [sum()];
      while (peek() === ',') {
        at += 1;
        args.push(sum());
      }
      take(')');
      return fn(...args);
    }
    const known = Object.hasOwn(given, t) ? given[t] : t === 'pi' ? Math.PI : undefined;
    if (known !== undefined) return known;
    throw new Error(`"${t}" is not one of the inputs`);
  };

  const v = sum();
  if (at < tokens.length) throw new Error(`"${tokens[at]}" does not belong there`);
  if (!Number.isFinite(v)) throw new Error('it gives no finite number');
  return v;
}
