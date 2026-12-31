import type { BudgetAmounts } from './amounts';
import { leavesOf } from './costLinks';
import { lineValue, roundTo } from './measurement';
import { titleOf } from './budgetRows';
import {
  conceptOf,
  DEFAULT_DECIMALS,
  type Budget,
  type BudgetDecimals,
  type BudgetItem,
  type Concept,
  type LineDims,
  type MeasurementLine
} from './types';

/** Physical quantity measured by a rule. Never invents undeclared area/length/weight. */
export type RuleMeasure = 'volume' | 'area' | 'length' | 'weight' | 'count';

export const RULE_MEASURES: readonly RuleMeasure[] = ['volume', 'area', 'length', 'weight', 'count'];

export type RuleExclusionReason =
  | 'open-mesh'
  | 'no-geometry'
  | 'no-usable-area'
  | 'no-usable-length'
  | 'no-weight'
  | 'non-positive';

export interface BudgetRuleFilter {
  /** Comma-separated IFC classes (e.g. `IfcWall, IfcWallStandardCase`), case-insensitive. */
  ifcClass?: string;
  /** Substring match against `typeObject.name`, `ObjectType`, or `PredefinedType`, case-insensitive. */
  elementType?: string;
  /** Substring match against element material names/layers/constituents, case-insensitive. */
  material?: string;
  /** Substring match against spatial storey name, case-insensitive. */
  storey?: string;
  /** Property name (`Prop` or `PsetName.Prop`), case-insensitive. */
  property?: string;
  /** Expected value of `property` (substring/exact, case-insensitive). Empty = any non-empty value. */
  propertyValue?: string;
}

export interface BudgetRule {
  id: string;
  enabled: boolean;
  name?: string;
  filter: BudgetRuleFilter;
  /** Target chapter code (e.g. `01`). */
  chapterCode: string;
  /** Target chapter title (e.g. `Cimentación`). */
  chapterName: string;
  /** Target item code (e.g. `01.01`). */
  itemCode: string;
  /** Item unit (defaults to canonical unit of `measure`). */
  unit: string;
  /** Item summary text. */
  summary: string;
  /** Unit price (overridden by `sourceBudget` if `fromBc3Concept` is set and found). */
  price: number;
  /** Optional concept key in an open BC3 budget that supplies price, summary, text, and breakdown. */
  fromBc3Concept?: string;
  measure: RuleMeasure;
  /** Optional multiplier (e.g. `2` for both faces of a wall, or `1.05` for waste). Default `1`. */
  factor?: number;
}

export interface BudgetRuleSet {
  version: 1;
  name: string;
  rules: BudgetRule[];
}

/** Pre-measured element data supplied from the 3D kernel (domain stays independent of UI/kernel). */
export interface RuleElementInput {
  modelId: string;
  modelName: string;
  expressId: number;
  globalId: string;
  ifcClass: string;
  name: string;
  storey: string;
  elementType: string;
  material: string;
  /** Flattened properties keyed by `PsetName.PropName` AND `PropName` (lowercase keys recommended, normalized on match). */
  properties: Readonly<Record<string, string>>;
  /** Closed-mesh or IFC-declared volume in m³; omit for open-mesh or no-geometry. */
  volume?: number;
  qaStatus: 'ok' | 'mesh-only' | 'divergence' | 'rejected' | 'open-mesh' | 'no-geometry';
  usableArea?: number;
  usableLength?: number;
  usableWeight?: number;
}

export interface RuleUnmeasurableEntry {
  ruleId: string;
  ruleLabel: string;
  itemCode: string;
  element: RuleElementInput;
  measure: RuleMeasure;
  reason: RuleExclusionReason;
}

export interface RuleMultiMatchEntry {
  element: RuleElementInput;
  ruleIds: string[];
  itemCodes: string[];
}

export interface RuleEvalSummary {
  ruleId: string;
  chapterCode: string;
  itemCode: string;
  summary: string;
  unit: string;
  measure: RuleMeasure;
  factor: number;
  price: number;
  matchedCount: number;
  measuredCount: number;
  unmeasurableCount: number;
  measuredQuantity: number;
  quantity: number;
  amount: number;
  fromBc3: boolean;
  elements: RuleElementInput[];
}

export interface RuleEvaluationOptions {
  title?: string;
  rootCode?: string;
  owner?: string;
  date?: string;
  currency?: string;
  /** Open BC3 budget supplying prices, long texts, and breakdowns when a rule references a concept. */
  sourceBudget?: Budget | null;
}

export interface RuleEvaluationResult {
  budget: Budget;
  perRule: RuleEvalSummary[];
  /** Elements that did not match any enabled rule. */
  unmatched: RuleElementInput[];
  /** Matched elements that could not be measured (never invented). */
  unmeasurable: RuleUnmeasurableEntry[];
  /** Elements matched by two or more enabled rules (e.g. blockwork + plaster on the same wall). */
  multiRule: RuleMultiMatchEntry[];
  /** Elements skipped because their GlobalId also appeared in a later open model. */
  duplicateGuidCount: number;
  /** Total unique elements considered (after GUID deduplication across models). */
  consideredCount: number;
}

export type RuleDiffStatus = 'changed' | 'added' | 'removed' | 'unchanged';

export interface RuleDiffRow {
  status: RuleDiffStatus;
  itemId: string;
  chapterCode: string;
  chapterName: string;
  code: string;
  unit: string;
  summary: string;
  oldQuantity: number;
  newQuantity: number;
  quantityDelta: number;
  unitPrice: number;
  oldAmount: number;
  newAmount: number;
  amountDelta: number;
  /** Number of hand-written lines (without GUID) preserved on this item. */
  manualLinesKept: number;
  /** Number of model-linked lines replaced/added. */
  modelLinesCount: number;
}

export interface RuleUpdateDiff {
  rows: RuleDiffRow[];
  changedCount: number;
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  manualItemsPreserved: number;
  oldPem: number;
  newPem: number;
  pemDelta: number;
}

export const UNIT_BY_RULE_MEASURE: Readonly<Record<RuleMeasure, string>> = {
  volume: 'm3',
  area: 'm2',
  length: 'm',
  weight: 'kg',
  count: 'u'
};

const MIN_DECIMALS = 3;
const MAX_DECIMALS = 6;

function decimalsFor(values: Iterable<number>): BudgetDecimals {
  let smallest = 1;
  for (const v of values) if (v > 0 && v < smallest) smallest = v;
  const needed = Math.ceil(-Math.log10(smallest)) + 1;
  const decimals = Math.min(MAX_DECIMALS, Math.max(MIN_DECIMALS, needed));
  return {
    ...DEFAULT_DECIMALS,
    units: 2,
    dimensions: decimals,
    quantity: decimals,
    lineQuantity: decimals
  };
}

function todayDdMmYyyy(): string {
  const now = new Date();
  return (
    String(now.getUTCDate()).padStart(2, '0') +
    String(now.getUTCMonth() + 1).padStart(2, '0') +
    String(now.getUTCFullYear())
  );
}

function sanitizeCode(raw: string, fallback: string, maxLen = 20): string {
  const cleaned = raw
    .trim()
    .replace(/#+$/g, '')
    .replace(/[~|\\/\s]+/g, '_');
  return cleaned.slice(0, maxLen) || fallback;
}

/** Measures one element according to `measure` without ever inventing undeclared quantities. */
function measureElement(
  el: RuleElementInput,
  measure: RuleMeasure
): { ok: true; value: number } | { ok: false; reason: RuleExclusionReason } {
  switch (measure) {
    case 'count':
      return { ok: true, value: 1 };
    case 'volume':
      if (el.qaStatus === 'open-mesh') return { ok: false, reason: 'open-mesh' };
      if (el.qaStatus === 'no-geometry') return { ok: false, reason: 'no-geometry' };
      if (el.volume === undefined || !Number.isFinite(el.volume) || el.volume <= 0) {
        return { ok: false, reason: 'non-positive' };
      }
      return { ok: true, value: el.volume };
    case 'area':
      if (el.usableArea === undefined) return { ok: false, reason: 'no-usable-area' };
      if (!Number.isFinite(el.usableArea) || el.usableArea <= 0) return { ok: false, reason: 'non-positive' };
      return { ok: true, value: el.usableArea };
    case 'length':
      if (el.usableLength === undefined) return { ok: false, reason: 'no-usable-length' };
      if (!Number.isFinite(el.usableLength) || el.usableLength <= 0) return { ok: false, reason: 'non-positive' };
      return { ok: true, value: el.usableLength };
    case 'weight':
      if (el.usableWeight === undefined) return { ok: false, reason: 'no-weight' };
      if (!Number.isFinite(el.usableWeight) || el.usableWeight <= 0) return { ok: false, reason: 'non-positive' };
      return { ok: true, value: el.usableWeight };
  }
}

interface CompiledFilter {
  classes: string[] | null;
  elementType: string | null;
  material: string | null;
  storey: string | null;
  property: string | null;
  propertyValue: string | null;
}

function compileFilter(filter: BudgetRuleFilter): CompiledFilter {
  const classesRaw = (filter.ifcClass ?? '')
    .split(/[,;|]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const norm = (s: string | undefined) => {
    const t = (s ?? '').trim().toLowerCase();
    return t || null;
  };
  return {
    classes: classesRaw.length > 0 ? classesRaw : null,
    elementType: norm(filter.elementType),
    material: norm(filter.material),
    storey: norm(filter.storey),
    property: norm(filter.property),
    propertyValue: norm(filter.propertyValue)
  };
}

interface NormalizedElement {
  raw: RuleElementInput;
  cls: string;
  type: string;
  material: string;
  storey: string;
  propsLower: Array<[string, string]>;
}

function normalizeElements(elements: readonly RuleElementInput[]): {
  items: NormalizedElement[];
  duplicateGuidCount: number;
} {
  // Deduplicate by (modelId, expressId), and when the same GlobalId appears in two open models,
  // keep the last open model's element (matching qtoBudget.ts & budgetTools.ts).
  const lastModelByGuid = new Map<string, string>();
  for (const el of elements) {
    const g = el.globalId.trim();
    if (g) lastModelByGuid.set(g, el.modelId);
  }

  const seenElem = new Set<string>();
  const seenGuid = new Set<string>();
  const items: NormalizedElement[] = [];
  let duplicateGuidCount = 0;

  for (const el of elements) {
    const elemKey = `${el.modelId}:${el.expressId}`;
    if (seenElem.has(elemKey)) continue;
    seenElem.add(elemKey);

    const g = el.globalId.trim();
    if (g) {
      if (lastModelByGuid.get(g) !== el.modelId || seenGuid.has(g)) {
        duplicateGuidCount++;
        continue;
      }
      seenGuid.add(g);
    }

    const propsLower: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(el.properties)) {
      propsLower.push([k.toLowerCase(), v.toLowerCase()]);
    }
    items.push({
      raw: el,
      cls: el.ifcClass.trim().toLowerCase(),
      type: el.elementType.trim().toLowerCase(),
      material: el.material.trim().toLowerCase(),
      storey: el.storey.trim().toLowerCase(),
      propsLower
    });
  }

  return { items, duplicateGuidCount };
}

function elementMatchesFilter(el: NormalizedElement, cf: CompiledFilter): boolean {
  if (cf.classes && !cf.classes.includes(el.cls)) return false;
  if (cf.elementType && !el.type.includes(cf.elementType)) return false;
  if (cf.material && !el.material.includes(cf.material)) return false;
  if (cf.storey && !el.storey.includes(cf.storey)) return false;
  if (cf.property) {
    let found = false;
    const exactDot = cf.property.includes('.');
    for (let i = 0; i < el.propsLower.length; i++) {
      const [k, v] = el.propsLower[i];
      const keyMatch = exactDot ? k === cf.property : k === cf.property || k.endsWith(`.${cf.property}`);
      if (!keyMatch) continue;
      if (cf.propertyValue === null) {
        if (v !== '') {
          found = true;
          break;
        }
      } else if (v === cf.propertyValue || v.includes(cf.propertyValue)) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

/** Recursively copies a concept and all concepts referenced by its breakdown from `source` into `target`. */
function copyConceptWithBreakdown(
  source: Budget,
  key: string,
  target: Record<string, Concept>,
  overrideCode?: string
): Concept | null {
  const src = conceptOf(source, key);
  if (!src) return null;
  const destKey = overrideCode ?? key;
  const visited = new Set<string>();
  const copySub = (k: string) => {
    if (visited.has(k) || Object.hasOwn(target, k)) return;
    visited.add(k);
    const c = conceptOf(source, k);
    if (!c) return;
    target[k] = {
      ...c,
      prices: [...c.prices],
      ...(c.dates ? { dates: [...c.dates] } : {}),
      ...(c.aliases ? { aliases: [...c.aliases] } : {}),
      breakdown: c.breakdown.map((b) => ({
        ...b,
        ...(b.percentCodes ? { percentCodes: [...b.percentCodes] } : {})
      }))
    };
    for (const b of c.breakdown) copySub(b.code);
  };
  for (const b of src.breakdown) copySub(b.code);
  const copied: Concept = {
    ...src,
    code: destKey,
    prices: [...src.prices],
    ...(src.dates ? { dates: [...src.dates] } : {}),
    ...(src.aliases ? { aliases: [...src.aliases] } : {}),
    breakdown: src.breakdown.map((b) => ({
      ...b,
      ...(b.percentCodes ? { percentCodes: [...b.percentCodes] } : {})
    }))
  };
  target[destKey] = copied;
  return copied;
}

/**
 * Evaluates user-defined takeoff rules against model elements and builds a standard FIEBDC-3
 * `Budget` with one GUID per measurement line (ready for `writeBc3` -> `budgetStore.open`)
 * plus complete diagnostics (per-rule totals, unmatched, unmeasurable + reasons, multi-rule overlaps).
 */
export function evaluateBudgetRules(
  elements: readonly RuleElementInput[],
  rules: readonly BudgetRule[],
  options: RuleEvaluationOptions = {}
): RuleEvaluationResult {
  const enabledRules = rules.filter((r) => r.enabled);
  const { items: normElements, duplicateGuidCount } = normalizeElements(elements);
  const compiled = enabledRules.map((rule) => ({ rule, filter: compileFilter(rule.filter) }));

  // First pass: match elements to rules and gather raw positive measured values to choose decimals.
  const matchedByRule: Array<{
    rule: BudgetRule;
    matched: RuleElementInput[];
    measured: Array<{ el: RuleElementInput; value: number }>;
    unmeasurable: RuleUnmeasurableEntry[];
  }> = compiled.map(({ rule }) => ({ rule, matched: [], measured: [], unmeasurable: [] }));

  const ruleHitsByElemIdx: Array<{ ruleIds: string[]; itemCodes: string[] }> = normElements.map(() => ({
    ruleIds: [],
    itemCodes: []
  }));

  const rawValues: number[] = [];

  for (let ei = 0; ei < normElements.length; ei++) {
    const nel = normElements[ei];
    for (let ri = 0; ri < compiled.length; ri++) {
      const { rule, filter } = compiled[ri];
      if (!elementMatchesFilter(nel, filter)) continue;
      const bucket = matchedByRule[ri];
      bucket.matched.push(nel.raw);
      ruleHitsByElemIdx[ei].ruleIds.push(rule.id);
      ruleHitsByElemIdx[ei].itemCodes.push(rule.itemCode);

      const m = measureElement(nel.raw, rule.measure);
      if (m.ok) {
        bucket.measured.push({ el: nel.raw, value: m.value });
        rawValues.push(m.value);
      } else {
        bucket.unmeasurable.push({
          ruleId: rule.id,
          ruleLabel: rule.name || rule.summary || rule.itemCode,
          itemCode: rule.itemCode,
          element: nel.raw,
          measure: rule.measure,
          reason: m.reason
        });
      }
    }
  }

  const decimals = decimalsFor(rawValues);
  const date = options.date || todayDdMmYyyy();
  const rootCodeClean = sanitizeCode(options.rootCode || 'OBRA', 'OBRA', 18);
  const resolvedTitle = (options.title ?? '').trim() || normElements[0]?.raw.modelName || 'Presupuesto BIM';
  const currency = options.sourceBudget?.currency || options.currency || 'EUR';

  const concepts: Record<string, Concept> = {};
  const bimFileSet = new Set<string>();
  const unmeasurable: RuleUnmeasurableEntry[] = [];
  const perRule: RuleEvalSummary[] = [];

  interface ChapterAcc {
    code: string;
    name: string;
    itemsByCode: Map<string, BudgetItem>;
    orderedItems: BudgetItem[];
  }
  const chaptersByCode = new Map<string, ChapterAcc>();
  const orderedChapters: ChapterAcc[] = [];

  const ensureChapter = (code: string, name: string): ChapterAcc => {
    let ch = chaptersByCode.get(code);
    if (!ch) {
      ch = { code, name: name || code, itemsByCode: new Map(), orderedItems: [] };
      chaptersByCode.set(code, ch);
      orderedChapters.push(ch);
    }
    return ch;
  };

  for (const bucket of matchedByRule) {
    const { rule } = bucket;
    const chCode = sanitizeCode(rule.chapterCode || '01', '01', 18);
    const itCode = sanitizeCode(rule.itemCode || rule.id, 'P01', 20);
    const factor =
      typeof rule.factor === 'number' && Number.isFinite(rule.factor) && rule.factor > 0
        ? rule.factor
        : 1;

    // Resolve concept from open BC3 if referenced, otherwise create fresh concept.
    let fromBc3 = false;
    let unit = (rule.unit || UNIT_BY_RULE_MEASURE[rule.measure]).trim() || UNIT_BY_RULE_MEASURE[rule.measure];
    let summary = (rule.summary || itCode).trim();
    let price = Number.isFinite(rule.price) ? rule.price : 0;

    if (rule.fromBc3Concept && options.sourceBudget) {
      const copied = copyConceptWithBreakdown(options.sourceBudget, rule.fromBc3Concept, concepts, itCode);
      if (copied) {
        fromBc3 = true;
        if (!rule.unit && copied.unit) unit = copied.unit;
        if (!rule.summary && copied.summary) summary = copied.summary;
        if (copied.prices[0] !== undefined && Number.isFinite(copied.prices[0])) {
          price = copied.prices[0];
        }
      }
    }

    const lines: MeasurementLine[] = [];
    const includedEls: RuleElementInput[] = [];
    // Guard against duplicate elements inside the same rule.
    const seenInRule = new Set<string>();

    for (const u of bucket.unmeasurable) unmeasurable.push(u);

    for (const { el, value } of bucket.measured) {
      const elKey = el.globalId.trim() || `${el.modelId}:${el.expressId}`;
      if (seenInRule.has(elKey)) continue;
      seenInRule.add(elKey);

      const rounded = roundTo(value, decimals.dimensions);
      if (rounded <= 0) {
        unmeasurable.push({
          ruleId: rule.id,
          ruleLabel: rule.name || rule.summary || rule.itemCode,
          itemCode: itCode,
          element: el,
          measure: rule.measure,
          reason: 'non-positive'
        });
        continue;
      }

      if (el.modelName.trim()) bimFileSet.add(el.modelName.trim());
      const guid = el.globalId.trim();
      const dims: LineDims =
        rule.measure === 'count' ? [1, null, null, null] : [1, rounded, null, null];

      lines.push({
        kind: 'normal',
        comment: el.name.trim() || `${el.ifcClass} ${el.expressId}`,
        guids: guid ? [guid] : [],
        dims
      });
      includedEls.push(el);
    }

    const rawMeasured = lines.reduce(
      (sum, l) => sum + roundTo(lineValue(l) ?? 0, decimals.lineQuantity),
      0
    );
    const measuredQty = roundTo(rawMeasured, decimals.quantity);
    const finalQty = factor !== 1 ? roundTo(measuredQty * factor, decimals.quantity) : measuredQty;
    const itemAmt = roundTo(finalQty * price, decimals.amount);

    perRule.push({
      ruleId: rule.id,
      chapterCode: chCode,
      itemCode: itCode,
      summary,
      unit,
      measure: rule.measure,
      factor,
      price,
      matchedCount: bucket.matched.length,
      measuredCount: lines.length,
      unmeasurableCount: bucket.matched.length - lines.length,
      measuredQuantity: measuredQty,
      quantity: finalQty,
      amount: itemAmt,
      fromBc3,
      elements: includedEls
    });

    if (lines.length === 0) continue;

    const ch = ensureChapter(chCode, rule.chapterName || chCode);
    if (!Object.hasOwn(concepts, itCode)) {
      concepts[itCode] = {
        code: itCode,
        unit,
        summary,
        prices: [price],
        dates: [date],
        type: '0',
        breakdown: []
      };
    }

    const existingItem = ch.itemsByCode.get(itCode);
    if (existingItem) {
      // Two rules targeting the same chapter+code merge their non-duplicate element lines.
      const existingGuids = new Set(existingItem.lines.flatMap((l) => l.guids));
      for (const l of lines) {
        if (l.guids.length > 0 && l.guids.every((g) => existingGuids.has(g))) continue;
        existingItem.lines.push(l);
        for (const g of l.guids) existingGuids.add(g);
      }
      const mergedMeasured = roundTo(
        existingItem.lines.reduce((s, l) => s + roundTo(lineValue(l) ?? 0, decimals.lineQuantity), 0),
        decimals.quantity
      );
      const effFactor = existingItem.factor ?? 1;
      existingItem.quantity = effFactor !== 1 ? roundTo(mergedMeasured * effFactor, decimals.quantity) : mergedMeasured;
      if (effFactor !== 1) existingItem.measured = mergedMeasured;
    } else {
      const budgetItem: BudgetItem = {
        id: `${chCode}/${itCode}`,
        concept: itCode,
        code: itCode,
        chapter: false,
        children: [],
        quantity: finalQty,
        ...(factor !== 1 ? { factor, measured: measuredQty } : {}),
        lines
      };
      ch.itemsByCode.set(itCode, budgetItem);
      ch.orderedItems.push(budgetItem);
    }
  }

  const rootChildren: BudgetItem[] = [];
  for (const ch of orderedChapters) {
    if (ch.orderedItems.length === 0) continue;
    concepts[ch.code] = {
      code: ch.code,
      unit: '',
      summary: ch.name,
      prices: [0],
      dates: [date],
      type: '0',
      chapter: true,
      breakdown: []
    };
    rootChildren.push({
      id: ch.code,
      concept: ch.code,
      code: ch.code,
      chapter: true,
      children: ch.orderedItems,
      quantity: 1,
      lines: []
    });
  }

  concepts[rootCodeClean] = {
    code: rootCodeClean,
    unit: '',
    summary: resolvedTitle,
    prices: [0],
    dates: [date],
    type: '0',
    chapter: true,
    breakdown: []
  };

  const budget: Budget = {
    kind: 'budget',
    header: {
      owner: options.owner || options.sourceBudget?.header.owner || 'VisorGuBIMGal',
      version: 'FIEBDC-3/2024',
      date,
      program: 'VisorGuBIMGal',
      title: resolvedTitle,
      priceLabels: [],
      comment: resolvedTitle,
      baseUrl: ''
    },
    currency,
    root: {
      id: '',
      concept: rootCodeClean,
      code: rootCodeClean,
      chapter: true,
      children: rootChildren,
      quantity: 1,
      lines: []
    },
    concepts,
    rates: options.sourceBudget
      ? { ...options.sourceBudget.rates }
      : { indirect: 0, overhead: 0, profit: 0, discount: 0, vat: 0 },
    decimals,
    bimFiles: [...bimFileSet].sort(),
    rawRecords: []
  };

  const unmatched: RuleElementInput[] = [];
  const multiRule: RuleMultiMatchEntry[] = [];
  for (let ei = 0; ei < normElements.length; ei++) {
    const hits = ruleHitsByElemIdx[ei];
    if (hits.ruleIds.length === 0) {
      unmatched.push(normElements[ei].raw);
    } else if (hits.ruleIds.length >= 2) {
      multiRule.push({
        element: normElements[ei].raw,
        ruleIds: hits.ruleIds,
        itemCodes: hits.itemCodes
      });
    }
  }

  return {
    budget,
    perRule,
    unmatched,
    unmeasurable,
    multiRule,
    duplicateGuidCount,
    consideredCount: normElements.length
  };
}

/**
 * Compares a newly evaluated rule budget against an existing budget so the user can inspect
 * item-by-item what changes, what is new, and what disappears BEFORE applying the update.
 * Preserves existing prices, texts, breakdowns, and hand-written (non-GUID) lines.
 */
export function diffBudgetWithRules(
  existingBudget: Budget,
  existingAmounts: BudgetAmounts,
  evalResult: RuleEvaluationResult
): RuleUpdateDiff {
  const newBudget = evalResult.budget;
  const qtyDec = Math.max(Math.abs(existingBudget.decimals.quantity), Math.abs(newBudget.decimals.quantity));
  const amtDec = Math.abs(existingBudget.decimals.amount);

  const existingLeaves = leavesOf(existingBudget.root);
  const existingById = new Map<string, BudgetItem>(existingLeaves.map((it) => [it.id, it]));
  const existingByCode = new Map<string, BudgetItem[]>();
  for (const it of existingLeaves) {
    const list = existingByCode.get(it.code);
    if (list) list.push(it);
    else existingByCode.set(it.code, [it]);
  }

  const chapterNameByItemId = new Map<string, { code: string; name: string }>();
  const indexChapters = (node: BudgetItem, chCode: string, chName: string) => {
    if (node.chapter) {
      const nextCode = node === existingBudget.root ? chCode : node.code;
      const nextName = node === existingBudget.root ? chName : (titleOf(existingBudget, node.concept) || node.code);
      for (const c of node.children) indexChapters(c, nextCode, nextName);
    } else {
      chapterNameByItemId.set(node.id, { code: chCode, name: chName });
    }
  };
  indexChapters(existingBudget.root, existingBudget.root.code, titleOf(existingBudget, existingBudget.root.concept));

  const newLeaves = leavesOf(newBudget.root);
  const matchedExistingIds = new Set<string>();
  const rows: RuleDiffRow[] = [];

  for (const newItem of newLeaves) {
    const newChCode = newItem.id.split('/')[0] ?? '';
    const newChName = titleOf(newBudget, newChCode) || newChCode;
    const newConcept = conceptOf(newBudget, newItem.concept);

    // Match existing item by exact id first, else by unique code.
    let oldItem = existingById.get(newItem.id);
    if (!oldItem) {
      const byCode = existingByCode.get(newItem.code) ?? [];
      if (byCode.length === 1) oldItem = byCode[0];
    }

    if (oldItem) {
      matchedExistingIds.add(oldItem.id);
      const manualLines = oldItem.lines.filter((l) => l.guids.length === 0);
      const manualQty = manualLines.reduce((s, l) => s + roundTo(lineValue(l) ?? 0, qtyDec), 0);
      const modelMeasured = newItem.measured ?? newItem.quantity;
      const combinedMeasured = roundTo(manualQty + modelMeasured, qtyDec);
      const factor = oldItem.factor ?? newItem.factor ?? 1;
      const newQty = factor !== 1 ? roundTo(combinedMeasured * factor, qtyDec) : combinedMeasured;
      const oldQty = oldItem.quantity;
      const unitPrice = existingAmounts.items.get(oldItem.id)?.price ?? (newConcept?.prices[0] ?? 0);
      const oldAmt = existingAmounts.items.get(oldItem.id)?.amount ?? roundTo(oldQty * unitPrice, amtDec);
      const newAmt = roundTo(newQty * unitPrice, amtDec);
      const qtyDelta = roundTo(newQty - oldQty, qtyDec);
      const status: RuleDiffStatus = Math.abs(qtyDelta) <= 10 ** -qtyDec ? 'unchanged' : 'changed';
      const oldCh = chapterNameByItemId.get(oldItem.id);

      rows.push({
        status,
        itemId: oldItem.id,
        chapterCode: oldCh?.code ?? newChCode,
        chapterName: oldCh?.name ?? newChName,
        code: oldItem.code,
        unit: conceptOf(existingBudget, oldItem.concept)?.unit || newConcept?.unit || '',
        summary: titleOf(existingBudget, oldItem.concept) || newConcept?.summary || oldItem.code,
        oldQuantity: oldQty,
        newQuantity: newQty,
        quantityDelta: qtyDelta,
        unitPrice,
        oldAmount: oldAmt,
        newAmount: newAmt,
        amountDelta: roundTo(newAmt - oldAmt, amtDec),
        manualLinesKept: manualLines.length,
        modelLinesCount: newItem.lines.length
      });
    } else {
      const unitPrice = newConcept?.prices[0] ?? 0;
      const newAmt = roundTo(newItem.quantity * unitPrice, amtDec);
      rows.push({
        status: 'added',
        itemId: newItem.id,
        chapterCode: newChCode,
        chapterName: newChName,
        code: newItem.code,
        unit: newConcept?.unit ?? '',
        summary: newConcept?.summary || newItem.code,
        oldQuantity: 0,
        newQuantity: newItem.quantity,
        quantityDelta: newItem.quantity,
        unitPrice,
        oldAmount: 0,
        newAmount: newAmt,
        amountDelta: newAmt,
        manualLinesKept: 0,
        modelLinesCount: newItem.lines.length
      });
    }
  }

  // Existing items not produced by rules now:
  // - If an existing item had GUID lines (came from model), its elements disappeared -> status 'removed' (unless it also has manual lines, then 'changed' down to manual lines!).
  // - If an existing item had ONLY manual lines (no GUIDs at all), it is untouched and counted in `manualItemsPreserved`.
  let manualItemsPreserved = 0;
  for (const oldItem of existingLeaves) {
    if (matchedExistingIds.has(oldItem.id)) continue;
    const hasGuidLines = oldItem.lines.some((l) => l.guids.length > 0);
    if (!hasGuidLines) {
      manualItemsPreserved++;
      continue;
    }
    const manualLines = oldItem.lines.filter((l) => l.guids.length === 0);
    const manualQty = manualLines.reduce((s, l) => s + roundTo(lineValue(l) ?? 0, qtyDec), 0);
    const factor = oldItem.factor ?? 1;
    const newQty = manualLines.length > 0 ? roundTo(manualQty * factor, qtyDec) : 0;
    const unitPrice = existingAmounts.items.get(oldItem.id)?.price ?? 0;
    const oldAmt = existingAmounts.items.get(oldItem.id)?.amount ?? 0;
    const newAmt = roundTo(newQty * unitPrice, amtDec);
    const ch = chapterNameByItemId.get(oldItem.id);

    rows.push({
      status: manualLines.length > 0 ? 'changed' : 'removed',
      itemId: oldItem.id,
      chapterCode: ch?.code ?? '',
      chapterName: ch?.name ?? '',
      code: oldItem.code,
      unit: conceptOf(existingBudget, oldItem.concept)?.unit ?? '',
      summary: titleOf(existingBudget, oldItem.concept) || oldItem.code,
      oldQuantity: oldItem.quantity,
      newQuantity: newQty,
      quantityDelta: roundTo(newQty - oldItem.quantity, qtyDec),
      unitPrice,
      oldAmount: oldAmt,
      newAmount: newAmt,
      amountDelta: roundTo(newAmt - oldAmt, amtDec),
      manualLinesKept: manualLines.length,
      modelLinesCount: 0
    });
  }

  let changedCount = 0;
  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;
  let deltaSum = 0;
  for (const r of rows) {
    if (r.status === 'changed') changedCount++;
    else if (r.status === 'added') addedCount++;
    else if (r.status === 'removed') removedCount++;
    else unchangedCount++;
    deltaSum += r.amountDelta;
  }

  const oldPem = existingAmounts.pem;
  const pemDelta = roundTo(deltaSum, amtDec);
  const newPem = roundTo(oldPem + pemDelta, amtDec);

  return {
    rows,
    changedCount,
    addedCount,
    removedCount,
    unchangedCount,
    manualItemsPreserved,
    oldPem,
    newPem,
    pemDelta
  };
}

/**
 * Applies a rule evaluation update to `existingBudget`, returning a brand-new `Budget` that:
 * - Updates model-linked measurement lines for changed items while keeping hand-written (non-GUID) lines,
 * - Keeps all existing prices, breakdowns, long texts, `~K` rates, and `rawRecords`,
 * - Adds new items from rules into their target chapters,
 * - Removes model-only items whose elements disappeared (unless `keepRemoved` is true),
 * - Leaves purely hand-written items completely untouched.
 */
export function applyRuleUpdate(
  existingBudget: Budget,
  evalResult: RuleEvaluationResult,
  options?: { keepRemoved?: boolean }
): Budget {
  const newBudget = evalResult.budget;
  const decimals: BudgetDecimals = {
    ...existingBudget.decimals,
    dimensions: Math.max(Math.abs(existingBudget.decimals.dimensions), Math.abs(newBudget.decimals.dimensions)),
    quantity: Math.max(Math.abs(existingBudget.decimals.quantity), Math.abs(newBudget.decimals.quantity)),
    lineQuantity: Math.max(Math.abs(existingBudget.decimals.lineQuantity), Math.abs(newBudget.decimals.lineQuantity))
  };

  // Clone concepts from existing budget (preserving prices, texts, breakdowns).
  const concepts: Record<string, Concept> = {};
  for (const key of Object.keys(existingBudget.concepts)) {
    const c = conceptOf(existingBudget, key)!;
    concepts[key] = {
      ...c,
      prices: [...c.prices],
      ...(c.dates ? { dates: [...c.dates] } : {}),
      ...(c.aliases ? { aliases: [...c.aliases] } : {}),
      breakdown: c.breakdown.map((b) => ({
        ...b,
        ...(b.percentCodes ? { percentCodes: [...b.percentCodes] } : {})
      }))
    };
  }

  const newLeaves = leavesOf(newBudget.root);
  const newById = new Map<string, BudgetItem>(newLeaves.map((it) => [it.id, it]));
  const newByCode = new Map<string, BudgetItem[]>();
  for (const it of newLeaves) {
    const list = newByCode.get(it.code);
    if (list) list.push(it);
    else newByCode.set(it.code, [it]);
  }
  const consumedNewIds = new Set<string>();

  const updateTree = (node: BudgetItem): BudgetItem | null => {
    if (node.chapter) {
      const nextChildren: BudgetItem[] = [];
      for (const ch of node.children) {
        const updated = updateTree(ch);
        if (updated) nextChildren.push(updated);
      }
      return { ...node, children: nextChildren };
    }

    let match = newById.get(node.id);
    if (!match) {
      const byCode = newByCode.get(node.code) ?? [];
      if (byCode.length === 1 && !consumedNewIds.has(byCode[0].id)) match = byCode[0];
    }

    const manualLines = node.lines.filter((l) => l.guids.length === 0).map((l) => ({ ...l, guids: [...l.guids], dims: [...l.dims] as LineDims }));
    const hadGuidLines = node.lines.some((l) => l.guids.length > 0);

    if (match) {
      consumedNewIds.add(match.id);
      const modelLines = match.lines.map((l) => ({ ...l, guids: [...l.guids], dims: [...l.dims] as LineDims }));
      const combinedLines = [...manualLines, ...modelLines];
      const combinedMeasured = roundTo(
        combinedLines.reduce((s, l) => s + roundTo(lineValue(l) ?? 0, decimals.lineQuantity), 0),
        decimals.quantity
      );
      const factor = node.factor ?? match.factor;
      const effFactor = factor ?? 1;
      const quantity = effFactor !== 1 ? roundTo(combinedMeasured * effFactor, decimals.quantity) : combinedMeasured;
      return {
        ...node,
        quantity,
        ...(effFactor !== 1 ? { factor: effFactor, measured: combinedMeasured } : { factor: undefined, measured: undefined }),
        lines: combinedLines
      };
    }

    if (!hadGuidLines) {
      // Purely hand-written item: preserve untouched.
      return { ...node, lines: manualLines };
    }

    // Model item disappeared: keep manual lines if any, else drop unless keepRemoved.
    if (manualLines.length > 0) {
      const measured = roundTo(
        manualLines.reduce((s, l) => s + roundTo(lineValue(l) ?? 0, decimals.lineQuantity), 0),
        decimals.quantity
      );
      const effFactor = node.factor ?? 1;
      return {
        ...node,
        quantity: effFactor !== 1 ? roundTo(measured * effFactor, decimals.quantity) : measured,
        ...(effFactor !== 1 ? { factor: effFactor, measured } : {}),
        lines: manualLines
      };
    }
    if (options?.keepRemoved) {
      return { ...node, quantity: 0, measured: undefined, lines: [] };
    }
    return null;
  };

  const nextRoot = updateTree(existingBudget.root)!;

  // Append newly added items from rules into matching or new top-level chapters.
  const topByCode = new Map<string, BudgetItem>(nextRoot.children.filter((c) => c.chapter).map((c) => [c.code, c]));
  for (const newCh of newBudget.root.children) {
    for (const newItem of newCh.children) {
      if (consumedNewIds.has(newItem.id)) continue;
      copyConceptWithBreakdown(newBudget, newItem.concept, concepts);
      let targetCh = topByCode.get(newCh.code);
      if (!targetCh) {
        copyConceptWithBreakdown(newBudget, newCh.concept, concepts);
        targetCh = {
          id: newCh.code,
          concept: newCh.concept,
          code: newCh.code,
          chapter: true,
          children: [],
          quantity: 1,
          lines: []
        };
        nextRoot.children.push(targetCh);
        topByCode.set(newCh.code, targetCh);
      }
      targetCh.children.push({
        ...newItem,
        id: `${targetCh.id}/${newItem.code}`,
        lines: newItem.lines.map((l) => ({ ...l, guids: [...l.guids], dims: [...l.dims] as LineDims }))
      });
    }
  }

  const bimFiles = [...new Set([...existingBudget.bimFiles, ...newBudget.bimFiles])].sort();
  return {
    ...existingBudget,
    root: nextRoot,
    concepts,
    decimals,
    bimFiles,
    rawRecords: [...existingBudget.rawRecords]
  };
}

/** Serializes a rule set to formatted portable JSON. */
export function serializeRuleSet(ruleSet: BudgetRuleSet): string {
  return JSON.stringify(ruleSet, null, 2);
}

/** Parses and validates a JSON rule set file; returns null when the JSON is not a valid rule set. */
export function parseRuleSetJson(text: string): BudgetRuleSet | null {
  try {
    const raw = JSON.parse(text) as Partial<BudgetRuleSet> | null;
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.rules)) return null;
    const rules: BudgetRule[] = [];
    for (let i = 0; i < raw.rules.length; i++) {
      const r = raw.rules[i] as Partial<BudgetRule> | null;
      if (!r || typeof r !== 'object') continue;
      const measure: RuleMeasure = RULE_MEASURES.includes(r.measure as RuleMeasure)
        ? (r.measure as RuleMeasure)
        : 'volume';
      const filterObj = r.filter && typeof r.filter === 'object' ? r.filter : {};
      const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
      const num = (v: unknown, fb: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
      const factor = num(r.factor, 1);
      rules.push({
        id: str(r.id) || `rule-${i + 1}`,
        enabled: r.enabled !== false,
        ...(str(r.name) ? { name: str(r.name) } : {}),
        filter: {
          ...(str(filterObj.ifcClass) ? { ifcClass: str(filterObj.ifcClass) } : {}),
          ...(str(filterObj.elementType) ? { elementType: str(filterObj.elementType) } : {}),
          ...(str(filterObj.material) ? { material: str(filterObj.material) } : {}),
          ...(str(filterObj.storey) ? { storey: str(filterObj.storey) } : {}),
          ...(str(filterObj.property) ? { property: str(filterObj.property) } : {}),
          ...(str(filterObj.propertyValue) ? { propertyValue: str(filterObj.propertyValue) } : {})
        },
        chapterCode: str(r.chapterCode) || '01',
        chapterName: str(r.chapterName) || 'Capítulo 01',
        itemCode: str(r.itemCode) || `P${String(i + 1).padStart(2, '0')}`,
        unit: str(r.unit) || UNIT_BY_RULE_MEASURE[measure],
        summary: str(r.summary) || '',
        price: num(r.price, 0),
        ...(str(r.fromBc3Concept) ? { fromBc3Concept: str(r.fromBc3Concept) } : {}),
        measure,
        ...(factor !== 1 && factor > 0 ? { factor } : {})
      });
    }
    return {
      version: 1,
      name: typeof raw.name === 'string' ? raw.name : '',
      rules
    };
  } catch {
    return null;
  }
}
