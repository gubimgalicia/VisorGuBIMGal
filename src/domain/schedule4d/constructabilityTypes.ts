import type { ElementRef } from '../models/ModelRecord';

/** Axis-aligned 3D bounding box `[minX, minY, minZ, maxX, maxY, maxZ]` in metres (IFC Z-up). */
export type Aabb6 = readonly [number, number, number, number, number, number];

/** 3D point or vector in absolute model coordinates (metres, IFC Z-up). */
export type Vec3Tuple = readonly [number, number, number];

/** Construction method deciding between crane-lifted rigid installation and poured-in-situ concrete pump. */
export type ConstructionMethod = 'auto' | 'precast' | 'cast-in-situ';

export type ResolvedConstructionMethod = 'precast' | 'cast-in-situ';

/** Installation maneuver simulated along the element's approach into its final 3D pose. */
export type InstallManeuverKind =
  | 'auto'
  | 'vertical-drop'
  | 'tilt-up'
  | 'swing-in'
  | 'horizontal-slide'
  | 'pour-in-place';

export type ResolvedManeuverKind = Exclude<InstallManeuverKind, 'auto'>;

/** Preferred tilt/approach axis in model XY coordinates. */
export type TiltDirection = 'auto' | '+x' | '-x' | '+y' | '-y';

export type SiteEquipmentKind = 'tower-crane' | 'mobile-crane' | 'concrete-pump';

export interface SiteEquipmentBase {
  id: string;
  name: string;
  kind: SiteEquipmentKind;
  /** Equipment base position `[x, y, z]` in absolute model coordinates (metres). */
  base: [number, number, number];
  /** Optional ISO YYYY-MM-DD activation window on site. */
  activeFrom?: string;
  activeTo?: string;
  /** Whether to draw this equipment rig in the 3D overlay (defaults to true). */
  visible?: boolean;
}

export interface TowerCraneSpec extends SiteEquipmentBase {
  kind: 'tower-crane';
  /** Under-hook height above `base[2]` (metres). */
  mastHeightM: number;
  /** Working horizontal jib length / max radius (metres). */
  jibLengthM: number;
  /** Minimum trolley radius from mast center (metres). */
  minRadiusM: number;
  /** Counter-jib tail length (metres). */
  counterJibLengthM: number;
  /** Mast envelope radius for collision checks (metres). */
  mastRadiusM: number;
  /** Optional max load capacity at `minRadiusM` (kg). */
  maxCapacityKg?: number;
  /** Optional tip load capacity at `jibLengthM` (kg). */
  tipCapacityKg?: number;
}

export interface MobileCraneSpec extends SiteEquipmentBase {
  kind: 'mobile-crane';
  /** Boom heel pin height above `base[2]` (metres). */
  boomPivotHeightM: number;
  /** Maximum telescoping boom length (metres). */
  maxBoomLengthM: number;
  /** Maximum working horizontal radius (metres). */
  maxRadiusM: number;
  /** Minimum working horizontal radius (metres). */
  minRadiusM: number;
  /** Maximum hook height above `base[2]` (metres). */
  maxTipHeightM: number;
  /** Boom envelope clearance radius (metres). */
  boomRadiusM: number;
  /** Optional outrigger span width (metres). */
  outriggerSpanM?: number;
  /** Optional max load capacity at `minRadiusM` (kg). */
  maxCapacityKg?: number;
  /** Optional tip load capacity at `maxRadiusM` (kg). */
  tipCapacityKg?: number;
}

export type ConcretePumpType = 'boom-truck' | 'line-pump';

export interface ConcretePumpSpec extends SiteEquipmentBase {
  kind: 'concrete-pump';
  pumpType: ConcretePumpType;
  /** Maximum vertical boom reach above `base[2]` (metres). */
  verticalReachM: number;
  /** Maximum horizontal reach from `base` XY (metres). */
  horizontalReachM: number;
  /** Minimum horizontal unfolding radius (metres). */
  minReachM: number;
  /** Pedestal pivot elevation above `base[2]` (metres). */
  boomPivotHeightM: number;
  /** Flexible rubber end-hose drop length hanging from boom tip (metres). */
  hoseDropLengthM: number;
  /** Clearance radius around articulated boom & end-hose segments (metres). */
  boomClearanceRadiusM: number;
}

export type SiteEquipment = TowerCraneSpec | MobileCraneSpec | ConcretePumpSpec;

/** Optional per-step installation method & maneuver overrides stored on `ScheduleStep.install`. */
export interface StepInstallSpec {
  method?: ConstructionMethod;
  /** Optional explicit site equipment ID; omitted = auto-select nearest compatible active equipment. */
  equipment_id?: string;
  maneuver?: InstallManeuverKind;
  /** Vertical drop approach height above element top (metres, default 4.0). */
  approach_height_m?: number;
  /** Horizontal slide approach distance (metres, default 3.0). */
  approach_distance_m?: number;
  /** Rotation sweep angle in degrees (default 90° for tilt-up, 45° for swing-in). */
  rotation_deg?: number;
  /** Tilt-up / slide direction (`'auto'` picks crane-facing or open side). */
  tilt_direction?: TiltDirection;
  /** Narrow-phase clearance tolerance around moving element/boom (metres, default 0.05). */
  clearance_m?: number;
  /** Workspace safety/formwork margin around active task elements (metres, default 1.0). */
  workspace_margin_m?: number;
}

export type ConstructabilitySeverity = 'error' | 'warning';

export type ConstructabilityIssueCategory = 'equipment' | 'swept' | 'sequence' | 'workspace';

export type ConstructabilityIssueCode =
  | 'no-crane-configured'
  | 'no-pump-configured'
  | 'assigned-equipment-unavailable'
  | 'crane-out-of-reach'
  | 'crane-too-close'
  | 'crane-height-exceeded'
  | 'crane-boom-too-short'
  | 'crane-overload'
  | 'crane-boom-collision'
  | 'crane-hoist-collision'
  | 'pump-out-of-reach'
  | 'pump-too-close'
  | 'pump-height-exceeded'
  | 'pump-boom-collision'
  | 'swept-path-collision'
  | 'rotation-collision'
  | 'missing-support'
  | 'single-end-support'
  | 'overhead-obstruction'
  | 'concurrent-workspace-clash'
  | 'overhead-work-hazard';

export interface IssueElementMeta {
  ref: ElementRef;
  type: string;
  name: string;
  storey: string;
  box: Aabb6;
}

export interface IssueManeuverPreview {
  movingBox: Aabb6;
  maneuver: ResolvedManeuverKind;
  approachHeightM: number;
  approachDistanceM: number;
  rotationDeg: number;
  directionVec: readonly [number, number];
  /** Pivot segment in 3D for rotational maneuvers (`tilt-up` / `swing-in`). */
  pivotLine?: readonly [Vec3Tuple, Vec3Tuple];
  /** Sampled arc/path points for the 3D overlay guide curve. */
  guidePath?: readonly Vec3Tuple[];
}

export interface ConstructabilityIssue {
  id: string;
  severity: ConstructabilitySeverity;
  category: ConstructabilityIssueCategory;
  code: ConstructabilityIssueCode;
  /** ISO YYYY-MM-DD date on which the issue occurs. */
  date: string;
  stepId: string;
  stepName: string;
  method: ResolvedConstructionMethod;
  maneuver: ResolvedManeuverKind;
  primaryElement: IssueElementMeta;
  obstacleElement?: IssueElementMeta;
  /** Every element in conflict, for issues between two tasks; the two above are an example. */
  primaryElements?: readonly IssueElementMeta[];
  obstacleElements?: readonly IssueElementMeta[];
  secondaryStepId?: string;
  secondaryStepName?: string;
  equipmentId?: string;
  equipmentName?: string;
  /** Representative 3D world point of the issue/collision (metres, IFC Z-up). */
  point: Vec3Tuple;
  /** Trajectory fraction `t in [0, 1]` where a swept collision occurred. */
  t?: number;
  /** Penetration depth (metres) for hard collisions. */
  penetrationM?: number;
  /** Surface clearance gap (metres) for soft collisions. */
  gapM?: number;
  /** Measured value (distance, height, weight) for reach/capacity checks. */
  measuredM?: number;
  /** Limit value (max reach, max height, max load) for reach/capacity checks. */
  limitM?: number;
  /** Optional overlapping workspace AABB for 3D highlight. */
  zoneBox?: Aabb6;
  /** Optional maneuver metadata for live 3D scrub visualization. */
  maneuverPreview?: IssueManeuverPreview;
}

export interface ConstructabilityCheckOptions {
  scope: 'active-date' | 'full-schedule';
  checkEquipment: boolean;
  checkSwept: boolean;
  checkSequence: boolean;
  checkWorkspace: boolean;
  /** Number of trajectory pose samples per swept maneuver (default 14). */
  sampleSteps?: number;
  /** Default clearance tolerance in metres (default 0.05). */
  defaultClearanceM?: number;
  /** Default concurrent workspace buffer in metres (default 1.0). */
  defaultWorkspaceMarginM?: number;
  /** Maximum elements inspected per step to keep audits responsive (default 1000). The report counts the rest. */
  maxElementsPerStep?: number;
}

export interface StepIssueCounts {
  errors: number;
  warnings: number;
}

export interface ConstructabilityReport {
  scope: 'active-date' | 'full-schedule';
  activeDate: string;
  issues: ConstructabilityIssue[];
  counts: {
    total: number;
    errors: number;
    warnings: number;
    byCategory: Record<ConstructabilityIssueCategory, number>;
  };
  byStepId: Record<string, StepIssueCounts>;
  checkedSteps: number;
  checkedElements: number;
  /** Matched elements left out because their step has more than `maxElementsPerStep`. */
  skippedElements: number;
  /** Steps in scope with no element to check: not linked to the model, or without geometry. */
  stepsWithoutElements: number;
  elapsedMs: number;
  usedKernelNarrowPhase: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const isVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && isFiniteNum(v[0]) && isFiniteNum(v[1]) && isFiniteNum(v[2]);

export function isValidConstructionMethod(raw: unknown): raw is ConstructionMethod {
  return raw === 'auto' || raw === 'precast' || raw === 'cast-in-situ';
}

export function isValidInstallManeuverKind(raw: unknown): raw is InstallManeuverKind {
  return (
    raw === 'auto' ||
    raw === 'vertical-drop' ||
    raw === 'tilt-up' ||
    raw === 'swing-in' ||
    raw === 'horizontal-slide' ||
    raw === 'pour-in-place'
  );
}

export function isValidTiltDirection(raw: unknown): raw is TiltDirection {
  return raw === 'auto' || raw === '+x' || raw === '-x' || raw === '+y' || raw === '-y';
}

export function isValidSiteEquipment(raw: unknown): raw is SiteEquipment {
  if (!isRecord(raw)) return false;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return false;
  if (typeof raw.name !== 'string' || !raw.name.trim()) return false;
  if (!isVec3(raw.base)) return false;

  if (raw.kind === 'tower-crane') {
    return (
      isFiniteNum(raw.mastHeightM) &&
      raw.mastHeightM > 0 &&
      isFiniteNum(raw.jibLengthM) &&
      raw.jibLengthM > 0 &&
      isFiniteNum(raw.minRadiusM) &&
      raw.minRadiusM >= 0 &&
      isFiniteNum(raw.counterJibLengthM) &&
      raw.counterJibLengthM >= 0 &&
      isFiniteNum(raw.mastRadiusM) &&
      raw.mastRadiusM >= 0
    );
  }
  if (raw.kind === 'mobile-crane') {
    return (
      isFiniteNum(raw.boomPivotHeightM) &&
      raw.boomPivotHeightM >= 0 &&
      isFiniteNum(raw.maxBoomLengthM) &&
      raw.maxBoomLengthM > 0 &&
      isFiniteNum(raw.maxRadiusM) &&
      raw.maxRadiusM > 0 &&
      isFiniteNum(raw.minRadiusM) &&
      raw.minRadiusM >= 0 &&
      isFiniteNum(raw.maxTipHeightM) &&
      raw.maxTipHeightM > 0 &&
      isFiniteNum(raw.boomRadiusM) &&
      raw.boomRadiusM >= 0
    );
  }
  if (raw.kind === 'concrete-pump') {
    return (
      (raw.pumpType === 'boom-truck' || raw.pumpType === 'line-pump') &&
      isFiniteNum(raw.verticalReachM) &&
      raw.verticalReachM > 0 &&
      isFiniteNum(raw.horizontalReachM) &&
      raw.horizontalReachM > 0 &&
      isFiniteNum(raw.minReachM) &&
      raw.minReachM >= 0 &&
      isFiniteNum(raw.boomPivotHeightM) &&
      raw.boomPivotHeightM >= 0 &&
      isFiniteNum(raw.hoseDropLengthM) &&
      raw.hoseDropLengthM >= 0 &&
      isFiniteNum(raw.boomClearanceRadiusM) &&
      raw.boomClearanceRadiusM >= 0
    );
  }
  return false;
}

export function isValidStepInstallSpec(raw: unknown): raw is StepInstallSpec {
  if (!isRecord(raw)) return false;
  if (raw.method !== undefined && !isValidConstructionMethod(raw.method)) return false;
  if (raw.equipment_id !== undefined && typeof raw.equipment_id !== 'string') return false;
  if (raw.maneuver !== undefined && !isValidInstallManeuverKind(raw.maneuver)) return false;
  if (raw.approach_height_m !== undefined && (!isFiniteNum(raw.approach_height_m) || raw.approach_height_m < 0)) {
    return false;
  }
  if (raw.approach_distance_m !== undefined && (!isFiniteNum(raw.approach_distance_m) || raw.approach_distance_m < 0)) {
    return false;
  }
  if (raw.rotation_deg !== undefined && !isFiniteNum(raw.rotation_deg)) return false;
  if (raw.tilt_direction !== undefined && !isValidTiltDirection(raw.tilt_direction)) return false;
  if (raw.clearance_m !== undefined && (!isFiniteNum(raw.clearance_m) || raw.clearance_m < 0)) return false;
  if (raw.workspace_margin_m !== undefined && (!isFiniteNum(raw.workspace_margin_m) || raw.workspace_margin_m < 0)) {
    return false;
  }
  return true;
}
