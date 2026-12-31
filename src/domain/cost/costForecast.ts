import type { EarnedValue } from '../schedule4d/earnedValue';
import { amountsOfQuantities, type BudgetAmounts } from './amounts';
import { titleOf } from './budgetRows';
import { evaluateCertification, type Certification } from './certification';
import type { QuantityComparisonResult } from './compareQuantities';
import { leavesOf } from './costLinks';
import { cleanCode, cleanText, type BudgetClip } from './editBudget';
import { roundTo } from './measurement';
import {
  conceptOf,
  type BreakdownLine,
  type Budget,
  type BudgetItem,
  type Concept
} from './types';

export interface ApprovedVsNewSplit {
  /** Sum of original approved budget items (excluding contradictory new prices). */
  approvedPem: number;
  /** Contribution of new prices ("precios contradictorios"), including their impact on chapter percentages. */
  newPricesPem: number;
  /** Exact `amounts.pem` (`approvedPem + newPricesPem === totalPem`). */
  totalPem: number;
  /** Item ids whose concept is marked `contradictory`. */
  newPriceItemIds: ReadonlySet<string>;
}

/**
 * Splits a budget's PEM cleanly into approved budget vs new prices ("precios contradictorios").
 * Computes approved PEM via `amountsOfQuantities` with contradictory items zeroed so chapter
 * percentage items reflect the exact approved base.
 */
export function splitApprovedAndNewPrices(
  budget: Budget,
  amounts: BudgetAmounts
): ApprovedVsNewSplit {
  const newPriceItemIds = new Set<string>();
  for (const leaf of leavesOf(budget.root)) {
    if (conceptOf(budget, leaf.concept)?.contradictory) {
      newPriceItemIds.add(leaf.id);
    }
  }
  if (newPriceItemIds.size === 0) {
    return {
      approvedPem: amounts.pem,
      newPricesPem: 0,
      totalPem: amounts.pem,
      newPriceItemIds
    };
  }
  const amtDec = budget.decimals.amount;
  const approvedMap = amountsOfQuantities(budget, amounts, (item) =>
    newPriceItemIds.has(item.id) ? 0 : item.quantity
  );
  const approvedPem = approvedMap.get(budget.root.id)!.amount;
  const newPricesPem = roundTo(amounts.pem - approvedPem, amtDec);
  return {
    approvedPem,
    newPricesPem,
    totalPem: amounts.pem,
    newPriceItemIds
  };
}

export interface NewPriceBreakdownInput {
  code: string;
  unit: string;
  summary: string;
  yield: number;
  price: number;
  type?: string;
}

export interface NewPriceSpec {
  code: string;
  unit: string;
  summary: string;
  text?: string;
  /** Null: what its breakdown adds up to. */
  price: number | null;
  quantity: number;
  certificationNumber: number;
  date?: string;
  breakdown?: readonly NewPriceBreakdownInput[];
}

/**
 * Prepares a `BudgetClip` for a new price ("precio contradictorio") marked with its originating
 * certification number and breakdown, ready to insert through `budgetStore.edit({ do: 'insert', ... })`,
 * with `price` when there is one: the breakdown may add up to something else.
 */
export function prepareNewPriceClip(
  spec: NewPriceSpec
): { clip: BudgetClip; code: string } | { error: 'badCode' | 'takenCode' | 'badNumber' } {
  const code = cleanCode(spec.code);
  if (!code) return { error: 'badCode' };
  const rows = spec.breakdown ?? [];
  if (!Number.isFinite(spec.quantity) || (spec.price === null ? rows.length === 0 : !Number.isFinite(spec.price))) return { error: 'badNumber' };
  let direct = 0;

  const concepts: Record<string, Concept> = {};
  const breakdown: BreakdownLine[] = [];

  for (const row of rows) {
    const resCode = cleanCode(row.code);
    if (!resCode) return { error: 'badCode' };
    if (!Number.isFinite(row.yield) || !Number.isFinite(row.price)) return { error: 'badNumber' };
    if (!Object.hasOwn(concepts, resCode)) {
      concepts[resCode] = {
        code: resCode,
        unit: cleanText(row.unit || 'u'),
        summary: cleanText(row.summary || resCode),
        prices: [row.price],
        type: row.type ?? '3',
        breakdown: []
      };
    }
    // One code has one price, here and in the file: the other would be lost. It cannot be made of itself either.
    if (concepts[resCode].prices[0] !== row.price || resCode === code) return { error: 'takenCode' };
    direct += row.yield * row.price;
    breakdown.push({ code: resCode, factor: 1, yield: row.yield });
  }

  concepts[code] = {
    code,
    unit: cleanText(spec.unit || 'u'),
    summary: cleanText(spec.summary || code),
    ...(spec.text?.trim() ? { text: spec.text.trim() } : {}),
    prices: [spec.price ?? roundTo(direct, 6)],
    type: '0',
    breakdown,
    contradictory: {
      certificationNumber: Math.max(1, Math.trunc(spec.certificationNumber)),
      ...(spec.date ? { date: spec.date } : {})
    }
  };

  const item: BudgetItem = {
    id: code,
    concept: code,
    code,
    chapter: false,
    children: [],
    quantity: spec.quantity,
    lines: []
  };

  return { clip: { items: [item], concepts }, code };
}

export type ForecastDataSource = 'budget' | 'certification' | 'modelComparison' | 'newPrice' | 'earnedValue';

export interface ItemForecastRow {
  itemId: string;
  /** It is no longer in the budget: only what was closed of it is left. */
  gone?: boolean;
  code: string;
  chapterCode: string;
  summary: string;
  unit: string;
  isNewPrice: boolean;
  isPercentItem: boolean;
  isOverCertified: boolean;
  budgetQuantity: number;
  budgetAmount: number;
  /** Null when no certification exists yet. */
  certifiedQuantity: number | null;
  certifiedAmount: number | null;
  /** Known model deviation in quantity (only from Compare `status === 'differs'`). Null when unknown. */
  modelDeltaQuantity: number | null;
  remainingQuantity: number;
  remainingAmount: number;
  forecastQuantity: number;
  forecastAmount: number;
  /** Forecast minus current budget amount for this item. */
  deviation: number;
  /** Exact data sources that produced this row's forecast. */
  sources: ForecastDataSource[];
}

export interface EarnedValueEac {
  /** Estimate at Completion (`BAC / CPI`) from typed actual costs. */
  eac: number;
  /** Budget at Completion (frozen baseline cost). */
  bac: number;
  /** Actual cost typed by the user. */
  actualCost: number;
  /** Earned value of tasks with actual costs. */
  earned: number;
  /** Cost Performance Index (`earned / actualCost`). */
  cpi: number;
  tasksWithActualCost: number;
  tasksTotal: number;
}

export interface FinalCostForecast {
  rows: ItemForecastRow[];
  approvedBudgetPem: number;
  newPricesPem: number;
  currentBudgetPem: number;
  /** Null when no certification has been recorded yet. */
  certifiedPem: number | null;
  remainingPem: number;
  forecastPem: number;
  forecastPec: number;
  forecastTotal: number;
  /** Forecast PEM minus approved (original) budget PEM. */
  deviationVsApproved: number;
  /** Forecast PEM minus current budget PEM (approved + new prices). */
  deviationVsCurrent: number;
  overCertifiedCount: number;
  /** Present ONLY when baseline costs AND user-typed actual costs produce a valid CPI > 0. Never invented. */
  evEac: EarnedValueEac | null;
  /** Data sources that actually contributed to the totals. */
  sources: ForecastDataSource[];
}

export interface ForecastOptions {
  certification?: Certification | null;
  comparison?: QuantityComparisonResult | null;
  earnedValue?: EarnedValue | null;
}

/**
 * Forecasts final cost per item and in total from:
 * - Current budget (splitting approved vs contradictory new prices),
 * - Cumulative certified quantities (respecting items certified >100% and negative deductions),
 * - Known model-vs-budget deviations (only `status === 'differs'` from Compare, never unmeasured/missing),
 * - Percentage items recomputed via `amountsOfQuantities` on forecasted quantities,
 * - Earned-value EAC (`BAC / CPI`) ONLY when user-typed actual costs exist (otherwise `null`).
 */
export function computeFinalCostForecast(
  budget: Budget,
  amounts: BudgetAmounts,
  options: ForecastOptions = {}
): FinalCostForecast {
  const { certification = null, comparison = null, earnedValue = null } = options;
  const qtyDec = budget.decimals.quantity;
  const amtDec = budget.decimals.amount;

  const split = splitApprovedAndNewPrices(budget, amounts);
  const certSummary = certification ? evaluateCertification(budget, amounts, certification) : null;
  const certRowById = new Map(certSummary?.rows.map((r) => [r.itemId, r]) ?? []);
  const cmpRowById = new Map(comparison?.rows.map((r) => [r.itemId, r]) ?? []);

  const forecastQtyById = new Map<string, number>();
  const modelDeltaById = new Map<string, number | null>();
  const overCertifiedIds = new Set<string>();
  const rowSourcesById = new Map<string, ForecastDataSource[]>();
  const usedGlobalSources = new Set<ForecastDataSource>(['budget']);

  if (split.newPriceItemIds.size > 0) usedGlobalSources.add('newPrice');
  if (certSummary) usedGlobalSources.add('certification');

  for (const item of leavesOf(budget.root)) {
    const sources: ForecastDataSource[] = ['budget'];
    const isNew = split.newPriceItemIds.has(item.id);
    if (isNew) sources.push('newPrice');

    const isPercent = amounts.percentItems.has(item.id);
    if (isPercent) {
      // Percentage item rate stays at its budget rate; its forecasted amount is calculated by amountsOfQuantities on forecasted base!
      const cRow = certRowById.get(item.id);
      const rate = cRow && Math.abs(cRow.cumulativeQuantity) > Math.abs(item.quantity)
        ? cRow.cumulativeQuantity
        : item.quantity;
      if (cRow) sources.push('certification');
      forecastQtyById.set(item.id, rate);
      modelDeltaById.set(item.id, null);
      rowSourcesById.set(item.id, sources);
      continue;
    }

    // Known model quantity deviation (only when Compare confirmed a real difference, NOT missing/unmeasured/both-faces).
    const cmp = cmpRowById.get(item.id);
    let modelDelta: number | null = null;
    if (cmp && cmp.status === 'differs' && cmp.delta !== null && Number.isFinite(cmp.delta)) {
      const factor = item.factor ?? 1;
      modelDelta = roundTo(cmp.delta * factor, qtyDec);
      sources.push('modelComparison');
      usedGlobalSources.add('modelComparison');
    }
    modelDeltaById.set(item.id, modelDelta);

    // Its own quantity may have more decimals than the budget says: only a changed one is rounded.
    const expectedFromBudgetAndModel = modelDelta ? roundTo(item.quantity + modelDelta, qtyDec) : item.quantity;
    const cRow = certRowById.get(item.id);
    let forecastQty = expectedFromBudgetAndModel;

    if (cRow) {
      sources.push('certification');
      const certQty = cRow.cumulativeQuantity;
      // Same sign as budget item (handles both normal positive items and negative deductions!):
      // if already certified beyond expected total, forecast is at least what is certified (never < certified).
      if (item.quantity === 0) {
        if (certQty !== 0) {
          forecastQty = certQty;
          overCertifiedIds.add(item.id);
        }
      } else if (certQty * item.quantity > 0 && Math.abs(certQty) > Math.abs(expectedFromBudgetAndModel)) {
        forecastQty = certQty;
        overCertifiedIds.add(item.id);
      } else if (certQty * item.quantity > 0 && Math.abs(certQty) > Math.abs(item.quantity)) {
        overCertifiedIds.add(item.id);
      }
    }

    forecastQtyById.set(item.id, forecastQty);
    rowSourcesById.set(item.id, sources);
  }

  // Evaluate exact forecasted amounts through `amountsOfQuantities` (percentage items & rounding match budgetAmounts!).
  const forecastMap = amountsOfQuantities(budget, amounts, (item) => forecastQtyById.get(item.id) ?? item.quantity);

  // What is closed keeps its price: only the rest is worth that of now.
  const certifiedNow = certSummary && amountsOfQuantities(budget, amounts, (item) => certRowById.get(item.id)?.cumulativeQuantity ?? 0);
  const keptIn = (id: string, amount: number) => (certifiedNow ? roundTo(amount - (certifiedNow.get(id)?.amount ?? 0), amtDec) : 0);

  const rows: ItemForecastRow[] = [];
  for (const item of leavesOf(budget.root)) {
    const isPercent = amounts.percentItems.has(item.id);
    const isNewPrice = split.newPriceItemIds.has(item.id);
    const bAmt = amounts.items.get(item.id)?.amount ?? 0;
    const cRow = certRowById.get(item.id);
    const fAmt = roundTo((forecastMap.get(item.id)?.amount ?? bAmt) + (cRow ? keptIn(item.id, cRow.cumulativeAmount) : 0), amtDec);
    const fQty = forecastQtyById.get(item.id) ?? item.quantity;

    const certifiedQuantity = cRow ? cRow.cumulativeQuantity : null;
    const certifiedAmount = cRow ? cRow.cumulativeAmount : null;
    const remainingQuantity = certifiedQuantity !== null ? roundTo(fQty - certifiedQuantity, qtyDec) : fQty;
    const remainingAmount = certifiedAmount !== null ? roundTo(fAmt - certifiedAmount, amtDec) : fAmt;
    const deviation = roundTo(fAmt - bAmt, amtDec);
    if (isPercent && certifiedAmount !== null && Math.abs(certifiedAmount) > Math.abs(bAmt) && bAmt !== 0) {
      overCertifiedIds.add(item.id);
    }

    rows.push({
      itemId: item.id,
      code: item.code,
      chapterCode: item.id.split('/')[0] ?? '',
      summary: titleOf(budget, item.concept) || item.code,
      unit: conceptOf(budget, item.concept)?.unit ?? '',
      isNewPrice,
      isPercentItem: isPercent,
      isOverCertified: overCertifiedIds.has(item.id),
      budgetQuantity: item.quantity,
      budgetAmount: bAmt,
      certifiedQuantity,
      certifiedAmount,
      modelDeltaQuantity: modelDeltaById.get(item.id) ?? null,
      remainingQuantity,
      remainingAmount,
      forecastQuantity: fQty,
      forecastAmount: fAmt,
      deviation,
      sources: rowSourcesById.get(item.id) ?? ['budget']
    });
  }

  // What was closed of items that are no longer there is still charged.
  for (const row of certSummary?.rows ?? []) {
    if (!row.gone || row.cumulativeAmount === 0) continue;
    rows.push({
      itemId: row.itemId, gone: true, code: row.code, chapterCode: '', summary: row.summary, unit: '',
      isNewPrice: false, isPercentItem: false, isOverCertified: false,
      budgetQuantity: 0, budgetAmount: 0,
      certifiedQuantity: row.cumulativeQuantity, certifiedAmount: row.cumulativeAmount,
      modelDeltaQuantity: null, remainingQuantity: 0, remainingAmount: 0,
      forecastQuantity: row.cumulativeQuantity, forecastAmount: row.cumulativeAmount,
      deviation: row.cumulativeAmount, sources: ['certification']
    });
  }

  const certifiedPem = certSummary ? certSummary.cumulativePem : null;
  const forecastPem = roundTo(forecastMap.get(budget.root.id)!.amount + (certifiedPem === null ? 0 : keptIn(budget.root.id, certifiedPem)), amtDec);
  const remainingPem = certifiedPem !== null ? roundTo(forecastPem - certifiedPem, amtDec) : forecastPem;

  const part = (amount: number, pct: number) => roundTo((amount * pct) / 100, amtDec);
  const ov = part(forecastPem, budget.rates.overhead);
  const pr = part(forecastPem, budget.rates.profit);
  const forecastPec = roundTo(forecastPem + ov + pr, amtDec);
  const disc = part(forecastPec, budget.rates.discount);
  const net = roundTo(forecastPec - disc, amtDec);
  const vat = part(net, budget.rates.vat);
  const forecastTotal = roundTo(net + vat, amtDec);

  // Earned Value EAC: ONLY when actual costs were typed in and CPI > 0. Never invent it.
  let evEac: EarnedValueEac | null = null;
  if (
    earnedValue?.actual &&
    earnedValue.actual.tasks > 0 &&
    earnedValue.actual.cpi !== undefined &&
    Number.isFinite(earnedValue.actual.cpi) &&
    earnedValue.actual.cpi > 0 &&
    earnedValue.budget > 0
  ) {
    evEac = {
      eac: roundTo(earnedValue.budget / earnedValue.actual.cpi, amtDec),
      bac: roundTo(earnedValue.budget, amtDec),
      actualCost: roundTo(earnedValue.actual.cost, amtDec),
      earned: roundTo(earnedValue.actual.earned, amtDec),
      cpi: earnedValue.actual.cpi,
      tasksWithActualCost: earnedValue.actual.tasks,
      tasksTotal: earnedValue.actual.of
    };
    usedGlobalSources.add('earnedValue');
  }

  return {
    rows,
    approvedBudgetPem: split.approvedPem,
    newPricesPem: split.newPricesPem,
    currentBudgetPem: amounts.pem,
    certifiedPem,
    remainingPem,
    forecastPem,
    forecastPec,
    forecastTotal,
    deviationVsApproved: roundTo(forecastPem - split.approvedPem, amtDec),
    deviationVsCurrent: roundTo(forecastPem - amounts.pem, amtDec),
    overCertifiedCount: overCertifiedIds.size,
    evEac,
    sources: [...usedGlobalSources]
  };
}
