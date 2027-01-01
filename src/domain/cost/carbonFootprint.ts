/**
 * Domain engine for Carbon Footprint & Environmental Impacts (C3 — EN 15804 / EN 15978).
 *
 * Aggregates embodied carbon (kg CO2e, with optional A1-A3 / A4 / A5 / C1-C4 split),
 * embodied energy (MJ), water footprint (m³) and acidification (kg SO2e) by:
 *   - Budget item (supporting direct factors AND recursive breakdown resource rollup)
 *   - Chapter (with PEM intensity kg CO2e / currency using `amounts` from `budgetAmounts`)
 *   - Resource / Material hotspot (Pareto ranking)
 *   - BIM model element GUID (via measurement line values & GUID links)
 *
 * Transparent multi-source architecture:
 *   1. User-assigned / imported EPD factors in `Budget.extras.environmental`
 *   2. FIEBDC-3/2020 `~X` records in the open BC3
 *   3. FIEBDC-3/2020 `~X` records in open price banks
 *   4. Explicit opt-in indicative reference preset (clearly flagged as non-official)
 */

import { en, es, gl } from '../../shared/i18n';
import { writeXlsxWorkbook, type XlsxCellInput, type XlsxWriteSheet } from '../spreadsheet/xlsxWriter';
import { carbonIndicatorsForConcept } from './bc3Environmental';
import { extraOf, extraTable, type ExtraRow } from './budgetExtras';
import { titleOf } from './budgetRows';
import {
  cleanEnvironmentalFactor,
  defaultCarbonStudyMeta,
  type CarbonStudyMeta,
  type EnvironmentalFactor,
  type EnvironmentalSource
} from './carbonData';
import { leavesOf } from './costLinks';
import { lineValue, roundTo } from './measurement';
import type { ReadBudget } from './readBudget';
import { conceptOf, type Budget, type BudgetItem } from './types';

export type ResolvedCarbonSource = EnvironmentalSource | 'bank' | 'breakdown' | 'none';

export interface ResolvedUnitImpact {
  gwpKgCo2e: number;
  a1a3: number;
  a4: number;
  a5: number;
  c1c4: number;
  energyMj: number;
  waterM3: number;
  acidificationKgSo2e: number;
  source: ResolvedCarbonSource;
  reference: string;
  unitMismatch: boolean;
  hasIndicativeReference: boolean;
}

export interface CarbonItemRow {
  itemId: string;
  conceptKey: string;
  code: string;
  chapterId: string;
  chapterCode: string;
  chapterTitle: string;
  unit: string;
  summary: string;
  quantity: number;
  pemAmount: number;
  unitGwpKgCo2e: number;
  gwpKgCo2e: number;
  a1a3KgCo2e: number;
  a4KgCo2e: number;
  a5KgCo2e: number;
  c1c4KgCo2e: number;
  energyMj: number;
  waterM3: number;
  acidificationKgSo2e: number;
  source: ResolvedCarbonSource;
  reference: string;
  unitMismatch: boolean;
  hasIndicativeReference: boolean;
  guidCount: number;
  intensityPerCurrency: number;
}

export interface CarbonChapterAggregate {
  chapterId: string;
  code: string;
  title: string;
  pemAmount: number;
  gwpKgCo2e: number;
  energyMj: number;
  waterM3: number;
  acidificationKgSo2e: number;
  shareGwpPct: number;
  intensityPerCurrency: number;
  coveredItems: number;
  totalItems: number;
}

export interface CarbonResourceHotspot {
  conceptKey: string;
  code: string;
  unit: string;
  summary: string;
  totalQuantity: number;
  unitGwpKgCo2e: number;
  gwpKgCo2e: number;
  energyMj: number;
  waterM3: number;
  shareGwpPct: number;
  source: ResolvedCarbonSource;
  reference: string;
}

export interface CarbonElementAggregate {
  guid: string;
  gwpKgCo2e: number;
  energyMj: number;
  waterM3: number;
  acidificationKgSo2e: number;
  shareOfModelGwpPct: number;
  itemCodes: string[];
  lineCount: number;
}

export interface CarbonSummary {
  items: CarbonItemRow[];
  byChapter: CarbonChapterAggregate[];
  byResource: CarbonResourceHotspot[];
  byElement: CarbonElementAggregate[];
  totals: {
    gwpKgCo2e: number;
    gwpTonnesCo2e: number;
    gwpPerM2: number | null;
    gwpPerM2Year: number | null;
    a1a3KgCo2e: number;
    a4KgCo2e: number;
    a5KgCo2e: number;
    c1c4KgCo2e: number;
    energyMj: number;
    energyGj: number;
    waterM3: number;
    acidificationKgSo2e: number;
    coveredItems: number;
    totalItems: number;
    uncoveredItems: number;
    coveredPem: number;
    totalPem: number;
    coverageByItemsPct: number;
    coverageByPemPct: number;
    linkedElementsCount: number;
    modelAttributedGwpKgCo2e: number;
    hasIndicativeReference: boolean;
    unitMismatchCount: number;
  };
}

const normUnit = (unit: string | undefined): string =>
  (unit ?? '').trim().toLowerCase().replace(/²/g, '2').replace(/³/g, '3').replace(/\.$/, '');

const sameUnit = (a: string | undefined, b: string | undefined): boolean => {
  const x = normUnit(a);
  const y = normUnit(b);
  return x === '' || y === '' || x === y;
};

export function carbonStudyOf(budget: Pick<Budget, 'extras'>): CarbonStudyMeta {
  return extraOf(budget, 'carbonStudy', 'study') ?? defaultCarbonStudyMeta();
}

function stagesOf(f: Pick<EnvironmentalFactor, 'gwpKgCo2e' | 'a1a3' | 'a4' | 'a5' | 'c1c4'>) {
  const hasStages = f.a1a3 !== undefined || f.a4 !== undefined || f.a5 !== undefined || f.c1c4 !== undefined;
  return {
    a1a3: hasStages ? (f.a1a3 ?? 0) : f.gwpKgCo2e,
    a4: hasStages ? (f.a4 ?? 0) : 0,
    a5: hasStages ? (f.a5 ?? 0) : 0,
    c1c4: hasStages ? (f.c1c4 ?? 0) : 0
  };
}

/** Resolves direct (non-breakdown) factor for a concept from extras, open BC3 `~X`, or open banks `~X`. */
export function directEnvironmentalFactorOf(
  budget: Pick<Budget, 'extras' | 'rawRecords' | 'concepts'>,
  conceptKey: string,
  banks: ReadonlyArray<{ name: string; budget: Budget }> = []
): { factor: EnvironmentalFactor; source: EnvironmentalSource | 'bank' } | null {
  const stored = extraOf(budget, 'environmental', conceptKey);
  if (stored) return { factor: stored, source: stored.source };

  const fromBc3 = carbonIndicatorsForConcept(budget, conceptKey);
  // Energy or water with no CO2 is no footprint: it would count as an item with none.
  if (fromBc3 && fromBc3.gwpKgCo2e !== null) {
    return {
      factor: {
        gwpKgCo2e: fromBc3.gwpKgCo2e,
        ...(fromBc3.a1a3KgCo2e !== undefined ? { a1a3: fromBc3.a1a3KgCo2e } : {}),
        ...(fromBc3.a4KgCo2e !== undefined ? { a4: fromBc3.a4KgCo2e } : {}),
        ...(fromBc3.a5KgCo2e !== undefined ? { a5: fromBc3.a5KgCo2e } : {}),
        ...(fromBc3.c1c4KgCo2e !== undefined ? { c1c4: fromBc3.c1c4KgCo2e } : {}),
        energyMj: fromBc3.energyMj ?? 0,
        waterM3: fromBc3.waterM3 ?? 0,
        acidificationKgSo2e: fromBc3.acidificationKgSo2e ?? 0,
        source: 'bc3',
        reference: 'BC3 ~X'
      },
      source: 'bc3'
    };
  }

  for (const bank of banks) {
    const fromBank = carbonIndicatorsForConcept(bank.budget, conceptKey);
    if (fromBank && fromBank.gwpKgCo2e !== null) {
      return {
        factor: {
          gwpKgCo2e: fromBank.gwpKgCo2e,
          ...(fromBank.a1a3KgCo2e !== undefined ? { a1a3: fromBank.a1a3KgCo2e } : {}),
          ...(fromBank.a4KgCo2e !== undefined ? { a4: fromBank.a4KgCo2e } : {}),
          ...(fromBank.a5KgCo2e !== undefined ? { a5: fromBank.a5KgCo2e } : {}),
          ...(fromBank.c1c4KgCo2e !== undefined ? { c1c4: fromBank.c1c4KgCo2e } : {}),
          energyMj: fromBank.energyMj ?? 0,
          waterM3: fromBank.waterM3 ?? 0,
          acidificationKgSo2e: fromBank.acidificationKgSo2e ?? 0,
          source: 'bc3',
          reference: `~X (${bank.name})`
        },
        source: 'bank'
      };
    }
  }

  return null;
}

const ZERO_IMPACT: ResolvedUnitImpact = {
  gwpKgCo2e: 0,
  a1a3: 0,
  a4: 0,
  a5: 0,
  c1c4: 0,
  energyMj: 0,
  waterM3: 0,
  acidificationKgSo2e: 0,
  source: 'none',
  reference: '',
  unitMismatch: false,
  hasIndicativeReference: false
};

/**
 * Computes the complete Carbon Footprint & Environmental Impact summary by item, chapter,
 * material hotspot, and BIM model element GUID.
 */
export function computeCarbonSummary(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  options: {
    banks?: ReadonlyArray<{ name: string; budget: Budget }>;
    chapterIds?: readonly string[];
  } = {}
): CarbonSummary {
  const { budget, amounts } = read;
  const banks = options.banks ?? [];
  const study = carbonStudyOf(budget);
  const allowedChapters = options.chapterIds && options.chapterIds.length > 0 ? new Set(options.chapterIds) : null;

  // Map code -> conceptKey for breakdown resolution
  const keyByCode = new Map<string, string>();
  for (const [k, c] of Object.entries(budget.concepts)) {
    if (!keyByCode.has(c.code)) keyByCode.set(c.code, k);
    for (const alias of c.aliases ?? []) {
      if (!keyByCode.has(alias)) keyByCode.set(alias, k);
    }
  }

  // Memoized recursive concept resolver (with cycle protection)
  const resolvedCache = new Map<string, ResolvedUnitImpact>();
  const resolveConcept = (conceptKey: string, stack: Set<string>): ResolvedUnitImpact => {
    const cached = resolvedCache.get(conceptKey);
    if (cached) return cached;
    if (stack.has(conceptKey)) return ZERO_IMPACT;

    const concept = conceptOf(budget, conceptKey);
    const direct = directEnvironmentalFactorOf(budget, conceptKey, banks);
    if (direct) {
      const st = stagesOf(direct.factor);
      const res: ResolvedUnitImpact = {
        gwpKgCo2e: direct.factor.gwpKgCo2e,
        a1a3: st.a1a3,
        a4: st.a4,
        a5: st.a5,
        c1c4: st.c1c4,
        energyMj: direct.factor.energyMj,
        waterM3: direct.factor.waterM3,
        acidificationKgSo2e: direct.factor.acidificationKgSo2e,
        source: direct.source,
        reference: direct.factor.reference ?? '',
        unitMismatch: Boolean(direct.factor.unit && concept?.unit && !sameUnit(direct.factor.unit, concept.unit)),
        hasIndicativeReference: direct.source === 'reference'
      };
      resolvedCache.set(conceptKey, res);
      return res;
    }

    if (!concept || concept.breakdown.length === 0) {
      resolvedCache.set(conceptKey, ZERO_IMPACT);
      return ZERO_IMPACT;
    }

    stack.add(conceptKey);
    let gwp = 0;
    let a1a3 = 0;
    let a4 = 0;
    let a5 = 0;
    let c1c4 = 0;
    let energy = 0;
    let water = 0;
    let acid = 0;
    let anyChild = false;
    let anyMismatch = false;
    let anyRef = false;

    for (const line of concept.breakdown) {
      if (line.code.includes('%') || line.code.includes('&')) continue;
      const childKey = keyByCode.get(line.code) ?? line.code;
      const child = resolveConcept(childKey, stack);
      if (child.source === 'none') continue;
      const qty = line.factor * line.yield;
      anyChild = true;
      anyMismatch ||= child.unitMismatch;
      anyRef ||= child.hasIndicativeReference;
      gwp += qty * child.gwpKgCo2e;
      a1a3 += qty * child.a1a3;
      a4 += qty * child.a4;
      a5 += qty * child.a5;
      c1c4 += qty * child.c1c4;
      energy += qty * child.energyMj;
      water += qty * child.waterM3;
      acid += qty * child.acidificationKgSo2e;
    }
    stack.delete(conceptKey);

    const res: ResolvedUnitImpact = anyChild
      ? {
          gwpKgCo2e: gwp,
          a1a3,
          a4,
          a5,
          c1c4,
          energyMj: energy,
          waterM3: water,
          acidificationKgSo2e: acid,
          source: 'breakdown',
          reference: '',
          unitMismatch: anyMismatch,
          hasIndicativeReference: anyRef
        }
      : ZERO_IMPACT;
    resolvedCache.set(conceptKey, res);
    return res;
  };

  // Map every leaf item to its top-level chapter
  const chapterOfItem = new Map<string, { id: string; code: string; title: string }>();
  const chapterOrder: Array<{ id: string; code: string; title: string }> = [];
  const walkTop = (top: BudgetItem, item: BudgetItem) => {
    if (!item.chapter) {
      chapterOfItem.set(item.id, {
        id: top.id,
        code: top.code,
        title: titleOf(budget, top.concept)
      });
    }
    for (const child of item.children) walkTop(top, child);
  };
  for (const child of budget.root.children) {
    if (allowedChapters && !allowedChapters.has(child.id)) continue;
    chapterOrder.push({ id: child.id, code: child.code, title: titleOf(budget, child.concept) });
    walkTop(child, child);
  }

  const allLeaves = leavesOf(budget.root).filter((it) => !allowedChapters || chapterOfItem.has(it.id));
  const items: CarbonItemRow[] = [];

  const chapterMap = new Map<
    string,
    {
      chapterId: string;
      code: string;
      title: string;
      pemAmount: number;
      gwpKgCo2e: number;
      energyMj: number;
      waterM3: number;
      acidificationKgSo2e: number;
      coveredItems: number;
      totalItems: number;
    }
  >(
    chapterOrder.map((ch) => [
      ch.id,
      {
        chapterId: ch.id,
        code: ch.code,
        title: ch.title,
        pemAmount: 0,
        gwpKgCo2e: 0,
        energyMj: 0,
        waterM3: 0,
        acidificationKgSo2e: 0,
        coveredItems: 0,
        totalItems: 0
      }
    ])
  );

  // Material hotspot accumulator
  const resourceMap = new Map<
    string,
    {
      conceptKey: string;
      code: string;
      unit: string;
      summary: string;
      totalQuantity: number;
      unitGwpKgCo2e: number;
      gwpKgCo2e: number;
      energyMj: number;
      waterM3: number;
      source: ResolvedCarbonSource;
      reference: string;
    }
  >();

  const accumulateLeafResources = (conceptKey: string, multQty: number, stack: Set<string>) => {
    if (multQty === 0 || stack.has(conceptKey)) return;
    const direct = directEnvironmentalFactorOf(budget, conceptKey, banks);
    const concept = conceptOf(budget, conceptKey);
    if (direct) {
      const unitImpact = resolveConcept(conceptKey, new Set());
      const prev = resourceMap.get(conceptKey);
      if (prev) {
        prev.totalQuantity += multQty;
        prev.gwpKgCo2e += multQty * unitImpact.gwpKgCo2e;
        prev.energyMj += multQty * unitImpact.energyMj;
        prev.waterM3 += multQty * unitImpact.waterM3;
      } else {
        resourceMap.set(conceptKey, {
          conceptKey,
          code: concept?.code ?? conceptKey,
          unit: concept?.unit ?? '',
          summary: titleOf(budget, conceptKey),
          totalQuantity: multQty,
          unitGwpKgCo2e: unitImpact.gwpKgCo2e,
          gwpKgCo2e: multQty * unitImpact.gwpKgCo2e,
          energyMj: multQty * unitImpact.energyMj,
          waterM3: multQty * unitImpact.waterM3,
          source: unitImpact.source,
          reference: unitImpact.reference
        });
      }
      return;
    }
    if (!concept || concept.breakdown.length === 0) return;
    stack.add(conceptKey);
    for (const line of concept.breakdown) {
      if (line.code.includes('%') || line.code.includes('&')) continue;
      const childKey = keyByCode.get(line.code) ?? line.code;
      accumulateLeafResources(childKey, multQty * line.factor * line.yield, stack);
    }
    stack.delete(conceptKey);
  };

  // BIM element accumulator
  const elementMap = new Map<
    string,
    {
      guid: string;
      gwpKgCo2e: number;
      energyMj: number;
      waterM3: number;
      acidificationKgSo2e: number;
      itemCodes: Set<string>;
      lineCount: number;
    }
  >();

  let totalGwp = 0;
  let totalA1A3 = 0;
  let totalA4 = 0;
  let totalA5 = 0;
  let totalC1C4 = 0;
  let totalEnergy = 0;
  let totalWater = 0;
  let totalAcid = 0;
  let coveredItems = 0;
  let coveredPem = 0;
  let totalPem = 0;
  let hasIndicativeReference = false;
  let unitMismatchCount = 0;

  for (const item of allLeaves) {
    if (amounts.percentItems.has(item.id)) continue;
    const concept = conceptOf(budget, item.concept);
    const ch = chapterOfItem.get(item.id) ?? { id: '', code: '', title: '' };
    const pemAmount = amounts.items.get(item.id)?.amount ?? 0;
    totalPem = roundTo(totalPem + pemAmount, budget.decimals.amount);

    const unitImpact = resolveConcept(item.concept, new Set());
    const qty = item.quantity;
    const covered = unitImpact.source !== 'none';

    const gwp = covered ? qty * unitImpact.gwpKgCo2e : 0;
    const a1a3 = covered ? qty * unitImpact.a1a3 : 0;
    const a4 = covered ? qty * unitImpact.a4 : 0;
    const a5 = covered ? qty * unitImpact.a5 : 0;
    const c1c4 = covered ? qty * unitImpact.c1c4 : 0;
    const energy = covered ? qty * unitImpact.energyMj : 0;
    const water = covered ? qty * unitImpact.waterM3 : 0;
    const acid = covered ? qty * unitImpact.acidificationKgSo2e : 0;

    if (covered) {
      coveredItems++;
      coveredPem = roundTo(coveredPem + pemAmount, budget.decimals.amount);
      totalGwp += gwp;
      totalA1A3 += a1a3;
      totalA4 += a4;
      totalA5 += a5;
      totalC1C4 += c1c4;
      totalEnergy += energy;
      totalWater += water;
      totalAcid += acid;
      if (unitImpact.hasIndicativeReference) hasIndicativeReference = true;
      if (unitImpact.unitMismatch) unitMismatchCount++;
      accumulateLeafResources(item.concept, qty, new Set());
    }

    // Attribute impact to BIM elements referenced in measurement lines
    const itemGuids = new Set<string>();
    const factor = item.factor ?? 1;
    for (const line of item.lines) {
      if (line.kind === 'partial' || line.kind === 'cumulative' || line.guids.length === 0) continue;
      for (const g of line.guids) itemGuids.add(g);
      if (!covered) continue;
      const val = lineValue(line);
      if (val === null || val === 0) continue;
      const perElemQty = (val * factor) / line.guids.length;
      for (const guid of line.guids) {
        let agg = elementMap.get(guid);
        if (!agg) {
          agg = { guid, gwpKgCo2e: 0, energyMj: 0, waterM3: 0, acidificationKgSo2e: 0, itemCodes: new Set(), lineCount: 0 };
          elementMap.set(guid, agg);
        }
        agg.gwpKgCo2e += perElemQty * unitImpact.gwpKgCo2e;
        agg.energyMj += perElemQty * unitImpact.energyMj;
        agg.waterM3 += perElemQty * unitImpact.waterM3;
        agg.acidificationKgSo2e += perElemQty * unitImpact.acidificationKgSo2e;
        agg.itemCodes.add(item.code);
        agg.lineCount++;
      }
    }

    const chAgg = chapterMap.get(ch.id);
    if (chAgg) {
      chAgg.totalItems++;
      chAgg.pemAmount = roundTo(chAgg.pemAmount + pemAmount, budget.decimals.amount);
      if (covered) {
        chAgg.coveredItems++;
        chAgg.gwpKgCo2e += gwp;
        chAgg.energyMj += energy;
        chAgg.waterM3 += water;
        chAgg.acidificationKgSo2e += acid;
      }
    }

    items.push({
      itemId: item.id,
      conceptKey: item.concept,
      code: item.code,
      chapterId: ch.id,
      chapterCode: ch.code,
      chapterTitle: ch.title,
      unit: concept?.unit ?? '',
      summary: titleOf(budget, item.concept),
      quantity: qty,
      pemAmount,
      unitGwpKgCo2e: roundTo(unitImpact.gwpKgCo2e, 4),
      gwpKgCo2e: roundTo(gwp, 3),
      a1a3KgCo2e: roundTo(a1a3, 3),
      a4KgCo2e: roundTo(a4, 3),
      a5KgCo2e: roundTo(a5, 3),
      c1c4KgCo2e: roundTo(c1c4, 3),
      energyMj: roundTo(energy, 2),
      waterM3: roundTo(water, 4),
      acidificationKgSo2e: roundTo(acid, 4),
      source: unitImpact.source,
      reference: unitImpact.reference,
      unitMismatch: unitImpact.unitMismatch,
      hasIndicativeReference: unitImpact.hasIndicativeReference,
      guidCount: itemGuids.size,
      intensityPerCurrency: pemAmount > 0 ? roundTo(gwp / pemAmount, 3) : 0
    });
  }

  const absTotalGwp = Math.abs(totalGwp);

  const byChapter: CarbonChapterAggregate[] = [...chapterMap.values()]
    .filter((c) => c.totalItems > 0)
    .map((c) => ({
      ...c,
      gwpKgCo2e: roundTo(c.gwpKgCo2e, 3),
      energyMj: roundTo(c.energyMj, 2),
      waterM3: roundTo(c.waterM3, 4),
      acidificationKgSo2e: roundTo(c.acidificationKgSo2e, 4),
      shareGwpPct: absTotalGwp > 0 ? roundTo((c.gwpKgCo2e / totalGwp) * 100, 1) : 0,
      intensityPerCurrency: c.pemAmount > 0 ? roundTo(c.gwpKgCo2e / c.pemAmount, 3) : 0
    }));

  const byResource: CarbonResourceHotspot[] = [...resourceMap.values()]
    .map((r) => ({
      ...r,
      totalQuantity: roundTo(r.totalQuantity, 3),
      unitGwpKgCo2e: roundTo(r.unitGwpKgCo2e, 4),
      gwpKgCo2e: roundTo(r.gwpKgCo2e, 3),
      energyMj: roundTo(r.energyMj, 2),
      waterM3: roundTo(r.waterM3, 4),
      shareGwpPct: absTotalGwp > 0 ? roundTo((r.gwpKgCo2e / totalGwp) * 100, 1) : 0
    }))
    .sort((a, b) => Math.abs(b.gwpKgCo2e) - Math.abs(a.gwpKgCo2e));

  const modelTotalGwp = [...elementMap.values()].reduce((s, e) => s + e.gwpKgCo2e, 0);
  const absModelGwp = Math.abs(modelTotalGwp);
  const byElement: CarbonElementAggregate[] = [...elementMap.values()]
    .map((e) => ({
      guid: e.guid,
      gwpKgCo2e: roundTo(e.gwpKgCo2e, 3),
      energyMj: roundTo(e.energyMj, 2),
      waterM3: roundTo(e.waterM3, 4),
      acidificationKgSo2e: roundTo(e.acidificationKgSo2e, 4),
      shareOfModelGwpPct: absModelGwp > 0 ? roundTo((e.gwpKgCo2e / modelTotalGwp) * 100, 1) : 0,
      itemCodes: [...e.itemCodes].sort(),
      lineCount: e.lineCount
    }))
    .sort((a, b) => Math.abs(b.gwpKgCo2e) - Math.abs(a.gwpKgCo2e));

  const gwpKgCo2e = roundTo(totalGwp, 3);
  const gwpTonnesCo2e = roundTo(totalGwp / 1000, 3);
  const gwpPerM2 = study.areaM2 > 0 ? roundTo(totalGwp / study.areaM2, 2) : null;
  const gwpPerM2Year =
    gwpPerM2 !== null && study.lifespanYears > 0 ? roundTo(gwpPerM2 / study.lifespanYears, 2) : null;

  return {
    items,
    byChapter,
    byResource,
    byElement,
    totals: {
      gwpKgCo2e,
      gwpTonnesCo2e,
      gwpPerM2,
      gwpPerM2Year,
      a1a3KgCo2e: roundTo(totalA1A3, 3),
      a4KgCo2e: roundTo(totalA4, 3),
      a5KgCo2e: roundTo(totalA5, 3),
      c1c4KgCo2e: roundTo(totalC1C4, 3),
      energyMj: roundTo(totalEnergy, 2),
      energyGj: roundTo(totalEnergy / 1000, 3),
      waterM3: roundTo(totalWater, 4),
      acidificationKgSo2e: roundTo(totalAcid, 4),
      coveredItems,
      totalItems: items.length,
      uncoveredItems: Math.max(0, items.length - coveredItems),
      coveredPem,
      totalPem,
      coverageByItemsPct: items.length > 0 ? roundTo((coveredItems / items.length) * 100, 1) : 0,
      coverageByPemPct: totalPem > 0 ? roundTo((coveredPem / totalPem) * 100, 1) : 0,
      linkedElementsCount: byElement.length,
      modelAttributedGwpKgCo2e: roundTo(modelTotalGwp, 3),
      hasIndicativeReference,
      unitMismatchCount
    }
  };
}

// --- Explicit opt-in Indicative Reference Preset (EN 15804 A1-A3 educational averages) -------

const normalizeText = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const REF_TAG = 'EN 15804 A1-A3 (orientativo)';

/**
 * Explicit opt-in indicative reference preset for uncovered budget concepts & resources.
 * Every generated factor is tagged `source: 'reference'` so UI and reports warn that values
 * are generic educational averages and must be replaced with project EPDs / official databases.
 */
export function suggestReferenceCarbonFactors(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  options: { overwriteExisting?: boolean; banks?: ReadonlyArray<{ name: string; budget: Budget }> } = {}
): { rows: ExtraRow[]; matchedConcepts: number } {
  const { budget, amounts } = read;
  const rows: ExtraRow[] = [];
  const seen = new Set<string>();

  /** Concepts with a figure, of before or of now. */
  const covered = new Set<string>();
  const tryConcept = (conceptKey: string) => {
    if (seen.has(conceptKey)) return;
    seen.add(conceptKey);
    // What the file or a bank says is not replaced with an average either.
    if (!options.overwriteExisting && directEnvironmentalFactorOf(budget, conceptKey, options.banks)) {
      covered.add(conceptKey);
      return;
    }
    const concept = conceptOf(budget, conceptKey);
    if (!concept || concept.chapter) return;

    const text = normalizeText(`${concept.code} ${concept.summary} ${concept.text ?? ''}`);
    const u = normUnit(concept.unit);
    let f: Omit<EnvironmentalFactor, 'source' | 'reference' | 'unit'> | null = null;

    if (/\b(hormigon|formigon|concrete|solera|zapata|pilar|forjado)\b/.test(text)) {
      if (u === 'm3') f = { gwpKgCo2e: 295, a1a3: 270, a4: 15, a5: 10, energyMj: 1950, waterM3: 0.45, acidificationKgSo2e: 0.72 };
      else if (u === 'm2') f = { gwpKgCo2e: 62, a1a3: 56, a4: 3, a5: 3, energyMj: 420, waterM3: 0.1, acidificationKgSo2e: 0.15 };
    } else if (/\b(acero|aceiro|ferralla|armadura|rebar|steel)\b/.test(text)) {
      if (u === 'kg') f = { gwpKgCo2e: 1.55, a1a3: 1.45, a4: 0.06, a5: 0.04, energyMj: 20.5, waterM3: 0.012, acidificationKgSo2e: 0.0055 };
      else if (u === 't') f = { gwpKgCo2e: 1550, a1a3: 1450, a4: 60, a5: 40, energyMj: 20500, waterM3: 12, acidificationKgSo2e: 5.5 };
    } else if (/\b(cemento|cement)\b/.test(text)) {
      if (u === 'kg') f = { gwpKgCo2e: 0.78, a1a3: 0.75, a4: 0.03, energyMj: 4.5, waterM3: 0.002, acidificationKgSo2e: 0.0018 };
      else if (u === 't') f = { gwpKgCo2e: 780, a1a3: 750, a4: 30, energyMj: 4500, waterM3: 2, acidificationKgSo2e: 1.8 };
    } else if (/\b(mortero|morteiro|mortar)\b/.test(text)) {
      if (u === 'm3') f = { gwpKgCo2e: 340, a1a3: 320, a4: 20, energyMj: 2100, waterM3: 0.35, acidificationKgSo2e: 0.7 };
    } else if (/\b(ladrillo|fabrica|tabique|bloque|brick|masonry|ceramico|teja|tella|alicatado|solado)\b/.test(text)) {
      if (u === 'm2') f = { gwpKgCo2e: 34, a1a3: 31, a4: 2, a5: 1, energyMj: 410, waterM3: 0.06, acidificationKgSo2e: 0.09 };
      else if (u === 'm3') f = { gwpKgCo2e: 240, a1a3: 220, a4: 14, a5: 6, energyMj: 2800, waterM3: 0.4, acidificationKgSo2e: 0.6 };
    } else if (/\b(yeso|xeso|pladur|carton.?yeso|gypsum|plasterboard)\b/.test(text)) {
      if (u === 'm2') f = { gwpKgCo2e: 6.5, a1a3: 5.9, a4: 0.4, a5: 0.2, energyMj: 95, waterM3: 0.015, acidificationKgSo2e: 0.018 };
    } else if (/\b(madera|madeira|timber|wood|tarima|encofrado)\b/.test(text)) {
      // Uses fossil A1-A3 emissions conservatively (does not assume negative biogenic storage without EPD)
      if (u === 'm3') f = { gwpKgCo2e: 260, a1a3: 230, a4: 20, a5: 10, energyMj: 4200, waterM3: 0.25, acidificationKgSo2e: 0.9 };
      else if (u === 'm2') f = { gwpKgCo2e: 11, a1a3: 9.5, a4: 1, a5: 0.5, energyMj: 170, waterM3: 0.01, acidificationKgSo2e: 0.035 };
    } else if (/\b(aluminio|aluminium|aluminum)\b/.test(text)) {
      if (u === 'kg') f = { gwpKgCo2e: 8.6, a1a3: 8.3, a4: 0.2, a5: 0.1, energyMj: 135, waterM3: 0.06, acidificationKgSo2e: 0.045 };
      else if (u === 'm2') f = { gwpKgCo2e: 110, a1a3: 104, a4: 4, a5: 2, energyMj: 1700, waterM3: 0.75, acidificationKgSo2e: 0.55 };
    } else if (/\b(vidrio|vidro|acristalamiento|glass|glazing)\b/.test(text)) {
      if (u === 'm2') f = { gwpKgCo2e: 36, a1a3: 33, a4: 2, a5: 1, energyMj: 480, waterM3: 0.04, acidificationKgSo2e: 0.18 };
    } else if (/\b(aislamiento|illamento|lana mineral|poliestireno|xps|eps|insulation)\b/.test(text)) {
      if (u === 'm2') f = { gwpKgCo2e: 9.2, a1a3: 8.6, a4: 0.4, a5: 0.2, energyMj: 155, waterM3: 0.02, acidificationKgSo2e: 0.04 };
    } else if (/\b(pvc|polietileno|polipropileno|tuberia|tubaxe|plastic)\b/.test(text)) {
      if (u === 'kg') f = { gwpKgCo2e: 2.9, a1a3: 2.75, a4: 0.1, a5: 0.05, energyMj: 76, waterM3: 0.025, acidificationKgSo2e: 0.009 };
      else if (u === 'm') f = { gwpKgCo2e: 4.5, a1a3: 4.2, a4: 0.2, a5: 0.1, energyMj: 115, waterM3: 0.04, acidificationKgSo2e: 0.015 };
    } else if (/\b(asfalto|bituminos|aglomerado|impermeabiliz|bitumen)\b/.test(text)) {
      if (u === 'm2') f = { gwpKgCo2e: 14, a1a3: 12.5, a4: 1, a5: 0.5, energyMj: 290, waterM3: 0.015, acidificationKgSo2e: 0.045 };
      else if (u === 'm3') f = { gwpKgCo2e: 165, a1a3: 145, a4: 12, a5: 8, energyMj: 3200, waterM3: 0.2, acidificationKgSo2e: 0.55 };
    } else if (/\b(pintura|barniz|verniz|paint|coating)\b/.test(text)) {
      if (u === 'm2') f = { gwpKgCo2e: 1.4, a1a3: 1.3, a4: 0.07, a5: 0.03, energyMj: 25, waterM3: 0.008, acidificationKgSo2e: 0.008 };
    } else if (/\b(excavacion|vaciado|desmonte|zanja|excavation)\b/.test(text)) {
      if (u === 'm3') f = { gwpKgCo2e: 5.8, a1a3: 0, a4: 2.4, a5: 3.4, energyMj: 82, waterM3: 0.002, acidificationKgSo2e: 0.025 };
    }

    if (f) {
      covered.add(conceptKey);
      rows.push([
        'environmental',
        conceptKey,
        { ...f, source: 'reference', reference: REF_TAG, ...(concept.unit ? { unit: concept.unit } : {}) }
      ]);
    }
  };

  // Prefer assigning to breakdown material resources when the item has a breakdown; otherwise assign to item concept
  const keyByCode = new Map<string, string>();
  for (const [k, c] of Object.entries(budget.concepts)) {
    if (!keyByCode.has(c.code)) keyByCode.set(c.code, k);
  }

  for (const item of leavesOf(budget.root)) {
    if (amounts.percentItems.has(item.id)) continue;
    const concept = conceptOf(budget, item.concept);
    if (!concept) continue;
    if (concept.breakdown.length > 0) {
      for (const line of concept.breakdown) {
        const ck = keyByCode.get(line.code) ?? line.code;
        tryConcept(ck);
      }
    }
    // Its own figure would hide those of what it is made of, also of the parts that another item has already given one.
    if (!concept.breakdown.some((line) => covered.has(keyByCode.get(line.code) ?? line.code))) tryConcept(item.concept);
  }

  return { rows, matchedConcepts: rows.length };
}

// --- Portable EPD / Environmental Factor Catalog (CSV & JSON) -------------------------------

export interface EnvironmentalCatalogEntry {
  code: string;
  unit?: string;
  gwpKgCo2e: number;
  a1a3?: number;
  a4?: number;
  a5?: number;
  c1c4?: number;
  energyMj: number;
  waterM3: number;
  acidificationKgSo2e: number;
  reference?: string;
  /** An average, and not the figure of a product. It goes on being one wherever the file goes. */
  indicative?: boolean;
}

export interface CatalogImportResult {
  rows: ExtraRow[];
  matched: number;
  unmatched: string[];
  unitMismatches: string[];
  invalidRows: number;
}

function parseCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQ = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === sep) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCatalogNum(raw: string | undefined): number | null {
  const clean = (raw ?? '').trim();
  if (!clean) return null;
  const normalized = /^-?\d+,\d+$/.test(clean) ? clean.replace(',', '.') : clean;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Parses a CSV or JSON EPD/environmental factor table and matches entries against budget concepts. */
export function importEnvironmentalCatalog(
  budget: Pick<Budget, 'concepts'>,
  rawText: string,
  defaultReference = 'EPD CSV/JSON'
): CatalogImportResult {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return { rows: [], matched: 0, unmatched: [], unitMismatches: [], invalidRows: 0 };

  const entries: EnvironmentalCatalogEntry[] = [];
  let invalidRows = 0;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { entries?: unknown }).entries)
          ? (parsed as { entries: unknown[] }).entries
          : [];
      for (const item of list) {
        if (typeof item !== 'object' || item === null) { invalidRows++; continue; }
        const rec = item as Record<string, unknown>;
        const code = typeof rec.code === 'string' ? rec.code.trim() : '';
        const gwp = typeof rec.gwpKgCo2e === 'number' ? rec.gwpKgCo2e : typeof rec.gwp === 'number' ? rec.gwp : null;
        if (!code || gwp === null || !Number.isFinite(gwp)) { invalidRows++; continue; }
        entries.push({
          code,
          unit: typeof rec.unit === 'string' ? rec.unit.trim() : undefined,
          gwpKgCo2e: gwp,
          a1a3: typeof rec.a1a3 === 'number' && Number.isFinite(rec.a1a3) ? rec.a1a3 : undefined,
          a4: typeof rec.a4 === 'number' && Number.isFinite(rec.a4) ? rec.a4 : undefined,
          a5: typeof rec.a5 === 'number' && Number.isFinite(rec.a5) ? rec.a5 : undefined,
          c1c4: typeof rec.c1c4 === 'number' && Number.isFinite(rec.c1c4) ? rec.c1c4 : undefined,
          energyMj: typeof rec.energyMj === 'number' && Number.isFinite(rec.energyMj) && rec.energyMj >= 0 ? rec.energyMj : 0,
          waterM3: typeof rec.waterM3 === 'number' && Number.isFinite(rec.waterM3) && rec.waterM3 >= 0 ? rec.waterM3 : 0,
          acidificationKgSo2e:
            typeof rec.acidificationKgSo2e === 'number' && Number.isFinite(rec.acidificationKgSo2e) && rec.acidificationKgSo2e >= 0
              ? rec.acidificationKgSo2e
              : 0,
          indicative: rec.source === 'reference',
          reference: typeof rec.reference === 'string' && rec.reference.trim() ? rec.reference.trim() : defaultReference
        });
      }
    } catch {
      return { rows: [], matched: 0, unmatched: [], unitMismatches: [], invalidRows: 1 };
    }
  } else {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim() !== '');
    if (lines.length < 2) return { rows: [], matched: 0, unmatched: [], unitMismatches: [], invalidRows: lines.length };
    const headerLine = lines[0];
    const sep =
      (headerLine.match(/;/g)?.length ?? 0) >= (headerLine.match(/,/g)?.length ?? 0) && headerLine.includes(';')
        ? ';'
        : headerLine.includes('\t')
          ? '\t'
          : ',';
    const headers = parseCsvLine(headerLine, sep).map((h) => normalizeText(h));
    const idxOf = (re: RegExp) => headers.findIndex((h) => re.test(h));
    const cCode = idxOf(/^(code|codigo|cod|id|concepto|material)$/);
    const cUnit = idxOf(/^(unit|unidad|ud|um)$/);
    const cGwp = idxOf(/(gwp|co2|carbon|huella)/);
    const cA1A3 = idxOf(/a1.?a3/);
    const cA4 = idxOf(/^a4$/);
    const cA5 = idxOf(/^a5$/);
    const cC = idxOf(/c1.?c4/);
    const cEnergy = idxOf(/(energy|energia|mj|penrt|ced)/);
    const cWater = idxOf(/(water|agua|auga|h2o)/);
    const cAcid = idxOf(/(acid|so2|ap)/);
    const cRef = idxOf(/(ref|epd|dap|source|fuente|origen)/);
    if (cCode < 0 || (cGwp < 0 && cA1A3 < 0)) {
      return { rows: [], matched: 0, unmatched: [], unitMismatches: [], invalidRows: lines.length - 1 };
    }
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i], sep);
      const code = (cols[cCode] ?? '').trim();
      const a1a3 = cA1A3 >= 0 ? parseCatalogNum(cols[cA1A3]) ?? undefined : undefined;
      const a4 = cA4 >= 0 ? parseCatalogNum(cols[cA4]) ?? undefined : undefined;
      const a5 = cA5 >= 0 ? parseCatalogNum(cols[cA5]) ?? undefined : undefined;
      const c1c4 = cC >= 0 ? parseCatalogNum(cols[cC]) ?? undefined : undefined;
      const gwpRaw = cGwp >= 0 ? parseCatalogNum(cols[cGwp]) : null;
      const gwp = gwpRaw ?? (a1a3 !== undefined ? (a1a3 ?? 0) + (a4 ?? 0) + (a5 ?? 0) + (c1c4 ?? 0) : null);
      if (!code || gwp === null) { invalidRows++; continue; }
      const energy = cEnergy >= 0 ? Math.max(0, parseCatalogNum(cols[cEnergy]) ?? 0) : 0;
      const water = cWater >= 0 ? Math.max(0, parseCatalogNum(cols[cWater]) ?? 0) : 0;
      const acid = cAcid >= 0 ? Math.max(0, parseCatalogNum(cols[cAcid]) ?? 0) : 0;
      entries.push({
        code,
        unit: cUnit >= 0 ? cols[cUnit] || undefined : undefined,
        gwpKgCo2e: gwp,
        a1a3,
        a4,
        a5,
        c1c4,
        energyMj: energy,
        waterM3: water,
        acidificationKgSo2e: acid,
        reference: (cRef >= 0 && cols[cRef]) || defaultReference
      });
    }
  }

  // Match entries by concept key, code, or alias (case-insensitive fallback)
  const exactMap = new Map<string, string>();
  const ciMap = new Map<string, string>();
  for (const [k, c] of Object.entries(budget.concepts)) {
    exactMap.set(k, k);
    exactMap.set(c.code, k);
    ciMap.set(c.code.toUpperCase(), k);
    for (const a of c.aliases ?? []) {
      exactMap.set(a, k);
      ciMap.set(a.toUpperCase(), k);
    }
  }

  const rows: ExtraRow[] = [];
  const unmatched: string[] = [];
  const unitMismatches: string[] = [];

  for (const e of entries) {
    const key = exactMap.get(e.code) ?? ciMap.get(e.code.toUpperCase());
    if (!key) {
      unmatched.push(e.code);
      continue;
    }
    const concept = conceptOf(budget, key);
    if (e.unit && concept?.unit && !sameUnit(e.unit, concept.unit)) {
      unitMismatches.push(`${e.code} (${e.unit} ≠ ${concept.unit})`);
    }
    const factor = cleanEnvironmentalFactor({
      gwpKgCo2e: e.gwpKgCo2e,
      ...(e.a1a3 !== undefined ? { a1a3: e.a1a3 } : {}),
      ...(e.a4 !== undefined ? { a4: e.a4 } : {}),
      ...(e.a5 !== undefined ? { a5: e.a5 } : {}),
      ...(e.c1c4 !== undefined ? { c1c4: e.c1c4 } : {}),
      energyMj: e.energyMj,
      waterM3: e.waterM3,
      acidificationKgSo2e: e.acidificationKgSo2e,
      source: e.indicative ? 'reference' : 'imported',
      reference: e.reference || defaultReference,
      ...(e.unit ? { unit: e.unit } : {})
    });
    if (factor) rows.push(['environmental', key, factor]);
    else invalidRows++;
  }

  return { rows, matched: rows.length, unmatched, unitMismatches, invalidRows };
}

/** Exports all environmental factors currently stored in the budget as portable JSON. */
export function serializeEnvironmentalCatalogJson(budget: Pick<Budget, 'concepts' | 'extras' | 'header'>): string {
  const table = extraTable(budget, 'environmental');
  const entries = Object.entries(table).map(([key, f]) => ({
    code: conceptOf(budget, key)?.code ?? key,
    unit: f.unit || conceptOf(budget, key)?.unit || '',
    gwpKgCo2e: f.gwpKgCo2e,
    ...(f.a1a3 !== undefined ? { a1a3: f.a1a3 } : {}),
    ...(f.a4 !== undefined ? { a4: f.a4 } : {}),
    ...(f.a5 !== undefined ? { a5: f.a5 } : {}),
    ...(f.c1c4 !== undefined ? { c1c4: f.c1c4 } : {}),
    energyMj: f.energyMj,
    waterM3: f.waterM3,
    acidificationKgSo2e: f.acidificationKgSo2e,
    source: f.source,
    ...(f.reference ? { reference: f.reference } : {})
  }));
  return JSON.stringify(
    {
      format: 'gubim-environmental-factors',
      version: 1,
      project: budget.header.title,
      entries
    },
    null,
    2
  );
}

// --- Excel exporter (4 sheets: Chapters, Items, Materials, BIM Elements) --------------------

function carbonStringsFor(locale: string) {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return gl.costTools.carbon;
  if (norm.startsWith('en')) return en.costTools.carbon;
  return es.costTools.carbon;
}

export async function carbonSummaryToExcelBytes(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  summary: CarbonSummary,
  locale: string
): Promise<Uint8Array> {
  const s = carbonStringsFor(locale);
  const project = read.budget.header.title || titleOf(read.budget, read.budget.root.concept) || s.defaultTitle;

  const chapRows: XlsxCellInput[][] = [
    [{ value: s.docHeading, style: 'title' }],
    [{ value: project, style: 'muted' }],
    ...(summary.totals.hasIndicativeReference
      ? ([[{ value: s.referenceDisclaimer, style: 'muted' }]] as XlsxCellInput[][])
      : []),
    [],
    [
      { value: s.colChapter, style: 'header' },
      { value: s.colSummary, style: 'header' },
      { value: s.colPem, style: 'header' },
      { value: s.colGwp, style: 'header' },
      { value: s.colShare, style: 'header' },
      { value: s.colEnergy, style: 'header' },
      { value: s.colWater, style: 'header' },
      { value: s.colIntensity, style: 'header' }
    ],
    ...summary.byChapter.map((c): XlsxCellInput[] => [
      c.code,
      c.title,
      { value: c.pemAmount, style: 'money' },
      { value: c.gwpKgCo2e, style: 'quantity' },
      { value: c.shareGwpPct / 100, style: 'percent' },
      { value: c.energyMj, style: 'number' },
      { value: c.waterM3, style: 'quantity' },
      { value: c.intensityPerCurrency, style: 'quantity' }
    ]),
    [
      { value: s.totalLabel, style: 'total' },
      '',
      { value: summary.totals.totalPem, style: 'totalMoney' },
      { value: summary.totals.gwpKgCo2e, style: 'total' },
      { value: 1, style: 'totalPercent' },
      { value: summary.totals.energyMj, style: 'total' },
      { value: summary.totals.waterM3, style: 'total' },
      ''
    ]
  ];

  const itemRows: XlsxCellInput[][] = summary.items.map((it): XlsxCellInput[] => [
    it.chapterCode,
    it.code,
    it.summary,
    it.unit,
    { value: it.quantity, style: 'quantity' },
    { value: it.unitGwpKgCo2e, style: 'quantity' },
    { value: it.gwpKgCo2e, style: 'quantity' },
    { value: it.energyMj, style: 'number' },
    { value: it.waterM3, style: 'quantity' },
    s.sources[it.source],
    it.reference
  ]);

  const resRows: XlsxCellInput[][] = summary.byResource.map((r): XlsxCellInput[] => [
    r.code,
    r.summary,
    r.unit,
    { value: r.totalQuantity, style: 'quantity' },
    { value: r.unitGwpKgCo2e, style: 'quantity' },
    { value: r.gwpKgCo2e, style: 'quantity' },
    { value: r.shareGwpPct / 100, style: 'percent' },
    { value: r.energyMj, style: 'number' },
    { value: r.waterM3, style: 'quantity' },
    s.sources[r.source]
  ]);

  const elemRows: XlsxCellInput[][] = summary.byElement.map((e): XlsxCellInput[] => [
    e.guid,
    e.itemCodes.join(', '),
    { value: e.gwpKgCo2e, style: 'quantity' },
    { value: e.shareOfModelGwpPct / 100, style: 'percent' },
    { value: e.energyMj, style: 'number' },
    { value: e.waterM3, style: 'quantity' },
    { value: e.lineCount, style: 'number' }
  ]);

  const sheets: XlsxWriteSheet[] = [
    { name: s.sheetSummary.slice(0, 31), headers: [], rows: chapRows, freezeRow: 5, colWidths: [14, 38, 16, 16, 12, 14, 14, 14] },
    {
      name: s.sheetItems.slice(0, 31),
      headers: [s.colChapter, s.colCode, s.colSummary, s.colUnit, s.colQuantity, s.colUnitGwp, s.colGwp, s.colEnergy, s.colWater, s.colSource, s.colReference],
      rows: itemRows,
      freezeRow: 1,
      colWidths: [12, 14, 38, 8, 12, 14, 14, 13, 13, 16, 26]
    },
    {
      name: s.sheetResources.slice(0, 31),
      headers: [s.colCode, s.colSummary, s.colUnit, s.colQuantity, s.colUnitGwp, s.colGwp, s.colShare, s.colEnergy, s.colWater, s.colSource],
      rows: resRows,
      freezeRow: 1,
      colWidths: [14, 38, 8, 12, 14, 14, 12, 13, 13, 16]
    },
    {
      name: s.sheetElements.slice(0, 31),
      headers: [s.colGuid, s.colItems, s.colGwp, s.colShare, s.colEnergy, s.colWater, s.colLines],
      rows: elemRows,
      freezeRow: 1,
      colWidths: [26, 24, 15, 12, 13, 13, 10]
    }
  ];

  return writeXlsxWorkbook(sheets, {
    numberFormats: {
      money: '#,##0.00',
      quantity: '#,##0.000',
      percent: '0.0%'
    }
  });
}
