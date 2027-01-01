import type { LineDims, MeasurementLine } from './types';

/** Rounds halves away from zero. `1.005` is a little less in binary, and still gives 1.01. */
export function roundTo(value: number, decimals: number): number {
  const scale = 10 ** Math.abs(decimals);
  const scaled = Math.abs(value) * scale;
  // Past this, a number has no decimals left to round.
  if (!(scaled < Number.MAX_SAFE_INTEGER)) return value;
  return (Math.sign(value) * Math.floor(scaled * (1 + 4 * Number.EPSILON) + 0.5)) / scale || 0;
}

/** A measurement with its factor. A percentage, by its code, is a part, and keeps the decimals that it needs. */
export const withFactor = (measured: number, factor: number, code: string, decimals: number): number => roundTo(measured * factor, /[%&]/.test(code) ? 10 : decimals);

const MAX_NESTING = 50;
const DEGREES = Math.PI / 180;
/** The value of pi that the format gives. */
const PI = 3.1415926;

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  ABS: Math.abs,
  INT: Math.trunc,
  ROUND: (n, decimals) => roundTo(n, Math.trunc(decimals)),
  SIN: (n) => Math.sin(n * DEGREES),
  COS: (n) => Math.cos(n * DEGREES),
  TAN: (n) => Math.tan(n * DEGREES),
  ASIN: (n) => Math.asin(n) / DEGREES,
  ACOS: (n) => Math.acos(n) / DEGREES,
  ATAN: (n) => Math.atan(n) / DEGREES,
  ATAN2: (x, y) => Math.atan2(y, x) / DEGREES,
  SQRT: Math.sqrt
};

/** Value of a measurement formula, such as `2*(a+b)*c`. Null when it cannot be calculated. */
export function evaluateFormula(formula: string, dims: LineDims): number | null {
  const tokens = formula.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[A-Za-z]+\d*|[-+*/^(),]|\S/g) ?? [];
  let at = 0;
  let depth = 0;
  const fail = (): never => {
    throw new SyntaxError(formula);
  };
  const take = (token: string) => (tokens[at] === token ? (at++, true) : false);

  const sum = (): number => {
    if (++depth > MAX_NESTING) fail();
    let value = product();
    while (tokens[at] === '+' || tokens[at] === '-') value += tokens[at++] === '+' ? product() : -product();
    depth--;
    return value;
  };
  const product = (): number => {
    let value = signed();
    while (tokens[at] === '*' || tokens[at] === '/') value = tokens[at++] === '*' ? value * signed() : value / signed();
    return value;
  };
  const signed = (): number => {
    let sign = 1;
    while (tokens[at] === '-' || tokens[at] === '+') if (tokens[at++] === '-') sign = -sign;
    return sign * power();
  };
  const power = (): number => {
    let value = atom();
    while (take('^')) value **= take('-') ? -atom() : (take('+'), atom());
    return value;
  };
  const atom = (): number => {
    const token = tokens[at++] ?? fail();
    if (token === '(') {
      const value = sum();
      return take(')') ? value : fail();
    }
    if (/^[\d.]/.test(token)) return Number(token);
    const name = token.toUpperCase();
    if (Object.hasOwn(FUNCTIONS, name) && take('(')) {
      const args = [sum()];
      while (take(',')) args.push(sum());
      return take(')') && args.length === Math.max(1, FUNCTIONS[name].length) ? FUNCTIONS[name](...args) : fail();
    }
    if (name === 'P') return PI;
    const variable = name.length === 1 ? 'ABCD'.indexOf(name) : -1;
    return variable >= 0 ? (dims[variable] ?? 0) : fail();
  };

  try {
    const value = sum();
    return at === tokens.length && Number.isFinite(value) ? value : null;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

/** What a line adds to its measurement, before rounding. Null when its formula cannot be calculated. */
export function lineValue(line: MeasurementLine): number | null {
  if (line.kind === 'partial' || line.kind === 'cumulative') return 0;
  if (line.kind === 'formula') return evaluateFormula(line.formula ?? '', line.dims);
  const used = line.dims.filter((d) => d !== null);
  return used.length === 0 ? 0 : used.reduce((product, d) => product * d, 1);
}
