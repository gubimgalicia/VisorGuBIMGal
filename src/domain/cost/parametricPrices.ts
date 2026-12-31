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
import { ParametricError, parseDescription, replaceIn, runDescription, type Description, type DescriptionResult } from './parametricLanguage';

const PERCENT_MARK = /[%&]/;
/** The line of the auxiliary means, when a description has them. */
const AUXILIARY = '%';
/** One that calls another one that calls another one... */
const MAX_DEPTH = 12;

/** True for FIEBDC-3 parametric record tags (`~P`). Called in one line by `bc3Read.ts`. */
export function isBc3ParametricRecord(tag: string | undefined): boolean {
  return (tag ?? '').trim().toUpperCase() === 'P';
}

export interface ParametricOption {
  /** From 1. */
  index: number;
  /** What it adds to the code. */
  letter: string;
  label: string;
}

export interface ParametricParameter {
  /** Its variable: `A`, `B`... and from `O` those of the whole work. */
  id: string;
  name: string;
  options: readonly ParametricOption[];
}

export interface ParametricDefinition {
  /** As in `~P`: it ends in `$`. */
  code: string;
  /** Without the `$`: what every code that comes from it begins with. */
  baseCode: string;
  parameters: readonly ParametricParameter[];
  /** Help to choose. */
  comments: readonly string[];
  /** First that of the whole work, if there is one. */
  descriptions: readonly Description[];
  /** The sentence that cannot be read, when there is one. */
  unreadable: string | null;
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
  selection: Readonly<Record<string, number>>;
  code: string;
  unit: string;
  summary: string;
  text: string;
  breakdown: readonly BreakdownLine[];
  breakdownPreview: readonly ParametricBreakdownPreviewLine[];
  /** Concepts that are in no file: those of other parametric ones that its breakdown calls. */
  generated: Readonly<Record<string, Concept>>;
  /** Direct cost before target indirect costs. */
  directCost: number;
  /** Indirect cost added on top of direct cost (when `addIndirect` is active). */
  indirectCost: number;
  /** Final unit price (with target indirect costs when applicable). */
  unitPrice: number;
  hasPrice: boolean;
  /** False when those options do not go together, or when something of it cannot be worked out. */
  valid: boolean;
  invalidReason?: string;
  /** The sentence that cannot be worked out: nothing is inserted with a price that is not sure. */
  unreadable: string | null;
  missingChildren: readonly string[];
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

function definitionOf(code: string, body: string, work: Description | null): ParametricDefinition {
  const baseCode = code.replace(/\$+$/, '') || code;
  try {
    const own = parseDescription(body);
    const descriptions = work ? [work, own] : [own];
    const parameters = [own, ...(work ? [work] : [])].flatMap((d) =>
      d.parameters.map(({ id, name, options }) => ({ id, name, options: options.map((o, i) => ({ index: i + 1, ...o })) }))
    );
    return { code, baseCode, parameters, comments: own.comments, descriptions, unreadable: null };
  } catch (err) {
    if (!(err instanceof ParametricError)) throw err;
    return { code, baseCode, parameters: [], comments: [], descriptions: [], unreadable: err.sentence };
  }
}

const parsedCache = new WeakMap<readonly string[], Map<string, ParametricDefinition>>();

/**
 * The parametric concepts of `budget.rawRecords`, which stay as they are. Those that only a program of their maker can
 * work out (a DLL) have no description, and are left out.
 */
export function parseBc3Parametrics(rawRecords: readonly string[]): Map<string, ParametricDefinition> {
  const cached = parsedCache.get(rawRecords);
  if (cached) return cached;
  const bodies = new Map<string, string>();
  for (const raw of rawRecords) {
    const fields = raw.split('|');
    if (isBc3ParametricRecord(fields[0]) && fields[2]?.trim()) bodies.set(bareCode(fields[1] ?? ''), fields[2]);
  }
  const result = new Map<string, ParametricDefinition>();
  const whole = bodies.get('');
  let work: Description | null = null;
  let broken: string | null = null;
  try {
    if (whole !== undefined) work = parseDescription(whole, true);
  } catch (err) {
    if (!(err instanceof ParametricError)) throw err;
    broken = err.sentence;
  }
  for (const [code, body] of bodies) {
    if (code === '') continue;
    const definition = definitionOf(code, body, work);
    result.set(code, broken === null ? definition : { ...definition, unreadable: broken });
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

/** The first option of each parameter. */
export function defaultParametricSelection(def: ParametricDefinition): Record<string, number> {
  return Object.fromEntries(def.parameters.map((p) => [p.id, 1]));
}

function normalizeSelection(def: ParametricDefinition, input: Readonly<Record<string, number>>): Record<string, number> {
  return Object.fromEntries(
    def.parameters.map(({ id, options }) => {
      const place = Math.round(input[id] ?? 1);
      return [id, Number.isFinite(place) ? Math.min(options.length, Math.max(1, place)) : 1];
    })
  );
}

const isOfWork = (id: string): boolean => id >= 'O';
const codeOf = (def: ParametricDefinition, selection: Readonly<Record<string, number>>): string =>
  def.baseCode + def.parameters.filter((p) => !isOfWork(p.id)).map((p) => p.options[selection[p.id] - 1]?.letter ?? '').join('');

/** The parametric concept that a code comes from, and its options: `PBPO.2ab` is the first and the second of `PBPO.2$`. */
function familyOf(definitions: ReadonlyMap<string, ParametricDefinition>, code: string): { def: ParametricDefinition; selection: Record<string, number> } | null {
  // The longest name first: `AB$` and `ABC$` may both begin like it.
  for (let length = code.length; length > 0; length--) {
    const def = definitions.get(`${code.slice(0, length)}$`);
    if (!def) continue;
    const own = def.parameters.filter((p) => !isOfWork(p.id));
    const letters = [...code.slice(length)];
    if (own.length !== letters.length) continue;
    const places = own.map((p, i) => p.options.findIndex((o) => o.letter === letters[i]) + 1);
    if (places.every((place) => place > 0)) return { def, selection: Object.fromEntries(own.map((p, i) => [p.id, places[i]])) };
  }
  return null;
}

/** Not in the file, or only named in it. */
const isMissing = (budget: Budget, code: string): boolean => conceptOf(budget, code)?.missing ?? conceptOf(budget, code) === undefined;

interface Resolved {
  code: string;
  concept: Concept;
  specText?: string;
}

/** The concept that those options give, with those of the parametric ones that it calls in `made`. Throws `ParametricError`. */
function resolve(
  source: Budget,
  def: ParametricDefinition,
  selection: Readonly<Record<string, number>>,
  decimals: BudgetDecimals,
  made: Record<string, Concept>,
  missing: Set<string>,
  path: readonly string[]
): Resolved | { refused: string } {
  if (def.unreadable !== null) throw new ParametricError(def.unreadable);
  const result: DescriptionResult = runDescription(def.descriptions, selection);
  if (result.refused !== null) return { refused: result.refused };
  const code = codeOf(def, selection);
  if (path.includes(code) || path.length > MAX_DEPTH) throw new ParametricError(code);
  const family = conceptOf(source, def.code);
  const breakdown: BreakdownLine[] = [];
  // A price that is written goes before the breakdown.
  if (result.price === null) {
    for (const line of result.lines) {
      const child = bareCode(line.code);
      const [factor, yields] = [roundTo(line.factor, decimals.factor), roundTo(line.yield, decimals.yield)];
      if (factor === 0 || yields === 0) continue;
      if (isMissing(source, child) && !Object.hasOwn(made, child)) {
        const from = familyOf(parseBc3Parametrics(source.rawRecords), child);
        if (!from) missing.add(child);
        else {
          // Those of the whole work are the same for all.
          const inner = resolve(source, from.def, { ...normalizeSelection(from.def, selection), ...from.selection }, decimals, made, missing, [...path, code]);
          if ('refused' in inner) return inner;
          made[child] = inner.concept;
        }
      }
      breakdown.push({ code: child, factor, yield: yields });
    }
    if (result.aux !== null && result.aux !== 0) {
      if (!conceptOf(source, AUXILIARY)) made[AUXILIARY] ??= { code: AUXILIARY, unit: '%', summary: 'Medios auxiliares', prices: [], breakdown: [] };
      breakdown.push({ code: AUXILIARY, factor: 1, yield: roundTo(result.aux, decimals.yield) });
    }
  }
  const { replaced, variables } = result;
  const text = replaced.text ?? replaceIn(family?.text ?? '', variables);
  // With neither of them, the price of its `~C` is the one that there is.
  const price = result.price ?? (breakdown.length === 0 ? family?.prices[0] : undefined);
  return {
    code,
    concept: {
      code,
      unit: family?.unit ?? '',
      summary: replaced.summary ?? replaceIn(family?.summary ?? code, variables),
      ...(text ? { text } : {}),
      ...(family?.type !== undefined ? { type: family.type } : {}),
      prices: price === undefined ? [] : [roundTo(price, decimals.itemPrice)],
      breakdown
    },
    ...(replaced.specs ? { specText: replaced.specs } : {})
  };
}

/** What a parametric concept is with those options. The money comes from `amounts.ts`. */
export function evaluateParametric(
  sourceBudget: Budget,
  sourceAmounts: Pick<BudgetAmounts, 'basis'>,
  def: ParametricDefinition,
  selectionInput: Readonly<Record<string, number>>,
  target?: { budget: Budget; amounts: Pick<BudgetAmounts, 'basis'> }
): EvaluatedParametric {
  const selection = normalizeSelection(def, selectionInput);
  const decimals = target?.budget.decimals ?? sourceBudget.decimals;
  const generated: Record<string, Concept> = {};
  const missing = new Set<string>();
  const family = conceptOf(sourceBudget, def.code);
  const code = codeOf(def, selection);
  const nothing: EvaluatedParametric = {
    definition: def, selection, code, unit: family?.unit ?? '', summary: family?.summary ?? code, text: '', breakdown: [], breakdownPreview: [], generated: {},
    directCost: 0, indirectCost: 0, unitPrice: 0, hasPrice: false, valid: false, unreadable: null, missingChildren: []
  };
  let resolved: Resolved;
  try {
    const found = resolve(sourceBudget, def, selection, decimals, generated, missing, []);
    if ('refused' in found) return { ...nothing, ...(found.refused ? { invalidReason: found.refused } : {}) };
    resolved = found;
  } catch (err) {
    if (!(err instanceof ParametricError)) throw err;
    return { ...nothing, unreadable: err.sentence };
  }
  const { concept } = resolved;
  const { breakdown } = concept;
  const concepts = { ...sourceBudget.concepts, ...generated, [code]: concept };
  const priceBudget: Budget = { ...sourceBudget, decimals, rates: target?.budget.rates ?? sourceBudget.rates, concepts };
  const basis: PriceBasis = target?.amounts.basis ?? sourceAmounts.basis;

  const bd = breakdown.length > 0 ? breakdownAmounts(priceBudget, code) : null;
  const directCost = bd ? bd.direct : (concept.prices[0] ?? 0);
  const hasPrice = directCost !== 0;
  const unitPrice = hasPrice ? priceWithIndirect(directCost, priceBudget, basis) : 0;
  const indirectCost = basis.addIndirect && hasPrice ? roundTo((directCost * priceBudget.rates.indirect) / 100, decimals.breakdownAmount) : 0;
  return {
    definition: def,
    selection,
    code,
    unit: concept.unit,
    summary: concept.summary,
    text: concept.text ?? '',
    breakdown,
    breakdownPreview: (bd?.lines ?? []).map((l) => {
      const child = conceptOf(priceBudget, l.line.code);
      return {
        code: l.line.code,
        summary: child?.summary ?? '',
        unit: child?.unit ?? '',
        factor: l.line.factor,
        yield: l.line.yield,
        quantity: l.quantity,
        price: l.price,
        amount: l.amount,
        percent: l.percent,
        missing: !child || Boolean(child.missing)
      };
    }),
    generated,
    directCost,
    indirectCost,
    unitPrice,
    hasPrice,
    valid: true,
    unreadable: null,
    missingChildren: [...missing],
    ...(resolved.specText ? { specText: resolved.specText } : {})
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
  source: Budget,
  sourceAmounts: Pick<BudgetAmounts, 'basis'>,
  evaluated: EvaluatedParametric,
  quantity = 1
): PreparedParametricInsert {
  const sourceBudget: Budget = { ...source, concepts: { ...source.concepts, ...evaluated.generated } };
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
