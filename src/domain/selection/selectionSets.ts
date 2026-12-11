import {
  bindAlignmentToModel,
  formatStationPk,
  type AlignmentProjection,
  type BoundAlignment,
  type HorizontalAlignment
} from '../alignment/landXml';
import { t } from '../../shared/i18n';
import type { ClashSetSpec } from '../clash/ClashTypes';
import type { ElementDetails, KernelPort, SpatialNode, SpatialTree } from '../kernel/KernelPort';
import type { AttributeValue, MaterialInfo, ModelId, ModelRecord, PropertySetItem } from '../models/ModelRecord';

/** How multiple criteria in a Selection Set combine (`all` = AND, `any` = OR). */
export type SelectionLogic = 'all' | 'any';

export type SelectionPropertyOperator = 'contains' | 'equals' | 'exists' | 'gt' | 'lt';

export type SelectionCriterion =
  | { kind: 'class'; value: string }
  | { kind: 'name'; value: string }
  | { kind: 'storey'; value: string }
  | { kind: 'material'; value: string }
  | {
      kind: 'property';
      propertyName: string;
      operator: SelectionPropertyOperator;
      value: string;
    }
  | {
      kind: 'pkRange';
      minPkM: number;
      maxPkM: number;
      alignmentName?: string;
    };

/**
 * Persistent smart selection set (F6): compound filter over IFC class, name, storey, material,
 * properties/quantities, and LandXML PK station range. Reusable across visibility, coloring,
 * clash detection, QTO (Q1), and 4D scheduling (S4D).
 */
export interface SelectionSet {
  id: string;
  name: string;
  colorHex: string;
  logic: SelectionLogic;
  criteria: SelectionCriterion[];
  createdAt: number;
  updatedAt: number;
}

export interface SelectionSetMatches {
  matches: Record<ModelId, number[]>;
  totalCount: number;
}

export interface SelectionSetEvaluationContext {
  models: readonly ModelRecord[];
  spatialTrees: Readonly<Record<ModelId, SpatialTree | undefined>>;
  kernel: Pick<KernelPort, 'findElements' | 'getElementDetails' | 'elementMesh'>;
  alignments?: readonly HorizontalAlignment[];
  activeAlignmentName?: string;
}

export const SELECTION_SET_COLORS: readonly string[] = [
  '#0099cc', // Galicia sky blue
  '#f97316', // orange
  '#22c55e', // green
  '#a855f7', // purple
  '#eab308', // amber
  '#ec4899', // pink
  '#14b8a6', // teal
  '#ef4444'  // red
];

const VALID_OPERATORS = new Set<SelectionPropertyOperator>(['contains', 'equals', 'exists', 'gt', 'lt']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function isValidSelectionCriterion(raw: unknown): raw is SelectionCriterion {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return false;
  switch (raw.kind) {
    case 'class':
    case 'name':
    case 'storey':
    case 'material':
      return typeof raw.value === 'string';
    case 'property':
      return (
        typeof raw.propertyName === 'string' &&
        typeof raw.operator === 'string' &&
        VALID_OPERATORS.has(raw.operator as SelectionPropertyOperator) &&
        typeof raw.value === 'string'
      );
    case 'pkRange':
      return (
        typeof raw.minPkM === 'number' &&
        Number.isFinite(raw.minPkM) &&
        typeof raw.maxPkM === 'number' &&
        Number.isFinite(raw.maxPkM) &&
        (raw.alignmentName === undefined || typeof raw.alignmentName === 'string')
      );
    default:
      return false;
  }
}

export function isValidSelectionSet(raw: unknown): raw is SelectionSet {
  if (!isRecord(raw)) return false;
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0) return false;
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) return false;
  if (typeof raw.colorHex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(raw.colorHex)) return false;
  if (raw.logic !== 'all' && raw.logic !== 'any') return false;
  if (!Array.isArray(raw.criteria) || !raw.criteria.every(isValidSelectionCriterion)) return false;
  return true;
}

/** Whether a criterion carries enough input to evaluate meaningfully. */
export function isActiveCriterion(c: SelectionCriterion): boolean {
  switch (c.kind) {
    case 'class':
    case 'name':
    case 'storey':
    case 'material':
      return c.value.trim().length > 0;
    case 'property':
      // Without a value, 'contains' would match every element and 'equals' none: not a filter yet.
      return c.operator === 'exists'
        ? c.propertyName.trim().length > 0
        : c.value.trim().length > 0;
    case 'pkRange':
      return Number.isFinite(c.minPkM) && Number.isFinite(c.maxPkM);
  }
}

/**
 * Whether a point projected on an alignment lies within `[lo, hi]`. A point before the start or
 * past the end projects onto that end (`clamped`): its station is carried on along the end tangent
 * so an element far beyond the alignment does not count as being at its first or last PK.
 */
export function isStationInRange(
  proj: Pick<AlignmentProjection, 'station' | 'point' | 'tangent' | 'clamped'>,
  xy: readonly [number, number],
  lo: number,
  hi: number
): boolean {
  let station = proj.station;
  if (proj.clamped) {
    const along =
      (xy[0] - proj.point[0]) * proj.tangent[0] + (xy[1] - proj.point[1]) * proj.tangent[1];
    station += along;
  }
  return station >= lo && station <= hi;
}

export function hexToPackedRgba(hex: string): number {
  const clean = hex.replace(/^#/, '');
  const r = parseInt(clean.slice(0, 2), 16) & 0xff;
  const g = parseInt(clean.slice(2, 4), 16) & 0xff;
  const b = parseInt(clean.slice(4, 6), 16) & 0xff;
  return (((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0);
}

interface TreeCandidate {
  expressId: number;
  type: string;
  name: string;
  storey: string;
}

function collectModelCandidates(tree: SpatialTree, includeSpaces: boolean): TreeCandidate[] {
  const byId = new Map<number, TreeCandidate>();
  const visit = (node: SpatialNode, currentStorey: string) => {
    const nextStorey =
      node.type === 'IfcBuildingStorey'
        ? (node.name?.trim() || `#${node.expressId}`)
        : currentStorey;
    if (includeSpaces && node.type === 'IfcSpace' && !byId.has(node.expressId)) {
      byId.set(node.expressId, {
        expressId: node.expressId,
        type: node.type,
        name: node.name?.trim() || '',
        storey: nextStorey
      });
    }
    for (const el of node.elements) {
      if (!includeSpaces && el.type === 'IfcSpace') continue;
      if (!byId.has(el.expressId)) {
        byId.set(el.expressId, {
          expressId: el.expressId,
          type: el.type,
          name: el.name?.trim() || '',
          storey: nextStorey
        });
      }
    }
    for (const child of node.children) {
      visit(child, nextStorey);
    }
  };
  visit(tree.root, '');
  for (const el of tree.unassigned) {
    if (!includeSpaces && el.type === 'IfcSpace') continue;
    if (!byId.has(el.expressId)) {
      byId.set(el.expressId, {
        expressId: el.expressId,
        type: el.type,
        name: el.name?.trim() || '',
        storey: ''
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.expressId - b.expressId);
}

function extractMaterialNames(materials: readonly MaterialInfo[] | undefined): string[] {
  if (!materials || materials.length === 0) return [];
  const names: string[] = [];
  for (const mat of materials) {
    if (mat.name?.trim()) names.push(mat.name.trim());
    for (const layer of mat.layers ?? []) {
      if (layer.name?.trim()) names.push(layer.name.trim());
    }
    for (const prof of mat.profiles ?? []) {
      if (prof.material?.trim()) names.push(prof.material.trim());
      if (prof.name?.trim()) names.push(prof.name.trim());
    }
    for (const c of mat.constituents ?? []) {
      if (c.material?.trim()) names.push(c.material.trim());
      if (c.name?.trim()) names.push(c.name.trim());
    }
  }
  return names;
}

function unwrapAttr(val: AttributeValue | undefined): string | number | boolean | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.length > 0 ? unwrapAttr(val[0]) : null;
  if ('enum' in val) return val.enum;
  if ('value' in val) return unwrapAttr(val.value);
  return null;
}

function extractPropertyValues(details: ElementDetails | null, propertyName: string): (string | number | boolean)[] {
  if (!details) return [];
  const needle = propertyName.trim().toLowerCase();
  const out: (string | number | boolean)[] = [];
  const allSets: PropertySetItem[] = [
    ...(details.propertySets ?? []),
    ...(((details as unknown as { typePropertySets?: PropertySetItem[] })?.typePropertySets) ?? [])
  ];
  for (const pset of allSets) {
    for (const prop of pset.properties) {
      if (needle && prop.name.trim().toLowerCase() !== needle) continue;
      if (prop.value !== null && prop.value !== undefined && String(prop.value).trim() !== '') {
        out.push(prop.value);
      }
    }
  }
  if (details.attributes) {
    for (const [key, raw] of Object.entries(details.attributes)) {
      if (needle && key.trim().toLowerCase() !== needle) continue;
      const scalar = unwrapAttr(raw);
      if (scalar !== null && String(scalar).trim() !== '') {
        out.push(scalar);
      }
    }
  }
  return out;
}

function parseNumeric(val: string | number | boolean): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'boolean') return null;
  const cleaned = val.trim().replace(',', '.');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function matchPropertyCriterion(
  details: ElementDetails | null,
  criterion: Extract<SelectionCriterion, { kind: 'property' }>
): boolean {
  const values = extractPropertyValues(details, criterion.propertyName);
  if (values.length === 0) return false;
  if (criterion.operator === 'exists') return true;
  const target = criterion.value.trim();
  const targetLower = target.toLowerCase();
  if (criterion.operator === 'contains') {
    return values.some((v) => String(v).toLowerCase().includes(targetLower));
  }
  if (criterion.operator === 'equals') {
    return values.some((v) => String(v).trim().toLowerCase() === targetLower);
  }
  const threshold = parseNumeric(target);
  if (threshold === null) return false;
  if (criterion.operator === 'gt') {
    return values.some((v) => {
      const n = parseNumeric(v);
      return n !== null && n > threshold;
    });
  }
  return values.some((v) => {
    const n = parseNumeric(v);
    return n !== null && n < threshold;
  });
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

function matchTreeCriterion(
  candidate: TreeCandidate,
  criterion: Extract<SelectionCriterion, { kind: 'class' | 'name' | 'storey' }>
): boolean {
  const needle = criterion.value.trim().toLowerCase();
  if (!needle) return true;
  if (criterion.kind === 'class') return candidate.type.toLowerCase().includes(needle);
  if (criterion.kind === 'name') return candidate.name.toLowerCase().includes(needle);
  return candidate.storey.toLowerCase().includes(needle);
}

/**
 * Evaluates a compound Selection Set across all ready federated models.
 * Cheap tree criteria run first for AND sets to minimize `getElementDetails` / `elementMesh` calls.
 */
export async function evaluateSelectionSet(
  set: Pick<SelectionSet, 'logic' | 'criteria'>,
  ctx: SelectionSetEvaluationContext
): Promise<SelectionSetMatches> {
  const criteria = set.criteria.filter(isActiveCriterion);
  const matches: Record<ModelId, number[]> = {};
  if (criteria.length === 0) {
    return { matches, totalCount: 0 };
  }

  const includeSpaces = criteria.some(
    (c) => c.kind === 'class' && c.value.trim().toLowerCase().includes('ifcspace')
  );
  const alignments = ctx.alignments ?? [];
  let totalCount = 0;

  for (const model of ctx.models) {
    if (model.status !== 'ready') continue;
    const tree = ctx.spatialTrees[model.id];
    if (!tree) continue;
    const allCandidates = collectModelCandidates(tree, includeSpaces);
    if (allCandidates.length === 0) continue;

    // Bind any required LandXML alignments to this model once.
    const boundByKey = new Map<string, BoundAlignment | null>();
    const resolveBound = (alignmentName?: string): BoundAlignment | null => {
      const key = alignmentName ?? '__active__';
      if (boundByKey.has(key)) return boundByKey.get(key) ?? null;
      // A named alignment that is not loaded matches nothing; it never falls back to another one.
      const chosen = alignmentName
        ? alignments.find((a) => a.name === alignmentName)
        : ((ctx.activeAlignmentName
            ? alignments.find((a) => a.name === ctx.activeAlignmentName)
            : undefined) ?? alignments[0]);
      const bound = chosen ? bindAlignmentToModel(chosen, model.coordinateReference, model.bounds) : null;
      boundByKey.set(key, bound);
      return bound;
    };

    const detailsCache = new Map<number, ElementDetails | null>();
    const centroidCache = new Map<number, [number, number] | null>();

    const getDetails = async (expressId: number): Promise<ElementDetails | null> => {
      if (detailsCache.has(expressId)) return detailsCache.get(expressId) ?? null;
      const d = await ctx.kernel.getElementDetails({ modelId: model.id, expressId });
      detailsCache.set(expressId, d);
      return d;
    };

    const getCentroid = async (expressId: number): Promise<[number, number] | null> => {
      if (centroidCache.has(expressId)) return centroidCache.get(expressId) ?? null;
      const mesh = await ctx.kernel.elementMesh(model.id, expressId);
      const xy = mesh ? meshCentroidXY(mesh.positions) : null;
      centroidCache.set(expressId, xy);
      return xy;
    };

    // Order criteria cheapest-first: tree -> details (material/property) -> mesh (pkRange).
    const costOf = (c: SelectionCriterion): number => {
      if (c.kind === 'class' || c.kind === 'name' || c.kind === 'storey') return 0;
      if (c.kind === 'material' || c.kind === 'property') return 1;
      return 2;
    };
    const ordered = [...criteria].sort((a, b) => costOf(a) - costOf(b));

    const matchedIds: number[] = [];
    for (const candidate of allCandidates) {
      let matched = set.logic === 'all';
      for (const c of ordered) {
        let hit = false;
        if (c.kind === 'class' || c.kind === 'name' || c.kind === 'storey') {
          hit = matchTreeCriterion(candidate, c);
        } else if (c.kind === 'material') {
          const details = await getDetails(candidate.expressId);
          const needle = c.value.trim().toLowerCase();
          hit = extractMaterialNames(details?.materials).some((m) =>
            m.toLowerCase().includes(needle)
          );
        } else if (c.kind === 'property') {
          const details = await getDetails(candidate.expressId);
          hit = matchPropertyCriterion(details, c);
        } else if (c.kind === 'pkRange') {
          const bound = resolveBound(c.alignmentName);
          if (bound) {
            const xy = await getCentroid(candidate.expressId);
            if (xy) {
              const proj = bound.projectLocal(xy[0], xy[1]);
              const lo = Math.min(c.minPkM, c.maxPkM);
              const hi = Math.max(c.minPkM, c.maxPkM);
              hit = isStationInRange(proj, xy, lo, hi);
            }
          }
        }

        if (set.logic === 'all' && !hit) {
          matched = false;
          break;
        }
        if (set.logic === 'any' && hit) {
          matched = true;
          break;
        }
      }
      if (matched) matchedIds.push(candidate.expressId);
    }

    if (matchedIds.length > 0) {
      matches[model.id] = matchedIds;
      totalCount += matchedIds.length;
    }
  }

  return { matches, totalCount };
}

/** Converts evaluated Selection Set matches to `ClashSetSpec[]` for `ClashPanel`. */
export function selectionSetToClashSpecs(result: SelectionSetMatches): ClashSetSpec[] {
  const specs: ClashSetSpec[] = [];
  for (const [modelId, expressIds] of Object.entries(result.matches)) {
    if (expressIds.length > 0) {
      specs.push({ modelId, expressIds: [...expressIds] });
    }
  }
  return specs;
}

export interface SelectionSetColorScheme {
  legend: { label: string; hex: string; rgba: number; count: number }[];
  colorsByModel: Map<ModelId, Map<number, number>>;
}

/**
 * Builds a 3D color-override scheme from one or more evaluated Selection Sets.
 * Earlier sets win when an element belongs to multiple sets.
 */
export function buildSelectionSetColorScheme(
  evaluated: readonly { set: SelectionSet; result: SelectionSetMatches }[]
): SelectionSetColorScheme {
  const colorsByModel = new Map<ModelId, Map<number, number>>();
  const legend: SelectionSetColorScheme['legend'] = [];

  for (const { set, result } of evaluated) {
    const rgba = hexToPackedRgba(set.colorHex);
    let assigned = 0;
    for (const [modelId, ids] of Object.entries(result.matches)) {
      let modelMap = colorsByModel.get(modelId);
      if (!modelMap) {
        modelMap = new Map<number, number>();
        colorsByModel.set(modelId, modelMap);
      }
      for (const id of ids) {
        if (!modelMap.has(id)) {
          modelMap.set(id, rgba);
          assigned++;
        }
      }
    }
    if (assigned > 0) {
      legend.push({ label: set.name, hex: set.colorHex, rgba, count: assigned });
    }
  }

  return { legend, colorsByModel };
}

/** Short human-readable summary of a criterion for compact chips/tooltips. */
export function formatCriterionChip(c: SelectionCriterion): string {
  switch (c.kind) {
    case 'class':
      return `IFC: ${c.value}`;
    case 'name':
      return t('selectionSets.chipName', { value: c.value });
    case 'storey':
      return t('selectionSets.chipStorey', { value: c.value });
    case 'material':
      return t('selectionSets.chipMaterial', { value: c.value });
    case 'property':
      return c.operator === 'exists'
        ? `${c.propertyName} ≠ ∅`
        : `${c.propertyName || '*'} ${c.operator === 'contains' ? '~' : c.operator === 'equals' ? '=' : c.operator === 'gt' ? '>' : '<'} ${c.value}`;
    case 'pkRange':
      return `PK ${formatStationPk(c.minPkM, 0)}–${formatStationPk(c.maxPkM, 0)}`;
  }
}
