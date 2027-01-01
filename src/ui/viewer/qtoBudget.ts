import { formatStationPk } from '../../domain/alignment/landXml';
import { isElementId } from '../../domain/cost/bc3Read';
import { writeBc3, type Bc3WriteResult } from '../../domain/cost/bc3Write';
import type { Bc3Charset } from '../../domain/cost/charset';
import { lineValue, roundTo } from '../../domain/cost/measurement';
import {
  DEFAULT_DECIMALS,
  type Budget,
  type BudgetDecimals,
  type BudgetItem,
  type Concept,
  type LineDims,
  type MeasurementLine
} from '../../domain/cost/types';
import type { ModelId } from '../../domain/models/ModelRecord';
import type { SelectionSet, SelectionSetMatches } from '../../domain/selection/selectionSets';
import { getIntlLocale } from '../i18n';
import type { QtoElementRow, QtoGroupBy } from './qtoEngine';

/** How each element is measured when building a BC3 takeoff. */
export type QtoBudgetMeasure = 'auto' | 'volume' | 'area' | 'length' | 'weight' | 'count';

/** Resolved unit for a budget item. */
export type QtoResolvedMeasure = Exclude<QtoBudgetMeasure, 'auto'>;

/** Why an element was left out of the exported BC3 measurements (never silently written as 0). */
export type QtoExclusionReason =
  | 'open-mesh'
  | 'no-geometry'
  | 'no-usable-area'
  | 'no-usable-length'
  | 'no-weight'
  | 'non-positive';

export type QtoMeasureOrigin = 'ifc' | 'mesh' | 'count';

export interface QtoExcludedElement {
  modelId: ModelId;
  modelName: string;
  expressId: number;
  globalId: string;
  ifcClass: string;
  name: string;
  chapterLabel: string;
  measure: QtoResolvedMeasure;
  reason: QtoExclusionReason;
}

export interface QtoBudgetItemPreview {
  code: string;
  chapterCode: string;
  chapterLabel: string;
  summary: string;
  unit: string;
  measure: QtoResolvedMeasure;
  quantity: number;
  elementCount: number;
  guidCount: number;
  ifcOriginCount: number;
  meshOriginCount: number;
  countOriginCount: number;
  doubtfulVolumeCount: number;
}

export interface QtoBudgetChapterPreview {
  code: string;
  label: string;
  items: QtoBudgetItemPreview[];
}

export interface QtoBudgetOptions {
  groupBy: QtoGroupBy;
  measure?: QtoBudgetMeasure;
  title?: string;
  rootCode?: string;
  owner?: string;
  /** DDMMYYYY header date; defaults to today in UTC. */
  date?: string;
  pkBinSizeM?: number;
  selectionSets?: readonly { set: SelectionSet; result: SelectionSetMatches }[];
  noPkLabel?: string;
  noSetLabel?: string;
  unclassifiedLabel?: string;
}

export interface QtoBudgetResult {
  budget: Budget;
  chapters: QtoBudgetChapterPreview[];
  items: QtoBudgetItemPreview[];
  includedCount: number;
  excluded: QtoExcludedElement[];
  excludedByReason: Record<QtoExclusionReason, number>;
  /** Included elements whose volume diverged >tolerance or had IFC volume rejected for mesh. */
  doubtfulVolumeCount: number;
  /** Included elements that lacked a GlobalId (exported without `#GUID`). */
  missingGuidCount: number;
  /** Elements left out because a model opened later has them too. */
  duplicateCount: number;
  /** Elements matching more than one Selection Set; placed once in their first matching set. */
  multiSetCount: number;
}

const UNIT_BY_MEASURE: Record<QtoResolvedMeasure, string> = {
  volume: 'm3',
  area: 'm2',
  length: 'm',
  weight: 'kg',
  count: 'u'
};

const WEIGHT_CLASSES = new Set([
  'ifcreinforcingbar',
  'ifcreinforcingmesh',
  'ifctendon',
  'ifctendonanchor',
  'ifcfastener',
  'ifcmechanicalfastener'
]);

const AREA_CLASSES = new Set([
  'ifcwall',
  'ifcwallstandardcase',
  'ifcslab',
  'ifcroof',
  'ifccovering',
  'ifccurtainwall',
  'ifcplate',
  'ifcwindow',
  'ifcdoor',
  'ifcspace'
]);

const LENGTH_CLASSES = new Set([
  'ifcpipesegment',
  'ifcductsegment',
  'ifccablecarriersegment',
  'ifccablesegment',
  'ifcrailing',
  'ifckerb'
]);

const COUNT_CLASSES = new Set([
  'ifcsanitaryterminal',
  'ifcfurniture',
  'ifcfurnishingelement',
  'ifcflowterminal',
  'ifclightfixture',
  'ifcelectricappliance',
  'ifcdistributioncontrolelement',
  'ifcvalve',
  'ifcpump',
  'ifcfan',
  'ifcboiler',
  'ifcchiller',
  'ifcpipefitting',
  'ifcductfitting'
]);

const MIN_DECIMALS = 3;
const MAX_DECIMALS = 6;

/** Enough for the smallest element to keep its size: a thousand bolts of 0.0004 m³ are not nothing. */
function decimalsFor(values: Iterable<number>): BudgetDecimals {
  let smallest = 1;
  for (const value of values) if (value > 0 && value < smallest) smallest = value;
  const needed = Math.ceil(-Math.log10(smallest)) + 1;
  const decimals = Math.min(MAX_DECIMALS, Math.max(MIN_DECIMALS, needed));
  return { ...DEFAULT_DECIMALS, units: 2, dimensions: decimals, quantity: decimals, lineQuantity: decimals };
}

function todayDdMmYyyy(): string {
  const now = new Date();
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(now.getUTCFullYear());
  return `${dd}${mm}${yyyy}`;
}

function zeroExcludedByReason(): Record<QtoExclusionReason, number> {
  return {
    'open-mesh': 0,
    'no-geometry': 0,
    'no-usable-area': 0,
    'no-usable-length': 0,
    'no-weight': 0,
    'non-positive': 0
  };
}

/** Measures one element for a specific magnitude, or explains why it cannot be measured. */
function measureRowFor(
  row: QtoElementRow,
  measure: QtoResolvedMeasure
): { ok: true; value: number; origin: QtoMeasureOrigin; doubtful: boolean } | { ok: false; reason: QtoExclusionReason } {
  switch (measure) {
    case 'count':
      return { ok: true, value: 1, origin: 'count', doubtful: false };
    case 'volume': {
      if (row.qaStatus === 'open-mesh') return { ok: false, reason: 'open-mesh' };
      if (row.qaStatus === 'no-geometry') return { ok: false, reason: 'no-geometry' };
      if (!Number.isFinite(row.volume) || row.volume <= 0) return { ok: false, reason: 'non-positive' };
      const origin: QtoMeasureOrigin = row.volumeSource === 'ifc' ? 'ifc' : 'mesh';
      const doubtful = row.qaStatus === 'divergence' || row.qaStatus === 'rejected';
      return { ok: true, value: row.volume, origin, doubtful };
    }
    case 'area': {
      if (row.usableArea === undefined) return { ok: false, reason: 'no-usable-area' };
      if (!Number.isFinite(row.usableArea) || row.usableArea <= 0) return { ok: false, reason: 'non-positive' };
      return { ok: true, value: row.usableArea, origin: 'ifc', doubtful: false };
    }
    case 'length': {
      if (row.usableLength === undefined) return { ok: false, reason: 'no-usable-length' };
      if (!Number.isFinite(row.usableLength) || row.usableLength <= 0) return { ok: false, reason: 'non-positive' };
      return { ok: true, value: row.usableLength, origin: 'ifc', doubtful: false };
    }
    case 'weight': {
      if (row.usableWeight === undefined) return { ok: false, reason: 'no-weight' };
      if (!Number.isFinite(row.usableWeight) || row.usableWeight <= 0) return { ok: false, reason: 'non-positive' };
      return { ok: true, value: row.usableWeight, origin: 'ifc', doubtful: false };
    }
  }
}

/** Chooses the natural construction takeoff unit for a homogeneous item group in `auto` mode. */
function autoMeasureForGroup(ifcClass: string, rows: readonly QtoElementRow[]): QtoResolvedMeasure {
  const cls = ifcClass.trim().toLowerCase();
  const hasWeight = rows.some((r) => r.usableWeight !== undefined && r.usableWeight > 0);
  const hasArea = rows.some((r) => r.usableArea !== undefined && r.usableArea > 0);
  const hasLength = rows.some((r) => r.usableLength !== undefined && r.usableLength > 0);
  const hasVolume = rows.some(
    (r) => r.qaStatus !== 'open-mesh' && r.qaStatus !== 'no-geometry' && r.volume > 0
  );

  if (WEIGHT_CLASSES.has(cls)) {
    if (hasWeight) return 'weight';
    return hasVolume ? 'volume' : 'count';
  }
  if (COUNT_CLASSES.has(cls)) return 'count';
  if (AREA_CLASSES.has(cls)) {
    if (hasArea) return 'area';
    if (hasVolume) return 'volume';
    return 'count';
  }
  if (LENGTH_CLASSES.has(cls)) {
    if (hasLength) return 'length';
    if (hasVolume) return 'volume';
    return 'count';
  }
  if (hasVolume) return 'volume';
  if (hasArea) return 'area';
  if (hasLength) return 'length';
  if (hasWeight) return 'weight';
  return 'count';
}

interface ChapterBucket {
  key: string;
  label: string;
  sortOrder: number | null;
  rows: QtoElementRow[];
}

function padCode(index: number, total: number): string {
  const width = Math.max(2, String(total).length);
  return String(index).padStart(width, '0');
}

function sanitizeRootCode(raw: string | undefined): string {
  const cleaned = (raw ?? 'OBRA')
    .trim()
    .replace(/#+$/g, '')
    .replace(/[~|\\/\s]+/g, '_');
  const trimmed = cleaned.slice(0, 18); // Leaves room for `##` within the 20-char FIEBDC-3 limit.
  return trimmed || 'OBRA';
}

/**
 * Converts evaluated QTO rows into a FIEBDC-3 `Budget` and an itemized preview report.
 * Uses only trustworthy quantities (`usableArea`, `usableLength`, `usableWeight`, closed/declared volume),
 * assigns each element to at most one chapter (never double-counting multi-set elements), and reports
 * every excluded element with its exact reason.
 */
export function buildBudgetFromQto(
  rows: readonly QtoElementRow[],
  options: QtoBudgetOptions
): QtoBudgetResult {
  const {
    groupBy,
    measure = 'auto',
    title,
    rootCode,
    owner = 'VisorGuBIMGal',
    date = todayDdMmYyyy(),
    pkBinSizeM = 100,
    selectionSets = [],
    noPkLabel = 'Sin PK',
    noSetLabel = 'Sin conjunto',
    unclassifiedLabel = 'Sin clasificar'
  } = options;

  const safeBinSize = Number.isFinite(pkBinSizeM) && pkBinSizeM > 0 ? pkBinSizeM : 100;
  const locale = getIntlLocale();

  const setLookup =
    groupBy === 'selectionSet'
      ? selectionSets.map(({ set, result }) => {
          const byModel = new Map<ModelId, Set<number>>();
          for (const [modelId, ids] of Object.entries(result.matches)) {
            byModel.set(modelId, new Set(ids));
          }
          return { set, byModel };
        })
      : [];

  // Deduplicate by (modelId, expressId) so an element is never exported twice.
  const seenElements = new Set<string>();
  const chapterMap = new Map<string, ChapterBucket>();
  let multiSetCount = 0;
  let duplicateCount = 0;
  // As in the plan, the same GUID in two open models belongs to the last one.
  const modelOf = new Map(rows.map((row) => [row.globalId.trim(), row.modelId]));

  const ensureChapter = (key: string, label: string, sortOrder: number | null): ChapterBucket => {
    let bucket = chapterMap.get(key);
    if (!bucket) {
      bucket = { key, label, sortOrder, rows: [] };
      chapterMap.set(key, bucket);
    }
    return bucket;
  };

  for (const row of rows) {
    const elemKey = `${row.modelId}:${row.expressId}`;
    if (seenElements.has(elemKey)) continue;
    seenElements.add(elemKey);
    if (row.globalId.trim() && modelOf.get(row.globalId.trim()) !== row.modelId) {
      duplicateCount++;
      continue;
    }

    let key: string;
    let label: string;
    let sortOrder: number | null = null;

    switch (groupBy) {
      case 'class':
        label = row.ifcClass.trim() || unclassifiedLabel;
        key = label;
        break;
      case 'material':
        label = row.material.trim() || unclassifiedLabel;
        key = label;
        break;
      case 'storey':
        label = row.storey.trim() || unclassifiedLabel;
        key = label;
        break;
      case 'pkBin':
        if (row.pkM === null || !Number.isFinite(row.pkM)) {
          key = '__no_pk__';
          label = noPkLabel;
          sortOrder = Number.POSITIVE_INFINITY;
        } else {
          const binStart = Math.floor(row.pkM / safeBinSize) * safeBinSize;
          const binEnd = binStart + safeBinSize;
          key = `pk:${binStart}`;
          label = `PK ${formatStationPk(binStart, 0)} - ${formatStationPk(binEnd, 0)}`;
          sortOrder = binStart;
        }
        break;
      case 'selectionSet': {
        let firstMatch: { id: string; name: string; index: number } | null = null;
        let matchCount = 0;
        for (let i = 0; i < setLookup.length; i++) {
          const item = setLookup[i];
          if (item.byModel.get(row.modelId)?.has(row.expressId)) {
            if (!firstMatch) firstMatch = { id: item.set.id, name: item.set.name, index: i };
            matchCount++;
          }
        }
        if (matchCount > 1) multiSetCount++;
        if (firstMatch) {
          key = firstMatch.id;
          label = firstMatch.name;
          sortOrder = firstMatch.index;
        } else {
          key = '__no_set__';
          label = noSetLabel;
          sortOrder = Number.POSITIVE_INFINITY;
        }
        break;
      }
    }

    ensureChapter(key, label, sortOrder).rows.push(row);
  }

  const sortedChapters = [...chapterMap.values()].sort((a, b) => {
    if (a.sortOrder !== null && b.sortOrder !== null && a.sortOrder !== b.sortOrder) {
      return a.sortOrder - b.sortOrder;
    }
    return a.label.localeCompare(b.label, locale, { numeric: true });
  });

  const excluded: QtoExcludedElement[] = [];
  const excludedByReason = zeroExcludedByReason();
  const bimFileSet = new Set<string>();
  const concepts: Record<string, Concept> = {};
  const chapterPreviews: QtoBudgetChapterPreview[] = [];
  const itemPreviews: QtoBudgetItemPreview[] = [];
  const rootChildren: BudgetItem[] = [];

  let includedCount = 0;
  let doubtfulVolumeCount = 0;
  let missingGuidCount = 0;

  const measureOf = (ifcClass: string, group: readonly QtoElementRow[]): QtoResolvedMeasure =>
    measure === 'auto' ? autoMeasureForGroup(ifcClass, group) : measure;
  const groups = sortedChapters.map((bucket) => {
    // Sub-group items inside each chapter by IFC class (or by material when chapters already group by class).
    const subMap = new Map<string, { label: string; ifcClass: string; rows: QtoElementRow[] }>();
    for (const row of bucket.rows) {
      const subLabel =
        groupBy === 'class'
          ? row.material.trim() || unclassifiedLabel
          : row.ifcClass.trim() || unclassifiedLabel;
      let sub = subMap.get(subLabel);
      if (!sub) {
        sub = { label: subLabel, ifcClass: row.ifcClass.trim() || unclassifiedLabel, rows: [] };
        subMap.set(subLabel, sub);
      }
      sub.rows.push(row);
    }
    return [...subMap.values()].map((sub) => ({ ...sub, measure: measureOf(sub.ifcClass, sub.rows) }));
  });
  const decimals = decimalsFor(
    groups.flat().flatMap((sub) =>
      sub.rows.map((row) => {
        const measured = measureRowFor(row, sub.measure);
        return measured.ok ? measured.value : 1;
      })
    )
  );

  const rootCodeClean = sanitizeRootCode(rootCode);
  const resolvedTitle = title?.trim() || rows[0]?.modelName || 'Mediciones BIM';
  let chapterSeq = 0;

  for (let cIdx = 0; cIdx < sortedChapters.length; cIdx++) {
    const bucket = sortedChapters[cIdx];
    const chapterCode = padCode(chapterSeq + 1, sortedChapters.length);

    const sortedSubs = groups[cIdx].sort((a, b) =>
      a.label.localeCompare(b.label, locale, { numeric: true })
    );

    const chapterItems: BudgetItem[] = [];
    const chapterItemPreviews: QtoBudgetItemPreview[] = [];
    let itemSeq = 0;

    for (const sub of sortedSubs) {
      const resolvedMeasure = sub.measure;
      const unit = UNIT_BY_MEASURE[resolvedMeasure];

      // Natural sort elements inside each item for readable, deterministic measurement sheets.
      const orderedRows = [...sub.rows].sort((a, b) => {
        const nameA = a.name.trim() || `#${a.expressId}`;
        const nameB = b.name.trim() || `#${b.expressId}`;
        return (
          nameA.localeCompare(nameB, locale, { numeric: true }) ||
          a.modelId.localeCompare(b.modelId) ||
          a.expressId - b.expressId
        );
      });

      const lines: MeasurementLine[] = [];
      let ifcOriginCount = 0;
      let meshOriginCount = 0;
      let countOriginCount = 0;
      let itemDoubtfulCount = 0;
      let itemGuidCount = 0;

      for (const row of orderedRows) {
        let measured = measureRowFor(row, resolvedMeasure);
        // Too small even for all the decimals.
        if (measured.ok && roundTo(measured.value, decimals.dimensions) === 0) measured = { ok: false, reason: 'non-positive' };
        if (!measured.ok) {
          excluded.push({
            modelId: row.modelId,
            modelName: row.modelName,
            expressId: row.expressId,
            globalId: row.globalId,
            ifcClass: row.ifcClass,
            name: row.name || `#${row.expressId}`,
            chapterLabel: bucket.label,
            measure: resolvedMeasure,
            reason: measured.reason
          });
          excludedByReason[measured.reason]++;
          continue;
        }

        const rawGuid = row.globalId.trim();
        const guid = isElementId(rawGuid) ? rawGuid : '';
        if (guid) itemGuidCount++;
        else missingGuidCount++;

        if (measured.origin === 'ifc') ifcOriginCount++;
        else if (measured.origin === 'mesh') meshOriginCount++;
        else countOriginCount++;

        if (measured.doubtful) {
          itemDoubtfulCount++;
          doubtfulVolumeCount++;
        }

        if (row.modelName.trim()) bimFileSet.add(row.modelName.trim());

        const dims: LineDims =
          resolvedMeasure === 'count'
            ? [1, null, null, null]
            : [1, roundTo(measured.value, decimals.dimensions), null, null];

        lines.push({
          kind: 'normal',
          comment: row.name.trim() || `${row.ifcClass} ${row.expressId}`,
          guids: guid ? [guid] : [],
          dims
        });
      }

      if (lines.length === 0) continue;

      itemSeq++;
      const itemCode = `${chapterCode}.${padCode(itemSeq, sortedSubs.length)}`;
      const rawTotal = lines.reduce(
        (sum, l) => sum + roundTo(lineValue(l) ?? 0, decimals.lineQuantity),
        0
      );
      const quantity = roundTo(rawTotal, decimals.quantity);
      const summary =
        groupBy === 'class'
          ? `${bucket.label} - ${sub.label}`
          : `${sub.label} (${bucket.label})`;

      concepts[itemCode] = {
        code: itemCode,
        unit,
        summary,
        prices: [0],
        dates: [date],
        type: '0',
        breakdown: []
      };

      chapterItems.push({
        id: `${chapterCode}/${itemCode}`,
        concept: itemCode,
        code: itemCode,
        chapter: false,
        children: [],
        quantity,
        lines
      });

      const preview: QtoBudgetItemPreview = {
        code: itemCode,
        chapterCode,
        chapterLabel: bucket.label,
        summary,
        unit,
        measure: resolvedMeasure,
        quantity,
        elementCount: lines.length,
        guidCount: itemGuidCount,
        ifcOriginCount,
        meshOriginCount,
        countOriginCount,
        doubtfulVolumeCount: itemDoubtfulCount
      };
      chapterItemPreviews.push(preview);
      itemPreviews.push(preview);
      includedCount += lines.length;
    }

    if (chapterItems.length === 0) continue;
    chapterSeq++;

    concepts[chapterCode] = {
      code: chapterCode,
      unit: '',
      summary: bucket.label,
      prices: [0],
      dates: [date],
      type: '0',
      chapter: true,
      breakdown: []
    };

    rootChildren.push({
      id: chapterCode,
      concept: chapterCode,
      code: chapterCode,
      chapter: true,
      children: chapterItems,
      quantity: 1,
      lines: []
    });

    chapterPreviews.push({
      code: chapterCode,
      label: bucket.label,
      items: chapterItemPreviews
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
      owner,
      version: 'FIEBDC-3/2024',
      date,
      program: 'VisorGuBIMGal',
      title: resolvedTitle,
      priceLabels: [],
      comment: resolvedTitle,
      baseUrl: ''
    },
    currency: 'EUR',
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
    rates: { indirect: 0, overhead: 0, profit: 0, discount: 0, vat: 0 },
    decimals,
    bimFiles: [...bimFileSet].sort((a, b) => a.localeCompare(b, locale)),
    rawRecords: []
  };

  return {
    budget,
    chapters: chapterPreviews,
    items: itemPreviews,
    includedCount,
    excluded,
    excludedByReason,
    doubtfulVolumeCount,
    missingGuidCount,
    duplicateCount,
    multiSetCount
  };
}

/** Builds a BC3 budget from QTO rows and encodes it to `.bc3` bytes in one step. */
export function exportQtoToBc3(
  rows: readonly QtoElementRow[],
  options: QtoBudgetOptions & { charset?: Bc3Charset }
): { preview: QtoBudgetResult; written: Bc3WriteResult } {
  const preview = buildBudgetFromQto(rows, options);
  const written = writeBc3(preview.budget, { charset: options.charset ?? 'ANSI' });
  return { preview, written };
}
