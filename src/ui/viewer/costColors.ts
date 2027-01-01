import type { BudgetAmounts } from '../../domain/cost/amounts';
import { itemGuidsOf } from '../../domain/cost/compareQuantities';
import { costLinks, leavesOf } from '../../domain/cost/costLinks';
import { roundTo } from '../../domain/cost/measurement';
import type { Budget } from '../../domain/cost/types';
import type { ColorLegendItem, ColorSchemeResult } from '../../domain/display/displayTypes';
import type { ModelId } from '../../domain/models/ModelRecord';
import { hexToPackedRgba } from '../../domain/selection/selectionSets';
import { formatMoney } from '../components/cost/costFormat';
import { t } from '../i18n';
import { FALLBACK_HEX } from './colorByProperty';

export interface ModelElementCostRef {
  modelId: ModelId;
  expressId: number;
  globalId: string;
  /** Painted, but not counted: its model is hidden, or another one has the same element. */
  uncounted?: boolean;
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
  /** Of the items certified by lines, those of each element: see `elementFractions`. */
  lineFractions?: ReadonlyMap<string, ReadonlyMap<string, readonly number[]>>;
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

/**
 * Distributes each budget item's amount (from `budgetAmounts`) across its linked element GUIDs
 * using `costLinks(budget, amounts).byGuid` so 3D colors and the Properties panel report identical
 * amounts. Lines without GUIDs stay outside element costs and deductions keep their sign.
 */
export function computeElementCosts(
  budget: Budget,
  amounts: BudgetAmounts,
  extraGuidsByItemId?: ReadonlyMap<string, readonly string[]>
): Map<string, number> {
  const links = costLinks(budget, amounts);
  const costByGuid = new Map<string, number>();

  for (const [guid, shares] of links.byGuid) {
    let sum = 0;
    for (const share of shares) {
      if (share.amount !== null && Number.isFinite(share.amount)) sum += share.amount;
    }
    if (sum !== 0) costByGuid.set(guid, sum);
  }

  // Items whose GUIDs are in no open model, by the IFC `BC3` property.
  if (extraGuidsByItemId && extraGuidsByItemId.size > 0) {
    for (const item of leavesOf(budget.root)) {
      const extra = extraGuidsByItemId.get(item.id);
      if (!extra || extra.length === 0) continue;
      const guids = [...new Set(extra.map((g) => g.trim()).filter(Boolean))];
      if (guids.length === 0) continue;
      const itemAmount = amounts.items.get(item.id)?.amount ?? 0;
      if (itemAmount === 0) continue;
      const equalShare = itemAmount / guids.length;
      for (const g of guids) {
        costByGuid.set(g, (costByGuid.get(g) ?? 0) + equalShare);
      }
    }
  }

  return costByGuid;
}

/** Not one of the bands: what is taken off is not cheap, it is of another kind. */
const NEGATIVE_HEX = '#c084fc';

interface CostBand {
  from: number;
  to: number;
  hex: string;
}

/**
 * Up to five bands with about the same number of elements each. With bands of the same width in money, one
 * expensive element would leave all the rest in the first. Equal costs are never split.
 */
export function costBands(costs: readonly number[]): CostBand[] {
  const counts = new Map<number, number>();
  for (const c of costs) counts.set(c, (counts.get(c) ?? 0) + 1);
  const values = [...counts.keys()].sort((a, b) => a - b);
  const max = COST_BAND_HEX.length;
  const bands: Omit<CostBand, 'hex'>[] = [];
  let left = costs.length;
  let filled = 0;
  let from = 0;
  values.forEach((value, i) => {
    filled += counts.get(value)!;
    const bandsAfter = max - bands.length - 1;
    const valuesAfter = values.length - i - 1;
    const full = filled >= left / (bandsAfter + 1);
    if (valuesAfter > 0 && valuesAfter > bandsAfter && (!full || bandsAfter === 0)) return;
    bands.push({ from: values[from], to: value });
    left -= filled;
    filled = 0;
    from = i + 1;
  });
  // With fewer bands, the cheapest and the dearest keep the ends of the ramp.
  return bands.map((band, i) => ({
    ...band,
    hex: COST_BAND_HEX[bands.length === 1 ? 0 : Math.round((i * (max - 1)) / (bands.length - 1))]
  }));
}

/** Builds a 3D color scheme mapping each element to its cost band (and neutral grey when unlinked). */
export function buildCostColorScheme(options: CostColorOptions): ColorSchemeResult {
  const { elements, budget, amounts, extraGuidsByItemId } = options;
  const currency = (options.currency ?? budget.currency ?? '').trim();
  const costByGuid = computeElementCosts(budget, amounts, extraGuidsByItemId);
  // In cents: shares of one amount may differ in the last digit of the computer.
  const decimals = Math.abs(budget.decimals.amount);
  const costOf = (el: ModelElementCostRef) => roundTo(costByGuid.get(el.globalId.trim()) ?? 0, decimals);
  const bands = costBands(elements.filter((el) => !el.uncounted).map(costOf).filter((c) => c > 0));

  const money = (value: number) => formatMoney(value, { currency, decimals: { amount: decimals } });
  const bandLabel = ({ from, to }: CostBand) =>
    from === to ? money(from) : t('costTools.colors.costBandRange', { from: money(from), to: money(to) });
  const entry = (label: string, hex: string): ColorLegendItem => ({ label, hex, rgba: hexToPackedRgba(hex), count: 0 });
  const legend = bands.map((band) => entry(bandLabel(band), band.hex));
  const negative = entry(t('costTools.colors.negativeCost'), NEGATIVE_HEX);
  const none = entry(t('costTools.colors.noCost'), FALLBACK_HEX);

  const colorsByModel = new Map<ModelId, Map<number, number>>();
  for (const el of elements) {
    const cost = costOf(el);
    const band = bands.findIndex(({ to }) => cost <= to);
    const item = cost > 0 ? (legend[band] ?? legend.at(-1) ?? none) : cost < 0 ? negative : none;
    if (!el.uncounted) item.count = (item.count ?? 0) + 1;
    let modelMap = colorsByModel.get(el.modelId);
    if (!modelMap) colorsByModel.set(el.modelId, (modelMap = new Map<number, number>()));
    modelMap.set(el.expressId, item.rgba);
  }
  return { legend: [...legend, negative, none].filter((item) => item.count), colorsByModel };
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
  for (const item of leavesOf(budget.root)) {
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
      const own = options.lineFractions?.get(item.id)?.get(g);
      list.push(...(own ?? [clamped]));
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
    if (!el.uncounted) counts.set(status, (counts.get(status) ?? 0) + 1);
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
