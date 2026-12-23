import type { ElementDetails } from '../kernel/KernelPort';
import type { ModelBounds } from '../models/ModelRecord';
import { parseIsoDateUtc } from './schedule';
import type {
  ConcretePumpSpec,
  ConstructionMethod,
  MobileCraneSpec,
  ResolvedConstructionMethod,
  ResolvedManeuverKind,
  SiteEquipment,
  SiteEquipmentKind,
  StepInstallSpec,
  TowerCraneSpec
} from './constructabilityTypes';

/** IFC classes that are always rigid/prefabricated assemblies handled without pouring concrete. */
const ALWAYS_RIGID_PRECAST_CLASSES = new Set([
  'ifcwindow',
  'ifcdoor',
  'ifccurtainwall',
  'ifcrailing',
  'ifcmember',
  'ifcplate',
  'ifcroof',
  'ifcpipesegment',
  'ifcductsegment',
  'ifccablecarriersegment',
  'ifcbuildingelementproxy'
]);

/** IFC classes where vertical structural members default to tilt-up rotation when precast. */
const TILT_UP_CLASSES = new Set(['ifccolumn', 'ifcpile']);

/** IFC classes that default to horizontal slide-in when precast. */
const SLIDE_IN_CLASSES = new Set(['ifcwindow', 'ifcdoor', 'ifccurtainwall']);

/** IFC classes that require vertical structural support below when elevated above ground. */
export const SUPPORT_REQUIRED_CLASSES = new Set([
  'ifcbeam',
  'ifcslab',
  'ifcroof',
  'ifcwall',
  'ifcwallstandardcase',
  'ifccolumn',
  'ifcstair',
  'ifcstairflight',
  'ifcbridgepart'
]);

/** Foundation / ground-bearing classes that do not require an installed element underneath. */
export const FOUNDATION_CLASSES = new Set([
  'ifcfooting',
  'ifcpile',
  'ifcdeepfoundation',
  'ifcfoundation',
  'ifcsite',
  'ifcgeographicElement'.toLowerCase()
]);

const PRECAST_RE = /\b(precast|prefab|prefabricad[oa]|pre-cast|steel|acero|timber|madera|metal|alu|aluminio)\b/i;
const CAST_IN_SITU_RE = /\b(cast[\s_-]*in[\s_-]*(place|situ)|in[\s_-]*situ|poured|hormigonad[oa]|hormig[oó]n\s+in\s+situ|cip)\b/i;

export interface ResolvedMethodResult {
  method: ResolvedConstructionMethod;
  source: 'step' | 'ifc' | 'schedule' | 'default';
}

function scanIfcHints(
  elementType: string,
  elementName: string,
  details?: ElementDetails | null
): ResolvedConstructionMethod | null {
  const texts: string[] = [elementName];
  if (details) {
    if (details.name) texts.push(details.name);
    if (details.type) texts.push(details.type);
    const pred = details.attributes?.PredefinedType;
    if (typeof pred === 'string') texts.push(pred);
    const objType = details.attributes?.ObjectType;
    if (typeof objType === 'string') texts.push(objType);
    for (const mat of details.materials ?? []) {
      if (mat.name) texts.push(mat.name);
    }
    for (const ps of details.propertySets ?? []) {
      for (const prop of ps.properties) {
        const pn = prop.name.toLowerCase();
        if (
          pn.includes('method') ||
          pn.includes('construct') ||
          pn.includes('precast') ||
          pn.includes('cast') ||
          pn.includes('material') ||
          pn.includes('fabrication')
        ) {
          if (prop.value !== null && prop.value !== undefined) {
            texts.push(String(prop.value));
          }
        }
      }
    }
  }

  const joined = texts.join(' ');
  if (CAST_IN_SITU_RE.test(joined)) return 'cast-in-situ';
  if (PRECAST_RE.test(joined)) return 'precast';
  if (ALWAYS_RIGID_PRECAST_CLASSES.has(elementType.toLowerCase())) return 'precast';
  return null;
}

/**
 * Resolves whether an element is installed as `'precast'` (crane-lifted rigid piece) or
 * `'cast-in-situ'` (poured in place via concrete pump), honoring:
 * 1) Explicit per-step override (`stepInstall.method`),
 * 2) Schedule-level explicit method (`scheduleDefault` if `'precast'` or `'cast-in-situ'`), unless
 *    step explicitly asked for `'auto'`,
 * 3) IFC class / property / material / name heuristics,
 * 4) Default fallback (`'precast'`).
 */
export function resolveConstructionMethod(
  elementType: string,
  elementName: string,
  stepInstall?: StepInstallSpec,
  scheduleDefault?: ConstructionMethod,
  details?: ElementDetails | null
): ResolvedMethodResult {
  if (stepInstall?.method === 'precast' || stepInstall?.method === 'cast-in-situ') {
    return { method: stepInstall.method, source: 'step' };
  }

  const preferAuto = stepInstall?.method === 'auto' || scheduleDefault === 'auto' || !scheduleDefault;
  if (!preferAuto && (scheduleDefault === 'precast' || scheduleDefault === 'cast-in-situ')) {
    // Even if schedule default is cast-in-situ, windows/doors/steel elements remain rigid precast.
    if (scheduleDefault === 'cast-in-situ' && ALWAYS_RIGID_PRECAST_CLASSES.has(elementType.toLowerCase())) {
      return { method: 'precast', source: 'ifc' };
    }
    return { method: scheduleDefault, source: 'schedule' };
  }

  const ifcHint = scanIfcHints(elementType, elementName, details);
  if (ifcHint) return { method: ifcHint, source: 'ifc' };

  if (scheduleDefault === 'precast' || scheduleDefault === 'cast-in-situ') {
    return { method: scheduleDefault, source: 'schedule' };
  }
  return { method: 'precast', source: 'default' };
}

/**
 * Resolves the installation maneuver for an element given its IFC class, resolved construction
 * method, and optional per-step maneuver override.
 */
export function resolveInstallManeuver(
  elementType: string,
  method: ResolvedConstructionMethod,
  stepInstall?: StepInstallSpec
): ResolvedManeuverKind {
  if (stepInstall?.maneuver && stepInstall.maneuver !== 'auto') {
    return stepInstall.maneuver;
  }
  if (method === 'cast-in-situ') {
    return 'pour-in-place';
  }
  const lower = elementType.toLowerCase();
  if (TILT_UP_CLASSES.has(lower)) return 'tilt-up';
  if (SLIDE_IN_CLASSES.has(lower)) return 'horizontal-slide';
  return 'vertical-drop';
}

/** Checks whether a piece of site equipment is active on `dateIso` (inclusive start, exclusive end). */
export function isEquipmentActiveOnDate(eq: SiteEquipment, dateIso: string): boolean {
  const cur = parseIsoDateUtc(dateIso);
  if (eq.activeFrom && cur < parseIsoDateUtc(eq.activeFrom)) return false;
  if (eq.activeTo && cur >= parseIsoDateUtc(eq.activeTo)) return false;
  return true;
}

/** Returns true if `eq` can serve an installation with `method`. */
export function isEquipmentCompatible(eq: SiteEquipment, method: ResolvedConstructionMethod): boolean {
  if (method === 'cast-in-situ') return eq.kind === 'concrete-pump';
  return eq.kind === 'tower-crane' || eq.kind === 'mobile-crane';
}

/**
 * Estimates allowable crane load capacity (kg) at horizontal radius `radiusM` via hyperbolic
 * moment interpolation (`M = cap * r`) between `minRadiusM` and `maxRadiusM`, matching real
 * tower/mobile crane load charts. Returns `null` when the crane has no capacity chart configured.
 */
export function interpolateCraneCapacityKg(
  crane: TowerCraneSpec | MobileCraneSpec,
  radiusM: number
): number | null {
  const maxCap = crane.maxCapacityKg;
  const tipCap = crane.tipCapacityKg;
  if (maxCap === undefined && tipCap === undefined) return null;
  const rMin = Math.max(0.5, crane.minRadiusM);
  const rMax = Math.max(rMin + 0.5, crane.kind === 'tower-crane' ? crane.jibLengthM : crane.maxRadiusM);
  const r = Math.max(rMin, Math.min(rMax, radiusM));
  const cMax = maxCap ?? tipCap!;
  const cTip = tipCap ?? cMax;
  if (r <= rMin) return cMax;
  if (r >= rMax) return cTip;
  // Constant-moment curve scaled to endpoints: smoother and more conservative than linear.
  const t = (1 / r - 1 / rMin) / (1 / rMax - 1 / rMin);
  return Math.max(0, cMax + (cTip - cMax) * t);
}

/**
 * Estimates element weight (kg) from IFC details (`GrossWeight` / `NetWeight` / `NetVolume`)
 * or, if unavailable, from its bounding box volume with conservative concrete/steel density.
 */
export function estimateElementWeightKg(
  elementType: string,
  box: readonly [number, number, number, number, number, number],
  details?: ElementDetails | null
): number | null {
  if (details) {
    for (const ps of details.propertySets ?? []) {
      for (const prop of ps.properties) {
        const pn = prop.name.toLowerCase();
        const val = typeof prop.value === 'number' ? prop.value : Number(prop.value);
        if (!Number.isFinite(val) || val <= 0) continue;
        if (pn === 'grossweight' || pn === 'netweight' || pn === 'mass' || pn === 'weight') {
          return val;
        }
      }
    }
    for (const ps of details.propertySets ?? []) {
      for (const prop of ps.properties) {
        const pn = prop.name.toLowerCase();
        const val = typeof prop.value === 'number' ? prop.value : Number(prop.value);
        if (!Number.isFinite(val) || val <= 0) continue;
        if (pn === 'netvolume' || pn === 'grossvolume' || pn === 'volume') {
          return val * 2400; // reinforced concrete density (kg/m³)
        }
      }
    }
  }
  const dx = Math.max(0, box[3] - box[0]);
  const dy = Math.max(0, box[4] - box[1]);
  const dz = Math.max(0, box[5] - box[2]);
  const vol = dx * dy * dz;
  if (vol <= 1e-6) return null;
  const lower = elementType.toLowerCase();
  const fillFactor = lower.includes('beam') || lower.includes('column') ? 0.65 : 0.45;
  return vol * fillFactor * 2400;
}

/**
 * Creates a ready-to-use piece of site equipment positioned just outside the loaded model bounds
 * with reach & height automatically sized to cover the structure.
 */
export function suggestSiteEquipment(
  kind: SiteEquipmentKind,
  bounds: ModelBounds | null | undefined,
  existing: readonly SiteEquipment[]
): SiteEquipment {
  const sameKindCount = existing.filter((e) => e.kind === kind).length;
  const idx = sameKindCount + 1;
  const prefix = kind === 'tower-crane' ? 'TC' : kind === 'mobile-crane' ? 'MC' : 'CP';
  let id = `${prefix}${idx}`;
  let suffix = idx;
  while (existing.some((e) => e.id === id)) {
    suffix++;
    id = `${prefix}${suffix}`;
  }

  const minX = bounds?.min.x ?? 0;
  const minY = bounds?.min.y ?? 0;
  const minZ = bounds?.min.z ?? 0;
  const maxX = bounds?.max.x ?? 20;
  const maxY = bounds?.max.y ?? 20;
  const maxZ = bounds?.max.z ?? 12;

  const spanX = Math.max(5, maxX - minX);
  const spanY = Math.max(5, maxY - minY);
  const heightZ = Math.max(6, maxZ - minZ);
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;
  const diag = Math.hypot(spanX, spanY);
  const offset = 6 + sameKindCount * 4;

  if (kind === 'tower-crane') {
    const base: [number, number, number] = [
      Math.round((maxX + offset) * 100) / 100,
      Math.round(midY * 100) / 100,
      Math.round(minZ * 100) / 100
    ];
    const jibLengthM = Math.max(25, Math.ceil((diag + offset + 6) / 5) * 5);
    const mastHeightM = Math.max(18, Math.ceil((heightZ + 10) / 2) * 2);
    return {
      id,
      name: `Tower Crane ${idx}`,
      kind: 'tower-crane',
      base,
      mastHeightM,
      jibLengthM,
      minRadiusM: 3,
      counterJibLengthM: Math.max(8, Math.round(jibLengthM * 0.25)),
      mastRadiusM: 1.0,
      maxCapacityKg: 12_000,
      tipCapacityKg: 3_000,
      visible: true
    } satisfies TowerCraneSpec;
  }

  if (kind === 'mobile-crane') {
    const base: [number, number, number] = [
      Math.round((minX - offset) * 100) / 100,
      Math.round(midY * 100) / 100,
      Math.round(minZ * 100) / 100
    ];
    const maxRadiusM = Math.max(20, Math.ceil((diag + offset + 4) / 5) * 5);
    const maxTipHeightM = Math.max(20, Math.ceil((heightZ + 10) / 2) * 2);
    return {
      id,
      name: `Mobile Crane ${idx}`,
      kind: 'mobile-crane',
      base,
      boomPivotHeightM: 3.0,
      maxBoomLengthM: Math.ceil(Math.hypot(maxRadiusM, maxTipHeightM)),
      maxRadiusM,
      minRadiusM: 4,
      maxTipHeightM,
      boomRadiusM: 0.6,
      outriggerSpanM: 7.0,
      maxCapacityKg: 25_000,
      tipCapacityKg: 4_000,
      visible: true
    } satisfies MobileCraneSpec;
  }

  // Concrete pump positioned on the South/front edge of the site.
  const base: [number, number, number] = [
    Math.round(midX * 100) / 100,
    Math.round((minY - offset) * 100) / 100,
    Math.round(minZ * 100) / 100
  ];
  const horizontalReachM = Math.max(24, Math.ceil((diag + offset + 4) / 4) * 4);
  const verticalReachM = Math.max(20, Math.ceil((heightZ + 10) / 4) * 4);
  return {
    id,
    name: `Concrete Pump ${idx}`,
    kind: 'concrete-pump',
    pumpType: 'boom-truck',
    base,
    verticalReachM,
    horizontalReachM,
    minReachM: 3.5,
    boomPivotHeightM: 3.5,
    hoseDropLengthM: 4.0,
    boomClearanceRadiusM: 0.45,
    visible: true
  } satisfies ConcretePumpSpec;
}
