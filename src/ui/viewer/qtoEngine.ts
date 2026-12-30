import {
  bindAlignmentToModel,
  formatStationPk,
  type BoundAlignment,
  type HorizontalAlignment
} from '../../domain/alignment/landXml';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { MaterialInfo, ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import {
  hexToPackedRgba,
  type SelectionSet,
  type SelectionSetMatches
} from '../../domain/selection/selectionSets';
import type { XlsxWriteSheet } from '../../domain/spreadsheet/xlsxWriter';
import { formatFixed, getIntlLocale, t } from '../i18n';
import type { ColorSchemeResult } from './colorByProperty';
import {
  escapeCsvCell,
  extractSpatialElements,
  volumeSourceText,
  type SpatialElementEntry
} from './csvExport';
import {
  classifyVolumeQaStatus,
  DEFAULT_QA_TOLERANCE_PCT,
  resolveElementQuantitiesDetailed,
  type DetailedElementQuantities,
  type QtoQaStatus
} from './elementQuantities';

/** Grouping dimensions supported by Q1 QTO table and exports. */
export type QtoGroupBy = 'class' | 'material' | 'storey' | 'pkBin' | 'selectionSet';

export interface QtoElementRow extends SpatialElementEntry, DetailedElementQuantities {
  globalId: string;
  material: string;
  /** Station along the active LandXML alignment (m), or null when unavailable. */
  pkM: number | null;
}

export interface QtoGroupRow {
  key: string;
  label: string;
  sortOrder: number | null;
  count: number;
  length: number;
  area: number;
  volume: number;
  /** Sum of trustworthy declared weights in kg across elements that declare one. */
  weight: number;
  /** Elements in this group with a trustworthy declared weight (0 means unmeasured, not 0 kg). */
  weightCount: number;
  declaredVolume: number;
  meshVolume: number;
  qaOkCount: number;
  qaMeshOnlyCount: number;
  qaDivergenceCount: number;
  qaRejectedCount: number;
  qaOpenMeshCount: number;
  qaNoGeomCount: number;
  qaIssueCount: number;
  matches: Record<ModelId, number[]>;
  rows: QtoElementRow[];
}

export interface QtoTotals {
  count: number;
  length: number;
  area: number;
  volume: number;
  /** Sum of trustworthy declared weights in kg across elements that declare one. */
  weight: number;
  /** Elements with a trustworthy declared weight (0 means unmeasured, not 0 kg). */
  weightCount: number;
  declaredVolume: number;
  meshVolume: number;
  qaOkCount: number;
  qaMeshOnlyCount: number;
  qaDivergenceCount: number;
  qaRejectedCount: number;
  qaOpenMeshCount: number;
  qaNoGeomCount: number;
  qaIssueCount: number;
}

export interface QtoAggregationResult {
  groups: QtoGroupRow[];
  totals: QtoTotals;
  visibleRows: QtoElementRow[];
  qaIssueMatches: Record<ModelId, number[]>;
}

export interface CollectQtoOptions {
  models: readonly ModelRecord[];
  spatialTrees: Readonly<Record<ModelId, SpatialTree | undefined>>;
  kernel: Pick<KernelPort, 'getElementDetails' | 'elementMesh'>;
  /** Optional F6 Selection Set scope filter. */
  allowedByModel?: Readonly<Record<ModelId, readonly number[]>> | null;
  /** Optional active LandXML alignment for PK station projection. */
  alignment?: HorizontalAlignment | null;
  /** Measure hidden models alongside visible ones (needed for budgets and 5D links). */
  includeHiddenModels?: boolean;
  qaTolerancePct?: number;
  noMaterialLabel?: string;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface AggregateQtoOptions {
  qaTolerancePct?: number;
  pkBinSizeM?: number;
  selectionSets?: readonly { set: SelectionSet; result: SelectionSetMatches }[];
  onlyQaIssues?: boolean;
  noPkLabel?: string;
  noSetLabel?: string;
  unclassifiedLabel?: string;
}

export function isQtoQaIssue(status: QtoQaStatus): boolean {
  return status === 'divergence' || status === 'rejected' || status === 'open-mesh';
}

function extractMaterialLabel(
  materials: readonly MaterialInfo[] | undefined,
  fallback: string
): string {
  if (!materials || materials.length === 0) return fallback;
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (raw?: string) => {
    const clean = raw?.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      names.push(clean);
    }
  };
  for (const m of materials) {
    if (m.layers && m.layers.length > 0) {
      for (const layer of m.layers) add(layer.name);
    }
    if (m.constituents && m.constituents.length > 0) {
      for (const c of m.constituents) add(c.material ?? c.name);
    }
    if (m.profiles && m.profiles.length > 0) {
      for (const p of m.profiles) add(p.material ?? p.name);
    }
    add(m.name);
  }
  return names.length > 0 ? names.join(' / ') : fallback;
}

function meshCentroidXY(positions: Float64Array): [number, number] | null {
  if (positions.length < 3) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5];
}

/**
 * Evaluates every primary element in the target models (or F6 Selection Set subset),
 * combining declared IFC quantities with exact f64 mesh volumes/areas and LandXML PK stations.
 */
export async function collectQtoRows(options: CollectQtoOptions): Promise<QtoElementRow[]> {
  const {
    models,
    spatialTrees,
    kernel,
    allowedByModel,
    alignment,
    includeHiddenModels = false,
    qaTolerancePct = DEFAULT_QA_TOLERANCE_PCT,
    noMaterialLabel = t('colorBy.noMaterial'),
    onProgress,
    signal
  } = options;

  const readyModels = models.filter((m) => m.status === 'ready');
  const visibleModels = readyModels.filter((m) => m.visible);
  const targetModels = includeHiddenModels || visibleModels.length === 0 ? readyModels : visibleModels;

  const boundByModel = new Map<ModelId, BoundAlignment>();
  if (alignment) {
    for (const model of targetModels) {
      boundByModel.set(
        model.id,
        bindAlignmentToModel(alignment, model.coordinateReference, model.bounds)
      );
    }
  }

  const entries: SpatialElementEntry[] = [];
  for (const model of targetModels) {
    const all = extractSpatialElements(model.id, model.fileName, spatialTrees[model.id]);
    if (allowedByModel) {
      const allowedSet = new Set(allowedByModel[model.id] ?? []);
      if (allowedSet.size === 0) continue;
      for (const e of all) {
        if (allowedSet.has(e.expressId)) entries.push(e);
      }
    } else {
      for (const e of all) entries.push(e);
    }
  }

  const total = entries.length;
  onProgress?.(0, total);

  const rows: QtoElementRow[] = [];
  const BATCH_SIZE = 12;

  for (let i = 0; i < total; i += BATCH_SIZE) {
    if (signal?.aborted) {
      throw new DOMException('QTO calculation aborted', 'AbortError');
    }
    const slice = entries.slice(i, i + BATCH_SIZE);
    const evaluated = await Promise.all(
      slice.map(async (entry) => {
        const [details, mesh] = await Promise.all([
          kernel.getElementDetails({ modelId: entry.modelId, expressId: entry.expressId }),
          kernel.elementMesh(entry.modelId, entry.expressId)
        ]);
        const q = resolveElementQuantitiesDetailed(details, mesh, qaTolerancePct);
        const bound = boundByModel.get(entry.modelId);
        let pkM: number | null = null;
        if (bound && mesh) {
          const xy = meshCentroidXY(mesh.positions);
          if (xy) {
            const proj = bound.projectLocal(xy[0], xy[1]);
            if (Number.isFinite(proj.station)) pkM = proj.station;
          }
        }
        const row: QtoElementRow = {
          ...entry,
          ...q,
          globalId: details?.globalId?.trim() ?? '',
          material: extractMaterialLabel(details?.materials, noMaterialLabel),
          pkM
        };
        return row;
      })
    );
    for (const r of evaluated) rows.push(r);
    onProgress?.(Math.min(i + slice.length, total), total);
  }

  return rows;
}

function emptyTotals(): QtoTotals {
  return {
    count: 0,
    length: 0,
    area: 0,
    volume: 0,
    weight: 0,
    weightCount: 0,
    declaredVolume: 0,
    meshVolume: 0,
    qaOkCount: 0,
    qaMeshOnlyCount: 0,
    qaDivergenceCount: 0,
    qaRejectedCount: 0,
    qaOpenMeshCount: 0,
    qaNoGeomCount: 0,
    qaIssueCount: 0
  };
}

function addRowToAccumulator(acc: QtoTotals, row: QtoElementRow, status: QtoQaStatus): void {
  acc.count += 1;
  acc.length += row.length;
  acc.area += row.area;
  acc.volume += row.volume;
  if (row.usableWeight !== undefined) {
    acc.weight += row.usableWeight;
    acc.weightCount += 1;
  }
  acc.declaredVolume += row.declaredVolume ?? 0;
  acc.meshVolume += row.meshClosed ? row.meshVolume : 0;
  switch (status) {
    case 'ok':
      acc.qaOkCount += 1;
      break;
    case 'mesh-only':
      acc.qaMeshOnlyCount += 1;
      break;
    case 'divergence':
      acc.qaDivergenceCount += 1;
      acc.qaIssueCount += 1;
      break;
    case 'rejected':
      acc.qaRejectedCount += 1;
      acc.qaIssueCount += 1;
      break;
    case 'open-mesh':
      acc.qaOpenMeshCount += 1;
      acc.qaIssueCount += 1;
      break;
    case 'no-geometry':
      acc.qaNoGeomCount += 1;
      break;
  }
}

function pushMatch(map: Record<ModelId, number[]>, modelId: ModelId, expressId: number): void {
  let list = map[modelId];
  if (!list) {
    list = [];
    map[modelId] = list;
  }
  list.push(expressId);
}

/**
 * Re-classifies cached rows with the active QA tolerance and aggregates them by
 * IFC class, material, storey, LandXML PK station bin, or saved F6 Selection Set.
 */
export function aggregateQto(
  rows: readonly QtoElementRow[],
  groupBy: QtoGroupBy,
  options: AggregateQtoOptions = {}
): QtoAggregationResult {
  const {
    qaTolerancePct = DEFAULT_QA_TOLERANCE_PCT,
    pkBinSizeM = 100,
    selectionSets = [],
    onlyQaIssues = false,
    noPkLabel = t('qto.noPk'),
    noSetLabel = t('qto.noSelectionSet'),
    unclassifiedLabel = t('csv.unclassified')
  } = options;

  const safeBinSize = Number.isFinite(pkBinSizeM) && pkBinSizeM > 0 ? pkBinSizeM : 100;

  // Pre-index saved Selection Sets for O(1) membership lookup when grouping by selectionSet.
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

  const totals = emptyTotals();
  const qaIssueMatches: Record<ModelId, number[]> = {};
  const visibleRows: QtoElementRow[] = [];
  const groupMap = new Map<string, QtoGroupRow>();

  const ensureGroup = (key: string, label: string, sortOrder: number | null): QtoGroupRow => {
    let g = groupMap.get(key);
    if (!g) {
      g = {
        key,
        label,
        sortOrder,
        ...emptyTotals(),
        matches: {},
        rows: []
      };
      groupMap.set(key, g);
    }
    return g;
  };

  for (const rawRow of rows) {
    const qaStatus = classifyVolumeQaStatus(
      rawRow.volumeSource,
      rawRow.volumeDiffPct,
      qaTolerancePct
    );
    const row: QtoElementRow = qaStatus === rawRow.qaStatus ? rawRow : { ...rawRow, qaStatus };

    if (isQtoQaIssue(qaStatus)) {
      pushMatch(qaIssueMatches, row.modelId, row.expressId);
    }
    if (onlyQaIssues && !isQtoQaIssue(qaStatus)) continue;

    visibleRows.push(row);
    addRowToAccumulator(totals, row, qaStatus);

    const targets: Array<{ key: string; label: string; sortOrder: number | null }> = [];
    switch (groupBy) {
      case 'class': {
        const label = row.ifcClass.trim() || unclassifiedLabel;
        targets.push({ key: label, label, sortOrder: null });
        break;
      }
      case 'material': {
        const label = row.material.trim() || unclassifiedLabel;
        targets.push({ key: label, label, sortOrder: null });
        break;
      }
      case 'storey': {
        const label = row.storey.trim() || unclassifiedLabel;
        targets.push({ key: label, label, sortOrder: null });
        break;
      }
      case 'pkBin': {
        if (row.pkM === null || !Number.isFinite(row.pkM)) {
          targets.push({ key: '__no_pk__', label: noPkLabel, sortOrder: Number.POSITIVE_INFINITY });
        } else {
          const binStart = Math.floor(row.pkM / safeBinSize) * safeBinSize;
          const binEnd = binStart + safeBinSize;
          const label = `PK ${formatStationPk(binStart, 0)} – ${formatStationPk(binEnd, 0)}`;
          targets.push({ key: `pk:${binStart}`, label, sortOrder: binStart });
        }
        break;
      }
      case 'selectionSet': {
        let matchedAny = false;
        for (let i = 0; i < setLookup.length; i++) {
          const item = setLookup[i];
          if (item.byModel.get(row.modelId)?.has(row.expressId)) {
            targets.push({ key: item.set.id, label: item.set.name, sortOrder: i });
            matchedAny = true;
          }
        }
        if (!matchedAny) {
          targets.push({ key: '__no_set__', label: noSetLabel, sortOrder: Number.POSITIVE_INFINITY });
        }
        break;
      }
    }

    for (const tgt of targets) {
      const group = ensureGroup(tgt.key, tgt.label, tgt.sortOrder);
      addRowToAccumulator(group, row, qaStatus);
      pushMatch(group.matches, row.modelId, row.expressId);
      group.rows.push(row);
    }
  }

  const locale = getIntlLocale();
  const groups = [...groupMap.values()].sort((a, b) => {
    if (a.sortOrder !== null && b.sortOrder !== null && a.sortOrder !== b.sortOrder) {
      return a.sortOrder - b.sortOrder;
    }
    return a.label.localeCompare(b.label, locale, { numeric: true });
  });

  return { groups, totals, visibleRows, qaIssueMatches };
}

const QA_STATUS_HEX: Record<QtoQaStatus, string> = {
  ok: '#22c55e',
  'mesh-only': '#0099cc',
  divergence: '#f59e0b',
  rejected: '#ef4444',
  'open-mesh': '#a855f7',
  'no-geometry': '#64748b'
};

const QA_LEGEND_ORDER: readonly QtoQaStatus[] = [
  'rejected',
  'divergence',
  'open-mesh',
  'ok',
  'mesh-only',
  'no-geometry'
];

export function qaStatusLabel(status: QtoQaStatus): string {
  switch (status) {
    case 'ok':
      return t('qto.qaOk');
    case 'mesh-only':
      return t('qto.qaMeshOnly');
    case 'divergence':
      return t('qto.qaDivergence');
    case 'rejected':
      return t('qto.qaRejected');
    case 'open-mesh':
      return t('qto.qaOpenMesh');
    case 'no-geometry':
      return t('qto.qaNoGeom');
  }
}

/** Builds a 3D color-override scheme coloring elements by their geometric volume QA status. */
export function buildQtoQaColorScheme(
  rows: readonly QtoElementRow[],
  qaTolerancePct = DEFAULT_QA_TOLERANCE_PCT
): ColorSchemeResult {
  const colorsByModel = new Map<ModelId, Map<number, number>>();
  const counts = new Map<QtoQaStatus, number>();

  for (const row of rows) {
    const status = classifyVolumeQaStatus(row.volumeSource, row.volumeDiffPct, qaTolerancePct);
    const hex = QA_STATUS_HEX[status];
    const rgba = hexToPackedRgba(hex);
    let modelMap = colorsByModel.get(row.modelId);
    if (!modelMap) {
      modelMap = new Map<number, number>();
      colorsByModel.set(row.modelId, modelMap);
    }
    modelMap.set(row.expressId, rgba);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }

  const legend: ColorSchemeResult['legend'] = [];
  for (const status of QA_LEGEND_ORDER) {
    const count = counts.get(status) ?? 0;
    if (count > 0) {
      const hex = QA_STATUS_HEX[status];
      legend.push({
        label: qaStatusLabel(status),
        hex,
        rgba: hexToPackedRgba(hex),
        count
      });
    }
  }
  return { legend, colorsByModel };
}

function csvLine(cells: ReadonlyArray<string | number>): string {
  return cells.map(escapeCsvCell).join(',');
}

export function groupColumnHeader(groupBy: QtoGroupBy): string {
  switch (groupBy) {
    case 'class':
      return t('qto.groupClass');
    case 'material':
      return t('qto.groupMaterial');
    case 'storey':
      return t('qto.groupStorey');
    case 'pkBin':
      return t('qto.groupPkBin');
    case 'selectionSet':
      return t('qto.groupSelectionSet');
  }
}

/** Builds a UTF-8 BOM CSV for the grouped QTO summary table. */
export function buildQtoSummaryCsv(
  groups: readonly QtoGroupRow[],
  totals: QtoTotals,
  groupBy: QtoGroupBy
): string {
  const lines = [
    csvLine([
      groupColumnHeader(groupBy),
      t('csv.colElements'),
      t('csv.colLength'),
      t('csv.colArea'),
      t('csv.colVolume'),
      t('qto.colDeclaredVolume'),
      t('qto.colMeshVolume'),
      t('qto.colQaIssues')
    ])
  ];
  for (const g of groups) {
    lines.push(
      csvLine([
        g.label,
        g.count,
        formatFixed(g.length, 3),
        formatFixed(g.area, 3),
        formatFixed(g.volume, 3),
        formatFixed(g.declaredVolume, 3),
        formatFixed(g.meshVolume, 3),
        g.qaIssueCount
      ])
    );
  }
  lines.push(
    csvLine([
      t('csv.totalRow'),
      totals.count,
      formatFixed(totals.length, 3),
      formatFixed(totals.area, 3),
      formatFixed(totals.volume, 3),
      formatFixed(totals.declaredVolume, 3),
      formatFixed(totals.meshVolume, 3),
      totals.qaIssueCount
    ])
  );
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

/** Builds a 3-sheet Excel `.xlsx` workbook definition (Summary, Element Detail, QA Warnings). */
export function buildQtoWorkbookSheets(
  groups: readonly QtoGroupRow[],
  totals: QtoTotals,
  rows: readonly QtoElementRow[],
  groupBy: QtoGroupBy
): XlsxWriteSheet[] {
  const round3 = (n: number) => Math.round(n * 1000) / 1000;
  const round1 = (n: number) => Math.round(n * 10) / 10;

  const summarySheet: XlsxWriteSheet = {
    name: t('qto.sheetSummary'),
    headers: [
      groupColumnHeader(groupBy),
      t('csv.colElements'),
      t('csv.colLength'),
      t('csv.colArea'),
      t('csv.colVolume'),
      t('qto.colDeclaredVolume'),
      t('qto.colMeshVolume'),
      t('qto.colQaIssues')
    ],
    rows: [
      ...groups.map((g) => [
        g.label,
        g.count,
        round3(g.length),
        round3(g.area),
        round3(g.volume),
        round3(g.declaredVolume),
        round3(g.meshVolume),
        g.qaIssueCount
      ]),
      [
        t('csv.totalRow'),
        totals.count,
        round3(totals.length),
        round3(totals.area),
        round3(totals.volume),
        round3(totals.declaredVolume),
        round3(totals.meshVolume),
        totals.qaIssueCount
      ]
    ]
  };

  const detailHeaders = [
    t('csv.colModel'),
    t('csv.labels.expressId'),
    t('csv.labels.globalId'),
    t('csv.colClass'),
    t('csv.labels.name'),
    t('qto.groupMaterial'),
    t('csv.colStorey'),
    t('qto.colPk'),
    t('csv.colLength'),
    t('csv.colArea'),
    t('csv.colVolume'),
    t('qto.colDeclaredVolume'),
    t('qto.colMeshVolume'),
    t('qto.colDiffPct'),
    t('csv.colVolumeSource'),
    t('qto.colQaStatus')
  ];

  const rowToCells = (r: QtoElementRow) => [
    r.modelName,
    r.expressId,
    r.globalId,
    r.ifcClass,
    r.name,
    r.material,
    r.storey,
    r.pkM !== null ? round3(r.pkM) : '',
    round3(r.length),
    round3(r.area),
    round3(r.volume),
    r.declaredVolume !== undefined ? round3(r.declaredVolume) : '',
    r.meshClosed ? round3(r.meshVolume) : '',
    r.volumeDiffPct !== null ? round1(r.volumeDiffPct) : '',
    volumeSourceText(r.volumeSource),
    qaStatusLabel(r.qaStatus)
  ];

  const detailSheet: XlsxWriteSheet = {
    name: t('qto.sheetDetails'),
    headers: detailHeaders,
    rows: rows.map(rowToCells)
  };

  const qaRows = rows.filter((r) => isQtoQaIssue(r.qaStatus));
  const qaSheet: XlsxWriteSheet = {
    name: t('qto.sheetQa'),
    headers: detailHeaders,
    rows: qaRows.map(rowToCells)
  };

  return [summarySheet, detailSheet, qaSheet];
}
