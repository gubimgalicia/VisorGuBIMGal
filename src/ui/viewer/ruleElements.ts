import type { RuleElementInput } from '../../domain/cost/budgetRules';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type {
  AttributeValue,
  MaterialInfo,
  ModelId,
  ModelRecord,
  SelectedElementDetails
} from '../../domain/models/ModelRecord';
import { extractSpatialElements, type SpatialElementEntry } from './csvExport';
import { DEFAULT_QA_TOLERANCE_PCT, resolveElementQuantitiesDetailed } from './elementQuantities';

export interface CollectRuleElementsOptions {
  models: readonly ModelRecord[];
  spatialTrees: Readonly<Record<ModelId, SpatialTree | undefined>>;
  kernel: Pick<KernelPort, 'getElementDetails' | 'elementMesh'>;
  /** Measure hidden models alongside visible ones (default true for budgeting). */
  includeHiddenModels?: boolean;
  qaTolerancePct?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface CollectRuleElementsResult {
  elements: RuleElementInput[];
  hiddenModelsIncluded: number;
  hiddenModelsOmitted: number;
}

function attrToString(val: AttributeValue | undefined): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) return val.map(attrToString).filter(Boolean).join(', ');
  if ('enum' in val) return val.enum;
  if ('value' in val) return attrToString(val.value);
  return '';
}

function extractMaterialNames(materials: readonly MaterialInfo[] | undefined): string {
  if (!materials || materials.length === 0) return '';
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
    if (m.layers) for (const l of m.layers) add(l.name);
    if (m.constituents) for (const c of m.constituents) add(c.material ?? c.name);
    if (m.profiles) for (const p of m.profiles) add(p.material ?? p.name);
    add(m.name);
  }
  return names.join(' / ');
}

type PartialDetails = Pick<SelectedElementDetails, 'typeObject' | 'attributes' | 'propertySets'>;

function extractElementType(details: PartialDetails | null): string {
  if (!details) return '';
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (s: string) => {
    const clean = s.trim();
    if (!clean) return;
    const k = clean.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      parts.push(clean);
    }
  };
  if (details.typeObject?.name) add(details.typeObject.name);
  add(attrToString(details.attributes?.ObjectType));
  add(attrToString(details.attributes?.PredefinedType));
  return parts.join(' / ');
}

function extractPropertiesMap(details: PartialDetails | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!details) return out;
  for (const pset of details.propertySets ?? []) {
    const psetName = (pset.name ?? '').trim();
    for (const prop of pset.properties ?? []) {
      const propName = (prop.name ?? '').trim();
      if (!propName) continue;
      const valStr = prop.value === null || prop.value === undefined ? '' : String(prop.value).trim();
      if (psetName) out[`${psetName}.${propName}`] = valStr;
      if (!Object.hasOwn(out, propName) || !out[propName]) out[propName] = valStr;
    }
  }
  for (const [k, v] of Object.entries(details.attributes ?? {})) {
    const s = attrToString(v);
    if (s && !Object.hasOwn(out, k)) out[k] = s;
  }
  return out;
}

/**
 * Collects measured elements and full IFC metadata (class, type, material, storey, property sets)
 * from the open models for rule-based budget generation, using only trustworthy quantities.
 */
export async function collectRuleElements(
  options: CollectRuleElementsOptions
): Promise<CollectRuleElementsResult> {
  const {
    models,
    spatialTrees,
    kernel,
    includeHiddenModels = true,
    qaTolerancePct = DEFAULT_QA_TOLERANCE_PCT,
    onProgress,
    signal
  } = options;

  const ready = models.filter((m) => m.status === 'ready');
  const visible = ready.filter((m) => m.visible);
  const hiddenCount = ready.length - visible.length;
  const targetModels = includeHiddenModels || visible.length === 0 ? ready : visible;
  const hiddenModelsIncluded = targetModels === ready ? hiddenCount : 0;
  const hiddenModelsOmitted = targetModels === ready ? 0 : hiddenCount;

  const entries: SpatialElementEntry[] = [];
  for (const model of targetModels) {
    const all = extractSpatialElements(model.id, model.fileName, spatialTrees[model.id]);
    for (const e of all) entries.push(e);
  }

  const total = entries.length;
  onProgress?.(0, total);
  const elements: RuleElementInput[] = [];
  const BATCH_SIZE = 16;

  for (let i = 0; i < total; i += BATCH_SIZE) {
    if (signal?.aborted) {
      throw new DOMException('Rule element collection aborted', 'AbortError');
    }
    const slice = entries.slice(i, i + BATCH_SIZE);
    const evaluated = await Promise.all(
      slice.map(async (entry) => {
        const [details, mesh] = await Promise.all([
          kernel.getElementDetails({ modelId: entry.modelId, expressId: entry.expressId }),
          kernel.elementMesh(entry.modelId, entry.expressId)
        ]);
        const q = resolveElementQuantitiesDetailed(details, mesh, qaTolerancePct);
        const noVolume = q.qaStatus === 'open-mesh' || q.qaStatus === 'no-geometry';
        const el: RuleElementInput = {
          modelId: entry.modelId,
          modelName: entry.modelName,
          expressId: entry.expressId,
          globalId: details?.globalId?.trim() ?? '',
          ifcClass: entry.ifcClass,
          name: entry.name || details?.name || `#${entry.expressId}`,
          storey: entry.storey,
          elementType: extractElementType(details),
          material: extractMaterialNames(details?.materials),
          properties: extractPropertiesMap(details),
          volume: noVolume ? undefined : q.volume,
          qaStatus: q.qaStatus,
          usableArea: q.usableArea,
          usableLength: q.usableLength,
          usableWeight: q.usableWeight
        };
        return el;
      })
    );
    for (const el of evaluated) elements.push(el);
    onProgress?.(Math.min(i + slice.length, total), total);
  }

  return { elements, hiddenModelsIncluded, hiddenModelsOmitted };
}
