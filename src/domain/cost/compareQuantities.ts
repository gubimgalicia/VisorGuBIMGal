import type { BudgetAmounts } from './amounts';
import { roundTo } from './measurement';
import { conceptOf, type Budget, type BudgetItem } from './types';

/** Canonical physical magnitude recognized from a BC3 unit string. */
export type CompareMeasureKind = 'volume' | 'area' | 'length' | 'weight' | 'count';

/** Pre-measured quantities of one model element, keyed by GlobalId. Keeps domain free of UI imports. */
export interface ModelElementQuantities {
  /** Closed-mesh or IFC-declared volume in m³. Omit for open-mesh or no-geometry elements. */
  volume?: number;
  /** Usable declared area in m² (never the raw sum of all mesh faces). */
  usableArea?: number;
  /** Usable declared run length in m (never height or width). */
  usableLength?: number;
  /** Declared weight in kg. */
  usableWeight?: number;
  /** True when volume had QA divergence or IFC volume rejection. */
  doubtfulVolume?: boolean;
}

export type CompareStatus =
  | 'match'
  | 'differs'
  /** The budget has twice the area of the model: most likely the two faces of a wall. */
  | 'both-faces'
  | 'unlinked'
  | 'missing-in-model'
  | 'unmeasured'
  | 'unsupported-unit';

export interface ItemQuantityComparison {
  itemId: string;
  code: string;
  chapterCode: string;
  chapterName: string;
  summary: string;
  unit: string;
  measure: CompareMeasureKind | null;
  status: CompareStatus;
  budgetQuantity: number;
  modelQuantity: number | null;
  delta: number | null;
  deltaPct: number | null;
  unitPrice: number;
  budgetAmount: number;
  amountDelta: number | null;
  linkedGuidCount: number;
  foundGuidCount: number;
  measuredGuidCount: number;
  unmeasuredGuidCount: number;
  missingGuids: string[];
  guids: string[];
  hasDoubtfulVolume: boolean;
}

export interface QuantityComparisonSummary {
  totalItems: number;
  matchCount: number;
  differsCount: number;
  bothFacesCount: number;
  unlinkedCount: number;
  missingInModelCount: number;
  unmeasuredCount: number;
  unsupportedUnitCount: number;
  netAmountDelta: number;
}

export interface QuantityComparisonResult {
  rows: ItemQuantityComparison[];
  summary: QuantityComparisonSummary;
}

export interface CompareQuantitiesOptions {
  /** Percentage difference still considered a match. Default 1 %. */
  tolerancePct?: number;
  /** Absolute quantity difference still considered a match. Default 0.001. */
  toleranceAbs?: number;
  /** Optional extra element GUIDs per BudgetItem.id (e.g. linked via IFC `BC3` property). */
  extraGuidsByItemId?: ReadonlyMap<string, readonly string[]>;
}

interface ParsedUnit {
  kind: CompareMeasureKind;
  /** Divisor turning SI model values (m³, m², m, kg, 1) into the budget item's unit. */
  unitScale: number;
}

const VOLUME_UNITS = new Set(['m3', 'm³', 'm^3', 'm.3', 'mc']);
const AREA_UNITS = new Set(['m2', 'm²', 'm^2', 'm.2']);
const LENGTH_UNITS = new Set(['m', 'm.', 'ml', 'm.l', 'm.l.']);
const KG_UNITS = new Set(['kg', 'kg.', 'kgs', 'kgr']);
const TONNE_UNITS = new Set(['t', 't.', 'tm', 'tn', 'ton', 'tonne', 'tonnes']);
const COUNT_UNITS = new Set(['u', 'u.', 'ud', 'ud.', 'uds', 'un', 'und', 'und.', 'unidad', 'unidades', 'pza', 'pieza', 'ut']);

/** Maps a BC3 unit string (e.g. `m3`, `m²`, `ml`, `kg`, `t`, `u`) to a measurable model magnitude. */
export function parseMeasureUnit(rawUnit: string | undefined): ParsedUnit | null {
  const clean = (rawUnit ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!clean) return null;
  if (VOLUME_UNITS.has(clean)) return { kind: 'volume', unitScale: 1 };
  if (AREA_UNITS.has(clean)) return { kind: 'area', unitScale: 1 };
  if (LENGTH_UNITS.has(clean)) return { kind: 'length', unitScale: 1 };
  if (KG_UNITS.has(clean)) return { kind: 'weight', unitScale: 1 };
  if (TONNE_UNITS.has(clean)) return { kind: 'weight', unitScale: 1000 };
  if (COUNT_UNITS.has(clean)) return { kind: 'count', unitScale: 1 };
  return null;
}

function elementQuantityFor(q: ModelElementQuantities, parsed: ParsedUnit): number | null {
  switch (parsed.kind) {
    case 'count':
      return 1;
    case 'volume':
      return q.volume !== undefined && Number.isFinite(q.volume) ? q.volume / parsed.unitScale : null;
    case 'area':
      return q.usableArea !== undefined && Number.isFinite(q.usableArea) ? q.usableArea / parsed.unitScale : null;
    case 'length':
      return q.usableLength !== undefined && Number.isFinite(q.usableLength)
        ? q.usableLength / parsed.unitScale
        : null;
    case 'weight':
      return q.usableWeight !== undefined && Number.isFinite(q.usableWeight)
        ? q.usableWeight / parsed.unitScale
        : null;
  }
}

function lookupModelElement(
  modelByGuid: ReadonlyMap<string, ModelElementQuantities> | Readonly<Record<string, ModelElementQuantities>>,
  guid: string
): ModelElementQuantities | undefined {
  if (modelByGuid instanceof Map) return modelByGuid.get(guid);
  return Object.hasOwn(modelByGuid, guid)
    ? (modelByGuid as Readonly<Record<string, ModelElementQuantities>>)[guid]
    : undefined;
}

/** Collects distinct element GUIDs linked to a budget item from its `~M` lines and any external links. */
export function itemGuidsOf(
  item: BudgetItem,
  extraGuidsByItemId?: ReadonlyMap<string, readonly string[]>
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: string) => {
    const clean = raw.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  for (const line of item.lines) {
    for (const g of line.guids) add(g);
  }
  const extra = extraGuidsByItemId?.get(item.id);
  if (extra) {
    for (const g of extra) add(g);
  }
  return out;
}

/**
 * Compares every leaf budget item's quantity against the linked IFC model elements' measurements.
 * Pure read-only comparison: nothing in the budget or model is modified.
 */
export function compareBudgetWithModel(
  budget: Budget,
  amounts: BudgetAmounts,
  modelByGuid: ReadonlyMap<string, ModelElementQuantities> | Readonly<Record<string, ModelElementQuantities>>,
  options: CompareQuantitiesOptions = {}
): QuantityComparisonResult {
  const tolerancePct = Math.max(0, options.tolerancePct ?? 1);
  const toleranceAbs = Math.max(0, options.toleranceAbs ?? 1e-3);
  const qtyDecimals = budget.decimals.quantity;
  const amtDecimals = budget.decimals.amount;

  const rows: ItemQuantityComparison[] = [];
  const summary: QuantityComparisonSummary = {
    totalItems: 0,
    matchCount: 0,
    differsCount: 0,
    bothFacesCount: 0,
    unlinkedCount: 0,
    missingInModelCount: 0,
    unmeasuredCount: 0,
    unsupportedUnitCount: 0,
    netAmountDelta: 0
  };

  // Iterative DFS so deeply nested chapter trees never overflow the call stack.
  interface Frame {
    item: BudgetItem;
    chapterCode: string;
    chapterName: string;
  }
  const rootConcept = conceptOf(budget, budget.root.concept);
  const stack: Frame[] = [
    {
      item: budget.root,
      chapterCode: budget.root.code,
      chapterName: rootConcept?.summary ?? budget.root.code
    }
  ];

  while (stack.length > 0) {
    const { item, chapterCode, chapterName } = stack.pop()!;
    if (item.chapter) {
      const ownConcept = conceptOf(budget, item.concept);
      const nextCode = item === budget.root ? chapterCode : item.code;
      const nextName = item === budget.root ? chapterName : (ownConcept?.summary || item.code);
      for (let i = item.children.length - 1; i >= 0; i--) {
        stack.push({ item: item.children[i], chapterCode: nextCode, chapterName: nextName });
      }
      continue;
    }

    const concept = conceptOf(budget, item.concept);
    const unit = concept?.unit ?? '';
    const itemAmt = amounts.items.get(item.id);
    const unitPrice = itemAmt?.price ?? 0;
    const budgetAmount = itemAmt?.amount ?? 0;
    const parsedUnit = parseMeasureUnit(unit);
    const guids = itemGuidsOf(item, options.extraGuidsByItemId);

    let status: CompareStatus;
    let modelQuantity: number | null = null;
    let delta: number | null = null;
    let deltaPct: number | null = null;
    let amountDelta: number | null = null;
    let foundGuidCount = 0;
    let measuredGuidCount = 0;
    let unmeasuredGuidCount = 0;
    const missingGuids: string[] = [];
    let hasDoubtfulVolume = false;

    if (guids.length === 0) {
      status = 'unlinked';
    } else if (!parsedUnit) {
      status = 'unsupported-unit';
      for (const g of guids) {
        if (lookupModelElement(modelByGuid, g)) foundGuidCount++;
        else missingGuids.push(g);
      }
    } else {
      let sum = 0;
      for (const g of guids) {
        const elem = lookupModelElement(modelByGuid, g);
        if (!elem) {
          missingGuids.push(g);
          continue;
        }
        foundGuidCount++;
        if (parsedUnit.kind === 'volume' && elem.doubtfulVolume) hasDoubtfulVolume = true;
        const val = elementQuantityFor(elem, parsedUnit);
        if (val === null) {
          unmeasuredGuidCount++;
        } else {
          sum += val;
          measuredGuidCount++;
        }
      }

      if (foundGuidCount === 0) {
        status = 'missing-in-model';
      } else if (measuredGuidCount === 0) {
        status = 'unmeasured';
      } else {
        modelQuantity = roundTo(sum, qtyDecimals);
        delta = roundTo(modelQuantity - item.quantity, qtyDecimals);
        deltaPct = item.quantity !== 0 ? ((modelQuantity - item.quantity) / Math.abs(item.quantity)) * 100 : null;
        amountDelta = roundTo(delta * unitPrice, amtDecimals);

        if (missingGuids.length > 0) {
          status = 'missing-in-model';
        } else if (unmeasuredGuidCount > 0) {
          status = 'unmeasured';
        } else {
          const agrees = (model: number) => {
            const gap = Math.abs(model - item.quantity);
            return gap <= toleranceAbs || (item.quantity !== 0 && (gap / Math.abs(item.quantity)) * 100 <= tolerancePct);
          };
          if (agrees(modelQuantity)) status = 'match';
          // The model gives one face of a wall, and plaster or paint is measured on both.
          else if (parsedUnit.kind === 'area' && agrees(modelQuantity * 2)) status = 'both-faces';
          else status = 'differs';
        }
      }
    }

    summary.totalItems++;
    switch (status) {
      case 'match':
        summary.matchCount++;
        break;
      case 'differs':
        summary.differsCount++;
        break;
      case 'both-faces':
        summary.bothFacesCount++;
        break;
      case 'unlinked':
        summary.unlinkedCount++;
        break;
      case 'missing-in-model':
        summary.missingInModelCount++;
        break;
      case 'unmeasured':
        summary.unmeasuredCount++;
        break;
      case 'unsupported-unit':
        summary.unsupportedUnitCount++;
        break;
    }
    if ((status === 'match' || status === 'differs') && amountDelta !== null) {
      summary.netAmountDelta = roundTo(summary.netAmountDelta + amountDelta, amtDecimals);
    }

    rows.push({
      itemId: item.id,
      code: item.code,
      chapterCode,
      chapterName,
      summary: concept?.summary || item.code,
      unit,
      measure: parsedUnit?.kind ?? null,
      status,
      budgetQuantity: item.quantity,
      modelQuantity,
      delta,
      deltaPct,
      unitPrice,
      budgetAmount,
      amountDelta,
      linkedGuidCount: guids.length,
      foundGuidCount,
      measuredGuidCount,
      unmeasuredGuidCount,
      missingGuids,
      guids,
      hasDoubtfulVolume
    });
  }

  return { rows, summary };
}
