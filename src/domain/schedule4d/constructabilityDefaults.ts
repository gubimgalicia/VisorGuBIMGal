import { t } from '../../shared/i18n';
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
 * 4) Default fallback: `'cast-in-situ'` for footings and piles, `'precast'` for the rest.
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
  // Footings, pile caps and bored piles are poured unless the model says otherwise.
  if (FOUNDATION_CLASSES.has(elementType.toLowerCase())) {
    return { method: 'cast-in-situ', source: 'default' };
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

/** A size of telescopic all-terrain crane. */
export interface MobileCraneClass {
  /** Rated capacity its class is known by (t). */
  ratedT: number;
  boomLengthM: number;
  maxRadiusM: number;
  /** Ends of the capacity curve (kg), at `MOBILE_MIN_RADIUS_M` and at `maxRadiusM`. */
  maxCapacityKg: number;
  tipCapacityKg: number;
  outriggerSpanM: number;
  /** Relative cost of having it on site, mobilisation included. */
  cost: number;
}

const MOBILE_MIN_RADIUS_M = 3;
const BOOM_PIVOT_M = 3;
/** Boom tip over the top of the load: slings and hook block, as `buildMobileCraneRig` draws them. */
const HOOK_CLEARANCE_M = 4;

/**
 * Sizes on the market. The curve between both ends (see `interpolateCraneCapacityKg`) was set to
 * stay at or under the manufacturer's tables for the main boom on full counterweight and outriggers:
 * Liebherr LTM 1060-3.1, 1110-5.1, 1200-5.1, 1300-6.2 and 1500-8.1. Good to choose a size, not to
 * plan a lift: that takes the chart of the crane actually hired.
 */
export const MOBILE_CRANE_CLASSES: readonly MobileCraneClass[] = [
  { ratedT: 60, boomLengthM: 48, maxRadiusM: 40, maxCapacityKg: 50_000, tipCapacityKg: 900, outriggerSpanM: 6.3, cost: 2 },
  { ratedT: 100, boomLengthM: 60, maxRadiusM: 47, maxCapacityKg: 100_000, tipCapacityKg: 2_000, outriggerSpanM: 7, cost: 2.4 },
  { ratedT: 200, boomLengthM: 72, maxRadiusM: 56, maxCapacityKg: 200_000, tipCapacityKg: 3_900, outriggerSpanM: 8.3, cost: 3.2 },
  { ratedT: 300, boomLengthM: 78, maxRadiusM: 60, maxCapacityKg: 275_000, tipCapacityKg: 4_000, outriggerSpanM: 8.5, cost: 4 },
  { ratedT: 500, boomLengthM: 84, maxRadiusM: 60, maxCapacityKg: 450_000, tipCapacityKg: 9_000, outriggerSpanM: 9.6, cost: 5.5 }
];

export function mobileCraneOfClass(
  cls: MobileCraneClass,
  identity: { id: string; name: string },
  base: [number, number, number]
): MobileCraneSpec {
  return {
    ...identity,
    kind: 'mobile-crane',
    base,
    boomPivotHeightM: BOOM_PIVOT_M,
    maxBoomLengthM: cls.boomLengthM,
    maxRadiusM: cls.maxRadiusM,
    minRadiusM: MOBILE_MIN_RADIUS_M,
    maxTipHeightM: cls.boomLengthM,
    boomRadiusM: 0.6,
    outriggerSpanM: cls.outriggerSpanM,
    maxCapacityKg: cls.maxCapacityKg,
    tipCapacityKg: cls.tipCapacityKg,
    visible: true
  };
}

/** Boom length (m) a mobile crane needs to hang a load whose top is at `topZ`, `radiusM` away. */
export function requiredBoomLengthM(crane: MobileCraneSpec, radiusM: number, topZ: number): number {
  const rise = topZ + HOOK_CLEARANCE_M - crane.base[2] - crane.boomPivotHeightM;
  return Math.hypot(radiusM, Math.max(0, rise));
}

/** Whether a crane reaches a load at `center`, gets over its top and holds its weight there. */
export function craneCanLift(
  crane: TowerCraneSpec | MobileCraneSpec,
  center: readonly number[],
  topZ: number,
  weightKg: number
): boolean {
  const radius = Math.hypot(center[0] - crane.base[0], center[1] - crane.base[1]);
  if (radius < crane.minRadiusM) return false;
  if (crane.kind === 'tower-crane') {
    if (radius > crane.jibLengthM || topZ + 1.5 > crane.base[2] + crane.mastHeightM) return false;
  } else {
    if (radius > crane.maxRadiusM || topZ + 1.5 > crane.base[2] + crane.maxTipHeightM) return false;
    if (requiredBoomLengthM(crane, radius, topZ) > crane.maxBoomLengthM) return false;
  }
  const capacityKg = interpolateCraneCapacityKg(crane, radius);
  return capacityKg === null || weightKg <= capacityKg;
}

const CONCRETE_KG_M3 = 2400;
const STEEL_KG_M3 = 7850;
const STEEL_CLASSES = new Set([
  'ifcmember',
  'ifcplate',
  'ifcrailing',
  'ifcreinforcingbar',
  'ifcreinforcingmesh',
  'ifctendon',
  'ifctendonanchor',
  'ifcmechanicalfastener'
]);
/** First match wins, so reinforced concrete ("hormigón armado, acero B500") stays concrete. */
const MATERIAL_DENSITIES: readonly (readonly [RegExp, number])[] = [
  [/concrete|hormig|formig|beton|\bHA-?\d|\bHP-?\d/i, CONCRETE_KG_M3],
  [/alumin/i, 2700],
  [/steel|acero|aceiro|metal|\bS(235|275|355|420|460)/i, STEEL_KG_M3],
  [/timber|wood|madera|madeira|glulam/i, 600]
];

/** Density (kg/m³) from the element's materials, or from its class when they do not say. */
export function elementDensityKgM3(elementType: string, details?: ElementDetails | null): number {
  const materials = (details?.materials ?? []).map((m) => m.name ?? '').join(' ');
  for (const [pattern, density] of MATERIAL_DENSITIES) if (pattern.test(materials)) return density;
  return STEEL_CLASSES.has(elementType.toLowerCase()) ? STEEL_KG_M3 : CONCRETE_KG_M3;
}

/** The most an element could weigh: its bounding box, solid. */
export function maxElementWeightKg(
  elementType: string,
  box: readonly [number, number, number, number, number, number],
  details?: ElementDetails | null
): number {
  const volume =
    Math.max(0, box[3] - box[0]) * Math.max(0, box[4] - box[1]) * Math.max(0, box[5] - box[2]);
  return volume * elementDensityKgM3(elementType, details);
}

/**
 * Estimates element weight (kg), best source first: the weight its file declares, `measuredVolumeM3`
 * (its solid, see `ConstructabilityAuditContext.measureVolumeM3`), the volume its file declares, and
 * last a part of its bounding box, which overstates curved and skewed elements a lot.
 */
export function estimateElementWeightKg(
  elementType: string,
  box: readonly [number, number, number, number, number, number],
  details?: ElementDetails | null,
  measuredVolumeM3?: number | null
): number | null {
  const density = elementDensityKgM3(elementType, details);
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
  }
  if (measuredVolumeM3 && measuredVolumeM3 > 0) return measuredVolumeM3 * density;
  if (details) {
    for (const ps of details.propertySets ?? []) {
      for (const prop of ps.properties) {
        const pn = prop.name.toLowerCase();
        const val = typeof prop.value === 'number' ? prop.value : Number(prop.value);
        if (!Number.isFinite(val) || val <= 0) continue;
        if (pn === 'netvolume' || pn === 'grossvolume' || pn === 'volume') {
          return val * density;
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
  return vol * fillFactor * density;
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
      name: `${t('constructability.addTowerCraneBtn')} ${idx}`,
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
    // The smallest real crane that reaches the middle of the model; it is not stretched to all of it.
    const radius = midX - base[0];
    const cls =
      MOBILE_CRANE_CLASSES.find(
        (c) =>
          radius <= c.maxRadiusM &&
          Math.hypot(radius, heightZ + HOOK_CLEARANCE_M - BOOM_PIVOT_M) <= c.boomLengthM
      ) ?? MOBILE_CRANE_CLASSES[MOBILE_CRANE_CLASSES.length - 1];
    return mobileCraneOfClass(
      cls,
      { id, name: `${t('constructability.addMobileCraneBtn')} ${idx} (${cls.ratedT} t)` },
      base
    );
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
    name: `${t('constructability.addConcretePumpBtn')} ${idx}`,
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
