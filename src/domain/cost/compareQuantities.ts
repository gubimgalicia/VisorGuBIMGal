import type { BudgetAmounts } from './amounts';
import { leavesOf } from './costLinks';
import { lineValue, roundTo } from './measurement';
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
  /** What the budget measures of its elements, before the factor: the part that the model can answer for. */
  budgetQuantity: number;
  /** Multiplies the measurement, as for waste. The model does not have it. */
  factor: number;
  /** Measured in lines that name no element. */
  outsideQuantity: number;
  /** Null while some element is missing or has no measure: a part of the sum says nothing. */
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
  /** Elements of the items whose own GUIDs are not in the model, by their IFC `BC3` property. They replace those. */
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

/** The elements of a budget item: those of its property or, without them, those of its `~M` lines. */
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
  const extra = extraGuidsByItemId?.get(item.id);
  if (extra?.length) for (const g of extra) add(g);
  else for (const line of item.lines) for (const g of line.guids) add(g);
  return out;
}

/** What an item measures of each element, with its sign, and what it measures of none. */
interface Measured {
  item: BudgetItem;
  kind: CompareMeasureKind;
  unitScale: number;
  byGuid: Map<string, number>;
  linked: number;
  outside: number;
}

function measuredOf(item: BudgetItem, parsed: ParsedUnit, extra: ReadonlyMap<string, readonly string[]> | undefined): Measured {
  const whole = item.measured ?? item.quantity;
  const guids = itemGuidsOf(item, extra);
  const byGuid = new Map(guids.map((g) => [g, 0]));
  const base = { item, kind: parsed.kind, unitScale: parsed.unitScale, byGuid };
  let linked = 0;
  let outside = 0;
  for (const line of item.lines) {
    const value = lineValue(line) ?? 0;
    const own = new Set(line.guids.map((g) => g.trim()).filter((g) => byGuid.has(g)));
    if (own.size === 0) outside += value;
    else linked += value;
    for (const g of own) byGuid.set(g, byGuid.get(g)! + value / own.size);
  }
  // The property, or a line with nothing but the element, does not say how much: it is the whole item.
  if (extra?.get(item.id)?.length || [...byGuid.values()].every((v) => v === 0)) {
    for (const g of guids) byGuid.set(g, whole / guids.length);
    return { ...base, linked: whole, outside: 0 };
  }
  return outside === 0 ? { ...base, linked: whole, outside } : { ...base, linked, outside };
}

/**
 * Part of an element that each item measures. Several items may measure the same thing of it in full, such as
 * plaster and paint. But if they are the same item in another chapter, or only together they give what the model
 * has, they are phases of one.
 */
function partsOf(
  all: ReadonlyMap<string, Measured>,
  modelOf: (guid: string, kind: CompareMeasureKind) => number | null,
  tolerance: number
): (m: Measured, guid: string) => number {
  const byElement = new Map<string, Measured[]>();
  const keyOf = (guid: string, kind: string) => `${kind} ${guid}`;
  for (const m of all.values()) {
    for (const guid of m.byGuid.keys()) {
      const list = byElement.get(keyOf(guid, m.kind));
      if (list) list.push(m);
      else byElement.set(keyOf(guid, m.kind), [m]);
    }
  }
  return (m, guid) => {
    const others = byElement.get(keyOf(guid, m.kind))!;
    const own = m.byGuid.get(guid)!;
    const valueOf = (o: Measured) => o.byGuid.get(guid)! * o.unitScale;
    const sum = (list: readonly Measured[]) => list.reduce((total, o) => total + valueOf(o), 0);
    const alike = others.filter((o) => valueOf(o) * own > 0);
    const same = alike.filter((o) => o.item.code === m.item.code);
    if (same.length > 1) return valueOf(m) / sum(same);
    const model = modelOf(guid, m.kind);
    if (alike.length < 2 || model === null) return 1;
    const agrees = (value: number) => Math.abs(Math.abs(value) - model) <= Math.abs(model) * tolerance + 1e-9;
    return agrees(sum(alike)) && !alike.some((o) => agrees(valueOf(o))) ? valueOf(m) / sum(alike) : 1;
  };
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

  const measured = new Map<string, Measured>();
  for (const item of leavesOf(budget.root)) {
    const parsed = parseMeasureUnit(conceptOf(budget, item.concept)?.unit);
    if (parsed) measured.set(item.id, measuredOf(item, parsed, options.extraGuidsByItemId));
  }
  const inModel = (guid: string, kind: CompareMeasureKind) => {
    const element = lookupModelElement(modelByGuid, guid);
    return element ? elementQuantityFor(element, { kind, unitScale: 1 }) : null;
  };
  const partOf = partsOf(measured, inModel, tolerancePct / 100);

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
    const own = measured.get(item.id);
    const factor = item.factor ?? 1;
    const budgetQuantity = own && guids.length > 0 ? roundTo(own.linked, qtyDecimals) : (item.measured ?? item.quantity);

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
          // An opening is taken off.
          sum += (own!.byGuid.get(g)! < 0 ? -val : val) * partOf(own!, g);
          measuredGuidCount++;
        }
      }

      if (foundGuidCount === 0) {
        status = 'missing-in-model';
      } else if (measuredGuidCount === 0) {
        status = 'unmeasured';
      } else {
        if (missingGuids.length > 0) {
          status = 'missing-in-model';
        } else if (unmeasuredGuidCount > 0) {
          status = 'unmeasured';
        } else {
          modelQuantity = roundTo(sum, qtyDecimals);
          delta = roundTo(modelQuantity - budgetQuantity, qtyDecimals);
          deltaPct = budgetQuantity !== 0 ? (delta / Math.abs(budgetQuantity)) * 100 : null;
          // In the budget, the difference would also be multiplied.
          amountDelta = roundTo(delta * factor * unitPrice, amtDecimals);
          const agrees = (model: number) => {
            const gap = Math.abs(model - budgetQuantity);
            return gap <= toleranceAbs || (budgetQuantity !== 0 && (gap / Math.abs(budgetQuantity)) * 100 <= tolerancePct);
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
      budgetQuantity,
      factor,
      outsideQuantity: roundTo(own && guids.length > 0 ? own.outside : 0, qtyDecimals),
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
