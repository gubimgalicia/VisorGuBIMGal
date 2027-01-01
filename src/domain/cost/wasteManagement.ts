/**
 * Domain engine for Construction & Demolition Waste Management (C2 — RD 105/2008 & European LER catalog).
 *
 * Pure domain module: no UI or store dependencies.
 * All monetary figures are rounded exclusively with `roundTo` using `budget.decimals.amount`,
 * and PEM percentages are computed against `amounts.pem` from `budgetAmounts`.
 */

import { en, es, gl, intlTag } from '../../shared/i18n';
import { writeXlsxWorkbook, type XlsxCellInput, type XlsxWriteSheet } from '../spreadsheet/xlsxWriter';
import { wasteIndicatorsForConcept } from './bc3Environmental';
import { extraOf, type ExtraRow } from './budgetExtras';
import { titleOf } from './budgetRows';
import { leavesOf } from './costLinks';
import { roundTo } from './measurement';
import type { ReadBudget } from './readBudget';
import { conceptOf, type Budget, type BudgetItem } from './types';
import { workLeavesOf } from './safetyHealth';
import {
  defaultWasteStudyConfig,
  WASTE_CATEGORIES,
  WASTE_TREATMENTS,
  type WasteCategory,
  type WasteCostUnit,
  type WasteManualLine,
  type WasteRule,
  type WasteStudyConfig,
  type WasteTreatment
} from './wasteData';

export type SeparationFraction = 'concrete' | 'ceramic' | 'metal' | 'wood' | 'glass' | 'plastic' | 'paper';

export interface LerCatalogEntry {
  ler: string;
  category: WasteCategory;
  hazardous: boolean;
  /** Apparent density in container (t/m³). */
  density: number;
  treatment: WasteTreatment;
  /** Indicative unit management cost (in €/t or €/m³ — user-editable). */
  defaultUnitCost: number;
  costUnit: WasteCostUnit;
  /** RD 105/2008 Art. 5.5 on-site separation fraction, when applicable. */
  fraction?: SeparationFraction;
  labels: { es: string; gl: string; en: string };
}

/** Standard European List of Wastes (LER / EWC) codes for construction and demolition. */
export const LER_CATALOG: readonly LerCatalogEntry[] = [
  // Category I — Excavation earth & rock
  {
    ler: '17 05 04',
    category: 'excavation',
    hazardous: false,
    density: 1.5,
    treatment: 'reuse',
    defaultUnitCost: 6,
    costUnit: 'm3',
    labels: {
      es: 'Tierra y piedras (no peligrosas)',
      gl: 'Terra e pedras (non perigosas)',
      en: 'Soil and stones (non-hazardous)'
    }
  },
  {
    ler: '17 05 03*',
    category: 'hazardous',
    hazardous: true,
    density: 1.5,
    treatment: 'special',
    defaultUnitCost: 95,
    costUnit: 't',
    labels: {
      es: 'Tierra y piedras con sustancias peligrosas',
      gl: 'Terra e pedras con substancias perigosas',
      en: 'Soil and stones containing hazardous substances'
    }
  },
  // Category II — Stony C&D waste
  {
    ler: '17 01 01',
    category: 'stony',
    hazardous: false,
    density: 1.4,
    treatment: 'recycling',
    defaultUnitCost: 12,
    costUnit: 't',
    fraction: 'concrete',
    labels: { es: 'Hormigón', gl: 'Formigón', en: 'Concrete' }
  },
  {
    ler: '17 01 02',
    category: 'stony',
    hazardous: false,
    density: 1.2,
    treatment: 'recycling',
    defaultUnitCost: 14,
    costUnit: 't',
    fraction: 'ceramic',
    labels: { es: 'Ladrillos', gl: 'Ladrillos', en: 'Bricks' }
  },
  {
    ler: '17 01 03',
    category: 'stony',
    hazardous: false,
    density: 1.25,
    treatment: 'recycling',
    defaultUnitCost: 14,
    costUnit: 't',
    fraction: 'ceramic',
    labels: {
      es: 'Tejas y materiales cerámicos',
      gl: 'Tellas e materiais cerámicos',
      en: 'Tiles and ceramics'
    }
  },
  {
    ler: '17 01 07',
    category: 'stony',
    hazardous: false,
    density: 1.3,
    treatment: 'recycling',
    defaultUnitCost: 16,
    costUnit: 't',
    fraction: 'ceramic',
    labels: {
      es: 'Mezclas de hormigón, ladrillos, tejas y cerámicos',
      gl: 'Mesturas de formigón, ladrillos, tellas e cerámicos',
      en: 'Mixtures of concrete, bricks, tiles and ceramics'
    }
  },
  // Category III — Non-stony C&D waste
  {
    ler: '17 02 01',
    category: 'nonStony',
    hazardous: false,
    density: 0.45,
    treatment: 'recycling',
    defaultUnitCost: 22,
    costUnit: 't',
    fraction: 'wood',
    labels: { es: 'Madera', gl: 'Madeira', en: 'Wood' }
  },
  {
    ler: '17 02 02',
    category: 'nonStony',
    hazardous: false,
    density: 1.1,
    treatment: 'recycling',
    defaultUnitCost: 25,
    costUnit: 't',
    fraction: 'glass',
    labels: { es: 'Vidrio', gl: 'Vidro', en: 'Glass' }
  },
  {
    ler: '17 02 03',
    category: 'nonStony',
    hazardous: false,
    density: 0.35,
    treatment: 'recycling',
    defaultUnitCost: 35,
    costUnit: 't',
    fraction: 'plastic',
    labels: { es: 'Plástico', gl: 'Plástico', en: 'Plastic' }
  },
  {
    ler: '17 03 02',
    category: 'nonStony',
    hazardous: false,
    density: 1.5,
    treatment: 'recycling',
    defaultUnitCost: 18,
    costUnit: 't',
    labels: {
      es: 'Mezclas bituminosas (sin alquitrán de hulla)',
      gl: 'Mesturas bituminosas (sen alcatrán de hulla)',
      en: 'Bituminous mixtures (other than coal tar)'
    }
  },
  {
    ler: '17 04 05',
    category: 'nonStony',
    hazardous: false,
    density: 2.2,
    treatment: 'recycling',
    defaultUnitCost: 10,
    costUnit: 't',
    fraction: 'metal',
    labels: { es: 'Hierro y acero', gl: 'Ferro e aceiro', en: 'Iron and steel' }
  },
  {
    ler: '17 04 07',
    category: 'nonStony',
    hazardous: false,
    density: 1.6,
    treatment: 'recycling',
    defaultUnitCost: 12,
    costUnit: 't',
    fraction: 'metal',
    labels: { es: 'Metales mezclados', gl: 'Metais mesturados', en: 'Mixed metals' }
  },
  {
    ler: '17 04 11',
    category: 'nonStony',
    hazardous: false,
    density: 0.9,
    treatment: 'recycling',
    defaultUnitCost: 20,
    costUnit: 't',
    fraction: 'metal',
    labels: { es: 'Cables (no peligrosos)', gl: 'Cables (non perigosos)', en: 'Cables (non-hazardous)' }
  },
  {
    ler: '17 06 04',
    category: 'nonStony',
    hazardous: false,
    density: 0.25,
    treatment: 'recovery',
    defaultUnitCost: 40,
    costUnit: 't',
    labels: {
      es: 'Materiales de aislamiento (sin amianto)',
      gl: 'Materiais de illamento (sen amianto)',
      en: 'Insulation materials (without asbestos)'
    }
  },
  {
    ler: '17 08 02',
    category: 'nonStony',
    hazardous: false,
    density: 0.9,
    treatment: 'recycling',
    defaultUnitCost: 28,
    costUnit: 't',
    labels: {
      es: 'Materiales de construcción a base de yeso',
      gl: 'Materiais de construción a base de xeso',
      en: 'Gypsum-based construction materials'
    }
  },
  {
    ler: '17 09 04',
    category: 'nonStony',
    hazardous: false,
    density: 1.1,
    treatment: 'recovery',
    defaultUnitCost: 30,
    costUnit: 't',
    labels: {
      es: 'Residuos mezclados de construcción y demolición',
      gl: 'Residuos mesturados de construción e demolición',
      en: 'Mixed construction and demolition wastes'
    }
  },
  // Category IV — Hazardous waste
  {
    ler: '17 06 05*',
    category: 'hazardous',
    hazardous: true,
    density: 0.8,
    treatment: 'special',
    defaultUnitCost: 280,
    costUnit: 't',
    labels: {
      es: 'Materiales de construcción que contienen amianto',
      gl: 'Materiais de construción que conteñen amianto',
      en: 'Construction materials containing asbestos'
    }
  },
  {
    ler: '17 09 03*',
    category: 'hazardous',
    hazardous: true,
    density: 1.0,
    treatment: 'special',
    defaultUnitCost: 190,
    costUnit: 't',
    labels: {
      es: 'Otros RCD con sustancias peligrosas',
      gl: 'Outros RCD con substancias perigosas',
      en: 'Other C&D wastes containing hazardous substances'
    }
  },
  {
    ler: '15 01 10*',
    category: 'hazardous',
    hazardous: true,
    density: 0.3,
    treatment: 'special',
    defaultUnitCost: 220,
    costUnit: 't',
    labels: {
      es: 'Envases con restos de sustancias peligrosas',
      gl: 'Envases con restos de substancias perigosas',
      en: 'Packaging containing residues of hazardous substances'
    }
  },
  {
    ler: '08 01 11*',
    category: 'hazardous',
    hazardous: true,
    density: 1.1,
    treatment: 'special',
    defaultUnitCost: 210,
    costUnit: 't',
    labels: {
      es: 'Residuos de pintura y barniz con disolventes orgánicos',
      gl: 'Residuos de pintura e verniz con disolventes orgánicos',
      en: 'Waste paint and varnish containing organic solvents'
    }
  },
  // Category V — Packaging
  {
    ler: '15 01 01',
    category: 'packaging',
    hazardous: false,
    density: 0.25,
    treatment: 'recycling',
    defaultUnitCost: 18,
    costUnit: 't',
    fraction: 'paper',
    labels: { es: 'Envases de papel y cartón', gl: 'Envases de papel e cartón', en: 'Paper and cardboard packaging' }
  },
  {
    ler: '15 01 02',
    category: 'packaging',
    hazardous: false,
    density: 0.2,
    treatment: 'recycling',
    defaultUnitCost: 30,
    costUnit: 't',
    fraction: 'plastic',
    labels: { es: 'Envases de plástico', gl: 'Envases de plástico', en: 'Plastic packaging' }
  },
  {
    ler: '15 01 03',
    category: 'packaging',
    hazardous: false,
    density: 0.35,
    treatment: 'recycling',
    defaultUnitCost: 20,
    costUnit: 't',
    fraction: 'wood',
    labels: { es: 'Envases de madera (palets)', gl: 'Envases de madeira (palés)', en: 'Wooden packaging (pallets)' }
  }
];

const LER_BY_CODE = new Map<string, LerCatalogEntry>(LER_CATALOG.map((e) => [e.ler, e]));

/** RD 105/2008 Art. 5.5 statutory thresholds (in tonnes) for mandatory on-site waste separation. */
export const SEPARATION_THRESHOLDS: ReadonlyArray<{ fraction: SeparationFraction; thresholdT: number }> = [
  { fraction: 'concrete', thresholdT: 80 },
  { fraction: 'ceramic', thresholdT: 40 },
  { fraction: 'metal', thresholdT: 2 },
  { fraction: 'wood', thresholdT: 1 },
  { fraction: 'glass', thresholdT: 1 },
  { fraction: 'plastic', thresholdT: 0.5 },
  { fraction: 'paper', thresholdT: 0.5 }
];

export function lerEntryOf(ler: string): LerCatalogEntry | undefined {
  return LER_BY_CODE.get(ler.trim());
}

export function lerLabel(ler: string, locale: string, customName?: string): string {
  if (customName && customName.trim()) return customName.trim();
  const entry = lerEntryOf(ler);
  if (!entry) return ler;
  const norm = (locale || 'es').toLowerCase();
  if (norm.startsWith('gl')) return entry.labels.gl;
  if (norm.startsWith('en')) return entry.labels.en;
  return entry.labels.es;
}

export function wasteStudyOf(budget: Pick<Budget, 'extras'>): WasteStudyConfig {
  return extraOf(budget, 'wasteStudy', 'study') ?? defaultWasteStudyConfig();
}

export function wasteRulesOf(
  budget: Pick<Budget, 'extras' | 'rawRecords' | 'concepts'>,
  conceptKey: string,
  banks: ReadonlyArray<{ name: string; budget: Budget }> = []
): { rules: readonly WasteRule[]; source: 'extras' | 'bc3' | 'bank' | 'none' } {
  const stored = extraOf(budget, 'waste', conceptKey);
  if (stored && stored.length > 0) return { rules: stored, source: 'extras' };

  const fromBc3 = wasteIndicatorsForConcept(budget, conceptKey);
  if (fromBc3.length > 0) {
    return {
      rules: fromBc3.map((ind, idx) => {
        const cat = lerEntryOf(ind.ler);
        return {
          id: `bc3-${idx + 1}`,
          ler: ind.ler,
          name: cat ? undefined : ind.description || undefined,
          category: cat?.category ?? (ind.ler.endsWith('*') ? 'hazardous' : 'nonStony'),
          hazardous: cat?.hazardous ?? ind.ler.endsWith('*'),
          unit: ind.unit,
          ratioPerUnit: ind.ratioPerUnit,
          density: ind.density ?? cat?.density ?? 1.1,
          treatment: cat?.treatment ?? (ind.ler.endsWith('*') ? 'special' : 'recovery'),
          unitCost: cat?.defaultUnitCost ?? 20,
          costUnit: cat?.costUnit ?? 't',
          source: 'bc3'
        };
      }),
      source: 'bc3'
    };
  }

  for (const bank of banks) {
    const fromBank = wasteIndicatorsForConcept(bank.budget, conceptKey);
    if (fromBank.length > 0) {
      return {
        rules: fromBank.map((ind, idx) => {
          const cat = lerEntryOf(ind.ler);
          return {
            id: `bank-${idx + 1}`,
            ler: ind.ler,
            name: cat ? undefined : ind.description || undefined,
            category: cat?.category ?? (ind.ler.endsWith('*') ? 'hazardous' : 'nonStony'),
            hazardous: cat?.hazardous ?? ind.ler.endsWith('*'),
            unit: ind.unit,
            ratioPerUnit: ind.ratioPerUnit,
            density: ind.density ?? cat?.density ?? 1.1,
            treatment: cat?.treatment ?? (ind.ler.endsWith('*') ? 'special' : 'recovery'),
            unitCost: cat?.defaultUnitCost ?? 20,
            costUnit: cat?.costUnit ?? 't',
            source: 'bc3'
          };
        }),
        source: 'bank'
      };
    }
  }

  return { rules: [], source: 'none' };
}

export interface WasteRuleComputation {
  rule: WasteRule;
  volumeM3: number;
  weightT: number;
  cost: number;
}

export interface WasteItemRow {
  itemId: string;
  conceptKey: string;
  code: string;
  chapterId: string;
  chapterCode: string;
  chapterTitle: string;
  unit: string;
  summary: string;
  quantity: number;
  source: 'extras' | 'bc3' | 'bank' | 'none';
  rules: readonly WasteRuleComputation[];
  volumeM3: number;
  weightT: number;
  cost: number;
  negativeQuantity: boolean;
}

export interface WasteLerAggregate {
  ler: string;
  name: string;
  category: WasteCategory;
  hazardous: boolean;
  treatment: WasteTreatment;
  volumeM3: number;
  weightT: number;
  containers: number;
  cost: number;
  itemCount: number;
}

export interface WasteCategoryAggregate {
  category: WasteCategory;
  volumeM3: number;
  weightT: number;
  cost: number;
  shareWeight: number;
}

export interface WasteTreatmentAggregate {
  treatment: WasteTreatment;
  volumeM3: number;
  weightT: number;
  cost: number;
  shareWeight: number;
}

export interface SeparationCheck {
  fraction: SeparationFraction;
  thresholdT: number;
  actualT: number;
  mandatory: boolean;
}

export interface WasteSummary {
  items: WasteItemRow[];
  byLer: WasteLerAggregate[];
  byCategory: WasteCategoryAggregate[];
  byTreatment: WasteTreatmentAggregate[];
  separationChecks: SeparationCheck[];
  totals: {
    volumeM3: number;
    weightT: number;
    hazardousT: number;
    nonHazardousT: number;
    containers: number;
    managementCost: number;
    pem: number;
    pemSharePercent: number;
    coveredItems: number;
    totalItems: number;
    uncoveredItems: number;
    negativeItems: number;
    extraLinesCount: number;
  };
}

/** Converts a rule + budget item quantity into volume (m³), weight (t) and rounded cost. */
export function computeRuleWaste(
  rule: WasteRule,
  itemQuantity: number,
  amountDecimals: number
): { volumeM3: number; weightT: number; cost: number } {
  const qty = Math.max(0, itemQuantity);
  let volumeM3 = 0;
  let weightT = 0;
  if (rule.unit === 'm3') {
    volumeM3 = qty * rule.ratioPerUnit;
    weightT = volumeM3 * rule.density;
  } else if (rule.unit === 't') {
    weightT = qty * rule.ratioPerUnit;
    volumeM3 = rule.density > 0 ? weightT / rule.density : 0;
  } else {
    weightT = (qty * rule.ratioPerUnit) / 1000;
    volumeM3 = rule.density > 0 ? weightT / rule.density : 0;
  }
  const billable = rule.costUnit === 'm3' ? volumeM3 : weightT;
  const cost = roundTo(billable * rule.unitCost, amountDecimals);
  return {
    volumeM3: roundTo(volumeM3, 4),
    weightT: roundTo(weightT, 4),
    cost
  };
}

export function computeManualLineCost(line: WasteManualLine, amountDecimals: number): number {
  const billable = line.costUnit === 'm3' ? line.volumeM3 : line.weightT;
  return roundTo(billable * line.unitCost, amountDecimals);
}

/**
 * Computes the complete Construction & Demolition Waste Management summary for a budget.
 * Pure, deterministic, and uses `amounts.pem` and `roundTo(..., budget.decimals.amount)`.
 */
export function computeWasteSummary(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  options: {
    locale?: string;
    banks?: ReadonlyArray<{ name: string; budget: Budget }>;
    chapterIds?: readonly string[];
  } = {}
): WasteSummary {
  const { budget, amounts } = read;
  const locale = options.locale ?? 'es';
  const banks = options.banks ?? [];
  const amtDec = budget.decimals.amount;
  const study = wasteStudyOf(budget);
  const allowedChapters = options.chapterIds && options.chapterIds.length > 0 ? new Set(options.chapterIds) : null;

  // Map every item to its top-level chapter
  const chapterOfItem = new Map<string, { id: string; code: string; title: string }>();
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
    walkTop(child, child);
  }

  const allLeaves = leavesOf(budget.root).filter((it) => !allowedChapters || chapterOfItem.has(it.id));
  const items: WasteItemRow[] = [];

  const lerMap = new Map<
    string,
    {
      ler: string;
      name: string;
      category: WasteCategory;
      hazardous: boolean;
      treatment: WasteTreatment;
      volumeM3: number;
      weightT: number;
      cost: number;
      itemKeys: Set<string>;
    }
  >();

  const catTotals = new Map<WasteCategory, { volumeM3: number; weightT: number; cost: number }>(
    WASTE_CATEGORIES.map((c) => [c, { volumeM3: 0, weightT: 0, cost: 0 }])
  );
  const treatTotals = new Map<WasteTreatment, { volumeM3: number; weightT: number; cost: number }>(
    WASTE_TREATMENTS.map((tr) => [tr, { volumeM3: 0, weightT: 0, cost: 0 }])
  );
  const fractionWeights = new Map<SeparationFraction, number>(
    SEPARATION_THRESHOLDS.map((s) => [s.fraction, 0])
  );

  const addAggregate = (
    ler: string,
    name: string,
    category: WasteCategory,
    hazardous: boolean,
    treatment: WasteTreatment,
    volumeM3: number,
    weightT: number,
    cost: number,
    sourceKey: string
  ) => {
    if (volumeM3 === 0 && weightT === 0 && cost === 0) return;
    // The same waste taken to two places is two lines.
    const line = `${ler}|${treatment}`;
    const prev = lerMap.get(line);
    if (prev) {
      prev.volumeM3 += volumeM3;
      prev.weightT += weightT;
      prev.cost = roundTo(prev.cost + cost, amtDec);
      prev.itemKeys.add(sourceKey);
    } else {
      lerMap.set(line, {
        ler,
        name,
        category,
        hazardous,
        treatment,
        volumeM3,
        weightT,
        cost,
        itemKeys: new Set([sourceKey])
      });
    }
    const cat = catTotals.get(category);
    if (cat) {
      cat.volumeM3 += volumeM3;
      cat.weightT += weightT;
      cat.cost = roundTo(cat.cost + cost, amtDec);
    }
    const tr = treatTotals.get(treatment);
    if (tr) {
      tr.volumeM3 += volumeM3;
      tr.weightT += weightT;
      tr.cost = roundTo(tr.cost + cost, amtDec);
    }
    const fraction = lerEntryOf(ler)?.fraction;
    if (fraction) {
      fractionWeights.set(fraction, (fractionWeights.get(fraction) ?? 0) + weightT);
    }
  };

  let coveredItems = 0;
  let negativeItems = 0;

  for (const item of allLeaves) {
    // Skip percentage items (they don't generate physical waste)
    if (amounts.percentItems.has(item.id)) continue;
    const concept = conceptOf(budget, item.concept);
    const ch = chapterOfItem.get(item.id) ?? { id: '', code: '', title: '' };
    const { rules, source } = wasteRulesOf(budget, item.concept, banks);
    const negativeQuantity = item.quantity < 0;
    if (negativeQuantity) negativeItems++;

    const computed: WasteRuleComputation[] = [];
    let itemVol = 0;
    let itemWeight = 0;
    let itemCost = 0;

    for (const rule of rules) {
      const calc = computeRuleWaste(rule, item.quantity, amtDec);
      computed.push({ rule, ...calc });
      itemVol += calc.volumeM3;
      itemWeight += calc.weightT;
      itemCost = roundTo(itemCost + calc.cost, amtDec);
      addAggregate(
        rule.ler,
        lerLabel(rule.ler, locale, rule.name),
        rule.category,
        rule.hazardous,
        rule.treatment,
        calc.volumeM3,
        calc.weightT,
        calc.cost,
        item.id
      );
    }

    if (rules.length > 0) coveredItems++;
    items.push({
      itemId: item.id,
      conceptKey: item.concept,
      code: item.code,
      chapterId: ch.id,
      chapterCode: ch.code,
      chapterTitle: ch.title,
      unit: concept?.unit ?? '',
      summary: titleOf(budget, item.concept),
      quantity: item.quantity,
      source,
      rules: computed,
      volumeM3: roundTo(itemVol, 4),
      weightT: roundTo(itemWeight, 4),
      cost: itemCost,
      negativeQuantity
    });
  }

  // The lines of the whole work are of no chapter.
  for (const line of allowedChapters ? [] : study.extraLines) {
    const cost = computeManualLineCost(line, amtDec);
    addAggregate(
      line.ler,
      lerLabel(line.ler, locale, line.name),
      line.category,
      line.hazardous,
      line.treatment,
      line.volumeM3,
      line.weightT,
      cost,
      `manual:${line.id}`
    );
  }

  const containerM3 = study.containerM3 > 0 ? study.containerM3 : 5;
  const byLer: WasteLerAggregate[] = [...lerMap.values()]
    .map((g) => ({
      ler: g.ler,
      name: g.name,
      category: g.category,
      hazardous: g.hazardous,
      treatment: g.treatment,
      volumeM3: roundTo(g.volumeM3, 3),
      weightT: roundTo(g.weightT, 3),
      containers: g.volumeM3 > 0 ? Math.ceil(g.volumeM3 / containerM3) : 0,
      cost: roundTo(g.cost, amtDec),
      itemCount: g.itemKeys.size
    }))
    .sort((a, b) => Number(b.hazardous) - Number(a.hazardous) || b.weightT - a.weightT || a.ler.localeCompare(b.ler));

  const totalVolumeM3 = roundTo(byLer.reduce((s, r) => s + r.volumeM3, 0), 3);
  const totalWeightT = roundTo(byLer.reduce((s, r) => s + r.weightT, 0), 3);
  const hazardousT = roundTo(byLer.filter((r) => r.hazardous).reduce((s, r) => s + r.weightT, 0), 3);
  const nonHazardousT = roundTo(totalWeightT - hazardousT, 3);
  const managementCost = roundTo(byLer.reduce((s, r) => s + r.cost, 0), amtDec);
  const totalContainers = byLer.reduce((s, r) => s + r.containers, 0);

  const byCategory: WasteCategoryAggregate[] = WASTE_CATEGORIES.map((category) => {
    const c = catTotals.get(category)!;
    const weightT = roundTo(c.weightT, 3);
    return {
      category,
      volumeM3: roundTo(c.volumeM3, 3),
      weightT,
      cost: roundTo(c.cost, amtDec),
      shareWeight: totalWeightT > 0 ? roundTo((weightT / totalWeightT) * 100, 1) : 0
    };
  });

  const byTreatment: WasteTreatmentAggregate[] = WASTE_TREATMENTS.map((treatment) => {
    const tr = treatTotals.get(treatment)!;
    const weightT = roundTo(tr.weightT, 3);
    return {
      treatment,
      volumeM3: roundTo(tr.volumeM3, 3),
      weightT,
      cost: roundTo(tr.cost, amtDec),
      shareWeight: totalWeightT > 0 ? roundTo((weightT / totalWeightT) * 100, 1) : 0
    };
  });

  const separationChecks: SeparationCheck[] = SEPARATION_THRESHOLDS.map(({ fraction, thresholdT }) => {
    const actualT = roundTo(fractionWeights.get(fraction) ?? 0, 3);
    return { fraction, thresholdT, actualT, mandatory: actualT > thresholdT };
  });

  const pem = amounts.pem;
  const pemSharePercent = pem > 0 ? roundTo((managementCost / pem) * 100, 2) : 0;

  return {
    items,
    byLer,
    byCategory,
    byTreatment,
    separationChecks,
    totals: {
      volumeM3: totalVolumeM3,
      weightT: totalWeightT,
      hazardousT,
      nonHazardousT,
      containers: totalContainers,
      managementCost,
      pem,
      pemSharePercent,
      coveredItems,
      totalItems: items.length,
      uncoveredItems: Math.max(0, items.length - coveredItems),
      negativeItems,
      extraLinesCount: allowedChapters ? 0 : study.extraLines.length
    }
  };
}

// --- Orientative heuristic suggestion (explicit user action, fully editable) ----------------

const normalizeSearch = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const normalizeUnit = (unit: string): string =>
  unit.trim().toLowerCase().replace(/²/g, '2').replace(/³/g, '3').replace(/\.$/, '');

function ruleFromCatalog(ler: string, unit: 'm3' | 't' | 'kg', ratioPerUnit: number, id = 'w1'): WasteRule {
  const entry = lerEntryOf(ler) ?? LER_CATALOG[0];
  return {
    id,
    ler: entry.ler,
    category: entry.category,
    hazardous: entry.hazardous,
    unit,
    ratioPerUnit,
    density: entry.density,
    treatment: entry.treatment,
    unitCost: entry.defaultUnitCost,
    costUnit: entry.costUnit,
    source: 'suggested'
  };
}

/** Suggests orientative RD 105/2008 waste rules for uncovered budget concepts based on descriptions & units. */
export function suggestWasteRules(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  options: { overwriteExisting?: boolean; banks?: ReadonlyArray<{ name: string; budget: Budget }> } = {}
): { rows: ExtraRow[]; matchedConcepts: number } {
  const { budget, amounts } = read;
  const rows: ExtraRow[] = [];
  const seenConcepts = new Set<string>();

  for (const item of workLeavesOf(read)) {
    if (amounts.percentItems.has(item.id)) continue;
    if (seenConcepts.has(item.concept)) continue;
    seenConcepts.add(item.concept);

    if (!options.overwriteExisting) {
      // What the file says is not replaced with an estimate either.
      if (wasteRulesOf(budget, item.concept, options.banks).rules.length > 0) continue;
    }

    const concept = conceptOf(budget, item.concept);
    if (!concept) continue;
    const text = normalizeSearch(`${concept.code} ${concept.summary} ${concept.text ?? ''}`);
    const u = normalizeUnit(concept.unit);

    let suggested: WasteRule[] = [];

    if (/\b(amianto|fibrocemento|asbestos)\b/.test(text)) {
      suggested = [ruleFromCatalog('17 06 05*', u === 'm3' ? 'm3' : 'kg', u === 'm3' ? 1.1 : u === 'm2' ? 16 : 20)];
    } else if (/\b(demolicion|derribo|picado|levantado|demolition|retirada)\b/.test(text)) {
      if (/\b(hormigon|formigon|concrete)\b/.test(text)) {
        suggested = [ruleFromCatalog('17 01 01', u === 'm3' ? 'm3' : 'kg', u === 'm3' ? 1.25 : u === 'm2' ? 180 : 120)];
      } else if (/\b(madera|madeira|wood)\b/.test(text)) {
        suggested = [ruleFromCatalog('17 02 01', u === 'm3' ? 'm3' : 'kg', u === 'm3' ? 1.2 : u === 'm2' ? 25 : 15)];
      } else if (/\b(acero|aceiro|hierro|ferro|metal|steel)\b/.test(text)) {
        suggested = [ruleFromCatalog('17 04 05', u === 'kg' ? 'kg' : 't', u === 'kg' ? 1.0 : u === 't' ? 1.0 : 0.08)];
      } else if (/\b(asfalto|bituminos|aglomerado|bitumen)\b/.test(text)) {
        suggested = [ruleFromCatalog('17 03 02', u === 'm3' ? 'm3' : 'kg', u === 'm3' ? 1.25 : u === 'm2' ? 120 : 100)];
      } else {
        suggested = [ruleFromCatalog('17 01 07', u === 'm3' ? 'm3' : 'kg', u === 'm3' ? 1.25 : u === 'm2' ? 160 : 80)];
      }
    } else if (/\b(excavacion|vaciado|desmonte|zanja|tierras|terras|excavation)\b/.test(text)) {
      if (u === 'm3') suggested = [ruleFromCatalog('17 05 04', 'm3', 1.25)];
      else if (u === 'm2') suggested = [ruleFromCatalog('17 05 04', 'm3', 0.25)];
      else if (u === 'm') suggested = [ruleFromCatalog('17 05 04', 'm3', 0.45)];
    } else if (/\b(hormigon|formigon|concrete|solera|zapata|pilar|forjado)\b/.test(text)) {
      if (u === 'm3') suggested = [ruleFromCatalog('17 01 01', 'm3', 0.04)];
      else if (u === 'm2') suggested = [ruleFromCatalog('17 01 01', 'kg', 12)];
    } else if (/\b(ladrillo|fabrica|tabique|mamposteria|bloque|albanileria|brick|masonry|alicatado|solado|ceramico|teja|tella)\b/.test(text)) {
      if (u === 'm2') suggested = [ruleFromCatalog('17 01 02', 'kg', 10)];
      else if (u === 'm3') suggested = [ruleFromCatalog('17 01 02', 'm3', 0.06)];
    } else if (/\b(yeso|xeso|carton.?yeso|pladur|escayola|gypsum|plasterboard)\b/.test(text)) {
      if (u === 'm2') suggested = [ruleFromCatalog('17 08 02', 'kg', 3.5)];
    } else if (/\b(acero|aceiro|ferralla|armadura|metalic|rebar|steel)\b/.test(text)) {
      if (u === 'kg') suggested = [ruleFromCatalog('17 04 05', 'kg', 0.03)];
      else if (u === 't') suggested = [ruleFromCatalog('17 04 05', 't', 0.03)];
    } else if (/\b(madera|madeira|carpinteria|tarima|encofrado|wood|timber)\b/.test(text)) {
      if (u === 'm2') suggested = [ruleFromCatalog('17 02 01', 'kg', 2.5)];
      else if (u === 'm3') suggested = [ruleFromCatalog('17 02 01', 'm3', 0.06)];
    } else if (/\b(aislamiento|illamento|lana mineral|poliestireno|xps|eps|insulation)\b/.test(text)) {
      if (u === 'm2') suggested = [ruleFromCatalog('17 06 04', 'kg', 0.5)];
    } else if (/\b(vidrio|vidro|acristalamiento|glass|glazing)\b/.test(text)) {
      if (u === 'm2') suggested = [ruleFromCatalog('17 02 02', 'kg', 1.2)];
    } else if (/\b(pintura|barniz|verniz|esmalte|paint|varnish)\b/.test(text)) {
      if (u === 'm2') suggested = [ruleFromCatalog('08 01 11*', 'kg', 0.04)];
    } else if (/\b(pvc|polietileno|polipropileno|tuberia|tubaxe|plumbing|plastic)\b/.test(text)) {
      if (u === 'm' || u === 'ud') suggested = [ruleFromCatalog('17 02 03', 'kg', 0.15)];
    } else if (/\b(cable|conductor|electric)\b/.test(text)) {
      if (u === 'm' || u === 'ud') suggested = [ruleFromCatalog('17 04 11', 'kg', 0.08)];
    }

    if (suggested.length > 0) {
      rows.push(['waste', item.concept, suggested]);
    }
  }

  return { rows, matchedConcepts: rows.length };
}

/** Proposes default packaging manual lines proportional to built area (RD 105/2008 orientative ratios). */
export function packagingLinesForArea(areaM2: number): WasteManualLine[] {
  if (!Number.isFinite(areaM2) || areaM2 <= 0) return [];
  const make = (id: string, ler: string, kgPerM2: number): WasteManualLine => {
    const entry = lerEntryOf(ler)!;
    const weightT = roundTo((areaM2 * kgPerM2) / 1000, 3);
    const volumeM3 = roundTo(weightT / entry.density, 3);
    return {
      id,
      ler: entry.ler,
      name: '',
      category: entry.category,
      hazardous: false,
      volumeM3,
      weightT,
      density: entry.density,
      treatment: entry.treatment,
      unitCost: entry.defaultUnitCost,
      costUnit: entry.costUnit,
      note: `${kgPerM2} kg/m² × ${areaM2} m²`
    };
  };
  return [
    make('pkg-paper', '15 01 01', 1.2),
    make('pkg-plastic', '15 01 02', 0.6),
    make('pkg-wood', '15 01 03', 1.5)
  ];
}

// --- Study document exporters (Markdown, HTML, Excel) ---------------------------------------

function wasteStringsFor(locale: string) {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return gl.costTools.waste;
  if (norm.startsWith('en')) return en.costTools.waste;
  return es.costTools.waste;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** A bar or a new line would break the table. */
const cellText = (text: string): string => text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

function formatNum(value: number, locale: string, signed = 2): string {
  const decimals = Math.abs(signed);
  try {
    return new Intl.NumberFormat(intlTag(locale), {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    }).format(value);
  } catch {
    return value.toFixed(decimals);
  }
}

export function wasteStudyToMarkdown(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  summary: WasteSummary,
  study: WasteStudyConfig,
  locale: string
): string {
  const s = wasteStringsFor(locale);
  const project = read.budget.header.title || titleOf(read.budget, read.budget.root.concept) || s.defaultTitle;
  const cur = read.budget.currency || 'EUR';
  const amtDec = read.budget.decimals.amount;
  const lines: string[] = [];

  lines.push(`# ${s.docHeading}`);
  lines.push('');
  lines.push(`**${project}**`);
  lines.push('');
  lines.push(`- ${s.workTypeLabel}: ${s.workTypes[study.workType]}`);
  if (study.areaM2 > 0) lines.push(`- ${s.areaLabel}: ${formatNum(study.areaM2, locale, 2)} m²`);
  lines.push(`- ${s.kpiWeight}: ${formatNum(summary.totals.weightT, locale, 3)} t`);
  lines.push(`- ${s.kpiVolume}: ${formatNum(summary.totals.volumeM3, locale, 3)} m³`);
  lines.push(`- ${s.kpiHazardous}: ${formatNum(summary.totals.hazardousT, locale, 3)} t`);
  lines.push(`- ${s.kpiContainers}: ${summary.totals.containers} (${formatNum(study.containerM3, locale, 1)} m³)`);
  lines.push(
    `- ${s.kpiCost}: ${formatNum(summary.totals.managementCost, locale, amtDec)} ${cur} (${formatNum(summary.totals.pemSharePercent, locale, 2)} % PEM)`
  );
  lines.push('');

  lines.push(`## 1. ${s.sectionLer}`);
  lines.push('');
  if (summary.byLer.length === 0) {
    lines.push(s.emptySummary);
  } else {
    lines.push(`| ${s.colLer} | ${s.colDescription} | ${s.colCategory} | ${s.colTreatment} | ${s.colVolume} | ${s.colWeight} | ${s.colCost} |`);
    lines.push('|---|---|---|---|---:|---:|---:|');
    for (const r of summary.byLer) {
      lines.push(
        `| ${r.ler} | ${cellText(r.name)} | ${s.categories[r.category]} | ${s.treatments[r.treatment]} | ${formatNum(r.volumeM3, locale, 3)} | ${formatNum(r.weightT, locale, 3)} | ${formatNum(r.cost, locale, amtDec)} ${cur} |`
      );
    }
  }
  lines.push('');

  lines.push(`## 2. ${s.sectionSeparation}`);
  lines.push('');
  lines.push(`| ${s.colFraction} | ${s.colThreshold} | ${s.colEstimated} | ${s.colObligation} |`);
  lines.push('|---|---:|---:|---|');
  for (const c of summary.separationChecks) {
    lines.push(
      `| ${s.fractions[c.fraction]} | ${formatNum(c.thresholdT, locale, 1)} t | ${formatNum(c.actualT, locale, 3)} t | ${c.mandatory ? s.separationMandatory : s.separationOptional} |`
    );
  }
  lines.push('', s.separationLaw, '');

  lines.push(`## 3. ${s.sectionPrevention}`);
  lines.push('');
  lines.push(study.preventionNotes.trim() || s.defaultPrevention);
  lines.push('');

  lines.push(`## 4. ${s.sectionSeparationOps}`);
  lines.push('');
  lines.push(study.separationNotes.trim() || s.defaultSeparation);
  lines.push('');

  lines.push(`## 5. ${s.sectionDestination}`);
  lines.push('');
  lines.push(study.destinationNotes.trim() || s.defaultDestination);
  lines.push('');

  return lines.join('\n');
}

export function wasteStudyToHtml(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  summary: WasteSummary,
  study: WasteStudyConfig,
  locale: string
): string {
  const s = wasteStringsFor(locale);
  const project = read.budget.header.title || titleOf(read.budget, read.budget.root.concept) || s.defaultTitle;
  const cur = read.budget.currency || 'EUR';
  const amtDec = read.budget.decimals.amount;
  const lang = (locale || 'es').slice(0, 2);

  const lerRows = summary.byLer
    .map(
      (r) =>
        `<tr${r.hazardous ? ' class="haz"' : ''}><td><code>${escapeHtml(r.ler)}</code></td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(s.categories[r.category])}</td><td>${escapeHtml(s.treatments[r.treatment])}</td><td class="num">${escapeHtml(formatNum(r.volumeM3, locale, 3))}</td><td class="num">${escapeHtml(formatNum(r.weightT, locale, 3))}</td><td class="num">${escapeHtml(formatNum(r.cost, locale, amtDec))} ${escapeHtml(cur)}</td></tr>`
    )
    .join('\n');

  const sepRows = summary.separationChecks
    .map(
      (c) =>
        `<tr${c.mandatory ? ' class="mand"' : ''}><td>${escapeHtml(s.fractions[c.fraction])}</td><td class="num">${escapeHtml(formatNum(c.thresholdT, locale, 1))} t</td><td class="num">${escapeHtml(formatNum(c.actualT, locale, 3))} t</td><td>${escapeHtml(c.mandatory ? s.separationMandatory : s.separationOptional)}</td></tr>`
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(s.docHeading)} — ${escapeHtml(project)}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, sans-serif; color: #0f172a; margin: 24px auto; max-width: 960px; line-height: 1.5; font-size: 13px; }
  h1 { font-size: 20px; border-bottom: 2px solid #1e3a8a; padding-bottom: 6px; margin-bottom: 4px; }
  h2 { font-size: 15px; color: #1e3a8a; margin-top: 22px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 8px; margin: 14px 0; }
  .kpi { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; background: #f8fafc; }
  .kpi small { display: block; color: #475569; font-size: 11px; }
  .kpi strong { font-size: 15px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 7px; text-align: left; }
  th { background: #1e3a8a; color: #fff; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.haz { background: #fef2f2; }
  tr.mand { background: #fffbeb; font-weight: 600; }
  pre.note { white-space: pre-wrap; font-family: inherit; background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px; border-radius: 6px; }
</style>
</head>
<body>
<h1>${escapeHtml(s.docHeading)}</h1>
<p><strong>${escapeHtml(project)}</strong> · ${escapeHtml(s.workTypes[study.workType])}${study.areaM2 > 0 ? ` · ${escapeHtml(formatNum(study.areaM2, locale, 2))} m²` : ''}</p>
<div class="kpis">
  <div class="kpi"><small>${escapeHtml(s.kpiWeight)}</small><strong>${escapeHtml(formatNum(summary.totals.weightT, locale, 3))} t</strong></div>
  <div class="kpi"><small>${escapeHtml(s.kpiVolume)}</small><strong>${escapeHtml(formatNum(summary.totals.volumeM3, locale, 3))} m³</strong></div>
  <div class="kpi"><small>${escapeHtml(s.kpiHazardous)}</small><strong>${escapeHtml(formatNum(summary.totals.hazardousT, locale, 3))} t</strong></div>
  <div class="kpi"><small>${escapeHtml(s.kpiContainers)}</small><strong>${summary.totals.containers}</strong></div>
  <div class="kpi"><small>${escapeHtml(s.kpiCost)}</small><strong>${escapeHtml(formatNum(summary.totals.managementCost, locale, amtDec))} ${escapeHtml(cur)} (${escapeHtml(formatNum(summary.totals.pemSharePercent, locale, 2))} %)</strong></div>
</div>
<h2>1. ${escapeHtml(s.sectionLer)}</h2>
<table>
<thead><tr><th>${escapeHtml(s.colLer)}</th><th>${escapeHtml(s.colDescription)}</th><th>${escapeHtml(s.colCategory)}</th><th>${escapeHtml(s.colTreatment)}</th><th class="num">${escapeHtml(s.colVolume)}</th><th class="num">${escapeHtml(s.colWeight)}</th><th class="num">${escapeHtml(s.colCost)}</th></tr></thead>
<tbody>${lerRows || `<tr><td colspan="7">${escapeHtml(s.emptySummary)}</td></tr>`}</tbody>
</table>
<h2>2. ${escapeHtml(s.sectionSeparation)}</h2>
<table>
<thead><tr><th>${escapeHtml(s.colFraction)}</th><th class="num">${escapeHtml(s.colThreshold)}</th><th class="num">${escapeHtml(s.colEstimated)}</th><th>${escapeHtml(s.colObligation)}</th></tr></thead>
<tbody>${sepRows}</tbody>
</table>
<p>${escapeHtml(s.separationLaw)}</p>
<h2>3. ${escapeHtml(s.sectionPrevention)}</h2>
<pre class="note">${escapeHtml(study.preventionNotes.trim() || s.defaultPrevention)}</pre>
<h2>4. ${escapeHtml(s.sectionSeparationOps)}</h2>
<pre class="note">${escapeHtml(study.separationNotes.trim() || s.defaultSeparation)}</pre>
<h2>5. ${escapeHtml(s.sectionDestination)}</h2>
<pre class="note">${escapeHtml(study.destinationNotes.trim() || s.defaultDestination)}</pre>
</body>
</html>`;
}

/** Builds a standalone 3-sheet `.xlsx` workbook for the Waste Management Study. */
export async function wasteStudyToExcelBytes(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  summary: WasteSummary,
  study: WasteStudyConfig,
  locale: string
): Promise<Uint8Array> {
  const s = wasteStringsFor(locale);
  const project = read.budget.header.title || titleOf(read.budget, read.budget.root.concept) || s.defaultTitle;

  const summaryRows: XlsxCellInput[][] = [
    [{ value: s.docHeading, style: 'title' }],
    [{ value: project, style: 'muted' }],
    [],
    [
      { value: s.colLer, style: 'header' },
      { value: s.colDescription, style: 'header' },
      { value: s.colCategory, style: 'header' },
      { value: s.colTreatment, style: 'header' },
      { value: s.colHazardous, style: 'header' },
      { value: s.colVolume, style: 'header' },
      { value: s.colWeight, style: 'header' },
      { value: s.colContainers, style: 'header' },
      { value: s.colCost, style: 'header' }
    ],
    ...summary.byLer.map((r): XlsxCellInput[] => [
      r.ler,
      r.name,
      s.categories[r.category],
      s.treatments[r.treatment],
      r.hazardous ? s.yes : s.no,
      { value: r.volumeM3, style: 'quantity' },
      { value: r.weightT, style: 'quantity' },
      { value: r.containers, style: 'number' },
      { value: r.cost, style: 'money' }
    ]),
    [
      { value: s.totalLabel, style: 'total' },
      '',
      '',
      '',
      '',
      { value: summary.totals.volumeM3, style: 'total' },
      { value: summary.totals.weightT, style: 'total' },
      { value: summary.totals.containers, style: 'total' },
      { value: summary.totals.managementCost, style: 'totalMoney' }
    ],
    [],
    [{ value: s.sectionSeparation, style: 'chapter' }],
    [
      { value: s.colFraction, style: 'header' },
      { value: s.colThreshold, style: 'header' },
      { value: s.colEstimated, style: 'header' },
      { value: s.colObligation, style: 'header' }
    ],
    ...summary.separationChecks.map((c): XlsxCellInput[] => [
      s.fractions[c.fraction],
      { value: c.thresholdT, style: 'quantity' },
      { value: c.actualT, style: 'quantity' },
      c.mandatory ? s.separationMandatory : s.separationOptional
    ]),
    [s.separationLaw]
  ];

  const catRows: XlsxCellInput[][] = [
    ...summary.byCategory.map((c): XlsxCellInput[] => [
      s.categories[c.category],
      { value: c.volumeM3, style: 'quantity' },
      { value: c.weightT, style: 'quantity' },
      { value: c.shareWeight / 100, style: 'percent' },
      { value: c.cost, style: 'money' }
    ]),
    [],
    [
      { value: s.colTreatment, style: 'header' },
      { value: s.colVolume, style: 'header' },
      { value: s.colWeight, style: 'header' },
      { value: s.colShare, style: 'header' },
      { value: s.colCost, style: 'header' }
    ],
    ...summary.byTreatment.map((tr): XlsxCellInput[] => [
      s.treatments[tr.treatment],
      { value: tr.volumeM3, style: 'quantity' },
      { value: tr.weightT, style: 'quantity' },
      { value: tr.shareWeight / 100, style: 'percent' },
      { value: tr.cost, style: 'money' }
    ]),
    [],
    [{ value: s.workTypeLabel, style: 'subtotal' }, s.workTypes[study.workType]],
    [{ value: s.areaLabel, style: 'subtotal' }, study.areaM2]
  ];

  const itemRows: XlsxCellInput[][] = [];
  for (const it of summary.items) {
    if (it.rules.length === 0) continue;
    for (const rc of it.rules) {
      itemRows.push([
        it.chapterCode,
        it.code,
        it.summary,
        it.unit,
        { value: it.quantity, style: 'quantity' },
        rc.rule.ler,
        { value: rc.volumeM3, style: 'quantity' },
        { value: rc.weightT, style: 'quantity' },
        { value: rc.cost, style: 'money' }
      ]);
    }
  }

  const sheets: XlsxWriteSheet[] = [
    { name: s.sheetSummary.slice(0, 31), headers: [], rows: summaryRows, freezeRow: 4, colWidths: [14, 38, 18, 16, 12, 13, 13, 13, 15] },
    {
      name: s.sheetCategories.slice(0, 31),
      headers: [s.colCategory, s.colVolume, s.colWeight, s.colShare, s.colCost],
      rows: catRows,
      freezeRow: 1,
      colWidths: [24, 14, 14, 12, 15]
    },
    {
      name: s.sheetItems.slice(0, 31),
      headers: [s.colChapter, s.colCode, s.colSummary, s.colUnit, s.colQuantity, s.colLer, s.colVolume, s.colWeight, s.colCost],
      rows: itemRows,
      freezeRow: 1,
      colWidths: [12, 14, 40, 8, 12, 12, 13, 13, 15]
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
