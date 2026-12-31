import { budgetAmounts, directCosts, type BudgetAmounts } from './amounts';
import { budgetRows, findItem, searchable, titleOf, type BudgetRow } from './budgetRows';
import { leavesOf } from './costLinks';
import {
  clipOf,
  conflictsOf,
  editBudget,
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
  summary: string;
  /** Total quantity across all occurrences of this concept in the target budget. */
  quantity: number;
  /** Current unit price in the target budget (with indirect costs, as shown in the table). */
  currentPrice: number;
  /** Bank unit price rounded to target `itemPrice` decimals, or null when unpriced in the bank. */
  bankPrice: number | null;
  /** False when the bank concept has neither a written price nor a priced breakdown. */
  bankHasPrice: boolean;
  /** `bankPrice - currentPrice`, or 0 when unpriced. */
  priceDelta: number;
  /** Direct amount impact (`quantity * priceDelta`), rounded to target `amount` decimals. */
  amountDelta: number;
  /** True when `bankHasPrice && bankPrice !== currentPrice`. */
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

/** Map from concept key -> first tree item id for fast lookup in `BudgetAmounts.items`. */
function firstItemIdByConcept(root: BudgetItem): Map<string, string> {
  const map = new Map<string, string>();
  const visit = (item: BudgetItem) => {
    if (!item.chapter && !map.has(item.concept)) map.set(item.concept, item.id);
    for (const child of item.children) visit(child);
  };
  visit(root);
  return map;
}

/** Effective unit price of a concept and whether the budget/bank actually defines a price for it. */
export function conceptPriceInfo(
  budget: Budget,
  amounts: BudgetAmounts,
  key: string,
  firstIds?: ReadonlyMap<string, string>,
  directFn?: (k: string) => number | null
): { price: number | null; hasPrice: boolean } {
  const concept = conceptOf(budget, key);
  if (!concept || concept.missing || concept.chapter || PERCENT_MARK.test(concept.code)) {
    return { price: null, hasPrice: false };
  }
  const hasWritten = concept.prices.length > 0 && Number.isFinite(concept.prices[0]);
  const direct = (directFn ?? directCosts(budget))(key);
  const hasBreakdownPrice = concept.breakdown.length > 0 && direct !== null;
  if (!hasWritten && !hasBreakdownPrice) {
    return { price: null, hasPrice: false };
  }
  const itemId = firstIds?.get(key);
  if (itemId !== undefined && !amounts.percentItems.has(itemId)) {
    const amt = amounts.items.get(itemId);
    if (amt && Number.isFinite(amt.price)) {
      return { price: amt.price, hasPrice: true };
    }
  }
  if (hasBreakdownPrice && amounts.basis.from === 'breakdown') {
    const factor = amounts.basis.addIndirect ? 1 + budget.rates.indirect / 100 : 1;
    return { price: roundTo(direct! * factor, budget.decimals.itemPrice), hasPrice: true };
  }
  if (hasWritten) {
    return { price: concept.prices[0], hasPrice: true };
  }
  if (hasBreakdownPrice) {
    return { price: roundTo(direct!, budget.decimals.itemPrice), hasPrice: true };
  }
  return { price: null, hasPrice: false };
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
  if (targetPrice !== bankPrice || JSON.stringify(target.prices) !== JSON.stringify(bank.prices)) {
    diffs.push('price');
  }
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

  const bankFirstIds = firstItemIdByConcept(bankBudget.root);
  const targetFirstIds = firstItemIdByConcept(targetBudget.root);
  const bankDirect = directCosts(bankBudget);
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
    const info = conceptPriceInfo(bankBudget, bankAmounts, oldKey, bankFirstIds, bankDirect);
    if (!rawConcept.chapter && !rawConcept.missing && !PERCENT_MARK.test(rawConcept.code) && !info.hasPrice) {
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

  const clip: BudgetClip = {
    items: cleanedItems,
    concepts: preparedConcepts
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
    const tInfo = conceptPriceInfo(targetBudget, targetAmounts, key, targetFirstIds, targetDirect);
    const bInfo = conceptPriceInfo(bankBudget, bankAmounts, origKey, bankFirstIds, bankDirect);
    const roundedBankPrice =
      bInfo.price !== null ? roundTo(bInfo.price, targetBudget.decimals.itemPrice) : null;
    const differences = diffConcepts(targetConcept, bankConcept, tInfo.price, roundedBankPrice);
    conflicts.push({
      key,
      bankCode: originalBankCode.get(key) ?? bankConcept.code,
      targetKey: key,
      targetCode: targetConcept.code,
      matchedByAlias: matchedByAliasKeys.has(key),
      targetPrice: tInfo.price,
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
    const actionOf = (key: string): BankConflictAction =>
      typeof resolutions === 'string' ? resolutions : (resolutions[key] ?? 'rename');

    // If a top-level non-chapter item is already present in `parent` and the user chose 'keep',
    // omit that item instead of creating a renamed duplicate with the bank's content.
    const filteredItems = clip.items.filter(
      (item) => !(!item.chapter && here.has(item.concept) && actionOf(item.concept) === 'keep')
    );

    const anyReplace = conflicts.some((c) => actionOf(c.key) === 'replace');
    if (filteredItems.length === 0 && !anyReplace) return null;

    return {
      do: 'insert',
      parent: parentId,
      at,
      clip: filteredItems.length === clip.items.length ? clip : { ...clip, items: filteredItems },
      conflict: resolutions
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
  const bankFirstIds = firstItemIdByConcept(bankBudget.root);
  const bankDirect = directCosts(bankBudget);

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
    const bInfo = conceptPriceInfo(bankBudget, bankAmounts, match.targetKey, bankFirstIds, bankDirect);
    const bankPrice =
      bInfo.hasPrice && bInfo.price !== null
        ? roundTo(bInfo.price, targetBudget.decimals.itemPrice)
        : null;
    if (!bInfo.hasPrice || bankPrice === null) {
      unpricedInBankCount++;
    }
    const priceDelta = bankPrice !== null ? roundTo(bankPrice - currentPrice, targetBudget.decimals.itemPrice) : 0;
    const differs = bInfo.hasPrice && bankPrice !== null && priceDelta !== 0;
    if (differs) differingCount++;
    const amountDelta = bankPrice !== null ? roundTo(quantity * priceDelta, targetBudget.decimals.amount) : 0;

    rows.push({
      targetKey,
      targetCode: targetConcept.code,
      bankKey: match.targetKey,
      bankCode: bankConcept.code,
      matchedByAlias: match.matchedByAlias,
      unit: targetConcept.unit || bankConcept.unit,
      summary: targetConcept.summary || bankConcept.summary,
      quantity: roundTo(quantity, targetBudget.decimals.quantity),
      currentPrice,
      bankPrice,
      bankHasPrice: bInfo.hasPrice && bankPrice !== null,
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
