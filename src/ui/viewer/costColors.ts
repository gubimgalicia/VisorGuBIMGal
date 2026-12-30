import type { BudgetAmounts } from '../../domain/cost/amounts';
import { itemGuidsOf } from '../../domain/cost/compareQuantities';
import { lineValue } from '../../domain/cost/measurement';
import type { Budget, BudgetItem } from '../../domain/cost/types';
import type { ColorLegendItem, ColorSchemeResult } from '../../domain/display/displayTypes';
import type { ModelId } from '../../domain/models/ModelRecord';
import { hexToPackedRgba } from '../../domain/selection/selectionSets';
import { formatFixed, t } from '../i18n';
import { FALLBACK_HEX } from './colorByProperty';

export interface ModelElementCostRef {
  modelId: ModelId;
  expressId: number;
  globalId: string;
}

export interface CostColorOptions {
  elements: readonly ModelElementCostRef[];
  budget: Budget;
  amounts: BudgetAmounts;
  extraGuidsByItemId?: ReadonlyMap<string, readonly string[]>;
  currency?: string;
}

export type ElementCertificationStatus = 'certified' | 'partial' | 'pending' | 'unlinked';

export interface CertificationColorOptions {
  elements: readonly ModelElementCostRef[];
  budget: Budget;
  /** Certified fraction in [0, 1] keyed by BudgetItem.id. */
  certifiedFractionByItemId: ReadonlyMap<string, number>;
  extraGuidsByItemId?: ReadonlyMap<string, readonly string[]>;
}

/** 5-band low-to-high cost ramp with strong visual separation on dark canvas. */
const COST_BAND_HEX: readonly string[] = [
  '#38bdf8', // band 0 (lowest)
  '#22c55e', // band 1
  '#facc15', // band 2
  '#f97316', // band 3
  '#ef4444'  // band 4 (highest)
];

const CERT_STATUS_HEX: Record<ElementCertificationStatus, string> = {
  certified: '#22c55e',
  partial: '#f59e0b',
  pending: '#38bdf8',
  unlinked: FALLBACK_HEX
};

const CERT_LEGEND_ORDER: readonly ElementCertificationStatus[] = [
  'certified',
  'partial',
  'pending',
  'unlinked'
];

function collectLeafItems(root: BudgetItem): BudgetItem[] {
  const out: BudgetItem[] = [];
  const stack: BudgetItem[] = [root];
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (item.chapter) {
      for (let i = item.children.length - 1; i >= 0; i--) stack.push(item.children[i]);
    } else {
      out.push(item);
    }
  }
  return out;
}

/**
 * Distributes each budget item's amount (from `budgetAmounts`) across its linked element GUIDs.
 * Measurement lines with non-zero quantities weight the distribution proportionally; otherwise
 * the amount splits equally across distinct linked GUIDs. Costs from multiple items on the same
 * element add up without double-counting any item.
 */
export function computeElementCosts(
  budget: Budget,
  amounts: BudgetAmounts,
  extraGuidsByItemId?: ReadonlyMap<string, readonly string[]>
): Map<string, number> {
  const costByGuid = new Map<string, number>();

  for (const item of collectLeafItems(budget.root)) {
    const itemAmount = amounts.items.get(item.id)?.amount ?? 0;
    if (itemAmount === 0) continue;

    const weights = new Map<string, number>();
    let weightSum = 0;

    for (const line of item.lines) {
      if (line.guids.length === 0) continue;
      const raw = lineValue(line);
      const w = raw !== null && Number.isFinite(raw) ? Math.abs(raw) : 0;
      const perGuid = w / line.guids.length;
      for (const rawGuid of line.guids) {
        const g = rawGuid.trim();
        if (!g) continue;
        weights.set(g, (weights.get(g) ?? 0) + perGuid);
        weightSum += perGuid;
      }
    }

    const allGuids = itemGuidsOf(item, extraGuidsByItemId);
    if (allGuids.length === 0) continue;

    if (weightSum > 0) {
      // Distribute proportionally to measured line quantities.
      for (const [g, w] of weights) {
        costByGuid.set(g, (costByGuid.get(g) ?? 0) + itemAmount * (w / weightSum));
      }
    } else {
      const equalShare = itemAmount / allGuids.length;
      for (const g of allGuids) {
        costByGuid.set(g, (costByGuid.get(g) ?? 0) + equalShare);
      }
    }
  }

  return costByGuid;
}

function formatMoneyShort(value: number, currency: string): string {
  const decimals = Math.abs(value) >= 100 ? 0 : 2;
  const formatted = formatFixed(value, decimals, { decimalStyle: 'locale' });
  return currency ? `${formatted} ${currency}` : formatted;
}

/** Builds a 3D color scheme mapping each element to its cost band (and neutral grey when unlinked). */
export function buildCostColorScheme(options: CostColorOptions): ColorSchemeResult {
  const { elements, budget, amounts, extraGuidsByItemId } = options;
  const currency = (options.currency ?? budget.currency ?? '').trim();
  const costByGuid = computeElementCosts(budget, amounts, extraGuidsByItemId);

  const positiveCosts: number[] = [];
  for (const el of elements) {
    const g = el.globalId.trim();
    const c = g ? (costByGuid.get(g) ?? 0) : 0;
    if (c > 0) positiveCosts.push(c);
  }

  const colorsByModel = new Map<ModelId, Map<number, number>>();
  const assign = (el: ModelElementCostRef, rgba: number) => {
    let modelMap = colorsByModel.get(el.modelId);
    if (!modelMap) {
      modelMap = new Map<number, number>();
      colorsByModel.set(el.modelId, modelMap);
    }
    modelMap.set(el.expressId, rgba);
  };

  const fallbackRgba = hexToPackedRgba(FALLBACK_HEX);

  if (positiveCosts.length === 0) {
    for (const el of elements) assign(el, fallbackRgba);
    const legend: ColorLegendItem[] =
      elements.length > 0
        ? [{ label: t('costTools.colors.noCost'), hex: FALLBACK_HEX, rgba: fallbackRgba, count: elements.length }]
        : [];
    return { legend, colorsByModel };
  }

  let minCost = Infinity;
  let maxCost = -Infinity;
  for (const c of positiveCosts) {
    if (c < minCost) minCost = c;
    if (c > maxCost) maxCost = c;
  }

  const singleBand = maxCost - minCost <= 1e-6;
  const bandCount = singleBand ? 1 : COST_BAND_HEX.length;
  const bandCounts = new Array<number>(bandCount).fill(0);
  let unlinkedCount = 0;

  for (const el of elements) {
    const g = el.globalId.trim();
    const c = g ? (costByGuid.get(g) ?? 0) : 0;
    if (c <= 0) {
      assign(el, fallbackRgba);
      unlinkedCount++;
      continue;
    }
    const bandIndex = singleBand
      ? 0
      : Math.min(bandCount - 1, Math.floor(((c - minCost) / (maxCost - minCost)) * bandCount));
    const hex = COST_BAND_HEX[bandIndex];
    assign(el, hexToPackedRgba(hex));
    bandCounts[bandIndex]++;
  }

  const legend: ColorLegendItem[] = [];
  if (singleBand) {
    const hex = COST_BAND_HEX[0];
    legend.push({
      label: formatMoneyShort(minCost, currency),
      hex,
      rgba: hexToPackedRgba(hex),
      count: bandCounts[0]
    });
  } else {
    const step = (maxCost - minCost) / bandCount;
    for (let i = 0; i < bandCount; i++) {
      if (bandCounts[i] === 0) continue;
      const lo = minCost + i * step;
      const hi = i === bandCount - 1 ? maxCost : minCost + (i + 1) * step;
      const hex = COST_BAND_HEX[i];
      legend.push({
        label: t('costTools.colors.costBandRange', {
          from: formatMoneyShort(lo, currency),
          to: formatMoneyShort(hi, currency)
        }),
        hex,
        rgba: hexToPackedRgba(hex),
        count: bandCounts[i]
      });
    }
  }

  if (unlinkedCount > 0) {
    legend.push({
      label: t('costTools.colors.noCost'),
      hex: FALLBACK_HEX,
      rgba: fallbackRgba,
      count: unlinkedCount
    });
  }

  return { legend, colorsByModel };
}

function certStatusLabel(status: ElementCertificationStatus): string {
  switch (status) {
    case 'certified':
      return t('costTools.colors.certCertified');
    case 'partial':
      return t('costTools.colors.certPartial');
    case 'pending':
      return t('costTools.colors.certPending');
    case 'unlinked':
      return t('costTools.colors.certUnlinked');
  }
}

/** Builds a 3D color scheme showing each element's certification status (certified / partial / pending / unlinked). */
export function buildCertificationColorScheme(options: CertificationColorOptions): ColorSchemeResult {
  const { elements, budget, certifiedFractionByItemId, extraGuidsByItemId } = options;

  const fractionsByGuid = new Map<string, number[]>();
  for (const item of collectLeafItems(budget.root)) {
    const guids = itemGuidsOf(item, extraGuidsByItemId);
    if (guids.length === 0) continue;
    const raw = certifiedFractionByItemId.get(item.id) ?? 0;
    const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
    for (const g of guids) {
      let list = fractionsByGuid.get(g);
      if (!list) {
        list = [];
        fractionsByGuid.set(g, list);
      }
      list.push(clamped);
    }
  }

  const colorsByModel = new Map<ModelId, Map<number, number>>();
  const counts = new Map<ElementCertificationStatus, number>();

  for (const el of elements) {
    const g = el.globalId.trim();
    const list = g ? fractionsByGuid.get(g) : undefined;
    let status: ElementCertificationStatus;
    if (!list || list.length === 0) {
      status = 'unlinked';
    } else if (list.every((f) => f >= 1 - 1e-6)) {
      status = 'certified';
    } else if (list.some((f) => f > 1e-6)) {
      status = 'partial';
    } else {
      status = 'pending';
    }

    const rgba = hexToPackedRgba(CERT_STATUS_HEX[status]);
    let modelMap = colorsByModel.get(el.modelId);
    if (!modelMap) {
      modelMap = new Map<number, number>();
      colorsByModel.set(el.modelId, modelMap);
    }
    modelMap.set(el.expressId, rgba);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }

  const legend: ColorLegendItem[] = [];
  for (const status of CERT_LEGEND_ORDER) {
    const count = counts.get(status) ?? 0;
    if (count === 0) continue;
    const hex = CERT_STATUS_HEX[status];
    legend.push({
      label: certStatusLabel(status),
      hex,
      rgba: hexToPackedRgba(hex),
      count
    });
  }

  return { legend, colorsByModel };
}
