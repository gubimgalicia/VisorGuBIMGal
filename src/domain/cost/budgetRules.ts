import { budgetAmounts, directCosts, priceWithIndirect, type BudgetAmounts, type PriceBasis } from './amounts';
import { encodeId, isElementId } from './bc3Read';
import { ADJUSTMENT, adjustmentConcept, isAdjustment, withPrice } from './editBudget';
import { lineValue, roundTo, withFactor } from './measurement';
import { conceptPriceInfo } from './priceBank';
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
  /** Comma-separated IFC classes, case-insensitive. `IfcWall` is also `IfcWallStandardCase`. */
  ifcClass?: string;
  /** Part of the type name. When one has exactly this name, only that one. Case-insensitive. */
  elementType?: string;
  /** Part of the material name. When one has exactly this name, only that one. Case-insensitive. */
  material?: string;
  /** Part of the storey name. When one has exactly this name, only that one. Case-insensitive. */
  storey?: string;
  /** Property name (`Prop` or `PsetName.Prop`), case-insensitive. */
  property?: string;
  /** Expected value of `property`, or part of it when none is exactly this. Empty = any non-empty value. */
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
  /** What one unit costs, with indirect costs. That of `fromBc3Concept` prevails when the open budget has it. */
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
  /** Another rule before has the same item: its price, unit and text are the ones that count. */
  sameItem: boolean;
  /** Elements that another rule has already put in the same item. They are not counted twice. */
  alreadyCounted: number;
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
  /** Those of `sourceBudget`: they say how its prices are read. */
  sourceAmounts?: Pick<BudgetAmounts, 'basis'> | null;
  /** To measure with, when it is for a budget that already has its own. */
  decimals?: BudgetDecimals;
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
  /** GlobalIds of those elements, and the files that they come from. */
  guids: ReadonlySet<string>;
  files: ReadonlySet<string>;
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

function decimalsFor(values: Iterable<number>, prices: BudgetDecimals): BudgetDecimals {
  let smallest = 1;
  for (const v of values) if (v > 0 && v < smallest) smallest = v;
  const needed = Math.ceil(-Math.log10(smallest)) + 1;
  const decimals = Math.min(MAX_DECIMALS, Math.max(MIN_DECIMALS, needed));
  return {
    ...prices,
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

const MAX_CODE = 20;

/** The codes of the new budget. Each thing has its own, whatever is asked for. */
class RuleCodes {
  private readonly taken = new Set<string>();
  private readonly given = new Map<string, string>();

  /** The same asked for twice is the same code. `kind`: a chapter and an item are not the same thing. */
  of(kind: string, asked: string, fallback: string): string {
    const name = asked.trim() || fallback;
    const key = `${kind} ${name}`;
    let code = this.given.get(key);
    if (code === undefined) {
      // A percentage sign would make it a percentage; the rest has a meaning in the file.
      const clean = name.replace(/[~|\\/#;%&\s\x00-\x1f]+/g, '_').replace(/^_+|_+$/g, '').slice(0, MAX_CODE);
      code = this.free(clean && clean !== 'NUL' ? clean : fallback);
      this.given.set(key, code);
    }
    return code;
  }

  free(base: string): string {
    let code = base;
    for (let n = 2; this.taken.has(code); n++) code = `${base.slice(0, MAX_CODE - 1 - String(n).length)}-${n}`;
    this.taken.add(code);
    return code;
  }

  has(code: string): boolean {
    return this.taken.has(code);
  }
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
  /** The names that some element has just like that. */
  exact: Set<'elementType' | 'material' | 'storey' | 'propertyValue'>;
}

/** `Muro 20 / PARTITIONING`: the names are apart. */
const namesIn = (text: string): string[] => text.split(' / ').map((name) => name.trim());

function compileFilter(filter: BudgetRuleFilter, elements: readonly NormalizedElement[]): CompiledFilter {
  const classesRaw = (filter.ifcClass ?? '')
    .split(/[,;|]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const norm = (s: string | undefined) => {
    const t = (s ?? '').trim().toLowerCase();
    return t || null;
  };
  const compiled: CompiledFilter = {
    classes: classesRaw.length > 0 ? classesRaw : null,
    elementType: norm(filter.elementType),
    material: norm(filter.material),
    storey: norm(filter.storey),
    property: norm(filter.property),
    propertyValue: norm(filter.propertyValue),
    exact: new Set()
  };
  // Asking for `Planta 1` is not asking for `Planta 10`.
  const { elementType, material, storey, propertyValue, exact } = compiled;
  for (const el of elements) {
    if (elementType && namesIn(el.type).includes(elementType)) exact.add('elementType');
    if (material && namesIn(el.material).includes(material)) exact.add('material');
    if (storey && el.storey === storey) exact.add('storey');
    if (propertyValue && valuesOf(el, compiled.property).includes(propertyValue)) exact.add('propertyValue');
  }
  return compiled;
}

/** What the element says of a property, with its set or without it. */
function valuesOf(el: NormalizedElement, property: string | null): string[] {
  if (!property) return [];
  const withSet = property.includes('.');
  return el.propsLower.filter(([k]) => k === property || (!withSet && k.endsWith(`.${property}`))).map(([, v]) => v);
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
  const { exact } = cf;
  if (cf.classes && !cf.classes.some((c) => el.cls === c || el.cls === `${c}standardcase` || el.cls === `${c}elementedcase`)) return false;
  if (cf.elementType && !(exact.has('elementType') ? namesIn(el.type).includes(cf.elementType) : el.type.includes(cf.elementType))) return false;
  if (cf.material && !(exact.has('material') ? namesIn(el.material).includes(cf.material) : el.material.includes(cf.material))) return false;
  if (cf.storey && !(exact.has('storey') ? el.storey === cf.storey : el.storey.includes(cf.storey))) return false;
  if (!cf.property) return true;
  const { propertyValue } = cf;
  return valuesOf(el, cf.property).some((v) =>
    propertyValue === null ? v !== '' : exact.has('propertyValue') ? v === propertyValue : v.includes(propertyValue)
  );
}

/** The new budget is read as the standard says, and so are its prices. */
const STANDARD: PriceBasis = { from: 'breakdown', addIndirect: true };

const amountsIn = (budget: Budget, amounts: Pick<BudgetAmounts, 'basis'> | null | undefined) => amounts ?? budgetAmounts(budget);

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
  const compiled = enabledRules.map((rule) => ({ rule, filter: compileFilter(rule.filter, normElements) }));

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

  const source = options.sourceBudget ?? null;
  const sourceAmounts = source && amountsIn(source, options.sourceAmounts);
  const sourceDirect = source && directCosts(source);
  const decimals = options.decimals ?? decimalsFor(rawValues, source?.decimals ?? DEFAULT_DECIMALS);
  const date = options.date || todayDdMmYyyy();
  // Chapters first: an item that asks for the code of one gets another.
  const codes = new RuleCodes();
  for (const { rule } of compiled) codes.of('chapter', rule.chapterCode, '01');
  const rootCodeClean = codes.of('root', options.rootCode ?? '', 'OBRA');
  const itemCodeOf = (rule: BudgetRule) => codes.of('item', rule.itemCode, 'P01');
  /** Which concept of the open budget each item is. */
  const sourceOf = new Map<string, string | null>();
  for (const { rule } of compiled) {
    const code = itemCodeOf(rule);
    const key = rule.fromBc3Concept;
    if (!sourceOf.has(code)) sourceOf.set(code, key && source && conceptOf(source, key) && !conceptOf(source, key)!.chapter ? key : null);
  }
  const resolvedTitle = (options.title ?? '').trim() || normElements[0]?.raw.modelName || 'Presupuesto BIM';
  const currency = options.sourceBudget?.currency || options.currency || 'EUR';

  const concepts: Record<string, Concept> = {};
  const wanted = new Map<string, number>();
  const materials = new Map<string, string>();
  /** A material of the open budget, with those that it is made of. An item may have taken its code. */
  const materialOf = (key: string): string => {
    const known = materials.get(key);
    if (known !== undefined) return known;
    const concept = source && conceptOf(source, key);
    if (!concept) return key;
    if (sourceOf.get(key) === key) return key;
    const at = key.search(/[%&]/);
    const code = !codes.has(key) ? codes.free(key) : at < 0 ? codes.free(key) : `${key.slice(0, at + 1)}${codes.free(key.slice(at + 1) || 'P')}`;
    materials.set(key, code);
    const { aliases: _, ...rest } = concept;
    concepts[code] = { ...rest, code, breakdown: linesOf(concept) };
    return code;
  };
  const linesOf = (concept: Concept) =>
    concept.breakdown.map((l) => ({ ...l, code: materialOf(l.code), ...(l.percentCodes ? { percentCodes: l.percentCodes.map(materialOf) } : {}) }));
  const bimFileSet = new Set<string>();
  const unmeasurable: RuleUnmeasurableEntry[] = [];
  const perRule: RuleEvalSummary[] = [];

  /** The lines of each rule that goes to the item, with its factor. */
  interface ItemAcc {
    code: string;
    parts: Array<{ factor: number; lines: MeasurementLine[] }>;
    elements: Set<string>;
  }
  interface ChapterAcc {
    code: string;
    name: string;
    itemsByCode: Map<string, ItemAcc>;
  }
  const chaptersByCode = new Map<string, ChapterAcc>();
  const orderedChapters: ChapterAcc[] = [];

  const ensureChapter = (code: string, name: string): ChapterAcc => {
    let ch = chaptersByCode.get(code);
    if (!ch) {
      ch = { code, name: name || code, itemsByCode: new Map() };
      chaptersByCode.set(code, ch);
      orderedChapters.push(ch);
    }
    return ch;
  };

  for (const bucket of matchedByRule) {
    const { rule } = bucket;
    const chCode = codes.of('chapter', rule.chapterCode, '01');
    const itCode = itemCodeOf(rule);
    const ch = ensureChapter(chCode, rule.chapterName);
    const item = ch.itemsByCode.get(itCode) ?? { code: itCode, parts: [], elements: new Set<string>() };
    ch.itemsByCode.set(itCode, item);
    const factor =
      typeof rule.factor === 'number' && Number.isFinite(rule.factor) && rule.factor > 0
        ? rule.factor
        : 1;

    const sameItem = wanted.has(itCode);
    const fromKey = sourceOf.get(itCode) ?? null;
    if (!sameItem) {
      const from = fromKey !== null ? conceptOf(source!, fromKey)! : null;
      const unit = rule.unit.trim() || from?.unit || UNIT_BY_RULE_MEASURE[rule.measure];
      const summary = rule.summary.trim() || from?.summary || itCode;
      const typed = Number.isFinite(rule.price) ? rule.price : 0;
      wanted.set(itCode, (from && conceptPriceInfo(source!, sourceAmounts!, fromKey!, sourceDirect!).price) ?? typed);
      if (from) {
        const { aliases, missing: _, ...rest } = from;
        concepts[itCode] = { ...rest, code: itCode, unit, summary, ...(aliases && itCode === from.code ? { aliases } : {}), breakdown: linesOf(from) };
      } else concepts[itCode] = { code: itCode, unit, summary, prices: [typed], dates: [date], type: '0', breakdown: [] };
    }

    const lines: MeasurementLine[] = [];
    const includedEls: RuleElementInput[] = [];
    let alreadyCounted = 0;
    let tooSmall = 0;

    for (const u of bucket.unmeasurable) unmeasurable.push({ ...u, itemCode: itCode });

    for (const { el, value } of bucket.measured) {
      const elKey = el.globalId.trim() || `${el.modelId}:${el.expressId}`;
      if (item.elements.has(elKey)) {
        alreadyCounted++;
        continue;
      }

      const rounded = roundTo(value, decimals.dimensions);
      if (rounded <= 0) {
        tooSmall++;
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
      item.elements.add(elKey);
      const guid = el.globalId.trim();
      const dims: LineDims =
        rule.measure === 'count' ? [1, null, null, null] : [1, rounded, null, null];

      lines.push({
        kind: 'normal',
        comment: el.name.trim() || `${el.ifcClass} ${el.expressId}`,
        // The file could not hold another one.
        guids: isElementId(guid) ? [guid] : [],
        dims
      });
      includedEls.push(el);
    }

    const rawMeasured = lines.reduce(
      (sum, l) => sum + roundTo(lineValue(l) ?? 0, decimals.lineQuantity),
      0
    );
    const measuredQty = roundTo(rawMeasured, decimals.quantity);
    const finalQty = factor !== 1 ? withFactor(measuredQty, factor, itCode, decimals.quantity) : measuredQty;
    perRule.push({
      ruleId: rule.id,
      chapterCode: chCode,
      itemCode: itCode,
      summary: concepts[itCode].summary,
      unit: concepts[itCode].unit,
      measure: rule.measure,
      factor,
      price: 0,
      matchedCount: bucket.matched.length,
      measuredCount: lines.length,
      unmeasurableCount: bucket.unmeasurable.length + tooSmall,
      measuredQuantity: measuredQty,
      quantity: finalQty,
      amount: 0,
      fromBc3: fromKey !== null,
      sameItem,
      alreadyCounted,
      elements: includedEls
    });
    if (lines.length > 0) item.parts.push({ factor, lines });
  }

  const usedItems = new Set<string>();
  /** One factor is that of the item; with several, each line has its own as another dimension. */
  const itemFrom = (chapter: string, { code, parts }: ItemAcc): BudgetItem => {
    usedItems.add(code);
    const one = parts.every((p) => p.factor === parts[0].factor);
    const lines = parts.flatMap((p) =>
      one || p.factor === 1
        ? p.lines
        : p.lines.map((l): MeasurementLine => {
            const by = roundTo(p.factor, decimals.dimensions);
            return { ...l, dims: l.dims[1] === null ? [l.dims[0], by, null, null] : [l.dims[0], l.dims[1], by, null] };
          })
    );
    const measured = roundTo(lines.reduce((sum, l) => sum + roundTo(lineValue(l) ?? 0, decimals.lineQuantity), 0), decimals.quantity);
    const factor = one ? parts[0].factor : 1;
    return {
      id: `${encodeId(chapter)}/${encodeId(code)}`,
      concept: code,
      code,
      chapter: false,
      children: [],
      quantity: factor !== 1 ? withFactor(measured, factor, code, decimals.quantity) : measured,
      ...(factor !== 1 ? { factor, measured } : {}),
      lines
    };
  };

  const rootChildren: BudgetItem[] = [];
  for (const ch of orderedChapters) {
    const children = [...ch.itemsByCode.values()].filter((i) => i.parts.length > 0).map((i) => itemFrom(ch.code, i));
    if (children.length === 0) continue;
    concepts[ch.code] = { code: ch.code, unit: '', summary: ch.name, prices: [0], dates: [date], type: '0', chapter: true, breakdown: [] };
    rootChildren.push({ id: encodeId(ch.code), concept: ch.code, code: ch.code, chapter: true, children, quantity: 1, lines: [] });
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

  const costs = directCosts(budget);
  const unitPrice = new Map<string, number>();
  const priced: Array<[string, Concept]> = [];
  for (const [key, asked] of wanted) {
    const price = roundTo(asked, decimals.itemPrice);
    unitPrice.set(key, price);
    const direct = costs(key);
    if (direct ? priceWithIndirect(direct, budget, STANDARD) !== price : price !== 0) priced.push([key, withPrice(budget, STANDARD, key, price, direct)]);
  }
  for (const [key, concept] of priced) {
    concepts[key] = concept;
    if (concept.breakdown.some(isAdjustment)) concepts[ADJUSTMENT] ??= (source && conceptOf(source, ADJUSTMENT)) ?? adjustmentConcept();
  }
  for (const key of wanted.keys()) if (!usedItems.has(key)) delete concepts[key];
  for (const summary of perRule) {
    summary.price = unitPrice.get(summary.itemCode)!;
    summary.amount = roundTo(summary.quantity * summary.price, decimals.amount);
  }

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
    consideredCount: normElements.length,
    guids: new Set(normElements.map((e) => e.raw.globalId.trim()).filter(Boolean)),
    files: new Set(normElements.map((e) => e.raw.modelName.trim()).filter(Boolean))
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
