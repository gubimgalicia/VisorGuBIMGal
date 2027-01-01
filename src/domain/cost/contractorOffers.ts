import { writeXlsxWorkbook, type XlsxCellInput, type XlsxWriteSheet } from '../spreadsheet/xlsxWriter';
import { amountsAfter, amountsOfQuantities, type ItemAmount } from './amounts';
import { extraTable, type ContractorOffer, type ExtraRow } from './budgetExtras';
import { titleOf } from './budgetRows';
import {
  compareBudgets,
  type AmountDelta,
  type BudgetComparison,
  type BudgetDiffStatus,
  type BudgetItemDiff,
  type BudgetWithAmounts
} from './compareBudgets';
import { leavesOf } from './costLinks';
import { editBudget, type BudgetChange } from './editBudget';
import { costOf } from './itemCosts';
import { roundTo } from './measurement';
import { conceptOf, type Budget, type BudgetItem, type BudgetRates } from './types';

export type { ContractorOffer };

/** A contractor offer together with its parsed budget and evaluated amounts. */
export interface LoadedContractorOffer {
  id: string;
  offer: ContractorOffer;
  read: BudgetWithAmounts;
}

export type OfferWarningKind =
  | 'currencyMismatch'
  | 'removedItems'
  | 'addedItems'
  | 'quantityChanged'
  | 'unitChanged'
  | 'zeroPricedItems'
  | 'ratesChanged'
  | 'textChanged'
  | 'breakdownChanged'
  | 'movedItems'
  | 'decimalsDiffer'
  | 'priceBank';

export type OfferWarningSeverity = 'danger' | 'warn';

export interface OfferWarning {
  kind: OfferWarningKind;
  severity: OfferWarningSeverity;
  count?: number;
  amount?: number;
  baseCurrency?: string;
  offerCurrency?: string;
  rateFields?: readonly (keyof BudgetRates)[];
}

export interface OfferSummary {
  id: string;
  name: string;
  fileName: string;
  date: string;
  notes?: string;
  selected: boolean;
  comparison: BudgetComparison;
  pem: AmountDelta;
  pec: AmountDelta;
  total: AmountDelta;
  /**
   * PEM computed with the base budget's quantities valued at this contractor's matched unit prices
   * (using `amountsOfQuantities`). Exposes bids that altered measurements to look cheaper.
   */
  homogeneousPem: number;
  /** Base PEM of the items that this contractor did NOT omit. */
  matchedBasePem: number;
  /** Base PEM of the items omitted by this contractor (`base.pem - matchedBasePem`). */
  omittedBasePem: number;
  /** Delta of `homogeneousPem - matchedBasePem`. */
  homogeneousDelta: number;
  /** `homogeneousDelta / |matchedBasePem|`, or null when `matchedBasePem === 0`. */
  homogeneousDeltaPct: number | null;
  /** True when the offer uses the same currency as the base budget and can be ranked. */
  comparable: boolean;
  /** 1-based rank by offered PEM among comparable offers (ties share rank); null when not comparable. */
  rankByPem: number | null;
  /** 1-based rank by offered Total among comparable offers (ties share rank); null when not comparable. */
  rankByTotal: number | null;
  /** Structured warnings describing everything this contractor altered relative to the base budget. */
  warnings: OfferWarning[];
  dangerCount: number;
  warnCount: number;
}

export interface OfferItemCell {
  status: BudgetDiffStatus | 'absent';
  offerItemId: string | null;
  quantity: number;
  price: number;
  amount: number;
  deltaPrice: number;
  deltaAmount: number;
  deltaAmountPct: number | null;
  otherUnit: string;
  flags: {
    quantity: boolean;
    price: boolean;
    unit: boolean;
    summary: boolean;
    text: boolean;
    breakdown: boolean;
    moved: boolean;
    zeroPrice: boolean;
  };
  /** True when contractor omitted, added, changed quantity/unit, or priced a non-zero item at 0. */
  hasAlert: boolean;
}

export interface OfferMatrixItem {
  key: string;
  baseId: string | null;
  code: string;
  chapterKey: string;
  chapterCode: string;
  chapterTitle: string;
  unit: string;
  summary: string;
  baseQuantity: number;
  basePrice: number;
  baseAmount: number;
  isPercent: boolean;
  /** True when this item does not exist in the base budget and was added by at least one contractor. */
  addedByContractor: boolean;
  cells: Readonly<Record<string, OfferItemCell>>;
  /** Comparable offer IDs with the lowest positive unit price on this item (populated when ≥2 comparable offers price it). */
  minPriceOfferIds: string[];
  /** Comparable offer IDs with the highest positive unit price on this item (populated when ≥2 comparable offers differ). */
  maxPriceOfferIds: string[];
  /** Comparable offer IDs with the lowest amount on this item (populated when ≥2 comparable offers price it). */
  minAmountOfferIds: string[];
  /** `(maxPrice - minPrice) / minPrice` across comparable offers with positive price, or null. */
  priceSpreadPct: number | null;
  /** True if any contractor has a warning flag on this item. */
  anyAlert: boolean;
}

export interface OfferChapterCell {
  status: BudgetDiffStatus | 'absent';
  amount: number;
  deltaAmount: number;
  deltaPct: number | null;
  alertItems: number;
}

export interface OfferMatrixChapter {
  key: string;
  code: string;
  title: string;
  isRootDirect: boolean;
  addedByContractor: boolean;
  baseAmount: number;
  cells: Readonly<Record<string, OfferChapterCell>>;
  minAmountOfferIds: string[];
  anyAlert: boolean;
}

export interface OffersComparison {
  basePem: number;
  basePec: number;
  baseTotal: number;
  amountDecimals: number;
  priceDecimals: number;
  offers: OfferSummary[];
  chapters: OfferMatrixChapter[];
  items: OfferMatrixItem[];
  selectedOfferId: string | null;
  alertItemCount: number;
}

export type ApplyOfferMode = 'sale' | 'cost';

export interface ApplyOfferOptions {
  /** Whether to also apply 0 unit prices from the contractor onto items that had a non-zero base price (default: false). */
  includeZero?: boolean;
  /** When mode is 'cost', whether to overwrite existing item costs (default: true). */
  overwriteCosts?: boolean;
}

export interface ApplyOfferPlan {
  mode: ApplyOfferMode;
  change: BudgetChange;
  changedCount: number;
  unchangedCount: number;
  unmatchedCount: number;
  unitMismatchSkipped: number;
  zeroSkipped: number;
  inBreakdownSkipped: number;
  percentSkipped: number;
  sharedConflicts: number;
  beforePem: number;
  afterPem: number;
}

export type ApplyOfferRefusal = 'currencyMismatch' | 'nothingToApply';

function noNegZero(v: number): number {
  return v === 0 ? 0 : v;
}

/** All contractor offers stored in `budget.extras.offers`, in stable insertion order. */
export function offersOf(budget: Pick<Budget, 'extras'>): Array<{ id: string; offer: ContractorOffer }> {
  return Object.entries(extraTable(budget, 'offers')).map(([id, offer]) => ({ id, offer }));
}

/** Suggests a clean contractor display name from an uploaded filename. */
export function offerNameFromFile(fileName: string): string {
  const stem = fileName.trim().replace(/\.bc3$/i, '').replace(/[_]+/g, ' ').trim();
  return stem || 'Oferta';
}

/** Generates a unique offer key not currently present in `budget.extras.offers`. */
export function nextOfferId(budget: Pick<Budget, 'extras'>, hint?: string): string {
  const existing = extraTable(budget, 'offers');
  const slug = (hint ?? 'oferta')
    .toLowerCase()
    .replace(/\.bc3$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'oferta';
  if (!Object.hasOwn(existing, slug)) return slug;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${slug}-${i}`;
    if (!Object.hasOwn(existing, candidate)) return candidate;
  }
  return `${slug}-${Date.now()}`;
}

/** Builds `ExtraRow[]` to add a new offer. */
export function addOfferRows(
  budget: Pick<Budget, 'extras'>,
  offer: ContractorOffer,
  id?: string
): { id: string; rows: ExtraRow[] } {
  const key = id && !Object.hasOwn(extraTable(budget, 'offers'), id) ? id : nextOfferId(budget, offer.name);
  const rows: ExtraRow[] = [];
  if (offer.selected) {
    for (const entry of offersOf(budget)) {
      if (entry.offer.selected) {
        const { selected: _, ...rest } = entry.offer;
        rows.push(['offers', entry.id, rest]);
      }
    }
  }
  rows.push(['offers', key, offer]);
  return { id: key, rows };
}

/** Builds `ExtraRow[]` to update metadata of an existing offer. */
export function updateOfferRows(
  budget: Pick<Budget, 'extras'>,
  id: string,
  patch: Partial<Pick<ContractorOffer, 'name' | 'notes' | 'date' | 'charset'>>
): ExtraRow[] {
  const table = extraTable(budget, 'offers');
  if (!Object.hasOwn(table, id)) return [];
  const current = table[id];
  const next: ContractorOffer = {
    ...current,
    ...(patch.name !== undefined ? { name: patch.name.trim() || current.name } : {}),
    ...(patch.date !== undefined ? { date: patch.date } : {})
  };
  if (patch.notes !== undefined) {
    if (patch.notes.trim() === '') delete next.notes;
    else next.notes = patch.notes;
  }
  if ('charset' in patch) {
    if (patch.charset) next.charset = patch.charset;
    else delete next.charset;
  }
  return [['offers', id, next]];
}

/** Builds `ExtraRow[]` to mark one offer as selected (awarded), clearing any previous selection. Pass `null` to clear all. */
export function selectOfferRows(budget: Pick<Budget, 'extras'>, offerId: string | null): ExtraRow[] {
  const rows: ExtraRow[] = [];
  for (const { id, offer } of offersOf(budget)) {
    const want = offerId !== null && id === offerId;
    if (Boolean(offer.selected) === want) continue;
    if (want) {
      rows.push(['offers', id, { ...offer, selected: true }]);
    } else {
      const { selected: _, ...rest } = offer;
      rows.push(['offers', id, rest]);
    }
  }
  return rows;
}

/** Builds `ExtraRow[]` to remove an offer. */
export function removeOfferRows(offerId: string): ExtraRow[] {
  return [['offers', offerId, null]];
}

/** The cheapest first. One that leaves items without a price comes after those that price them all. */
function assignRanks(values: Array<{ id: string; value: number; partial: boolean }>): Map<string, number> {
  const sorted = [...values].sort((a, b) => Number(a.partial) - Number(b.partial) || a.value - b.value);
  const ranks = new Map<string, number>();
  let currentRank = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (i === 0 || sorted[i].value !== sorted[i - 1].value || sorted[i].partial !== sorted[i - 1].partial) currentRank = i + 1;
    ranks.set(sorted[i].id, currentRank);
  }
  return ranks;
}

function isZeroPriceAlert(diff: BudgetItemDiff): boolean {
  return (
    diff.status !== 'added' &&
    diff.status !== 'removed' &&
    !diff.isPercent &&
    diff.baseQuantity !== 0 &&
    diff.basePrice !== 0 &&
    diff.otherPrice === 0
  );
}

function buildOfferWarnings(comparison: BudgetComparison, zeroPricedCount: number): OfferWarning[] {
  const warnings: OfferWarning[] = [];
  if (comparison.currencyMismatch) {
    warnings.push({
      kind: 'currencyMismatch',
      severity: 'danger',
      baseCurrency: comparison.currencyMismatch.base,
      offerCurrency: comparison.currencyMismatch.other
    });
  }
  if (comparison.counts.removed > 0) {
    warnings.push({
      kind: 'removedItems',
      severity: 'danger',
      count: comparison.counts.removed,
      amount: comparison.totals.removedAmount
    });
  }
  if (comparison.counts.added > 0) {
    warnings.push({
      kind: 'addedItems',
      severity: 'danger',
      count: comparison.counts.added,
      amount: comparison.totals.addedAmount
    });
  }
  const qtyChanged = comparison.items.filter(
    (it) => it.status === 'changed' && it.changes.quantity
  ).length;
  if (qtyChanged > 0) {
    warnings.push({ kind: 'quantityChanged', severity: 'danger', count: qtyChanged });
  }
  if (comparison.counts.unitChanged > 0) {
    warnings.push({ kind: 'unitChanged', severity: 'danger', count: comparison.counts.unitChanged });
  }
  if (zeroPricedCount > 0) {
    warnings.push({ kind: 'zeroPricedItems', severity: 'danger', count: zeroPricedCount });
  }
  if (comparison.ratesDiffer.length > 0) {
    warnings.push({
      kind: 'ratesChanged',
      severity: 'danger',
      count: comparison.ratesDiffer.length,
      rateFields: comparison.ratesDiffer.map((r) => r.field)
    });
  }
  const textChanged = comparison.items.filter(
    (it) => it.status === 'changed' && (it.changes.summary || it.changes.text)
  ).length;
  if (textChanged > 0) {
    warnings.push({ kind: 'textChanged', severity: 'warn', count: textChanged });
  }
  const breakdownChanged = comparison.items.filter(
    (it) => it.status === 'changed' && it.changes.breakdown
  ).length;
  if (breakdownChanged > 0) {
    warnings.push({ kind: 'breakdownChanged', severity: 'warn', count: breakdownChanged });
  }
  if (comparison.counts.moved > 0) {
    warnings.push({ kind: 'movedItems', severity: 'warn', count: comparison.counts.moved });
  }
  if (comparison.decimalsDiffer) {
    warnings.push({ kind: 'decimalsDiffer', severity: 'warn' });
  }
  if (comparison.priceBankWarning.other) {
    warnings.push({ kind: 'priceBank', severity: 'warn' });
  }
  return warnings;
}

/**
 * Pure domain comparison of multiple contractor offers against the base budget (A2).
 * Delegates every single-offer diff to A1's `compareBudgets` and values homogeneous
 * base-quantity totals exclusively with `amountsOfQuantities`.
 */
export function compareOffers(
  base: BudgetWithAmounts,
  loaded: readonly LoadedContractorOffer[]
): OffersComparison {
  let amountDecimals = Math.abs(base.budget.decimals.amount);
  let priceDecimals = Math.abs(base.budget.decimals.itemPrice);

  // Run A1 `compareBudgets` once per contractor offer
  const perOffer = loaded.map((entry) => {
    const comparison = compareBudgets(base, entry.read);
    amountDecimals = Math.max(amountDecimals, comparison.amountDecimals);
    priceDecimals = Math.max(priceDecimals, comparison.priceDecimals);
    return { entry, comparison };
  });

  const partialIds = new Set<string>();
  // Compute homogeneous PEM (base quantities × contractor matched unit prices) & warnings
  const summaries: OfferSummary[] = perOffer.map(({ entry, comparison }) => {
    const matchedPrices = new Map<string, ItemAmount>();
    const matchedIds = new Set<string>();
    let zeroPricedCount = 0;

    for (const diff of comparison.items) {
      if (diff.baseId !== null && diff.status !== 'removed') {
        matchedIds.add(diff.baseId);
        matchedPrices.set(diff.baseId, { price: diff.otherPrice, amount: 0 });
        if (isZeroPriceAlert(diff)) zeroPricedCount++;
      }
    }

    const quantityOf = (item: BudgetItem) => (matchedIds.has(item.id) ? item.quantity : 0);
    const homTree = amountsOfQuantities(
      base.budget,
      { items: matchedPrices, percentItems: base.amounts.percentItems },
      quantityOf
    );
    const matchedBaseTree = amountsOfQuantities(base.budget, base.amounts, quantityOf);

    const homogeneousPem = homTree.get(base.budget.root.id)?.amount ?? 0;
    const matchedBasePem = matchedBaseTree.get(base.budget.root.id)?.amount ?? 0;
    const omittedBasePem = noNegZero(roundTo(base.amounts.pem - matchedBasePem, amountDecimals));
    const homogeneousDelta = noNegZero(roundTo(homogeneousPem - matchedBasePem, amountDecimals));
    const homogeneousDeltaPct =
      matchedBasePem !== 0 ? noNegZero(homogeneousDelta / Math.abs(matchedBasePem)) : null;

    if (comparison.counts.removed > 0 || zeroPricedCount > 0) partialIds.add(entry.id);
    const warnings = buildOfferWarnings(comparison, zeroPricedCount);
    const dangerCount = warnings.filter((w) => w.severity === 'danger').length;
    const warnCount = warnings.filter((w) => w.severity === 'warn').length;

    return {
      id: entry.id,
      name: entry.offer.name,
      fileName: entry.offer.fileName,
      date: entry.offer.date,
      notes: entry.offer.notes,
      selected: entry.offer.selected === true,
      comparison,
      pem: comparison.totals.pem,
      pec: comparison.totals.pec,
      total: comparison.totals.total,
      homogeneousPem,
      matchedBasePem,
      omittedBasePem,
      homogeneousDelta,
      homogeneousDeltaPct,
      comparable: comparison.currencyMismatch === null,
      rankByPem: null,
      rankByTotal: null,
      warnings,
      dangerCount,
      warnCount
    };
  });

  // Assign rankings among comparable offers
  const comparableOffers = summaries.filter((s) => s.comparable);
  const pemRanks = assignRanks(comparableOffers.map((s) => ({ id: s.id, value: s.pem.other, partial: partialIds.has(s.id) })));
  const totalRanks = assignRanks(comparableOffers.map((s) => ({ id: s.id, value: s.total.other, partial: partialIds.has(s.id) })));
  for (const s of summaries) {
    s.rankByPem = pemRanks.get(s.id) ?? null;
    s.rankByTotal = totalRanks.get(s.id) ?? null;
  }

  const comparableIds = new Set(comparableOffers.map((s) => s.id));

  // Build chapter lookup for base budget
  const baseTopChapterInfo = new Map<string, { code: string; title: string }>();
  for (const child of base.budget.root.children) {
    if (child.chapter) {
      baseTopChapterInfo.set(child.id, {
        code: child.code,
        title: titleOf(base.budget, child.concept)
      });
    }
  }

  // Index each offer's item diffs by baseId (for base items) and collect added items
  const diffByBaseIdPerOffer = new Map<string, Map<string, BudgetItemDiff>>();
  const addedItemBuckets = new Map<
    string,
    {
      key: string;
      code: string;
      chapterKey: string;
      chapterCode: string;
      chapterTitle: string;
      unit: string;
      summary: string;
      isPercent: boolean;
      byOffer: Map<string, BudgetItemDiff>;
    }
  >();

  for (const summary of summaries) {
    const map = new Map<string, BudgetItemDiff>();
    const timesAdded = new Map<string, number>();
    const chapterMeta = new Map<string, { code: string; title: string }>();
    for (const ch of summary.comparison.chapters) {
      chapterMeta.set(ch.key, { code: ch.code, title: ch.title || ch.otherTitle });
    }
    for (const diff of summary.comparison.items) {
      if (diff.baseId !== null) {
        map.set(diff.baseId, diff);
      } else {
        const chInfo = chapterMeta.get(diff.chapterKey) ?? baseTopChapterInfo.get(diff.chapterKey);
        // One offer may have it more than once, as in two subchapters: each time is a row, or its amount would not be seen.
        const sameKey = `added:${diff.chapterKey}|${diff.code}|${diff.unit}`;
        const times = (timesAdded.get(sameKey) ?? 0) + 1;
        timesAdded.set(sameKey, times);
        const bucketKey = times === 1 ? sameKey : `${sameKey}|${times}`;
        let bucket = addedItemBuckets.get(bucketKey);
        if (!bucket) {
          bucket = {
            key: bucketKey,
            code: diff.code,
            chapterKey: diff.chapterKey,
            chapterCode: chInfo?.code ?? '',
            chapterTitle: chInfo?.title ?? '',
            unit: diff.unit,
            summary: diff.summary,
            isPercent: diff.isPercent,
            byOffer: new Map()
          };
          addedItemBuckets.set(bucketKey, bucket);
        }
        bucket.byOffer.set(summary.id, diff);
      }
    }
    diffByBaseIdPerOffer.set(summary.id, map);
  }

  const makeCell = (diff: BudgetItemDiff | undefined): OfferItemCell => {
    if (!diff) {
      return {
        status: 'absent',
        offerItemId: null,
        quantity: 0,
        price: 0,
        amount: 0,
        deltaPrice: 0,
        deltaAmount: 0,
        deltaAmountPct: null,
        otherUnit: '',
        flags: {
          quantity: false,
          price: false,
          unit: false,
          summary: false,
          text: false,
          breakdown: false,
          moved: false,
          zeroPrice: false
        },
        hasAlert: false
      };
    }
    const zeroPrice = isZeroPriceAlert(diff);
    const hasAlert =
      diff.status === 'removed' ||
      diff.status === 'added' ||
      diff.changes.quantity ||
      diff.changes.unit ||
      zeroPrice;
    return {
      status: diff.status,
      offerItemId: diff.otherId,
      quantity: diff.otherQuantity,
      price: diff.otherPrice,
      amount: diff.otherAmount,
      deltaPrice: diff.deltaPrice,
      deltaAmount: diff.deltaAmount,
      deltaAmountPct: diff.deltaAmountPct,
      otherUnit: diff.otherUnit,
      flags: {
        quantity: diff.changes.quantity,
        price: diff.changes.price,
        unit: diff.changes.unit,
        summary: diff.changes.summary,
        text: diff.changes.text,
        breakdown: diff.changes.breakdown,
        moved: diff.changes.moved,
        zeroPrice
      },
      hasAlert
    };
  };

  // Build item matrix: base items first in budget order
  const items: OfferMatrixItem[] = [];
  const alertCountByChapterAndOffer = new Map<string, Map<string, number>>();
  const incChapterAlert = (chKey: string, offerId: string) => {
    let byOffer = alertCountByChapterAndOffer.get(chKey);
    if (!byOffer) {
      byOffer = new Map();
      alertCountByChapterAndOffer.set(chKey, byOffer);
    }
    byOffer.set(offerId, (byOffer.get(offerId) ?? 0) + 1);
  };

  const walkBaseItems = (node: BudgetItem, topChapterId: string): void => {
    for (const child of node.children) {
      if (child.chapter) {
        walkBaseItems(child, topChapterId === '' ? child.id : topChapterId);
      } else {
        const concept = conceptOf(base.budget, child.concept);
        const fig = base.amounts.items.get(child.id);
        const basePrice = fig?.price ?? 0;
        const baseAmount = fig?.amount ?? 0;
        const isPercent = base.amounts.percentItems.has(child.id);
        const chInfo = baseTopChapterInfo.get(topChapterId);

        const cells: Record<string, OfferItemCell> = {};
        const comparablePrices: Array<{ id: string; price: number; amount: number }> = [];
        let anyAlert = false;

        for (const s of summaries) {
          const diff = diffByBaseIdPerOffer.get(s.id)?.get(child.id);
          const cell = makeCell(diff);
          cells[s.id] = cell;
          if (cell.hasAlert) {
            anyAlert = true;
            incChapterAlert(topChapterId, s.id);
          }
          if (
            comparableIds.has(s.id) &&
            cell.status !== 'removed' &&
            cell.status !== 'absent' &&
            !cell.flags.unit &&
            !isPercent &&
            cell.price > 0
          ) {
            comparablePrices.push({ id: s.id, price: cell.price, amount: cell.amount });
          }
        }

        let minPriceOfferIds: string[] = [];
        let maxPriceOfferIds: string[] = [];
        let minAmountOfferIds: string[] = [];
        let priceSpreadPct: number | null = null;
        if (comparablePrices.length >= 2) {
          const minPrice = Math.min(...comparablePrices.map((p) => p.price));
          const maxPrice = Math.max(...comparablePrices.map((p) => p.price));
          const minAmount = Math.min(...comparablePrices.map((p) => p.amount));
          minPriceOfferIds = comparablePrices.filter((p) => p.price === minPrice).map((p) => p.id);
          if (maxPrice > minPrice) {
            maxPriceOfferIds = comparablePrices.filter((p) => p.price === maxPrice).map((p) => p.id);
            priceSpreadPct = noNegZero((maxPrice - minPrice) / minPrice);
          }
          minAmountOfferIds = comparablePrices.filter((p) => p.amount === minAmount).map((p) => p.id);
        }

        items.push({
          key: child.id,
          baseId: child.id,
          code: child.code,
          chapterKey: topChapterId,
          chapterCode: chInfo?.code ?? '',
          chapterTitle: chInfo?.title ?? '',
          unit: concept?.unit ?? '',
          summary: titleOf(base.budget, child.concept),
          baseQuantity: child.quantity,
          basePrice,
          baseAmount,
          isPercent,
          addedByContractor: false,
          cells,
          minPriceOfferIds,
          maxPriceOfferIds,
          minAmountOfferIds,
          priceSpreadPct,
          anyAlert
        });
      }
    }
  };
  walkBaseItems(base.budget.root, '');

  // Append items added by any contractor
  for (const bucket of addedItemBuckets.values()) {
    const cells: Record<string, OfferItemCell> = {};
    for (const s of summaries) {
      const diff = bucket.byOffer.get(s.id);
      const cell = makeCell(diff);
      cells[s.id] = cell;
      if (cell.hasAlert) {
        incChapterAlert(bucket.chapterKey, s.id);
      }
    }
    items.push({
      key: bucket.key,
      baseId: null,
      code: bucket.code,
      chapterKey: bucket.chapterKey,
      chapterCode: bucket.chapterCode,
      chapterTitle: bucket.chapterTitle,
      unit: bucket.unit,
      summary: bucket.summary,
      baseQuantity: 0,
      basePrice: 0,
      baseAmount: 0,
      isPercent: bucket.isPercent,
      addedByContractor: true,
      cells,
      minPriceOfferIds: [],
      maxPriceOfferIds: [],
      minAmountOfferIds: [],
      priceSpreadPct: null,
      anyAlert: true
    });
  }

  // Build unified chapter matrix (base chapters in order, plus added chapters from contractors, plus root-direct if any)
  const chapterOrder: Array<{
    key: string;
    code: string;
    title: string;
    isRootDirect: boolean;
    addedByContractor: boolean;
    baseAmount: number;
  }> = [];
  const seenChapterKeys = new Set<string>();

  for (const child of base.budget.root.children) {
    if (!child.chapter) continue;
    seenChapterKeys.add(child.id);
    chapterOrder.push({
      key: child.id,
      code: child.code,
      title: titleOf(base.budget, child.concept),
      isRootDirect: false,
      addedByContractor: false,
      baseAmount: base.amounts.items.get(child.id)?.amount ?? 0
    });
  }

  const hasBaseRootDirect = base.budget.root.children.some((c) => !c.chapter);
  let needRootDirect = hasBaseRootDirect;
  for (const s of summaries) {
    for (const ch of s.comparison.chapters) {
      if (ch.isRootDirect) {
        needRootDirect = true;
        continue;
      }
      if (!seenChapterKeys.has(ch.key)) {
        seenChapterKeys.add(ch.key);
        chapterOrder.push({
          key: ch.key,
          code: ch.code,
          title: ch.title || ch.otherTitle,
          isRootDirect: false,
          addedByContractor: true,
          baseAmount: 0
        });
      }
    }
  }
  if (needRootDirect) {
    const baseDirect = roundTo(
      base.budget.root.children
        .filter((c) => !c.chapter)
        .reduce((sum, item) => sum + (base.amounts.items.get(item.id)?.amount ?? 0), 0),
      amountDecimals
    );
    chapterOrder.push({
      key: '',
      code: '',
      title: '',
      isRootDirect: true,
      addedByContractor: !hasBaseRootDirect,
      baseAmount: baseDirect
    });
  }

  const chapters: OfferMatrixChapter[] = chapterOrder.map((meta) => {
    const cells: Record<string, OfferChapterCell> = {};
    const comparableAmounts: Array<{ id: string; amount: number }> = [];
    let anyAlert = meta.addedByContractor;

    for (const s of summaries) {
      const chDiff = s.comparison.chapters.find((c) => c.key === meta.key);
      const alertItems = alertCountByChapterAndOffer.get(meta.key)?.get(s.id) ?? 0;
      if (alertItems > 0) anyAlert = true;
      if (!chDiff) {
        cells[s.id] = {
          status: meta.addedByContractor ? 'absent' : 'removed',
          amount: 0,
          deltaAmount: noNegZero(roundTo(-meta.baseAmount, amountDecimals)),
          deltaPct: meta.baseAmount !== 0 ? -1 : null,
          alertItems
        };
      } else {
        cells[s.id] = {
          status: chDiff.status,
          amount: chDiff.otherAmount,
          deltaAmount: chDiff.deltaAmount,
          deltaPct: chDiff.deltaPct,
          alertItems
        };
        if (comparableIds.has(s.id) && chDiff.status !== 'removed' && chDiff.otherAmount > 0) {
          comparableAmounts.push({ id: s.id, amount: chDiff.otherAmount });
        }
      }
    }

    let minAmountOfferIds: string[] = [];
    if (comparableAmounts.length >= 2) {
      const minVal = Math.min(...comparableAmounts.map((a) => a.amount));
      minAmountOfferIds = comparableAmounts.filter((a) => a.amount === minVal).map((a) => a.id);
    }

    return {
      ...meta,
      cells,
      minAmountOfferIds,
      anyAlert
    };
  });

  const selectedOfferId = summaries.find((s) => s.selected)?.id ?? null;
  const alertItemCount = items.filter((it) => it.anyAlert).length;

  return {
    basePem: base.amounts.pem,
    basePec: base.amounts.pec,
    baseTotal: base.amounts.total,
    amountDecimals,
    priceDecimals,
    offers: summaries,
    chapters,
    items,
    selectedOfferId,
    alertItemCount
  };
}

/**
 * Plans applying a contractor offer's matched unit prices to the base budget:
 * - `mode: 'sale'`: updates sale prices via `edit({ do: 'prices', prices })` (1 undoable step).
 * - `mode: 'cost'`: writes item costs into `Budget.extras.costs` (A3) via `edit({ do: 'extras', rows })` (1 undoable step).
 * Never silently mixes currencies, unit mismatches, breakdown resources, or conflicting shared concepts.
 */
export function planApplyOffer(
  base: BudgetWithAmounts,
  offer: LoadedContractorOffer,
  mode: ApplyOfferMode,
  options?: ApplyOfferOptions
): ApplyOfferPlan | { refused: ApplyOfferRefusal } {
  const comparison = compareBudgets(base, offer.read);
  if (comparison.currencyMismatch) return { refused: 'currencyMismatch' };

  const includeZero = options?.includeZero === true;
  const overwriteCosts = options?.overwriteCosts !== false;

  const baseLeaves = leavesOf(base.budget.root);
  const itemById = new Map(baseLeaves.map((it) => [it.id, it]));

  // Concepts used inside other concepts' breakdowns must not be modified via `do: 'prices'`
  const inBreakdown = new Set<string>();
  if (mode === 'sale') {
    for (const c of Object.values(base.budget.concepts)) {
      for (const line of c.breakdown) inBreakdown.add(line.code);
    }
  }

  let unmatchedCount = 0;
  let unitMismatchSkipped = 0;
  let zeroSkipped = 0;
  let inBreakdownSkipped = 0;
  let percentSkipped = 0;
  let unchangedCount = 0;

  const candidatePrices = new Map<string, Set<number>>();
  const itemDecimals = base.budget.decimals.itemPrice;

  for (const diff of comparison.items) {
    if (diff.baseId === null) continue; // contractor-added items do not exist in base
    if (diff.status === 'removed') {
      unmatchedCount++;
      continue;
    }
    const baseItem = itemById.get(diff.baseId);
    if (!baseItem) continue;
    if (base.amounts.percentItems.has(baseItem.id)) {
      percentSkipped++;
      continue;
    }
    if (diff.changes.unit) {
      unitMismatchSkipped++;
      continue;
    }
    if (mode === 'sale' && inBreakdown.has(baseItem.concept)) {
      inBreakdownSkipped++;
      continue;
    }
    const rounded = roundTo(diff.otherPrice, itemDecimals);
    if (!includeZero && rounded === 0 && diff.basePrice !== 0) {
      zeroSkipped++;
      continue;
    }
    const set = candidatePrices.get(baseItem.concept) ?? new Set<number>();
    set.add(rounded);
    candidatePrices.set(baseItem.concept, set);
  }

  const priceNow = new Map<string, number>();
  for (const item of baseLeaves) if (!priceNow.has(item.concept)) priceNow.set(item.concept, base.amounts.items.get(item.id)?.price ?? 0);

  let sharedConflicts = 0;
  const priceEntries: Array<[string, number]> = [];
  const costRows: ExtraRow[] = [];

  for (const [conceptKey, prices] of candidatePrices) {
    if (prices.size > 1) {
      sharedConflicts++;
      continue;
    }
    const nextPrice = [...prices][0];
    if (mode === 'sale') {
      if (nextPrice === priceNow.get(conceptKey)) {
        unchangedCount++;
        continue;
      }
      priceEntries.push([conceptKey, nextPrice]);
    } else {
      const currentCost = costOf(base.budget, { concept: conceptKey });
      if (currentCost !== undefined && !overwriteCosts) {
        unchangedCount++;
        continue;
      }
      if (currentCost === nextPrice) {
        unchangedCount++;
        continue;
      }
      costRows.push(['costs', conceptKey, nextPrice]);
    }
  }

  if (mode === 'sale') {
    if (priceEntries.length === 0) return { refused: 'nothingToApply' };
    const change: BudgetChange = { do: 'prices', prices: priceEntries };
    const edited = editBudget(base, change);
    const afterAmounts = amountsAfter(base, edited.budget, edited.changed);
    return {
      mode,
      change,
      changedCount: priceEntries.length,
      unchangedCount,
      unmatchedCount,
      unitMismatchSkipped,
      zeroSkipped,
      inBreakdownSkipped,
      percentSkipped,
      sharedConflicts,
      beforePem: base.amounts.pem,
      afterPem: afterAmounts.pem
    };
  }

  if (costRows.length === 0) return { refused: 'nothingToApply' };
  const change: BudgetChange = { do: 'extras', rows: costRows };
  return {
    mode,
    change,
    changedCount: costRows.length,
    unchangedCount,
    unmatchedCount,
    unitMismatchSkipped,
    zeroSkipped,
    inBreakdownSkipped,
    percentSkipped,
    sharedConflicts,
    beforePem: base.amounts.pem,
    afterPem: base.amounts.pem
  };
}

/** Its prices and its choice, as one step to undo. */
export function applyOfferChange(budget: Pick<Budget, 'extras'>, offerId: string, plan: ApplyOfferPlan): BudgetChange {
  const rows = selectOfferRows(budget, offerId);
  return rows.length > 0 ? { do: 'several', changes: [{ do: 'extras', rows }, plan.change] } : plan.change;
}

export interface OfferExportLabels {
  sheetSummary: string;
  sheetItems: string;
  sheetWarnings: string;
  colCode: string;
  colChapter: string;
  colUnit: string;
  colItem: string;
  colBaseQty: string;
  colBasePrice: string;
  colBaseAmount: string;
  colOfferPrice: (name: string) => string;
  colOfferAmount: (name: string) => string;
  colOfferDelta: (name: string) => string;
  colOfferDeltaPct: (name: string) => string;
  colContractor: string;
  colSeverity: string;
  colWarning: string;
  colAlerts: string;
  rowPem: string;
  rowPec: string;
  rowTotal: string;
  rowHomogeneousPem: string;
  rowMatchedBasePem: string;
  rowSelected: string;
  yes: string;
  no: string;
  rootDirectTitle: string;
  severityDanger: string;
  severityWarn: string;
  warningText: (w: OfferWarning) => string;
}

/** Exports the multi-contractor bid comparison matrix to `.xlsx` using `writeXlsxWorkbook`. */
export async function offerComparisonToXlsx(
  comparison: OffersComparison,
  labels: OfferExportLabels,
  currency = 'EUR'
): Promise<Uint8Array> {
  const safeCurrency = currency.replace(/"/g, '');
  const moneyFmt = safeCurrency ? `#,##0.00 "${safeCurrency}";-#,##0.00 "${safeCurrency}"` : '#,##0.00;-#,##0.00';

  // Sheet 1: Chapters & totals comparison
  const summaryHeaders: string[] = [labels.colCode, labels.colChapter, labels.colBaseAmount];
  for (const o of comparison.offers) {
    const tag = o.selected ? `${o.name} ★` : o.name;
    summaryHeaders.push(labels.colOfferAmount(tag), labels.colOfferDelta(tag), labels.colOfferDeltaPct(tag));
  }

  const summaryRows: XlsxCellInput[][] = [];
  for (const ch of comparison.chapters) {
    const row: XlsxCellInput[] = [
      ch.code,
      ch.isRootDirect ? labels.rootDirectTitle : ch.title || ch.code,
      { value: ch.baseAmount, style: 'money' }
    ];
    for (const o of comparison.offers) {
      const cell = ch.cells[o.id];
      const present = cell && cell.status !== 'absent' && cell.status !== 'removed';
      row.push(
        present ? { value: cell.amount, style: 'money' } : '',
        { value: cell?.deltaAmount ?? 0, style: 'money' },
        { value: cell?.deltaPct ?? null, style: 'percent' }
      );
    }
    summaryRows.push(row);
  }

  summaryRows.push(summaryHeaders.map(() => ''));
  const pushTotalRow = (
    title: string,
    baseVal: number | null,
    pick: (o: OfferSummary) => { val: number; delta: number | null; pct: number | null },
    style: 'subtotal' | 'total'
  ) => {
    const moneyStyle = style === 'total' ? 'totalMoney' : 'subtotalMoney';
    const pctStyle = style === 'total' ? 'totalPercent' : 'chapterPercent';
    const row: XlsxCellInput[] = ['', { value: title, style }, { value: baseVal, style: moneyStyle }];
    for (const o of comparison.offers) {
      const d = pick(o);
      row.push(
        { value: d.val, style: moneyStyle },
        { value: d.delta, style: moneyStyle },
        { value: d.pct, style: pctStyle }
      );
    }
    summaryRows.push(row);
  };
  pushTotalRow(labels.rowPem, comparison.basePem, (o) => ({ val: o.pem.other, delta: o.pem.delta, pct: o.pem.deltaPct }), 'subtotal');
  // The difference of an offer without some items is with the ones that it has, and not with the whole budget.
  const isPartial = comparison.offers.some((o) => o.matchedBasePem !== comparison.basePem);
  if (isPartial) pushTotalRow(labels.rowMatchedBasePem, comparison.basePem, (o) => ({ val: o.matchedBasePem, delta: null, pct: null }), 'subtotal');
  pushTotalRow(
    labels.rowHomogeneousPem,
    isPartial ? null : comparison.basePem,
    (o) => ({ val: o.homogeneousPem, delta: o.homogeneousDelta, pct: o.homogeneousDeltaPct }),
    'subtotal'
  );
  pushTotalRow(labels.rowPec, comparison.basePec, (o) => ({ val: o.pec.other, delta: o.pec.delta, pct: o.pec.deltaPct }), 'subtotal');
  pushTotalRow(labels.rowTotal, comparison.baseTotal, (o) => ({ val: o.total.other, delta: o.total.delta, pct: o.total.deltaPct }), 'total');

  const selectedRow: XlsxCellInput[] = ['', { value: labels.rowSelected, style: 'subtotal' }, ''];
  for (const o of comparison.offers) {
    selectedRow.push(o.selected ? { value: labels.yes, style: 'subtotal' } : labels.no, '', '');
  }
  summaryRows.push(selectedRow);

  // Sheet 2: Item-by-item matrix
  const itemHeaders: string[] = [
    labels.colCode,
    labels.colChapter,
    labels.colUnit,
    labels.colItem,
    labels.colBaseQty,
    labels.colBasePrice,
    labels.colBaseAmount
  ];
  for (const o of comparison.offers) {
    const tag = o.selected ? `${o.name} ★` : o.name;
    itemHeaders.push(labels.colOfferPrice(tag), labels.colOfferAmount(tag), labels.colOfferDelta(tag));
  }
  itemHeaders.push(labels.colAlerts);

  const itemRows: XlsxCellInput[][] = [];
  for (const it of comparison.items) {
    const row: XlsxCellInput[] = [
      it.code,
      it.chapterCode || labels.rootDirectTitle,
      it.unit,
      it.summary,
      it.addedByContractor ? '' : { value: it.baseQuantity, style: 'quantity' },
      it.addedByContractor ? '' : { value: it.basePrice, style: 'price' },
      it.addedByContractor ? '' : { value: it.baseAmount, style: 'money' }
    ];
    const alerts: string[] = [];
    for (const o of comparison.offers) {
      const c = it.cells[o.id];
      const present = c && c.status !== 'removed' && c.status !== 'absent';
      row.push(
        present ? { value: c.price, style: 'price' } : '',
        present ? { value: c.amount, style: 'money' } : '',
        c ? { value: c.deltaAmount, style: 'money' } : ''
      );
      if (c?.hasAlert) alerts.push(o.name);
    }
    row.push(alerts.join(', '));
    itemRows.push(row);
  }

  // Sheet 3: Warnings per contractor
  const warnRows: XlsxCellInput[][] = [];
  for (const o of comparison.offers) {
    for (const w of o.warnings) {
      warnRows.push([
        o.name,
        w.severity === 'danger' ? labels.severityDanger : labels.severityWarn,
        labels.warningText(w)
      ]);
    }
  }

  const sheets: XlsxWriteSheet[] = [
    {
      name: labels.sheetSummary.slice(0, 31),
      headers: summaryHeaders,
      rows: summaryRows,
      freezeRow: 1
    },
    {
      name: labels.sheetItems.slice(0, 31),
      headers: itemHeaders,
      rows: itemRows,
      freezeRow: 1
    },
    {
      name: labels.sheetWarnings.slice(0, 31),
      headers: [labels.colContractor, labels.colSeverity, labels.colWarning],
      rows: warnRows,
      freezeRow: 1
    }
  ];
  return writeXlsxWorkbook(sheets, {
    numberFormats: {
      money: moneyFmt,
      price: moneyFmt
    }
  });
}
