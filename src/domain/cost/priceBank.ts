import { budgetAmounts, directCosts, priceWithIndirect, type BudgetAmounts, type PriceBasis } from './amounts';
import { budgetRows, findItem, searchable, titleOf, type BudgetRow } from './budgetRows';
import { parseMeasureUnit } from './compareQuantities';
import { leavesOf } from './costLinks';
import {
  ADJUSTMENT,
  adjustmentConcept,
  clipOf,
  conflictsOf,
  editBudget,
  isAdjustment,
  withPrice,
  type BudgetChange,
  type BudgetClip,
  type InsertConflict
} from './editBudget';
import { roundTo } from './measurement';
import {
  conceptOf,
  type BreakdownLine,
  type Budget,
  type BudgetDecimals,
  type BudgetItem,
  type Concept
} from './types';

const PERCENT_MARK = /[%&]/;

export type BankConflictAction = InsertConflict;

export type ConflictDifference = 'price' | 'summary' | 'text' | 'unit' | 'breakdown';

export interface BankCurrencyMismatch {
  bank: string;
  target: string;
}

export interface BankConceptConflict {
  /** Key inside the prepared clip (matches `targetKey` when matched by code or synonym). */
  key: string;
  /** Original concept code in the bank. */
  bankCode: string;
  /** Existing concept key in the target budget. */
  targetKey: string;
  /** Existing concept code in the target budget. */
  targetCode: string;
  /** True when the bank concept matched the target budget via a synonym (`aliases`). */
  matchedByAlias: boolean;
  /** Effective unit price in target vs bank (null when chapter, percentage or unpriced). */
  targetPrice: number | null;
  bankPrice: number | null;
  targetSummary: string;
  bankSummary: string;
  targetUnit: string;
  bankUnit: string;
  differences: readonly ConflictDifference[];
}

export interface PreparedBankCopy {
  /** Prepared clip (cleaned items, target-rounded prices, synonym keys aligned). */
  clip: BudgetClip;
  /** Concepts that already exist in the target budget with different price, text, unit or breakdown. */
  conflicts: readonly BankConceptConflict[];
  /** Non-null when bank and target currencies differ. */
  currencyMismatch: BankCurrencyMismatch | null;
  /** True when any decimal precision in `~K` differs between bank and target. */
  decimalsMismatch: boolean;
  /** Codes of non-chapter, non-percentage concepts in the copy that have no price in the bank. */
  unpricedCodes: readonly string[];
  /** Total count of items (including sub-items when copying a chapter). */
  itemCount: number;
  /**
   * Produces a single `BudgetChange` to insert the copy via `budgetStore.edit(...)` in one undo step.
   * Returns `null` when every top-level item already exists in `parentId` and was resolved as `'keep'`
   * with no concept replacements.
   */
  buildChange: (
    parentId: string,
    at: number,
    resolutions?: BankConflictAction | Readonly<Record<string, BankConflictAction>>
  ) => BudgetChange | null;
}

export interface BankPriceComparisonRow {
  targetKey: string;
  targetCode: string;
  bankKey: string;
  bankCode: string;
  matchedByAlias: boolean;
  unit: string;
  /** The unit of the bank when it is another one: its price is then for something else. */
  otherUnit: string | null;
  summary: string;
  /** Total quantity across all occurrences of this concept in the target budget. */
  quantity: number;
  /** Current unit price in the target budget (with indirect costs, as shown in the table). */
  currentPrice: number;
  /** What the one of the bank costs in this budget, with its indirect costs, or null when the bank has no price. */
  bankPrice: number | null;
  /** False when the bank gives no price, or a zero. */
  bankHasPrice: boolean;
  /** `bankPrice - currentPrice`, or 0 when unpriced. */
  priceDelta: number;
  /** Direct amount impact (`quantity * priceDelta`), rounded to target `amount` decimals. */
  amountDelta: number;
  /** Another price for the same unit. */
  differs: boolean;
}

export interface BankPriceComparison {
  rows: readonly BankPriceComparisonRow[];
  matchedCount: number;
  differingCount: number;
  unpricedInBankCount: number;
  unmatchedCount: number;
  currencyMismatch: BankCurrencyMismatch | null;
  decimalsMismatch: boolean;
}

export interface BankPriceUpdatePreview {
  change: BudgetChange;
  updatedCount: number;
  beforePem: number;
  afterPem: number;
  pemDelta: number;
  beforeTotal: number;
  afterTotal: number;
  totalDelta: number;
}

export interface BankChapterOption {
  id: string;
  code: string;
  summary: string;
  depth: number;
}

export interface BankSearchResult {
  rows: readonly BudgetRow[];
  totalMatches: number;
  truncated: boolean;
}

/** Whether two currencies differ (empty vs named currency also counts as a mismatch). */
export function currencyMismatchOf(bank: Pick<Budget, 'currency'>, target: Pick<Budget, 'currency'>): BankCurrencyMismatch | null {
  const b = bank.currency.trim().toUpperCase();
  const t = target.currency.trim().toUpperCase();
  if (b === t) return null;
  return { bank: b, target: t };
}

/** Whether any decimal setting in `~K` differs between the bank and the target budget. */
export function decimalsMismatchOf(bank: BudgetDecimals, target: BudgetDecimals): boolean {
  return (
    bank.amount !== target.amount ||
    bank.itemPrice !== target.itemPrice ||
    bank.simplePrice !== target.simplePrice ||
    bank.auxiliaryPrice !== target.auxiliaryPrice ||
    bank.yield !== target.yield ||
    bank.factor !== target.factor ||
    bank.quantity !== target.quantity ||
    bank.breakdownAmount !== target.breakdownAmount
  );
}

/** Flat list of chapters in a budget (root first) for target chapter selection and drag-and-drop. */
export function budgetChapters(budget: Budget): BankChapterOption[] {
  const out: BankChapterOption[] = [
    {
      id: '',
      code: budget.root.code,
      summary: titleOf(budget, budget.root.concept) || budget.header.title || budget.root.code,
      depth: 0
    }
  ];
  const visit = (item: BudgetItem, depth: number) => {
    for (const child of item.children) {
      if (!child.chapter) continue;
      out.push({
        id: child.id,
        code: child.code,
        summary: titleOf(budget, child.concept),
        depth
      });
      visit(child, depth + 1);
    }
  };
  visit(budget.root, 1);
  return out;
}

interface CodeLookup {
  /** Maps primary code -> non-chapter concept key (or chapter key if only chapter exists). */
  byCode: Map<string, string>;
  /** Maps alias -> concept key. */
  byAlias: Map<string, string>;
}

function buildCodeLookup(budget: Budget): CodeLookup {
  const byCode = new Map<string, string>();
  const byAlias = new Map<string, string>();
  for (const [key, concept] of Object.entries(budget.concepts)) {
    if (concept.missing) continue;
    const existing = byCode.get(concept.code);
    if (!existing || (conceptOf(budget, existing)?.chapter && !concept.chapter)) {
      byCode.set(concept.code, key);
    }
    for (const alias of concept.aliases ?? []) {
      const prev = byAlias.get(alias);
      if (!prev || (conceptOf(budget, prev)?.chapter && !concept.chapter)) {
        byAlias.set(alias, key);
      }
    }
  }
  return { byCode, byAlias };
}

function matchConceptIn(
  source: Concept,
  lookup: CodeLookup,
  target: Budget
): { targetKey: string; matchedByAlias: boolean } | null {
  if (source.chapter) return null;
  // 1. Direct primary code match
  const direct = lookup.byCode.get(source.code);
  if (direct && !conceptOf(target, direct)?.chapter) {
    return { targetKey: direct, matchedByAlias: false };
  }
  // 2. Source primary code matches a target alias
  const viaTargetAlias = lookup.byAlias.get(source.code);
  if (viaTargetAlias && !conceptOf(target, viaTargetAlias)?.chapter) {
    return { targetKey: viaTargetAlias, matchedByAlias: true };
  }
  // 3. Any source alias matches a target primary code or target alias
  for (const alias of source.aliases ?? []) {
    const byPrimary = lookup.byCode.get(alias);
    if (byPrimary && !conceptOf(target, byPrimary)?.chapter) {
      return { targetKey: byPrimary, matchedByAlias: true };
    }
    const byTargetAlias = lookup.byAlias.get(alias);
    if (byTargetAlias && !conceptOf(target, byTargetAlias)?.chapter) {
      return { targetKey: byTargetAlias, matchedByAlias: true };
    }
  }
  return null;
}

/** What one unit costs before the indirect costs, as the budget itself reads it. Null: it has no price. */
function directIn(budget: Budget, { basis }: Pick<BudgetAmounts, 'basis'>, key: string, direct: (key: string) => number | null): number | null {
  const concept = conceptOf(budget, key);
  if (!concept || concept.missing || concept.chapter || PERCENT_MARK.test(concept.code)) return null;
  const written = concept.prices[0] || 0;
  const calculated = direct(key) || 0;
  return (basis.from === 'written' ? written || calculated : calculated || written) || null;
}

/** The unit price of a concept in its own budget or bank, as its table shows it. */
export function conceptPriceInfo(
  budget: Budget,
  amounts: Pick<BudgetAmounts, 'basis'>,
  key: string,
  direct = directCosts(budget)
): { price: number | null; hasPrice: boolean } {
  const cost = directIn(budget, amounts, key, direct);
  return cost === null ? { price: null, hasPrice: false } : { price: priceWithIndirect(cost, budget, amounts.basis), hasPrice: true };
}

/**
 * What something of the bank costs here: its direct cost with our indirect costs, and not with those of the
 * bank. A copy, the comparison and an update all give this same price.
 */
function priceHere(
  bank: { budget: Budget; amounts: Pick<BudgetAmounts, 'basis'>; direct: (key: string) => number | null },
  key: string,
  target: Budget,
  basis: PriceBasis
): number | null {
  const cost = directIn(bank.budget, bank.amounts, key, bank.direct);
  if (cost === null) return null;
  return priceWithIndirect(conceptOf(bank.budget, key)!.breakdown.length > 0 ? cost : roundTo(cost, target.decimals.itemPrice), target, basis);
}

/** The indirect costs that the prices of this budget get on top. */
export const indirectOf = ({ budget, amounts }: { budget: Budget; amounts: Pick<BudgetAmounts, 'basis'> }): number =>
  amounts.basis.addIndirect ? budget.rates.indirect : 0;

/** The unit of the bank when it measures something else, in any of the ways to write a unit. */
function otherUnitOf(ours: string, theirs: string): string | null {
  const clean = (unit: string) => unit.trim().toLowerCase();
  if (!clean(ours) || !clean(theirs) || clean(ours) === clean(theirs)) return null;
  const [a, b] = [parseMeasureUnit(ours), parseMeasureUnit(theirs)];
  return a && b && a.kind === b.kind && a.unitScale === b.unitScale ? null : theirs;
}

/** Cleans a copied bank item so it carries no measurement lines, GUIDs or labels from another building. */
function cleanBankItem(item: BudgetItem, bankAmounts: BudgetAmounts): BudgetItem {
  const isPercent = !item.chapter && (bankAmounts.percentItems.has(item.id) || PERCENT_MARK.test(item.code));
  const quantity = item.chapter ? 1 : isPercent ? item.quantity : 1;
  return {
    id: item.id,
    concept: item.concept,
    code: item.code,
    chapter: item.chapter,
    quantity,
    ...(item.percentCodes?.length ? { percentCodes: [...item.percentCodes] } : {}),
    lines: [],
    children: item.children.map((c) => cleanBankItem(c, bankAmounts))
  };
}

function countTreeItems(items: readonly BudgetItem[]): number {
  let n = 0;
  const visit = (item: BudgetItem) => {
    n++;
    for (const child of item.children) visit(child);
  };
  for (const item of items) visit(item);
  return n;
}

/** Collects keys of concepts that appear as breakdown children of another concept in the clip. */
function breakdownUsedKeys(concepts: Record<string, Concept>): Set<string> {
  const used = new Set<string>();
  for (const concept of Object.values(concepts)) {
    for (const line of concept.breakdown) used.add(line.code);
  }
  return used;
}

function roundConceptPrices(concept: Concept, isUsedInBreakdown: boolean, decimals: BudgetDecimals): Concept {
  if (concept.chapter || PERCENT_MARK.test(concept.code)) return concept;
  const places =
    concept.breakdown.length === 0
      ? isUsedInBreakdown
        ? decimals.simplePrice
        : decimals.itemPrice
      : isUsedInBreakdown
        ? decimals.auxiliaryPrice
        : decimals.itemPrice;
  if (concept.prices.length === 0) return concept;
  const prices = concept.prices.map((p) => roundTo(p, places));
  return { ...concept, prices };
}

function remapBreakdown(lines: readonly BreakdownLine[], rename: ReadonlyMap<string, string>): BreakdownLine[] {
  return lines.map((line) => {
    const code = rename.get(line.code) ?? line.code;
    const percentCodes = line.percentCodes?.map((c) => rename.get(c) ?? c);
    return {
      ...line,
      code,
      ...(percentCodes ? { percentCodes } : {})
    };
  });
}

function remapItemKeys(item: BudgetItem, rename: ReadonlyMap<string, string>, concepts: Record<string, Concept>): BudgetItem {
  const key = rename.get(item.concept) ?? item.concept;
  const code = concepts[key]?.code ?? item.code;
  const percentCodes = item.percentCodes?.map((c) => rename.get(c) ?? c);
  return {
    ...item,
    concept: key,
    code,
    ...(percentCodes ? { percentCodes } : {}),
    children: item.children.map((c) => remapItemKeys(c, rename, concepts))
  };
}

function breakdownSignature(lines: readonly BreakdownLine[]): string {
  return JSON.stringify(lines.map((l) => [l.code, l.factor, l.yield, l.percentCodes ?? []]));
}

function diffConcepts(
  target: Concept,
  bank: Concept,
  targetPrice: number | null,
  bankPrice: number | null
): ConflictDifference[] {
  const diffs: ConflictDifference[] = [];
  // Without a price: a percentage, whose figure is in the lines that use it.
  if (targetPrice !== bankPrice) diffs.push('price');
  if (target.summary !== bank.summary) diffs.push('summary');
  if ((target.text ?? '') !== (bank.text ?? '')) diffs.push('text');
  if (target.unit !== bank.unit) diffs.push('unit');
  if (breakdownSignature(target.breakdown) !== breakdownSignature(bank.breakdown)) diffs.push('breakdown');
  return diffs;
}

/**
 * Prepares a copy of one or more items/chapters from a price bank (or another budget) into `targetBudget`.
 * Pure domain function (§4 of `docs/23_5d_completo.md`): does not mutate either budget; the caller passes
 * `prepared.buildChange(...)` to `budgetStore.edit(...)` in a single undo step.
 */
export function prepareBankCopy(
  targetBudget: Budget,
  targetAmounts: BudgetAmounts,
  bankBudget: Budget,
  bankAmounts: BudgetAmounts,
  bankItemIds: readonly string[]
): PreparedBankCopy {
  const rawClip = clipOf(bankBudget, bankItemIds);
  const currencyMismatch = currencyMismatchOf(bankBudget, targetBudget);
  const decimalsMismatch = decimalsMismatchOf(bankBudget.decimals, targetBudget.decimals);

  const bank = { budget: bankBudget, amounts: bankAmounts, direct: directCosts(bankBudget) };
  const { basis } = targetAmounts;
  const targetDirect = directCosts(targetBudget);
  const targetLookup = buildCodeLookup(targetBudget);

  // Detect synonym matches (aliases) so bank concepts map to their corresponding target key before conflict detection.
  const aliasRemap = new Map<string, string>();
  const originalBankCode = new Map<string, string>();
  const matchedByAliasKeys = new Set<string>();
  const usedTargets = new Set<string>(Object.keys(rawClip.concepts));

  for (const [key, concept] of Object.entries(rawClip.concepts)) {
    originalBankCode.set(key, concept.code);
    if (concept.chapter || concept.missing) continue;
    if (conceptOf(targetBudget, key) && !conceptOf(targetBudget, key)?.missing) continue;
    const match = matchConceptIn(concept, targetLookup, targetBudget);
    if (match && !usedTargets.has(match.targetKey)) {
      aliasRemap.set(key, match.targetKey);
      usedTargets.add(match.targetKey);
      if (match.matchedByAlias) matchedByAliasKeys.add(match.targetKey);
      originalBankCode.set(match.targetKey, concept.code);
    }
  }

  // Round concept prices to target decimals & collect unpriced codes
  const usedInBreakdown = breakdownUsedKeys(rawClip.concepts);
  const unpricedCodes: string[] = [];
  const preparedConcepts: Record<string, Concept> = {};

  for (const [oldKey, rawConcept] of Object.entries(rawClip.concepts)) {
    const newKey = aliasRemap.get(oldKey) ?? oldKey;
    const targetCode = aliasRemap.has(oldKey)
      ? (conceptOf(targetBudget, newKey)?.code ?? rawConcept.code)
      : rawConcept.code;
    if (!rawConcept.chapter && !rawConcept.missing && !PERCENT_MARK.test(rawConcept.code) && directIn(bankBudget, bankAmounts, oldKey, bank.direct) === null) {
      unpricedCodes.push(rawConcept.code);
    }
    const rounded = roundConceptPrices(rawConcept, usedInBreakdown.has(oldKey), targetBudget.decimals);
    const { aliases: _dropAliases, ...withoutAliases } = rounded;
    // If an item has no price and no breakdown in the bank, keep `prices: [0]` so `writeBc3`/amounts stay well-defined.
    const normalizedPrices =
      !rounded.chapter && !PERCENT_MARK.test(rounded.code) && rounded.prices.length === 0 && rounded.breakdown.length === 0
        ? [0]
        : rounded.prices;
    preparedConcepts[newKey] = {
      ...withoutAliases,
      code: targetCode,
      prices: normalizedPrices,
      breakdown: remapBreakdown(rounded.breakdown, aliasRemap)
    };
  }

  const cleanedItems = rawClip.items
    .map((item) => cleanBankItem(item, bankAmounts))
    .map((item) => remapItemKeys(item, aliasRemap, preparedConcepts));

  const itemKeys = new Map<string, string>();
  const collect = (item: BudgetItem) => {
    if (!item.chapter) itemKeys.set(aliasRemap.get(item.concept) ?? item.concept, item.concept);
    item.children.forEach(collect);
  };
  rawClip.items.forEach(collect);
  // One of the two counts the written price and the other the breakdown: the item goes on costing the same.
  if (bankAmounts.basis.from === 'written' || basis.from === 'written') {
    const asHere: Budget = { ...targetBudget, concepts: preparedConcepts };
    const direct = directCosts(asHere);
    for (const [key, bankKey] of itemKeys) {
      const price = priceHere(bank, bankKey, targetBudget, basis);
      const cost = directIn(asHere, targetAmounts, key, direct);
      if (price === null || (cost !== null && priceWithIndirect(cost, targetBudget, basis) === price)) continue;
      preparedConcepts[key] = withPrice(asHere, basis, key, price, direct(key));
      if (preparedConcepts[key].breakdown.some(isAdjustment)) preparedConcepts[ADJUSTMENT] ??= conceptOf(targetBudget, ADJUSTMENT) ?? adjustmentConcept();
    }
  }

  const clip: BudgetClip = {
    items: cleanedItems,
    concepts: preparedConcepts,
    // The first is what is shown and compared, whatever it is called there. The others go by their name.
    ...(rawClip.priceLabels ? { priceLabels: [targetBudget.header.priceLabels[0] ?? '', ...rawClip.priceLabels.slice(1)] } : {})
  };

  // Build detailed conflicts list using `conflictsOf` (plus synonym-remapped keys already aligned in `clip`)
  const conflictKeys = conflictsOf(targetBudget, clip);
  const conflicts: BankConceptConflict[] = [];
  for (const key of conflictKeys) {
    const targetConcept = conceptOf(targetBudget, key);
    const bankConcept = preparedConcepts[key];
    if (!targetConcept || !bankConcept || targetConcept.chapter || bankConcept.chapter) continue;
    // Find original key in bank to query exact bank price
    const origKey = [...aliasRemap.entries()].find(([, to]) => to === key)?.[0] ?? key;
    // A resource has no indirect costs on top: those are of the items.
    const shown: PriceBasis = itemKeys.has(key) ? basis : { ...basis, addIndirect: false };
    const targetPrice = conceptPriceInfo(targetBudget, { basis: shown }, key, targetDirect).price;
    const roundedBankPrice = priceHere(bank, origKey, targetBudget, shown);
    const differences = diffConcepts(targetConcept, bankConcept, targetPrice, roundedBankPrice);
    // Nothing that anyone could choose by.
    if (differences.length === 0) continue;
    conflicts.push({
      key,
      bankCode: originalBankCode.get(key) ?? bankConcept.code,
      targetKey: key,
      targetCode: targetConcept.code,
      matchedByAlias: matchedByAliasKeys.has(key),
      targetPrice,
      bankPrice: roundedBankPrice,
      targetSummary: targetConcept.summary,
      bankSummary: bankConcept.summary,
      targetUnit: targetConcept.unit,
      bankUnit: bankConcept.unit,
      differences
    });
  }

  const buildChange = (
    parentId: string,
    at: number,
    resolutions: BankConflictAction | Readonly<Record<string, BankConflictAction>> = 'rename'
  ): BudgetChange | null => {
    const parent = findItem(targetBudget.root, parentId);
    const here = new Set((parent?.children ?? []).map((c) => c.concept));
    const asked = new Set(conflicts.map((c) => c.key));
    const chosen = new Map<string, BankConflictAction>();
    for (const key of conflictKeys) {
      if (conceptOf(targetBudget, key)?.chapter) chosen.set(key, 'rename');
      else if (!asked.has(key)) chosen.set(key, 'keep');
      else chosen.set(key, typeof resolutions === 'string' ? resolutions : Object.hasOwn(resolutions, key) ? resolutions[key] : 'rename');
    }

    // An item that is already in `parent`, the same or to be kept, is not put there twice.
    const filteredItems = clip.items.filter(
      (item) => !(!item.chapter && here.has(item.concept) && (chosen.get(item.concept) ?? 'keep') === 'keep')
    );

    const anyReplace = conflicts.some((c) => chosen.get(c.key) === 'replace');
    if (filteredItems.length === 0 && !anyReplace) return null;

    return {
      do: 'insert',
      parent: parentId,
      at,
      clip: filteredItems.length === clip.items.length ? clip : { ...clip, items: filteredItems },
      conflict: Object.fromEntries(chosen)
    };
  };

  return {
    clip,
    conflicts,
    currencyMismatch,
    decimalsMismatch,
    unpricedCodes,
    itemCount: countTreeItems(cleanedItems),
    buildChange
  };
}

/**
 * Compares prices of all priced leaf items in `targetBudget` against `bankBudget` (matching by code and aliases).
 */
export function compareBudgetWithBank(
  targetBudget: Budget,
  targetAmounts: BudgetAmounts,
  bankBudget: Budget,
  bankAmounts: BudgetAmounts
): BankPriceComparison {
  const currencyMismatch = currencyMismatchOf(bankBudget, targetBudget);
  const decimalsMismatch = decimalsMismatchOf(bankBudget.decimals, targetBudget.decimals);

  const bankLookup = buildCodeLookup(bankBudget);
  const bank = { budget: bankBudget, amounts: bankAmounts, direct: directCosts(bankBudget) };

  // Aggregate target leaf items by concept (skipping percentage items)
  const byConcept = new Map<string, { quantity: number; price: number }>();
  for (const item of leavesOf(targetBudget.root)) {
    if (targetAmounts.percentItems.has(item.id)) continue;
    const concept = conceptOf(targetBudget, item.concept);
    if (!concept || concept.chapter || PERCENT_MARK.test(concept.code)) continue;
    const price = targetAmounts.items.get(item.id)?.price ?? 0;
    const acc = byConcept.get(item.concept);
    if (acc) {
      acc.quantity += item.quantity;
    } else {
      byConcept.set(item.concept, { quantity: item.quantity, price });
    }
  }

  const rows: BankPriceComparisonRow[] = [];
  let unmatchedCount = 0;
  let unpricedInBankCount = 0;
  let differingCount = 0;

  for (const [targetKey, { quantity, price: currentPrice }] of byConcept) {
    const targetConcept = conceptOf(targetBudget, targetKey);
    if (!targetConcept) continue;
    const match = matchConceptIn(targetConcept, bankLookup, bankBudget);
    if (!match) {
      unmatchedCount++;
      continue;
    }
    const bankConcept = conceptOf(bankBudget, match.targetKey);
    if (!bankConcept) {
      unmatchedCount++;
      continue;
    }
    const bankPrice = priceHere(bank, match.targetKey, targetBudget, targetAmounts.basis);
    if (bankPrice === null) unpricedInBankCount++;
    const otherUnit = otherUnitOf(targetConcept.unit, bankConcept.unit);
    const priceDelta = bankPrice !== null ? roundTo(bankPrice - currentPrice, targetBudget.decimals.itemPrice) : 0;
    const differs = priceDelta !== 0 && otherUnit === null;
    if (differs) differingCount++;
    const amountDelta = roundTo(quantity * priceDelta, targetBudget.decimals.amount);

    rows.push({
      targetKey,
      targetCode: targetConcept.code,
      bankKey: match.targetKey,
      bankCode: bankConcept.code,
      matchedByAlias: match.matchedByAlias,
      unit: targetConcept.unit || bankConcept.unit,
      otherUnit,
      summary: targetConcept.summary || bankConcept.summary,
      quantity: roundTo(quantity, targetBudget.decimals.quantity),
      currentPrice,
      bankPrice,
      bankHasPrice: bankPrice !== null,
      priceDelta,
      amountDelta,
      differs
    });
  }

  return {
    rows,
    matchedCount: rows.length,
    differingCount,
    unpricedInBankCount,
    unmatchedCount,
    currencyMismatch,
    decimalsMismatch
  };
}

/**
 * Computes the exact PEM and Total change (including indirect costs, chapter percentages, overhead, profit and VAT)
 * for updating the selected target concepts to the bank's prices in one `budgetStore.edit` step.
 */
export function previewBankPriceUpdate(
  targetBudget: Budget,
  targetAmounts: BudgetAmounts,
  comparison: BankPriceComparison,
  selectedTargetKeys: ReadonlySet<string>
): BankPriceUpdatePreview | null {
  const prices: Array<readonly [string, number]> = [];
  for (const row of comparison.rows) {
    if (!selectedTargetKeys.has(row.targetKey)) continue;
    if (!row.bankHasPrice || row.bankPrice === null) continue;
    prices.push([row.targetKey, row.bankPrice]);
  }
  if (prices.length === 0) return null;

  const change: BudgetChange = { do: 'prices', prices };
  const result = editBudget({ budget: targetBudget, amounts: targetAmounts }, change);
  const after = budgetAmounts(result.budget, targetAmounts.basis);

  return {
    change,
    updatedCount: prices.length,
    beforePem: targetAmounts.pem,
    afterPem: after.pem,
    pemDelta: roundTo(after.pem - targetAmounts.pem, targetBudget.decimals.amount),
    beforeTotal: targetAmounts.total,
    afterTotal: after.total,
    totalDelta: roundTo(after.total - targetAmounts.total, targetBudget.decimals.amount)
  };
}

/**
 * Tree or fast capped search of a price bank (handles banks of tens of MB without freezing).
 * Searches across code, aliases (synonyms), summary and long text.
 */
export function searchBankRows(
  bankBudget: Budget,
  expanded: ReadonlySet<string>,
  query: string,
  maxRows = 500
): BankSearchResult {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    const rows = budgetRows(bankBudget, expanded, '');
    return { rows, totalMatches: rows.length, truncated: false };
  }

  const rows: BudgetRow[] = [];
  let totalMatches = 0;
  let truncated = false;

  const matchesItem = (item: BudgetItem): boolean => {
    const concept = conceptOf(bankBudget, item.concept);
    const aliases = concept?.aliases?.length ? ` ${concept.aliases.join(' ')}` : '';
    const text = concept?.text ? ` ${concept.text}` : '';
    const hay = searchable(`${item.code}${aliases} ${concept?.summary ?? ''}${text}`);
    return words.every((w) => hay.includes(w));
  };

  // Flat-ish DFS collecting matching items/chapters with their ancestor path capped at `maxRows`
  const addedAncestors = new Set<string>();
  const path: BudgetItem[] = [];

  const visit = (item: BudgetItem) => {
    const matched = matchesItem(item);
    if (matched) {
      totalMatches++;
      if (rows.length < maxRows) {
        // Emit missing ancestor chapters for tree context
        for (let d = 0; d < path.length; d++) {
          const anc = path[d];
          if (!addedAncestors.has(anc.id)) {
            addedAncestors.add(anc.id);
            rows.push({ item: anc, depth: d, expanded: true });
          }
        }
        if (!addedAncestors.has(item.id)) {
          addedAncestors.add(item.id);
          rows.push({ item, depth: path.length, expanded: item.children.length > 0 });
        }
      } else {
        truncated = true;
      }
    }
    if (item.children.length > 0) {
      path.push(item);
      for (const child of item.children) visit(child);
      path.pop();
    }
  };

  for (const child of bankBudget.root.children) visit(child);

  return {
    rows,
    totalMatches,
    truncated
  };
}
