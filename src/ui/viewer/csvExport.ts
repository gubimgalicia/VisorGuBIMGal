import type { ElementDetails, SpatialNode, SpatialTree } from '../../domain/kernel/KernelPort';
import type { AttributeValue, ModelId, PropertySetItem } from '../../domain/models/ModelRecord';
import { formatFixed, getIntlLocale, t } from '../i18n';
import type { ElementQuantities, VolumeSource } from './elementQuantities';

export {
  computeMeshQuantities,
  extractDeclaredQuantities,
  resolveElementQuantities,
  type ElementQuantities,
  type VolumeSource
} from './elementQuantities';

/** One row per group (`class`, `storey`) or one row per element (`element`). */
export type CsvGroupBy = 'class' | 'storey' | 'element';

/** What names each element in a per-element CSV. */
export type CsvLabelField =
  | 'name'
  | 'tag'
  | 'globalId'
  | 'objectType'
  | 'typeName'
  | 'description'
  | 'expressId'
  | 'property';

export const CSV_LABEL_FIELDS: readonly CsvLabelField[] = [
  'name',
  'tag',
  'globalId',
  'objectType',
  'typeName',
  'description',
  'expressId',
  'property'
];

export interface CsvLabelSpec {
  field: CsvLabelField;
  /** Property, quantity or attribute name when `field` is `'property'`, any set, case ignored. */
  propertyName?: string;
}

export interface CsvExportOptions {
  groupBy: CsvGroupBy;
  label: CsvLabelSpec;
}

export interface SpatialElementEntry {
  modelId: ModelId;
  modelName: string;
  expressId: number;
  ifcClass: string;
  name: string;
  storey: string;
}

export interface ElementQuantityRow extends SpatialElementEntry, ElementQuantities {
  globalId?: string;
  /** The value chosen by the export's `CsvLabelSpec`; empty when the element has none. */
  label?: string;
}

export interface MedicionGroupRow {
  group: string;
  count: number;
  length: number;
  area: number;
  volume: number;
  /** Elements whose volume came from an open mesh or no geometry at all. */
  unreliable: number;
}

/**
 * Walks the spatial tree of a model and returns every primary (`via === 'contains'`) element
 * tagged with its enclosing `IfcBuildingStorey` name (or `'Sin planta'` when outside any storey).
 */
export function extractSpatialElements(
  modelId: ModelId,
  modelName: string,
  tree: SpatialTree | undefined
): SpatialElementEntry[] {
  if (!tree) return [];
  const entries: SpatialElementEntry[] = [];

  const visit = (node: SpatialNode, currentStorey: string | null) => {
    const nextStorey =
      node.type === 'IfcBuildingStorey'
        ? node.name?.trim() || t('tree.storeyFallback', { id: node.expressId })
        : currentStorey;

    for (const elem of node.elements) {
      if (elem.via !== 'contains') continue;
      entries.push({
        modelId,
        modelName,
        expressId: elem.expressId,
        ifcClass: elem.type,
        name: elem.name ?? '',
        storey: nextStorey ?? t('csv.noStorey')
      });
    }

    for (const child of node.children) {
      visit(child, nextStorey);
    }
  };

  visit(tree.root, null);

  for (const elem of tree.unassigned) {
    if (elem.via !== 'contains') continue;
    entries.push({
      modelId,
      modelName,
      expressId: elem.expressId,
      ifcClass: elem.type,
      name: elem.name ?? '',
      storey: t('csv.noStorey')
    });
  }

  return entries;
}

function scalarText(val: AttributeValue | undefined): string {
  if (val === undefined || val === null) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val).trim();
  }
  if (Array.isArray(val)) return val.map(scalarText).filter(Boolean).join(', ');
  if ('enum' in val) return val.enum;
  if ('value' in val) return scalarText(val.value);
  return '';
}

function attributeText(details: Partial<ElementDetails> | null | undefined, name: string): string {
  const attrs = details?.attributes;
  if (!attrs) return '';
  if (name in attrs) return scalarText(attrs[name]);
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(attrs)) {
    if (key.toLowerCase() === target) return scalarText(value);
  }
  return '';
}

/**
 * The value of a property, quantity or attribute by name, case ignored, in any of the element's
 * sets (its type's included). The first non-empty one wins, as in colour by property.
 */
export function namedPropertyText(
  details: Partial<ElementDetails> | null | undefined,
  propertyName: string
): string {
  const target = propertyName.trim().toLowerCase();
  if (!target || !details) return '';
  const sets: PropertySetItem[] = [
    ...(details.propertySets ?? []),
    ...((details as { typePropertySets?: PropertySetItem[] }).typePropertySets ?? [])
  ];
  for (const pset of sets) {
    for (const prop of pset.properties) {
      if (prop.name.trim().toLowerCase() !== target) continue;
      if (prop.value === null || prop.value === undefined) continue;
      const text = String(prop.value).trim();
      if (text) return text;
    }
  }
  return attributeText(details, propertyName.trim());
}

/** The label `spec` picks for one element; empty when the element has no such value. */
export function resolveElementLabel(
  entry: Pick<SpatialElementEntry, 'expressId' | 'name'>,
  details: Partial<ElementDetails> | null | undefined,
  spec: CsvLabelSpec
): string {
  switch (spec.field) {
    case 'name':
      return (details?.name ?? entry.name ?? '').trim();
    case 'tag':
      return attributeText(details, 'Tag');
    case 'globalId':
      return (details?.globalId ?? '').trim();
    case 'objectType':
      return attributeText(details, 'ObjectType');
    case 'typeName':
      return (details?.typeObject?.name ?? '').trim();
    case 'description':
      return attributeText(details, 'Description');
    case 'expressId':
      return `#${entry.expressId}`;
    case 'property':
      return namedPropertyText(details, spec.propertyName ?? '');
  }
}

/** Column heading for the label a per-element CSV uses. */
export function labelColumnTitle(spec: CsvLabelSpec): string {
  if (spec.field === 'property') return spec.propertyName?.trim() || t('csv.labels.property');
  return t(`csv.labels.${spec.field}`);
}

function isUnreliable(source: VolumeSource): boolean {
  return source === 'open-mesh' || source === 'none';
}

export function volumeSourceText(source: VolumeSource): string {
  switch (source) {
    case 'ifc':
      return t('csv.sourceIfc');
    case 'mesh':
      return t('csv.sourceMesh');
    case 'mesh-ifc-rejected':
      return t('csv.sourceMeshIfcRejected');
    case 'open-mesh':
      return t('csv.sourceOpenMesh');
    case 'none':
      return t('csv.sourceNone');
  }
}

/**
 * Aggregates element quantity rows by IFC class (`'class'`) or building storey (`'storey'`).
 */
export function aggregateMediciones(
  rows: readonly ElementQuantityRow[],
  groupBy: Exclude<CsvGroupBy, 'element'>
): MedicionGroupRow[] {
  const map = new Map<string, MedicionGroupRow>();

  for (const row of rows) {
    const key = (groupBy === 'class' ? row.ifcClass : row.storey).trim() || t('csv.unclassified');
    const unreliable = isUnreliable(row.volumeSource) ? 1 : 0;
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
      existing.length += row.length;
      existing.area += row.area;
      existing.volume += row.volume;
      existing.unreliable += unreliable;
    } else {
      map.set(key, {
        group: key,
        count: 1,
        length: row.length,
        area: row.area,
        volume: row.volume,
        unreliable
      });
    }
  }

  const intlLocale = getIntlLocale();
  return Array.from(map.values()).sort((a, b) => a.group.localeCompare(b.group, intlLocale));
}

export function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const line = (cells: ReadonlyArray<string | number>) => cells.map(escapeCsvCell).join(',');

function buildGroupedCsv(
  rows: readonly ElementQuantityRow[],
  groupBy: Exclude<CsvGroupBy, 'element'>
): string[] {
  const groups = aggregateMediciones(rows, groupBy);
  const firstCol = groupBy === 'class' ? t('csv.colClass') : t('csv.colStorey');
  const lines = [
    line([
      firstCol,
      t('csv.colElements'),
      t('csv.colLength'),
      t('csv.colArea'),
      t('csv.colVolume'),
      t('csv.colUnreliable')
    ])
  ];

  const total = { count: 0, length: 0, area: 0, volume: 0, unreliable: 0 };
  for (const g of groups) {
    total.count += g.count;
    total.length += g.length;
    total.area += g.area;
    total.volume += g.volume;
    total.unreliable += g.unreliable;
    lines.push(
      line([
        g.group,
        g.count,
        formatFixed(g.length, 3),
        formatFixed(g.area, 3),
        formatFixed(g.volume, 3),
        g.unreliable
      ])
    );
  }
  lines.push(
    line([
      t('csv.totalRow'),
      total.count,
      formatFixed(total.length, 3),
      formatFixed(total.area, 3),
      formatFixed(total.volume, 3),
      total.unreliable
    ])
  );
  return lines;
}

function buildPerElementCsv(rows: readonly ElementQuantityRow[], label: CsvLabelSpec): string[] {
  const showName = label.field !== 'name';
  const showGlobalId = label.field !== 'globalId';
  const showModel = new Set(rows.map((r) => r.modelId)).size > 1;

  const header = [labelColumnTitle(label), t('csv.colClass')];
  if (showName) header.push(t('csv.labels.name'));
  if (showGlobalId) header.push(t('csv.labels.globalId'));
  header.push(t('csv.colStorey'));
  if (showModel) header.push(t('csv.colModel'));
  header.push(t('csv.colLength'), t('csv.colArea'), t('csv.colVolume'), t('csv.colVolumeSource'));

  const intlLocale = getIntlLocale();
  const sorted = [...rows].sort(
    (a, b) =>
      (a.label ?? '').localeCompare(b.label ?? '', intlLocale, { numeric: true }) ||
      a.ifcClass.localeCompare(b.ifcClass, intlLocale) ||
      a.expressId - b.expressId
  );

  const lines = [line(header)];
  const total = { length: 0, area: 0, volume: 0 };
  for (const row of sorted) {
    total.length += row.length;
    total.area += row.area;
    total.volume += row.volume;
    const cells: Array<string | number> = [
      row.label || t('csv.noLabel', { id: row.expressId }),
      row.ifcClass
    ];
    if (showName) cells.push(row.name);
    if (showGlobalId) cells.push(row.globalId ?? '');
    cells.push(row.storey);
    if (showModel) cells.push(row.modelName);
    cells.push(
      formatFixed(row.length, 3),
      formatFixed(row.area, 3),
      formatFixed(row.volume, 4),
      volumeSourceText(row.volumeSource)
    );
    lines.push(line(cells));
  }

  const totalCells: Array<string | number> = [t('csv.totalRow'), String(rows.length)];
  if (showName) totalCells.push('');
  if (showGlobalId) totalCells.push('');
  totalCells.push('');
  if (showModel) totalCells.push('');
  totalCells.push(
    formatFixed(total.length, 3),
    formatFixed(total.area, 3),
    formatFixed(total.volume, 4),
    ''
  );
  lines.push(line(totalCells));
  return lines;
}

/**
 * Formats element quantities as a UTF-8 CSV document (with BOM): one row per IFC class or
 * storey, or one row per element named by `label`.
 */
export function buildMedicionesCsv(
  rows: readonly ElementQuantityRow[],
  groupBy: CsvGroupBy,
  label: CsvLabelSpec = { field: 'name' }
): string {
  const lines = groupBy === 'element' ? buildPerElementCsv(rows, label) : buildGroupedCsv(rows, groupBy);
  return `﻿${lines.join('\r\n')}`;
}
