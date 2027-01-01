import { roundTo } from './measurement';

/**
 * The language of the parametric descriptions (`~P`) of FIEBDC-3, annex 2 of the standard. What cannot be understood
 * throws `ParametricError`: a price that is not sure is never given.
 */

export class ParametricError extends Error {
  /** The sentence as it is written. */
  readonly sentence: string;
  constructor(sentence: string) {
    super(sentence);
    this.sentence = sentence.trim().slice(0, 120);
  }
}

export interface ParameterLabels {
  /** The variable, from `A` to `Z`. */
  id: string;
  name: string;
  options: ReadonlyArray<{ label: string; letter: string }>;
}

type Value = number | string;
type Text = 'summary' | 'text' | 'specs';
export type Sentence =
  | { do: 'assign'; name: string; dims: string | null; value: string }
  | { do: 'yield'; code: string; value: string; second: string | null }
  | { do: 'aux'; value: string; perCent: boolean }
  | { do: 'price'; value: string }
  | { do: 'replace'; what: Text; value: string };
/** With the words that it was written with. */
export type WrittenSentence = Sentence & { written: string };

export interface Description {
  parameters: ParameterLabels[];
  comments: string[];
  sentences: WrittenSentence[];
}

/** `E` is for the errors. The others are those of the whole work. */
const OWN_NAMES = 'ABCDFGHIJK';
const WORK_NAMES = 'OPQRSTUVWX';
const REPLACED: Record<string, Text> = { RESUMEN: 'summary', R: 'summary', TEXTO: 'text', T: 'text', PLIEGO: 'specs', P: 'specs' };
/** Key words and commercial data: nothing here uses them. */
const LEFT_OUT = new Set(['CLAVES', 'K', 'COMERCIAL', 'F']);
/** Energy, emissions, waste, mass, volume and density: a label, and a figure without a bar at its end. */
const TECHNICAL = /^\\(ce|eCO2|ler|m|v|d)\\\s*[%\d(]/;
const letterOf = (place: number): string => String.fromCharCode(96 + place);

const hasOpenQuote = (line: string): boolean => (line.match(/"/g) ?? []).length % 2 === 1;
const goesOn = (line: string): boolean =>
  line.startsWith('\\') ? !TECHNICAL.test(line) && (line.length === 1 || !line.endsWith('\\')) : hasOpenQuote(line) || /[-+*/^@&<>=,!]$/.test(line);

/** One string for each sentence: without comments, and with those of several lines together. */
function linesOf(body: string): string[] {
  const lines: string[] = [];
  let open: string | null = null;
  for (const raw of body.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').split('\n')) {
    const line = raw.replace(/#.*$/, '').replace(/ *\\ */g, '\\').trim();
    // A text keeps its line breaks.
    if (open !== null) open = open.startsWith('\\') || hasOpenQuote(open) ? `${open}\n${line}` : open + line;
    else if (line === '') continue;
    else open = line;
    if (goesOn(open)) continue;
    lines.push(open);
    open = null;
  }
  if (open !== null) lines.push(open);
  return lines;
}

/** Where that character is, out of the quotes. */
function placeOf(text: string, char: string): number {
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === char) return i;
  }
  return -1;
}

/** `work`: the one without a code, whose parameters are those of the whole work. */
export function parseDescription(body: string, work = false): Description {
  const names = work ? WORK_NAMES : OWN_NAMES;
  const found: Description = { parameters: [], comments: [], sentences: [] };
  const add = (sentence: Sentence, written: string) => found.sentences.push({ ...sentence, written });
  for (const line of linesOf(body)) {
    if (TECHNICAL.test(line)) continue;
    if (line.startsWith('\\')) {
      const cells = line.split('\\').slice(1);
      if (cells.at(-1)?.trim() === '') cells.pop();
      const label = cells[0]?.trim() ?? '';
      const rest = cells.slice(1);
      if (label === 'COMENTARIO' || label === 'C') found.comments.push(rest.join('\n').trim());
      else if (Object.hasOwn(REPLACED, label)) add({ do: 'replace', what: REPLACED[label], value: rest.join('\n').trim() }, line);
      else if (LEFT_OUT.has(label)) continue;
      else {
        const id = names[found.parameters.length];
        if (id === undefined || rest.length === 0) throw new ParametricError(line);
        const options = rest.map((option, i) => {
          const own = /^\s*!(\S)\s*([\s\S]*)$/.exec(option);
          return { label: (own ? own[2] : option).trim(), letter: own ? own[1] : letterOf(i + 1) };
        });
        found.parameters.push({ id, name: label, options });
      }
      continue;
    }
    const assign = /^([%$][A-Z])\s*(?:\(([^=]*)\))?\s*=([\s\S]+)$/.exec(line);
    if (assign) add({ do: 'assign', name: assign[1], dims: assign[2] ?? null, value: assign[3] }, line);
    else if (line.startsWith('::')) add({ do: 'price', value: line.slice(2) }, line);
    else if (/^%%?\s*:/.test(line)) add({ do: 'aux', value: line.slice(line.indexOf(':') + 1), perCent: !line.startsWith('%%') }, line);
    else {
      const at = placeOf(line, ':');
      if (at <= 0) throw new ParametricError(line);
      const rest = line.slice(at + 1);
      const second = placeOf(rest, ':');
      add({ do: 'yield', code: line.slice(0, at).replace(/\s+/g, ''), value: second < 0 ? rest : rest.slice(0, second), second: second < 0 ? null : rest.slice(second + 1) }, line);
    }
  }
  return found;
}

// --- Expressions -----------------------------------------------------------------------------

interface Variable {
  dims: number[];
  values: Value[];
  /** What it is in a text, while it is a parameter and has not been given another value. */
  letter?: string;
}
type Variables = Map<string, Variable>;

const TOKEN = /\s*(?:(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+)|"([^"]*)"|([%$][A-Z])|([A-Z][A-Z0-9]*)|([a-z])(?![A-Za-z0-9])|(<=|>=|<>|[-+*/^@&<>=!(),]))/y;
type Token = { kind: 'number' | 'text' | 'variable' | 'word' | 'constant' | 'sign'; text: string };
const KINDS = ['number', 'text', 'variable', 'word', 'constant', 'sign'] as const;

function tokensOf(source: string): Token[] {
  const tokens: Token[] = [];
  const text = source.trimEnd();
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const match = TOKEN.exec(text);
    if (!match) throw new ParametricError(source);
    const kind = KINDS.findIndex((_, i) => match[i + 1] !== undefined);
    tokens.push({ kind: KINDS[kind], text: match[kind + 1] });
  }
  return tokens;
}

const RADIANS = Math.PI / 180;
/** The number that a text begins with, also with a decimal comma. As in C, 0 when it has none. */
const numberAt = (text: string): number => Number(/^\s*([-+]?(?:\d+(?:[.,]\d*)?|[.,]\d+))/.exec(text)?.[1].replace(',', '.') ?? 0);
const FUNCTIONS: Record<string, { takes: number; text?: true; run: (a: number, b: number) => number }> = {
  ABS: { takes: 1, run: Math.abs },
  INT: { takes: 1, run: Math.trunc },
  ROUND: { takes: 2, run: (n, places) => roundTo(n, places) },
  SQRT: { takes: 1, run: Math.sqrt },
  SIN: { takes: 1, run: (n) => Math.sin(n * RADIANS) },
  COS: { takes: 1, run: (n) => Math.cos(n * RADIANS) },
  TAN: { takes: 1, run: (n) => Math.tan(n * RADIANS) },
  ASIN: { takes: 1, run: (n) => Math.asin(n) / RADIANS },
  ACOS: { takes: 1, run: (n) => Math.acos(n) / RADIANS },
  ATAN: { takes: 1, run: (n) => Math.atan(n) / RADIANS },
  ATAN2: { takes: 2, run: (x, y) => Math.atan2(y, x) / RADIANS }
};

/** The values of a list of expressions with commas between them. */
function evaluate(source: string, variables: Variables): Value[] {
  const tokens = tokensOf(source);
  let at = 0;
  const wrong = (): never => {
    throw new ParametricError(source);
  };
  const is = (...signs: string[]) => tokens[at]?.kind === 'sign' && signs.includes(tokens[at].text);
  const take = (sign: string) => (is(sign) ? at++ : wrong());
  const number = (value: Value): number => (typeof value === 'number' && Number.isFinite(value) ? value : wrong());

  const list = (): Value[] => {
    const values = [or()];
    while (is(',')) {
      at++;
      values.push(or());
    }
    return values;
  };
  const inside = (): Value[] => {
    take('(');
    const values = list();
    take(')');
    return values;
  };
  const logic = (value: Value): boolean => number(value) !== 0;
  const or = (): Value => {
    let left = and();
    while (is('@')) {
      at++;
      const right = and();
      left = Number(logic(left) || logic(right));
    }
    return left;
  };
  const and = (): Value => {
    let left = compare();
    while (is('&')) {
      at++;
      const right = compare();
      left = Number(logic(left) && logic(right));
    }
    return left;
  };
  const compare = (): Value => {
    let left = add();
    while (is('=', '<>', '<', '>', '<=', '>=')) {
      const sign = tokens[at++].text;
      const right = add();
      if (typeof left !== typeof right) wrong();
      // 0.1 + 0.2 is 0.3 for whoever writes a price.
      const same = typeof left === 'number' && typeof right === 'number' ? Math.abs(left - right) <= 1e-9 * Math.max(1, Math.abs(left)) : left === right;
      left = Number(sign === '=' ? same : sign === '<>' ? !same : sign === '<=' ? same || left < right : sign === '>=' ? same || left > right : !same && (sign === '<' ? left < right : left > right));
    }
    return left;
  };
  const add = (): Value => {
    let left = multiply();
    while (is('+', '-')) {
      const sign = tokens[at++].text;
      const right = multiply();
      if (sign === '+' && typeof left === 'string' && typeof right === 'string') left += right;
      else left = sign === '+' ? number(left) + number(right) : number(left) - number(right);
    }
    return left;
  };
  /** A text times something false is no text. */
  const textTimes = (text: string, by: Value): string => (by === 1 ? text : by === 0 ? '' : wrong());
  const multiply = (): Value => {
    let left = sign();
    while (is('*', '/')) {
      const by = tokens[at++].text;
      const right = sign();
      if (by === '*' && typeof left === 'string') left = textTimes(left, right);
      else if (by === '*' && typeof right === 'string') left = textTimes(right, left);
      else left = number(by === '*' ? number(left) * number(right) : number(left) / number(right));
    }
    return left;
  };
  const sign = (): Value => {
    if (is('-', '+', '!')) {
      const which = tokens[at++].text;
      const value = number(sign());
      return which === '-' ? -value : which === '+' ? value : Number(value === 0);
    }
    const base = one();
    if (!is('^')) return base;
    at++;
    return number(number(base) ** number(sign()));
  };
  const one = (): Value => {
    if (is('(')) {
      const values = inside();
      return values.length === 1 ? values[0] : wrong();
    }
    const token = tokens[at++] ?? wrong();
    if (token.kind === 'number') return Number(token.text);
    if (token.kind === 'text') return token.text;
    if (token.kind === 'constant') return token.text.charCodeAt(0) - 96;
    if (token.kind === 'variable') return valueAt(variables, token.text, is('(') ? inside().map(number) : [], source);
    if (token.kind !== 'word') return wrong();
    if (token.text === 'PI') return Math.PI;
    const args = inside();
    if (token.text === 'ATOF') return args.length === 1 && typeof args[0] === 'string' ? numberAt(args[0]) : wrong();
    if (token.text === 'FTOA') return args.length === 1 ? String(roundTo(number(args[0]), 6)) : wrong();
    const known = Object.hasOwn(FUNCTIONS, token.text) ? FUNCTIONS[token.text] : wrong();
    return args.length === known.takes ? number(known.run(number(args[0]), number(args[1] ?? 0))) : wrong();
  };
  const values = list();
  return at === tokens.length ? values : wrong();
}

/** Where it is in a table: the last dimension is the one that goes on first. */
function indexOf(dims: readonly number[], places: readonly number[], source: string): number {
  if (dims.length !== places.length || places.some((p, i) => !Number.isInteger(p) || p < 1 || p > dims[i])) throw new ParametricError(source);
  return places.reduce((index, place, i) => index * dims[i] + place - 1, 0);
}
function valueAt(variables: Variables, name: string, places: readonly number[], source: string): Value {
  const variable = variables.get(name);
  if (!variable) throw new ParametricError(source);
  return variable.values[indexOf(variable.dims, places, source)];
}

/** A text with its variables in it. A number is its letter: 1 is `a`. */
export function replaceIn(template: string, variables: Variables, strict = false): string {
  return template.replace(/%%(?=[A-Za-z])|([$%][A-Z])(\([^()]*(?:\([^()]*\)[^()]*)*\))?/g, (all, name: string | undefined, inside: string | undefined) => {
    if (name === undefined) return '%';
    const variable = variables.get(name);
    if (!variable) {
      if (strict) throw new ParametricError(template);
      return all;
    }
    const isTable = variable.dims.length > 0;
    if (isTable && !inside) throw new ParametricError(template);
    const value = isTable ? valueAt(variables, name, evaluate(inside!.slice(1, -1), variables).map(Number), template) : variable.values[0];
    const said = variable.letter ?? (typeof value === 'string' ? value : Number.isInteger(value) && value >= 1 && value <= 26 ? letterOf(value) : String(roundTo(value, 6)));
    return said + (isTable ? '' : (inside ?? ''));
  });
}

export interface DescriptionResult {
  variables: Variables;
  lines: Array<{ code: string; factor: number; yield: number }>;
  /** In parts of one: 0.03 is 3 %. */
  aux: number | null;
  price: number | null;
  replaced: Partial<Record<Text, string>>;
  /** Why those options do not go together. */
  refused: string | null;
}

/** `selection`: the place of the option of each parameter, from 1. */
export function runDescription(descriptions: readonly Description[], selection: Readonly<Record<string, number>>): DescriptionResult {
  const variables: Variables = new Map();
  const result: DescriptionResult = { variables, lines: [], aux: null, price: null, replaced: {}, refused: null };
  for (const { id, options } of descriptions.flatMap((d) => d.parameters)) {
    const place = selection[id];
    const option = options[place - 1];
    if (!option) throw new ParametricError(id);
    variables.set(`%${id}`, { dims: [], values: [place], letter: option.letter });
    variables.set(`$${id}`, { dims: [], values: [option.label] });
  }
  const numberOf = (source: string): number => {
    const values = evaluate(source, variables);
    if (values.length !== 1 || typeof values[0] !== 'number') throw new ParametricError(source);
    return values[0];
  };
  for (const sentence of descriptions.flatMap((d) => d.sentences)) {
    try {
      switch (sentence.do) {
        case 'assign': {
          const { name } = sentence;
          const values = evaluate(sentence.value, variables);
          if (values.some((v) => typeof v !== (name[0] === '%' ? 'number' : 'string'))) throw new ParametricError(sentence.written);
          const dims = sentence.dims === null ? [] : evaluate(sentence.dims, variables).map(Number);
          const known = variables.get(name);
          if (dims.length > 0 && values.length === 1 && known?.dims.length === dims.length) {
            // One of its places.
            const next = [...known.values];
            next[indexOf(known.dims, dims, sentence.written)] = values[0];
            variables.set(name, { dims: known.dims, values: next });
          } else {
            if (dims.some((d) => !Number.isInteger(d) || d < 1) || dims.reduce((n, d) => n * d, 1) !== values.length) throw new ParametricError(sentence.written);
            variables.set(name, { dims, values });
          }
          if (name === '%E' && values.some((v) => v !== 0)) {
            const why = variables.get('$E');
            result.refused = String(why?.values[0] ?? '');
            return result;
          }
          break;
        }
        case 'yield': {
          const [yields, factor] = [numberOf(sentence.value), sentence.second === null ? 1 : numberOf(sentence.second)];
          if (yields * factor !== 0) result.lines.push({ code: replaceIn(sentence.code, variables, true), factor, yield: yields });
          break;
        }
        case 'aux':
          result.aux = numberOf(sentence.value) / (sentence.perCent ? 100 : 1);
          break;
        case 'price':
          result.price = numberOf(sentence.value);
          break;
        case 'replace':
          result.replaced[sentence.what] = replaceIn(sentence.value, variables);
      }
    } catch (err) {
      throw err instanceof ParametricError ? new ParametricError(sentence.written) : err;
    }
  }
  return result;
}
