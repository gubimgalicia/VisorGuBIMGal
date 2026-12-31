import {
  breakdownAmounts,
  directCosts,
  priceWithIndirect,
  type BudgetAmounts,
  type PriceBasis
} from './amounts';
import {
  ADJUSTMENT,
  adjustmentConcept,
  conflictsOf,
  isAdjustment,
  withPrice,
  type BudgetChange,
  type BudgetClip,
  type InsertConflict
} from './editBudget';
import { roundTo } from './measurement';
import {
  currencyMismatchOf,
  decimalsMismatchOf,
  type BankConceptConflict,
  type BankCurrencyMismatch,
  type ConflictDifference
} from './priceBank';
import {
  conceptOf,
  type BreakdownLine,
  type Budget,
  type BudgetDecimals,
  type BudgetItem,
  type Concept
} from './types';

const PERCENT_MARK = /[%&]/;
const MAX_EVAL_STEPS = 5_000;
const OPTION_LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** True for FIEBDC-3 parametric record tags (`~P`). Called in one line by `bc3Read.ts`. */
export function isBc3ParametricRecord(tag: string | undefined): boolean {
  return (tag ?? '').trim().toUpperCase() === 'P';
}

export interface ParametricOption {
  /** 1-based option index (`1` = first option). */
  index: number;
  /** Letter code appended to the derived concept code (`a`, `b`, `c`, ...). */
  letter: string;
  /** Human-readable option label shown to the user. */
  label: string;
  /** Numeric value parsed from the label if it starts with a number, else `null`. */
  numericValue: number | null;
}

export interface ParametricParameter {
  /** Variable id (`a`, `b`, `c`, ...). */
  id: string;
  /** Human-readable prompt/name. */
  name: string;
  kind: 'options' | 'range';
  /** Discrete options (when `kind === 'options'`). */
  options: readonly ParametricOption[];
  /** Numeric range bounds (when `kind === 'range'`). */
  range?: { min: number; max: number; step: number; defaultValue: number };
}

export interface ParametricConstraint {
  condition: string;
  message: string;
}

export interface ParametricBreakdownTemplate {
  codeExpr: string;
  factorExpr: string;
  yieldExpr: string;
  percentCodesExpr?: string;
  condition?: string;
}

export interface ParametricStatement {
  variable: string;
  expr: string;
  condition?: string;
}

export interface ParametricDefinition {
  /** Raw concept code as written in `~P` (usually ends in `$`, e.g. `E04H$`). */
  code: string;
  /** Code without trailing `$` (used as prefix for concrete generated codes). */
  baseCode: string;
  parameters: readonly ParametricParameter[];
  statements: readonly ParametricStatement[];
  constraints: readonly ParametricConstraint[];
  codeTemplate?: string;
  unitTemplate?: string;
  summaryTemplate?: string;
  textTemplate?: string;
  priceExpr?: string;
  specTemplate?: string;
  breakdown: readonly ParametricBreakdownTemplate[];
  rawBody: string;
}

export type ParametricWarningKind =
  | 'divisionByZero'
  | 'badExpression'
  | 'missingChild'
  | 'stepLimit'
  | 'invalidNumber';

export interface ParametricWarning {
  kind: ParametricWarningKind;
  detail: string;
}

export interface ParametricBreakdownPreviewLine {
  code: string;
  summary: string;
  unit: string;
  factor: number;
  yield: number;
  quantity: number;
  price: number;
  amount: number;
  percent: boolean;
  missing: boolean;
}

export interface EvaluatedParametric {
  definition: ParametricDefinition;
  /** Chosen value per parameter id (1-based option index for discrete, number for range). */
  selection: Readonly<Record<string, number>>;
  /** Concrete generated concept code (e.g. `E04Hab`). */
  code: string;
  unit: string;
  summary: string;
  text: string;
  breakdown: readonly BreakdownLine[];
  breakdownPreview: readonly ParametricBreakdownPreviewLine[];
  /** Direct cost before target indirect costs. */
  directCost: number;
  /** Indirect cost added on top of direct cost (when `addIndirect` is active). */
  indirectCost: number;
  /** Final unit price (with target indirect costs when applicable). */
  unitPrice: number;
  hasPrice: boolean;
  /** False if any `\X` constraint rejected this combination. */
  valid: boolean;
  invalidReason?: string;
  missingChildren: readonly string[];
  warnings: readonly ParametricWarning[];
  /** Resolved specification text if `\E` / `\L` was present in `~P`. */
  specText?: string;
}

export interface PreparedParametricInsert {
  evaluated: EvaluatedParametric;
  clip: BudgetClip;
  conflicts: readonly BankConceptConflict[];
  currencyMismatch: BankCurrencyMismatch | null;
  decimalsMismatch: boolean;
  buildChange: (
    parentId: string,
    at: number,
    resolutions?: InsertConflict | Readonly<Record<string, InsertConflict>>
  ) => BudgetChange | null;
}

function bareCode(code: string): string {
  return code.trim().replace(/#+$/, '');
}

function optionLetter(index1Based: number): string {
  if (index1Based >= 1 && index1Based <= OPTION_LETTERS.length) {
    return OPTION_LETTERS[index1Based - 1];
  }
  return `_${index1Based}`;
}

function paramIdForIndex(index0Based: number): string {
  return index0Based < 26 ? String.fromCharCode(97 + index0Based) : `p${index0Based + 1}`;
}

function leadingNumber(text: string): number | null {
  const m = /^\s*([-+]?\d+(?:[.,]\d+)?)/.exec(text);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function parseRangeSpec(raw: string): ParametricParameter['range'] | null {
  const m = /^\[\s*([-+]?\d+(?:[.,]\d+)?)\s*\.\.\s*([-+]?\d+(?:[.,]\d+)?)(?:\s*:\s*([-+]?\d+(?:[.,]\d+)?))?(?:\s*=\s*([-+]?\d+(?:[.,]\d+)?))?\s*\]$/.exec(
    raw.trim()
  );
  if (!m) return null;
  const min = Number(m[1].replace(',', '.'));
  const max = Number(m[2].replace(',', '.'));
  const step = m[3] ? Math.abs(Number(m[3].replace(',', '.'))) : 1;
  const def = m[4] ? Number(m[4].replace(',', '.')) : min;
  if (!Number.isFinite(min) || !Number.isFinite(max) || max < min || !Number.isFinite(step) || step <= 0) return null;
  const clampedDef = Number.isFinite(def) ? Math.min(max, Math.max(min, def)) : min;
  return { min, max, step, defaultValue: clampedDef };
}

function combineConditions(stack: readonly string[]): string | undefined {
  if (stack.length === 0) return undefined;
  if (stack.length === 1) return stack[0];
  return stack.map((c) => `(${c})`).join(' && ');
}

function parseBody(code: string, rawBody: string): ParametricDefinition {
  const parameters: ParametricParameter[] = [];
  const statements: ParametricStatement[] = [];
  const constraints: ParametricConstraint[] = [];
  const breakdown: ParametricBreakdownTemplate[] = [];
  let codeTemplate: string | undefined;
  let unitTemplate: string | undefined;
  let summaryTemplate: string | undefined;
  let textTemplate: string | undefined;
  let priceExpr: string | undefined;
  let specTemplate: string | undefined;

  type Section = 'none' | 'assign' | 'breakdown' | 'summary' | 'text' | 'unit' | 'code' | 'price' | 'spec';
  let section: Section = 'none';
  const condStack: string[] = [];

  const appendTemplate = (current: string | undefined, line: string): string =>
    current === undefined ? line : `${current}\n${line}`;

  const rawLines = rawBody.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

  const processAssignLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith(';')) return;
    // Handle inline IF (cond) var = expr
    const inlineIf = /^IF\s*\((.+)\)\s*(.+)$/i.exec(trimmed);
    if (inlineIf) {
      const cond = combineConditions([...condStack, inlineIf[1].trim()]);
      const body = inlineIf[2].trim();
      const errCall = /^ERROR\s*\(\s*(.+)\s*\)$/i.exec(body);
      if (errCall) {
        constraints.push({ condition: cond ?? '1', message: errCall[1].trim().replace(/^["']|["']$/g, '') });
        return;
      }
      const eq = /^\$?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?);?$/.exec(body);
      if (eq) {
        statements.push({ variable: eq[1].toLowerCase(), expr: eq[2].trim(), condition: cond });
      }
      return;
    }
    for (const part of trimmed.split(';')) {
      const stmt = part.trim();
      if (!stmt) continue;
      const errMatch = /^ERROR\s*\(\s*([^,]+)\s*,\s*["'](.+)["']\s*\)$/i.exec(stmt);
      if (errMatch) {
        const cond = combineConditions([...condStack, errMatch[1].trim()]);
        constraints.push({ condition: cond ?? errMatch[1].trim(), message: errMatch[2] });
        continue;
      }
      const eq = /^\$?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(stmt);
      if (eq) {
        statements.push({
          variable: eq[1].toLowerCase(),
          expr: eq[2].trim(),
          condition: combineConditions(condStack)
        });
      }
    }
  };

  const processBreakdownLine = (line: string) => {
    let trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) return;
    let extraCond: string | undefined;
    const inlineIf = /^IF\s*\((.+?)\)\s+(.+)$/i.exec(trimmed);
    if (inlineIf) {
      extraCond = inlineIf[1].trim();
      trimmed = inlineIf[2].trim();
    }
    const condition = combineConditions(extraCond ? [...condStack, extraCond] : condStack);
    const cells = trimmed.split('\\').map((c) => c.trim());
    // Strip trailing empty element caused by trailing `\`
    while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
    if (cells.length === 0) return;

    // Support either 1 child per line (`CODE\FACTOR\YIELD[\PERCENT]`) or packed tuples of 4 cells
    if (cells.length <= 4) {
      const [codeExpr, factorExpr = '1', yieldExpr = '1', percentCodesExpr] = cells;
      if (codeExpr) {
        breakdown.push({
          codeExpr,
          factorExpr: factorExpr || '1',
          yieldExpr: yieldExpr || '1',
          ...(percentCodesExpr ? { percentCodesExpr } : {}),
          ...(condition ? { condition } : {})
        });
      }
    } else {
      const width = cells.length % 4 === 0 ? 4 : 3;
      for (let i = 0; i < cells.length; i += width) {
        const codeExpr = cells[i];
        if (!codeExpr) continue;
        const factorExpr = cells[i + 1] || '1';
        const yieldExpr = cells[i + 2] || '1';
        const percentCodesExpr = width === 4 ? cells[i + 3] || undefined : undefined;
        breakdown.push({
          codeExpr,
          factorExpr,
          yieldExpr,
          ...(percentCodesExpr ? { percentCodesExpr } : {}),
          ...(condition ? { condition } : {})
        });
      }
    }
  };

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();

    // Check section directives starting with backslash (`\P`, `\R`, `\T`, `\U`, `\C`, `\D`, `\A`, `\V`, `\K`, `\X`, `\N`, `\CODE`, `\PRICE`, `\E`, `\L`)
    const dir = /^\\(CODE|PRICE|[A-Za-z])(?:\s+(.*)|\\(.*)|$)/i.exec(trimmed);
    if (dir) {
      const tag = dir[1].toUpperCase();
      const rest = (dir[2] ?? (dir[3] !== undefined ? `\\${dir[3]}` : '')).trim();
      if (tag === 'P') {
        section = 'none';
        const parts = rest.split('\\').map((s) => s.trim());
        while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
        const name = parts[0] || `P${parameters.length + 1}`;
        const rawOptions = parts.slice(1).filter((o) => o.length > 0);
        const id = paramIdForIndex(parameters.length);
        const range = rawOptions.length === 1 ? parseRangeSpec(rawOptions[0]) : null;
        if (range) {
          parameters.push({ id, name, kind: 'range', options: [], range });
        } else {
          const options: ParametricOption[] = rawOptions.map((label, idx) => ({
            index: idx + 1,
            letter: optionLetter(idx + 1),
            label,
            numericValue: leadingNumber(label)
          }));
          parameters.push({ id, name, kind: 'options', options });
        }
        continue;
      }
      if (tag === 'X') {
        section = 'none';
        const parts = rest.split('\\').map((s) => s.trim());
        if (parts[0]) {
          constraints.push({
            condition: parts[0],
            message: parts[1] || ''
          });
        }
        continue;
      }
      if (tag === 'A' || tag === 'V' || tag === 'K') {
        section = 'assign';
        condStack.length = 0;
        if (rest) processAssignLine(rest);
        continue;
      }
      if (tag === 'C' || tag === 'D') {
        section = 'breakdown';
        condStack.length = 0;
        if (rest) processBreakdownLine(rest);
        continue;
      }
      if (tag === 'R') {
        section = 'summary';
        if (rest) summaryTemplate = appendTemplate(summaryTemplate, rest);
        continue;
      }
      if (tag === 'T') {
        section = 'text';
        if (rest) textTemplate = appendTemplate(textTemplate, rest);
        continue;
      }
      if (tag === 'U') {
        section = 'unit';
        if (rest) unitTemplate = rest;
        continue;
      }
      if (tag === 'N' || tag === 'CODE') {
        section = 'code';
        if (rest) codeTemplate = rest;
        continue;
      }
      if (tag === 'PRICE') {
        section = 'price';
        if (rest) priceExpr = rest;
        continue;
      }
      if (tag === 'E' || tag === 'L') {
        section = 'spec';
        if (rest) specTemplate = appendTemplate(specTemplate, rest);
        continue;
      }
      // Other unknown section directives (e.g. `\M`, `\F`, `\I`) stop the current text section safely
      section = 'none';
      continue;
    }

    // Control flow inside `assign` and `breakdown` sections (`IF cond` / `ELSE` / `ENDIF`)
    if (section === 'assign' || section === 'breakdown' || section === 'none') {
      const ifBlock = /^IF\s+(.+?)\s*(?:THEN)?$/i.exec(trimmed);
      if (ifBlock && !/^IF\s*\(.+?\)\s+\S/.test(trimmed)) {
        condStack.push(ifBlock[1].trim());
        continue;
      }
      if (/^ELSE$/i.test(trimmed)) {
        if (condStack.length > 0) {
          const last = condStack.pop()!;
          condStack.push(`!(${last})`);
        }
        continue;
      }
      if (/^ENDIF$/i.test(trimmed)) {
        condStack.pop();
        continue;
      }
    }

    if (section === 'summary') {
      if (trimmed) summaryTemplate = appendTemplate(summaryTemplate, rawLine.trimEnd());
    } else if (section === 'text') {
      textTemplate = appendTemplate(textTemplate, rawLine.trimEnd());
    } else if (section === 'spec') {
      specTemplate = appendTemplate(specTemplate, rawLine.trimEnd());
    } else if (section === 'unit') {
      if (trimmed) unitTemplate = trimmed;
    } else if (section === 'code') {
      if (trimmed) codeTemplate = trimmed;
    } else if (section === 'price') {
      if (trimmed) priceExpr = trimmed;
    } else if (section === 'breakdown') {
      processBreakdownLine(rawLine);
    } else if (section === 'assign' || section === 'none') {
      processAssignLine(rawLine);
    }
  }

  const cleanCode = bareCode(code);
  const baseCode = cleanCode.replace(/\$+$/, '') || cleanCode;
  return {
    code: cleanCode,
    baseCode,
    parameters,
    statements,
    constraints,
    ...(codeTemplate !== undefined ? { codeTemplate } : {}),
    ...(unitTemplate !== undefined ? { unitTemplate } : {}),
    ...(summaryTemplate !== undefined ? { summaryTemplate } : {}),
    ...(textTemplate !== undefined ? { textTemplate: textTemplate.trim() } : {}),
    ...(priceExpr !== undefined ? { priceExpr } : {}),
    ...(specTemplate !== undefined ? { specTemplate: specTemplate.trim() } : {}),
    breakdown,
    rawBody
  };
}

const parsedCache = new WeakMap<readonly string[], Map<string, ParametricDefinition>>();

/**
 * Parses all `~P` parametric concept records from `budget.rawRecords` (cached by `rawRecords` reference).
 * Never mutates `rawRecords`, so `writeBc3` preserves every original `~P` record verbatim.
 */
export function parseBc3Parametrics(rawRecords: readonly string[]): Map<string, ParametricDefinition> {
  const cached = parsedCache.get(rawRecords);
  if (cached) return cached;

  const bodies = new Map<string, string[]>();
  for (const raw of rawRecords) {
    const fields = raw.split('|');
    if (!isBc3ParametricRecord(fields[0])) continue;
    const code = bareCode(fields[1] ?? '');
    if (!code) continue;
    // Remove trailing empty field after the final `|`
    const bodyParts = fields.slice(2);
    if (bodyParts.length > 0 && bodyParts[bodyParts.length - 1] === '') bodyParts.pop();
    const body = bodyParts.join('|');
    const list = bodies.get(code) ?? [];
    list.push(body);
    bodies.set(code, list);
  }

  const result = new Map<string, ParametricDefinition>();
  for (const [code, parts] of bodies) {
    result.set(code, parseBody(code, parts.join('\n')));
  }
  parsedCache.set(rawRecords, result);
  return result;
}

/** Lists all parametric definitions present in a budget or price bank. */
export function parametricConceptsOf(budget: Pick<Budget, 'rawRecords'>): ParametricDefinition[] {
  if (budget.rawRecords.length === 0) return [];
  return [...parseBc3Parametrics(budget.rawRecords).values()];
}

/** Returns the parametric definition for a concept key/code, or null if it is not parametric. */
export function parametricOf(budget: Pick<Budget, 'rawRecords' | 'concepts'>, conceptKey: string): ParametricDefinition | null {
  if (budget.rawRecords.length === 0) return null;
  const map = parseBc3Parametrics(budget.rawRecords);
  if (map.size === 0) return null;
  const concept = conceptOf(budget, conceptKey);
  const candidates = [concept?.code ?? conceptKey, ...(concept?.aliases ?? [])].map(bareCode);
  for (const c of candidates) {
    const found = map.get(c);
    if (found) return found;
  }
  return null;
}

/** True when `conceptKey` has a `~P` parametric definition in `budget`. */
export function isParametricConcept(budget: Pick<Budget, 'rawRecords' | 'concepts'>, conceptKey: string): boolean {
  return parametricOf(budget, conceptKey) !== null;
}

/** Default parameter selection (first option / default range value for every parameter). */
export function defaultParametricSelection(def: ParametricDefinition): Record<string, number> {
  const sel: Record<string, number> = {};
  for (const p of def.parameters) {
    sel[p.id] = p.kind === 'range' ? (p.range?.defaultValue ?? 0) : 1;
  }
  return sel;
}

// ---------------------------------------------------------------------------
// Safe recursive-descent expression evaluator (no eval / no Function)
// ---------------------------------------------------------------------------

type ExprVal = number | string | boolean;

type TokenKind = 'num' | 'str' | 'ident' | 'op' | 'lparen' | 'rparen' | 'comma' | 'qmark' | 'colon' | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // String literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let s = '';
      while (i < len && input[i] !== quote) {
        if (input[i] === '\\' && i + 1 < len) {
          const nxt = input[i + 1];
          s += nxt === 'n' ? '\n' : nxt === 't' ? '\t' : nxt;
          i += 2;
        } else {
          s += input[i++];
        }
      }
      if (i < len && input[i] === quote) i++;
      tokens.push({ kind: 'str', value: s });
      continue;
    }
    // Number literal
    if (/\d/.test(ch) || (ch === '.' && i + 1 < len && /\d/.test(input[i + 1]))) {
      let start = i;
      while (i < len && /[\d.]/.test(input[i])) i++;
      if (i < len && (input[i] === 'e' || input[i] === 'E')) {
        const expStart = i;
        i++;
        if (i < len && (input[i] === '+' || input[i] === '-')) i++;
        if (i < len && /\d/.test(input[i])) {
          while (i < len && /\d/.test(input[i])) i++;
        } else {
          i = expStart;
        }
      }
      tokens.push({ kind: 'num', value: input.slice(start, i) });
      continue;
    }
    // Identifier (supports `$a`, `#a`, `@a`, plain `ident`)
    if (/[A-Za-z_$#@]/.test(ch)) {
      let start = i++;
      while (i < len && /[A-Za-z0-9_]/.test(input[i])) i++;
      tokens.push({ kind: 'ident', value: input.slice(start, i) });
      continue;
    }
    // Two-character operators
    const two = input.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<>' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', value: ch });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', value: ch });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', value: ch });
      i++;
      continue;
    }
    if (ch === '?') {
      tokens.push({ kind: 'qmark', value: ch });
      i++;
      continue;
    }
    if (ch === ':') {
      tokens.push({ kind: 'colon', value: ch });
      i++;
      continue;
    }
    if ('+-*/%^=<>!'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    // Skip unknown punctuation safely
    i++;
  }
  tokens.push({ kind: 'eof', value: '' });
  return tokens;
}

interface EvalContext {
  vars: Map<string, ExprVal>;
  paramLabels: Map<string, string>;
  paramLetters: Map<string, string>;
  warnings: ParametricWarning[];
  steps: number;
}

function asNumber(v: ExprVal, ctx: EvalContext): number {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) {
      ctx.warnings.push({ kind: 'invalidNumber', detail: String(v) });
      return 0;
    }
    return v;
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(v.trim().replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function asBoolean(v: ExprVal): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0 && Number.isFinite(v);
  return v.length > 0 && v !== '0' && v.toLowerCase() !== 'false';
}

function asString(v: ExprVal): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (!Number.isFinite(v)) return '0';
  return String(roundTo(v, 6));
}

function evaluateExpression(source: string, ctx: EvalContext): ExprVal {
  const tokens = tokenize(source);
  let pos = 0;

  const peek = (): Token => tokens[pos] ?? { kind: 'eof', value: '' };
  const next = (): Token => tokens[pos++] ?? { kind: 'eof', value: '' };

  const tick = () => {
    ctx.steps++;
    if (ctx.steps > MAX_EVAL_STEPS) {
      throw new Error('STEP_LIMIT');
    }
  };

  const parseExpr = (): ExprVal => parseTernary();

  const parseTernary = (): ExprVal => {
    const cond = parseOr();
    if (peek().kind !== 'qmark') return cond;
    next(); // consume '?'
    tick();

    // Parse first branch; then check for either nested ternary (`x ? y : z`) or FIEBDC-3 N-way switch (`v1 : v2 : v3`)
    const branches: ExprVal[] = [parseOr()];
    // Handle nested ternary inside first branch if `branch1` itself was followed by `?`
    while (peek().kind === 'colon') {
      next(); // consume ':'
      tick();
      const candidate = parseOr();
      if (peek().kind === 'qmark') {
        // Nested ternary on the right side (e.g., `(a == 1) ? 10 : (a == 2) ? 20 : 30`)
        // Parse the rest of the nested ternary using `candidate` as its condition
        branches.push(finishNestedTernary(candidate));
        break;
      }
      branches.push(candidate);
    }

    return selectBranch(cond, branches, ctx);
  };

  const finishNestedTernary = (cond: ExprVal): ExprVal => {
    next(); // consume '?'
    tick();
    const branches: ExprVal[] = [parseOr()];
    while (peek().kind === 'colon') {
      next();
      tick();
      const candidate = parseOr();
      if (peek().kind === 'qmark') {
        branches.push(finishNestedTernary(candidate));
        break;
      }
      branches.push(candidate);
    }
    return selectBranch(cond, branches, ctx);
  };

  const parseOr = (): ExprVal => {
    let left = parseAnd();
    while (
      (peek().kind === 'op' && peek().value === '||') ||
      (peek().kind === 'ident' && peek().value.toUpperCase() === 'OR')
    ) {
      next();
      tick();
      const right = parseAnd();
      left = asBoolean(left) || asBoolean(right);
    }
    return left;
  };

  const parseAnd = (): ExprVal => {
    let left = parseEquality();
    while (
      (peek().kind === 'op' && peek().value === '&&') ||
      (peek().kind === 'ident' && peek().value.toUpperCase() === 'AND')
    ) {
      next();
      tick();
      const right = parseEquality();
      left = asBoolean(left) && asBoolean(right);
    }
    return left;
  };

  const parseEquality = (): ExprVal => {
    let left = parseComparison();
    while (peek().kind === 'op' && (peek().value === '==' || peek().value === '=' || peek().value === '!=' || peek().value === '<>')) {
      const op = next().value;
      tick();
      const right = parseComparison();
      const eq =
        typeof left === 'string' && typeof right === 'string'
          ? left === right
          : asNumber(left, ctx) === asNumber(right, ctx);
      left = op === '!=' || op === '<>' ? !eq : eq;
    }
    return left;
  };

  const parseComparison = (): ExprVal => {
    let left = parseAddSub();
    while (peek().kind === 'op' && (peek().value === '<' || peek().value === '<=' || peek().value === '>' || peek().value === '>=')) {
      const op = next().value;
      tick();
      const right = parseAddSub();
      const a = asNumber(left, ctx);
      const b = asNumber(right, ctx);
      left = op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
    }
    return left;
  };

  const parseAddSub = (): ExprVal => {
    let left = parseMulDiv();
    while (peek().kind === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value;
      tick();
      const right = parseMulDiv();
      if (op === '+' && (typeof left === 'string' || typeof right === 'string')) {
        left = asString(left) + asString(right);
      } else {
        const a = asNumber(left, ctx);
        const b = asNumber(right, ctx);
        left = op === '+' ? a + b : a - b;
      }
    }
    return left;
  };

  const parseMulDiv = (): ExprVal => {
    let left = parsePower();
    while (peek().kind === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = next().value;
      tick();
      const right = parsePower();
      const a = asNumber(left, ctx);
      const b = asNumber(right, ctx);
      if (op === '*') {
        left = a * b;
      } else if (b === 0) {
        ctx.warnings.push({ kind: 'divisionByZero', detail: source.slice(0, 60) });
        left = 0;
      } else {
        left = op === '/' ? a / b : a % b;
      }
    }
    return left;
  };

  const parsePower = (): ExprVal => {
    const base = parseUnary();
    if (peek().kind === 'op' && peek().value === '^') {
      next();
      tick();
      const exp = parsePower();
      const res = Math.pow(asNumber(base, ctx), asNumber(exp, ctx));
      return Number.isFinite(res) ? res : 0;
    }
    return base;
  };

  const parseUnary = (): ExprVal => {
    if (peek().kind === 'op' && peek().value === '-') {
      next();
      tick();
      return -asNumber(parseUnary(), ctx);
    }
    if (peek().kind === 'op' && peek().value === '+') {
      next();
      tick();
      return asNumber(parseUnary(), ctx);
    }
    if (
      (peek().kind === 'op' && peek().value === '!') ||
      (peek().kind === 'ident' && peek().value.toUpperCase() === 'NOT')
    ) {
      next();
      tick();
      return !asBoolean(parseUnary());
    }
    return parsePrimary();
  };

  const parsePrimary = (): ExprVal => {
    tick();
    const tok = peek();
    if (tok.kind === 'num') {
      next();
      const n = Number(tok.value);
      return Number.isFinite(n) ? n : 0;
    }
    if (tok.kind === 'str') {
      next();
      return tok.value;
    }
    if (tok.kind === 'lparen') {
      next();
      const inner = parseExpr();
      if (peek().kind === 'rparen') next();
      return inner;
    }
    if (tok.kind === 'ident') {
      next();
      const rawName = tok.value;
      // Function call
      if (peek().kind === 'lparen') {
        next(); // consume '('
        const args: ExprVal[] = [];
        if (peek().kind !== 'rparen' && peek().kind !== 'eof') {
          args.push(parseExpr());
          while (peek().kind === 'comma') {
            next();
            args.push(parseExpr());
          }
        }
        if (peek().kind === 'rparen') next();
        return callBuiltin(rawName.toUpperCase(), args, ctx);
      }
      // Special prefix references: `#a` (option label), `@a` (option letter), `$a` (variable/param)
      if (rawName.startsWith('#')) {
        const key = rawName.slice(1).toLowerCase();
        return ctx.paramLabels.get(key) ?? '';
      }
      if (rawName.startsWith('@')) {
        const key = rawName.slice(1).toLowerCase();
        return ctx.paramLetters.get(key) ?? '';
      }
      const key = rawName.startsWith('$') ? rawName.slice(1).toLowerCase() : rawName.toLowerCase();
      if (key === 'true') return true;
      if (key === 'false') return false;
      return ctx.vars.get(key) ?? 0;
    }
    return 0;
  };

  try {
    return parseExpr();
  } catch (err) {
    if (err instanceof Error && err.message === 'STEP_LIMIT') {
      ctx.warnings.push({ kind: 'stepLimit', detail: source.slice(0, 60) });
    } else {
      ctx.warnings.push({ kind: 'badExpression', detail: source.slice(0, 60) });
    }
    return 0;
  }
}

function selectBranch(cond: ExprVal, branches: readonly ExprVal[], ctx: EvalContext): ExprVal {
  if (branches.length === 0) return 0;
  if (branches.length === 1) return branches[0];
  if (branches.length === 2) {
    if (typeof cond === 'boolean') return cond ? branches[0] : branches[1];
    const n = Math.round(asNumber(cond, ctx));
    // Harmonious for both boolean numeric (1 -> v1, 0 -> v2) and 1-based FIEBDC-3 2-option param (1 -> v1, 2 -> v2)
    return n === 1 ? branches[0] : branches[1];
  }
  // FIEBDC-3 N-way 1-based selector (`a ? v1 : v2 : v3 : ...`)
  const idx = Math.round(asNumber(cond, ctx));
  if (idx >= 1 && idx <= branches.length) return branches[idx - 1];
  return typeof branches[0] === 'string' ? '' : 0;
}

function callBuiltin(name: string, args: readonly ExprVal[], ctx: EvalContext): ExprVal {
  const num = (i: number) => asNumber(args[i] ?? 0, ctx);
  switch (name) {
    case 'ABS': return Math.abs(num(0));
    case 'MIN': return args.length === 0 ? 0 : Math.min(...args.map((a) => asNumber(a, ctx)));
    case 'MAX': return args.length === 0 ? 0 : Math.max(...args.map((a) => asNumber(a, ctx)));
    case 'ROUND': return roundTo(num(0), args.length > 1 ? Math.trunc(num(1)) : 0);
    case 'INT': return Math.trunc(num(0));
    case 'FLOOR': return Math.floor(num(0));
    case 'CEIL': return Math.ceil(num(0));
    case 'SQRT': return num(0) < 0 ? 0 : Math.sqrt(num(0));
    case 'POW': {
      const res = Math.pow(num(0), num(1));
      return Number.isFinite(res) ? res : 0;
    }
    case 'IF':
    case 'IIF':
      return asBoolean(args[0] ?? false) ? (args[1] ?? 0) : (args[2] ?? 0);
    case 'CHOOSE': {
      const idx = Math.round(num(0));
      return idx >= 1 && idx < args.length ? args[idx] : '';
    }
    case 'TEXT': {
      const arg = args[0];
      return typeof arg === 'string' ? arg : asString(arg ?? '');
    }
    case 'NUM': {
      const s = asString(args[0] ?? '');
      return leadingNumber(s) ?? 0;
    }
    case 'UPPER': return asString(args[0] ?? '').toUpperCase();
    case 'LOWER': return asString(args[0] ?? '').toLowerCase();
    case 'TRIM': return asString(args[0] ?? '').trim();
    case 'LEN': return asString(args[0] ?? '').length;
    default:
      ctx.warnings.push({ kind: 'badExpression', detail: `${name}(...)` });
      return 0;
  }
}

/**
 * Interpolates a template string (`\R`, `\T`, `\U`, `\N`, child code):
 * - `{expr}` and `$(expr)` evaluate expressions.
 * - `$a`, `#a`, `%a` substitute the chosen option label (or formatted range value) for parameter `a`.
 * - `@a` substitutes the chosen option letter for parameter `a`.
 */
function interpolateTemplate(template: string, ctx: EvalContext): string {
  // 1. Replace `$(...)` expressions (supporting nested parentheses)
  let out = replaceBalanced(template, '$(', ')', (inner) => asString(evaluateExpression(inner, ctx)));
  // 2. Replace `{...}` expressions (supporting nested braces/strings)
  out = replaceBalanced(out, '{', '}', (inner) => asString(evaluateExpression(inner, ctx)));
  // 3. Replace parameter text shortcuts `$a`, `#a`, `%a` and letter `@a`
  out = out.replace(/([$#%@])([a-z]|p\d+)\b/gi, (match, prefix: string, rawId: string) => {
    const id = rawId.toLowerCase();
    if (prefix === '@') return ctx.paramLetters.get(id) ?? match;
    const label = ctx.paramLabels.get(id);
    if (label !== undefined) return label;
    const v = ctx.vars.get(id);
    return v !== undefined ? asString(v) : match;
  });
  // Normalize double spaces per line without collapsing intentional line breaks
  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .join('\n')
    .trim();
}

function replaceBalanced(text: string, open: string, close: string, fn: (inner: string) => string): string {
  let result = '';
  let i = 0;
  while (i < text.length) {
    const idx = text.indexOf(open, i);
    if (idx < 0) {
      result += text.slice(i);
      break;
    }
    result += text.slice(i, idx);
    let depth = 1;
    let j = idx + open.length;
    let inQuote: string | null = null;
    while (j < text.length && depth > 0) {
      const ch = text[j];
      if (inQuote) {
        if (ch === '\\') j += 2;
        else {
          if (ch === inQuote) inQuote = null;
          j++;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        j++;
        continue;
      }
      if (text.startsWith(open, j)) {
        depth++;
        j += open.length;
        continue;
      }
      if (text.startsWith(close, j)) {
        depth--;
        if (depth === 0) break;
        j += close.length;
        continue;
      }
      j++;
    }
    if (depth === 0) {
      const inner = text.slice(idx + open.length, j);
      result += fn(inner);
      i = j + close.length;
    } else {
      result += text.slice(idx);
      break;
    }
  }
  return result;
}

function sanitizeBc3Code(raw: string): string {
  const cleaned = raw.replace(/[~|\\#;%&\s\x00-\x1f]+/g, '').trim().slice(0, 20);
  if (!cleaned || cleaned.toUpperCase() === 'NUL') return 'P01';
  return cleaned;
}

function formatRangeCodeSuffix(value: number): string {
  return String(roundTo(value, 3)).replace('-', 'm').replace('.', '_');
}

function normalizeSelection(
  def: ParametricDefinition,
  input: Readonly<Record<string, number>>
): Record<string, number> {
  const sel: Record<string, number> = {};
  for (const p of def.parameters) {
    const raw = input[p.id];
    if (p.kind === 'range' && p.range) {
      const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : p.range.defaultValue;
      sel[p.id] = Math.min(p.range.max, Math.max(p.range.min, n));
    } else {
      const maxOpt = Math.max(1, p.options.length);
      const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 1;
      sel[p.id] = Math.min(maxOpt, Math.max(1, n));
    }
  }
  return sel;
}

/**
 * Evaluates a FIEBDC-3 parametric concept (`~P`) for a given parameter selection.
 * All money calculations delegate strictly to `breakdownAmounts`, `directCosts`, and `priceWithIndirect` (`amounts.ts`).
 */
export function evaluateParametric(
  sourceBudget: Budget,
  sourceAmounts: Pick<BudgetAmounts, 'basis'>,
  def: ParametricDefinition,
  selectionInput: Readonly<Record<string, number>>,
  target?: { budget: Budget; amounts: Pick<BudgetAmounts, 'basis'> }
): EvaluatedParametric {
  const selection = normalizeSelection(def, selectionInput);
  const warnings: ParametricWarning[] = [];
  const vars = new Map<string, ExprVal>();
  const paramLabels = new Map<string, string>();
  const paramLetters = new Map<string, string>();

  const parentConcept = conceptOf(sourceBudget, def.code);
  vars.set('code', def.baseCode);
  vars.set('unit', parentConcept?.unit ?? '');

  let defaultSuffix = '';
  for (const p of def.parameters) {
    const val = selection[p.id];
    vars.set(p.id, val);
    if (p.kind === 'range') {
      const formatted = String(roundTo(val, 4));
      paramLabels.set(p.id, formatted);
      const suffix = formatRangeCodeSuffix(val);
      paramLetters.set(p.id, suffix);
      defaultSuffix += (defaultSuffix ? '_' : '') + suffix;
    } else {
      const opt = p.options[val - 1];
      const letter = opt?.letter ?? optionLetter(val);
      paramLabels.set(p.id, opt?.label ?? String(val));
      paramLetters.set(p.id, letter);
      defaultSuffix += letter;
    }
  }

  const ctx: EvalContext = { vars, paramLabels, paramLetters, warnings, steps: 0 };

  // 1. Run auxiliary variable assignments (`\A`, `\V`, `\K`)
  for (const stmt of def.statements) {
    if (stmt.condition && !asBoolean(evaluateExpression(stmt.condition, ctx))) continue;
    const val = evaluateExpression(stmt.expr, ctx);
    ctx.vars.set(stmt.variable, val);
  }

  // 2. Evaluate constraints (`\X`)
  let valid = true;
  let invalidReason: string | undefined;
  for (const c of def.constraints) {
    if (asBoolean(evaluateExpression(c.condition, ctx))) {
      valid = false;
      invalidReason = c.message ? interpolateTemplate(c.message, ctx) : undefined;
      break;
    }
  }

  // 3. Resolve code, unit, summary, long text, spec text
  const rawCode = def.codeTemplate
    ? interpolateTemplate(def.codeTemplate, ctx)
    : `${def.baseCode}${defaultSuffix}`;
  const code = sanitizeBc3Code(rawCode);
  const unit = def.unitTemplate ? interpolateTemplate(def.unitTemplate, ctx) : (parentConcept?.unit ?? '');
  const summary = def.summaryTemplate
    ? interpolateTemplate(def.summaryTemplate, ctx)
    : (parentConcept?.summary ?? code);
  const text = def.textTemplate !== undefined
    ? interpolateTemplate(def.textTemplate, ctx)
    : (parentConcept?.text ?? '');
  const specText = def.specTemplate !== undefined ? interpolateTemplate(def.specTemplate, ctx) : undefined;

  // 4. Resolve breakdown lines (`\C` / `\D`)
  const decimals = target?.budget.decimals ?? sourceBudget.decimals;
  const breakdown: BreakdownLine[] = [];
  const missingChildren: string[] = [];
  const missingSet = new Set<string>();

  for (const tpl of def.breakdown) {
    if (tpl.condition && !asBoolean(evaluateExpression(tpl.condition, ctx))) continue;
    const resolvedChildRaw =
      tpl.codeExpr.includes('{') || tpl.codeExpr.includes('$') || tpl.codeExpr.includes('#') || tpl.codeExpr.includes('@') || tpl.codeExpr.includes('%')
        ? interpolateTemplate(tpl.codeExpr, ctx)
        : tpl.codeExpr.includes('?')
          ? asString(evaluateExpression(tpl.codeExpr, ctx))
          : tpl.codeExpr.trim();
    const childCode = bareCode(resolvedChildRaw);
    if (!childCode) continue;

    const factorRaw = asNumber(evaluateExpression(tpl.factorExpr, ctx), ctx);
    const yieldRaw = asNumber(evaluateExpression(tpl.yieldExpr, ctx), ctx);
    const factor = roundTo(factorRaw, decimals.factor);
    const yld = roundTo(yieldRaw, decimals.yield);
    // In FIEBDC-3 parametric records, a yield or factor of 0 disables the resource for this option combination.
    if (factor === 0 || yld === 0) continue;

    const percentCodes = tpl.percentCodesExpr
      ? interpolateTemplate(tpl.percentCodesExpr, ctx)
          .split(';')
          .map((c) => bareCode(c))
          .filter(Boolean)
      : undefined;

    if (!conceptOf(sourceBudget, childCode) && !missingSet.has(childCode)) {
      missingSet.add(childCode);
      missingChildren.push(childCode);
      warnings.push({ kind: 'missingChild', detail: childCode });
    }

    breakdown.push({
      code: childCode,
      factor,
      yield: yld,
      ...(percentCodes && percentCodes.length > 0 ? { percentCodes } : {})
    });
  }

  // 5. Evaluate exact direct cost, breakdown amounts & final unit price using `amounts.ts`
  let explicitDirectPrice: number | null = null;
  if (breakdown.length === 0) {
    if (def.priceExpr) {
      explicitDirectPrice = roundTo(asNumber(evaluateExpression(def.priceExpr, ctx), ctx), decimals.itemPrice);
    } else if (ctx.vars.has('precio')) {
      explicitDirectPrice = roundTo(asNumber(ctx.vars.get('precio')!, ctx), decimals.itemPrice);
    } else if (parentConcept && parentConcept.prices[0] !== undefined) {
      explicitDirectPrice = roundTo(parentConcept.prices[0], decimals.itemPrice);
    }
  }

  const evalConcept: Concept = {
    code,
    unit,
    summary,
    ...(text ? { text } : {}),
    prices: explicitDirectPrice !== null ? [explicitDirectPrice] : [],
    breakdown
  };

  // Build temporary budget with target decimals & rates (or source's if no target) so `amounts.ts` computes exact figures.
  const priceBudget: Budget = {
    ...sourceBudget,
    decimals,
    rates: target?.budget.rates ?? sourceBudget.rates,
    concepts: {
      ...sourceBudget.concepts,
      [code]: evalConcept
    }
  };
  const basis: PriceBasis = target?.amounts.basis ?? sourceAmounts.basis;

  let bd: ReturnType<typeof breakdownAmounts> | null = null;
  let directCost = 0;
  let hasPrice = false;
  if (breakdown.length > 0) {
    bd = breakdownAmounts(priceBudget, code);
    directCost = bd.direct;
    hasPrice = directCost > 0 || bd.lines.some((l) => l.price !== 0);
  } else if (explicitDirectPrice !== null) {
    directCost = explicitDirectPrice;
    hasPrice = explicitDirectPrice !== 0;
  }

  const unitPrice = hasPrice || directCost !== 0
    ? priceWithIndirect(breakdown.length > 0 ? directCost : roundTo(directCost, decimals.itemPrice), priceBudget, basis)
    : 0;
  const indirectCost = basis.addIndirect && (hasPrice || directCost !== 0)
    ? roundTo((directCost * priceBudget.rates.indirect) / 100, decimals.breakdownAmount)
    : 0;

  const breakdownPreview: ParametricBreakdownPreviewLine[] = bd
    ? bd.lines.map((l) => {
        const childConcept = conceptOf(sourceBudget, l.line.code);
        return {
          code: l.line.code,
          summary: childConcept?.summary ?? '',
          unit: childConcept?.unit ?? '',
          factor: l.line.factor,
          yield: l.line.yield,
          quantity: l.quantity,
          price: l.price,
          amount: l.amount,
          percent: l.percent,
          missing: !childConcept || Boolean(childConcept.missing)
        };
      })
    : [];

  return {
    definition: def,
    selection,
    code,
    unit,
    summary,
    text,
    breakdown,
    breakdownPreview,
    directCost,
    indirectCost,
    unitPrice,
    hasPrice,
    valid,
    ...(invalidReason ? { invalidReason } : {}),
    missingChildren,
    warnings,
    ...(specText ? { specText } : {})
  };
}

function roundChildConcept(concept: Concept, decimals: BudgetDecimals): Concept {
  if (concept.chapter || PERCENT_MARK.test(concept.code) || concept.prices.length === 0) return concept;
  const places = concept.breakdown.length > 0 ? decimals.auxiliaryPrice : decimals.simplePrice;
  return { ...concept, prices: concept.prices.map((p) => roundTo(p, places)) };
}

function collectBreakdownConcepts(
  sourceBudget: Budget,
  lines: readonly BreakdownLine[],
  decimals: BudgetDecimals,
  out: Record<string, Concept>,
  seen: Set<string>
): void {
  for (const line of lines) {
    if (seen.has(line.code)) continue;
    seen.add(line.code);
    const child = conceptOf(sourceBudget, line.code);
    if (!child) continue;
    const { aliases: _drop, ...clean } = roundChildConcept(child, decimals);
    out[line.code] = { ...clean, breakdown: clean.breakdown.map((b) => ({ ...b })) };
    if (clean.breakdown.length > 0) {
      collectBreakdownConcepts(sourceBudget, clean.breakdown, decimals, out, seen);
    }
  }
}

function breakdownSignature(lines: readonly BreakdownLine[]): string {
  return JSON.stringify(lines.map((l) => [l.code, l.factor, l.yield, l.percentCodes ?? []]));
}

/**
 * Prepares a single-undo-step `BudgetChange` to insert an evaluated parametric item (and all its
 * breakdown concepts recursively) into `targetBudget`, detecting any code conflicts cleanly.
 */
export function prepareParametricInsert(
  targetBudget: Budget,
  targetAmounts: BudgetAmounts,
  sourceBudget: Budget,
  sourceAmounts: Pick<BudgetAmounts, 'basis'>,
  evaluated: EvaluatedParametric,
  quantity = 1
): PreparedParametricInsert {
  const currencyMismatch = currencyMismatchOf(sourceBudget, targetBudget);
  const decimalsMismatch = decimalsMismatchOf(sourceBudget.decimals, targetBudget.decimals);

  const concepts: Record<string, Concept> = {};
  const seen = new Set<string>([evaluated.code]);
  collectBreakdownConcepts(sourceBudget, evaluated.breakdown, targetBudget.decimals, concepts, seen);

  const mainConcept: Concept = {
    code: evaluated.code,
    unit: evaluated.unit,
    summary: evaluated.summary,
    ...(evaluated.text ? { text: evaluated.text } : {}),
    prices: [roundTo(evaluated.directCost, targetBudget.decimals.itemPrice)],
    breakdown: evaluated.breakdown.map((b) => ({ ...b }))
  };
  concepts[evaluated.code] = mainConcept;

  // Ensure the inserted item's price in `targetBudget` matches `evaluated.unitPrice` regardless of `basis.from`
  if (targetAmounts.basis.from === 'written' && evaluated.breakdown.length > 0 && evaluated.hasPrice) {
    const tempBudget: Budget = { ...targetBudget, concepts };
    const direct = directCosts(tempBudget);
    const updated = withPrice(tempBudget, targetAmounts.basis, evaluated.code, evaluated.unitPrice, direct(evaluated.code));
    concepts[evaluated.code] = updated;
    if (updated.breakdown.some(isAdjustment)) {
      concepts[ADJUSTMENT] ??= conceptOf(targetBudget, ADJUSTMENT) ?? adjustmentConcept();
    }
  }

  const safeQty = Number.isFinite(quantity) && quantity >= 0 ? roundTo(quantity, targetBudget.decimals.quantity) : 1;
  const item: BudgetItem = {
    id: evaluated.code,
    concept: evaluated.code,
    code: evaluated.code,
    chapter: false,
    quantity: safeQty,
    lines: [],
    children: []
  };

  const clip: BudgetClip = {
    items: [item],
    concepts,
    ...(sourceBudget.header.priceLabels.length > 0
      ? { priceLabels: [targetBudget.header.priceLabels[0] ?? '', ...sourceBudget.header.priceLabels.slice(1)] }
      : {})
  };

  const conflictKeys = conflictsOf(targetBudget, clip);
  const targetDirect = directCosts(targetBudget);
  const clipBudget: Budget = { ...targetBudget, concepts };
  const clipDirect = directCosts(clipBudget);
  const conflicts: BankConceptConflict[] = [];

  for (const key of conflictKeys) {
    const existing = conceptOf(targetBudget, key);
    const incoming = concepts[key];
    if (!existing || !incoming || existing.chapter || incoming.chapter) continue;
    const shownBasis: PriceBasis =
      key === evaluated.code ? targetAmounts.basis : { ...targetAmounts.basis, addIndirect: false };
    const existingCost =
      shownBasis.from === 'written'
        ? (existing.prices[0] || targetDirect(key) || 0)
        : (targetDirect(key) || existing.prices[0] || 0);
    const incomingCost =
      shownBasis.from === 'written'
        ? (incoming.prices[0] || clipDirect(key) || 0)
        : (clipDirect(key) || incoming.prices[0] || 0);
    const targetPrice = existingCost ? priceWithIndirect(existingCost, targetBudget, shownBasis) : null;
    const incomingPrice = incomingCost ? priceWithIndirect(incomingCost, targetBudget, shownBasis) : null;

    const differences: ConflictDifference[] = [];
    if (targetPrice !== incomingPrice) differences.push('price');
    if (existing.summary !== incoming.summary) differences.push('summary');
    if ((existing.text ?? '') !== (incoming.text ?? '')) differences.push('text');
    if (existing.unit !== incoming.unit) differences.push('unit');
    if (breakdownSignature(existing.breakdown) !== breakdownSignature(incoming.breakdown)) differences.push('breakdown');
    if (differences.length === 0) continue;

    conflicts.push({
      key,
      bankCode: incoming.code,
      targetKey: key,
      targetCode: existing.code,
      matchedByAlias: false,
      targetPrice,
      bankPrice: incomingPrice,
      targetSummary: existing.summary,
      bankSummary: incoming.summary,
      targetUnit: existing.unit,
      bankUnit: incoming.unit,
      differences
    });
  }

  const buildChange = (
    parentId: string,
    at: number,
    resolutions: InsertConflict | Readonly<Record<string, InsertConflict>> = 'rename'
  ): BudgetChange | null => {
    if (!evaluated.valid) return null;
    const asked = new Set(conflicts.map((c) => c.key));
    const chosen: Record<string, InsertConflict> = {};
    for (const key of conflictKeys) {
      if (conceptOf(targetBudget, key)?.chapter) chosen[key] = 'rename';
      else if (!asked.has(key)) chosen[key] = 'keep';
      else chosen[key] = typeof resolutions === 'string' ? resolutions : Object.hasOwn(resolutions, key) ? resolutions[key] : 'rename';
    }
    return {
      do: 'insert',
      parent: parentId,
      at,
      clip,
      conflict: chosen
    };
  };

  // Unused param suppression when sourceAmounts is passed for consistency with `evaluateParametric`
  void sourceAmounts;

  return {
    evaluated,
    clip,
    conflicts,
    currencyMismatch,
    decimalsMismatch,
    buildChange
  };
}
