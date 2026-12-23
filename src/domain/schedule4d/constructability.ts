import type { ElementBoxes } from '../kernel/elementBoxes';
import type {
  CapsuleObstacleQuery,
  ElementDetails,
  KernelPort,
  ProgressHandler,
  SpatialNode,
  SpatialTree,
  SweptMotionQuery
} from '../kernel/KernelPort';
import type { ElementRef, ModelId, ModelRecord } from '../models/ModelRecord';
import {
  estimateElementWeightKg,
  FOUNDATION_CLASSES,
  interpolateCraneCapacityKg,
  isEquipmentActiveOnDate,
  isEquipmentCompatible,
  resolveConstructionMethod,
  resolveInstallManeuver,
  SUPPORT_REQUIRED_CLASSES
} from './constructabilityDefaults';
import type {
  Aabb6,
  ConcretePumpSpec,
  ConstructabilityCheckOptions,
  ConstructabilityIssue,
  ConstructabilityIssueCategory,
  ConstructabilityReport,
  IssueElementMeta,
  IssueManeuverPreview,
  MobileCraneSpec,
  ResolvedConstructionMethod,
  ResolvedManeuverKind,
  SiteEquipment,
  StepIssueCounts,
  TowerCraneSpec,
  Vec3Tuple
} from './constructabilityTypes';
import { build4dVisualSnapshot, parseIsoDateUtc } from './schedule';
import {
  aabbOfCapsules,
  aabbOverlaps,
  boxCenter,
  buildConcretePumpRig,
  buildManeuverTrajectory,
  buildMobileCraneRig,
  buildTowerCraneRig,
  fallbackTestCapsulesVsBox,
  fallbackTestSweptBoxVsBox,
  resolveDirectionVec,
  type BuiltManeuverTrajectory,
  type EquipmentRigGeometry
} from './trajectory';
import type { ConstructionSchedule, ScheduleStep, StepMatchesMap } from './types';

export interface ConstructabilityAuditContext {
  schedule: ConstructionSchedule;
  activeDate: string;
  stepMatches: StepMatchesMap;
  models: readonly ModelRecord[];
  spatialTrees: Readonly<Record<ModelId, SpatialTree | undefined>>;
  elementBoxesByModel: Readonly<Record<ModelId, ElementBoxes | undefined>>;
  unscheduledMode: 'show' | 'ghost' | 'hide';
  kernel: Pick<KernelPort, 'getElementDetails' | 'detectSweptCollisions'>;
}

const elemKey = (modelId: ModelId, expressId: number): string => `${modelId}:${expressId}`;

function collectMetaCatalog(
  models: readonly ModelRecord[],
  spatialTrees: Readonly<Record<ModelId, SpatialTree | undefined>>,
  elementBoxesByModel: Readonly<Record<ModelId, ElementBoxes | undefined>>
): { metaByKey: Map<string, IssueElementMeta>; minSceneZ: number } {
  const metaByKey = new Map<string, IssueElementMeta>();
  let minSceneZ = Infinity;

  for (const model of models) {
    if (model.status !== 'ready') continue;
    const boxes = elementBoxesByModel[model.id];
    const tree = spatialTrees[model.id];
    if (!boxes || !tree) continue;

    const register = (expressId: number, type: string, name: string | undefined, storey: string) => {
      if (type === 'IfcSpace') return;
      const key = elemKey(model.id, expressId);
      if (metaByKey.has(key)) return;
      const rawBox = boxes.get(expressId);
      if (!rawBox) return;
      const box: Aabb6 = [rawBox[0], rawBox[1], rawBox[2], rawBox[3], rawBox[4], rawBox[5]];
      if (box[2] < minSceneZ) minSceneZ = box[2];
      metaByKey.set(key, {
        ref: { modelId: model.id, expressId },
        type,
        name: name?.trim() || `${type} #${expressId}`,
        storey,
        box
      });
    };

    const visit = (node: SpatialNode, curStorey: string) => {
      const nextStorey =
        node.type === 'IfcBuildingStorey' ? (node.name?.trim() || `#${node.expressId}`) : curStorey;
      for (const el of node.elements) register(el.expressId, el.type, el.name, nextStorey);
      for (const ch of node.children) visit(ch, nextStorey);
    };
    visit(tree.root, '');
    for (const el of tree.unassigned) register(el.expressId, el.type, el.name, '');
  }

  return { metaByKey, minSceneZ: Number.isFinite(minSceneZ) ? minSceneZ : 0 };
}

function selectEquipmentForElement(
  equipment: readonly SiteEquipment[],
  method: ResolvedConstructionMethod,
  dateIso: string,
  targetCenter: Vec3Tuple,
  explicitId?: string
): SiteEquipment | null {
  if (explicitId) {
    const found = equipment.find((e) => e.id === explicitId);
    if (found && isEquipmentCompatible(found, method) && isEquipmentActiveOnDate(found, dateIso)) {
      return found;
    }
  }
  const candidates = equipment.filter(
    (e) => isEquipmentCompatible(e, method) && isEquipmentActiveOnDate(e, dateIso)
  );
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestDist = Infinity;
  for (const eq of candidates) {
    const d = Math.hypot(targetCenter[0] - eq.base[0], targetCenter[1] - eq.base[1]);
    if (d < bestDist) {
      bestDist = d;
      best = eq;
    }
  }
  return best;
}

function buildEquipmentRig(eq: SiteEquipment, targetBox: Aabb6): EquipmentRigGeometry {
  if (eq.kind === 'tower-crane') return buildTowerCraneRig(eq, targetBox);
  if (eq.kind === 'mobile-crane') return buildMobileCraneRig(eq, targetBox);
  return buildConcretePumpRig(eq, targetBox);
}

function xyOverlap(a: Aabb6, b: Aabb6, margin: number): boolean {
  return (
    a[0] <= b[3] + margin &&
    a[3] >= b[0] - margin &&
    a[1] <= b[4] + margin &&
    a[4] >= b[1] - margin
  );
}

function checkBeamEndSupports(beamBox: Aabb6, supports: readonly IssueElementMeta[]): {
  supportedEnds: number;
  totalSupportCount: number;
} {
  const dx = beamBox[3] - beamBox[0];
  const dy = beamBox[4] - beamBox[1];
  const margin = 0.2;
  let endA = false;
  let endB = false;

  if (dx >= dy) {
    const span = Math.max(0.2, dx);
    const zoneLen = Math.min(span * 0.3, 1.0);
    const boxA: Aabb6 = [beamBox[0], beamBox[1], beamBox[2], beamBox[0] + zoneLen, beamBox[4], beamBox[5]];
    const boxB: Aabb6 = [beamBox[3] - zoneLen, beamBox[1], beamBox[2], beamBox[3], beamBox[4], beamBox[5]];
    for (const sup of supports) {
      if (xyOverlap(boxA, sup.box, margin)) endA = true;
      if (xyOverlap(boxB, sup.box, margin)) endB = true;
    }
  } else {
    const span = Math.max(0.2, dy);
    const zoneLen = Math.min(span * 0.3, 1.0);
    const boxA: Aabb6 = [beamBox[0], beamBox[1], beamBox[2], beamBox[3], beamBox[1] + zoneLen, beamBox[5]];
    const boxB: Aabb6 = [beamBox[0], beamBox[4] - zoneLen, beamBox[2], beamBox[3], beamBox[4], beamBox[5]];
    for (const sup of supports) {
      if (xyOverlap(boxA, sup.box, margin)) endA = true;
      if (xyOverlap(boxB, sup.box, margin)) endB = true;
    }
  }

  return {
    supportedEnds: (endA ? 1 : 0) + (endB ? 1 : 0),
    totalSupportCount: supports.length
  };
}

interface PendingSweptRecord {
  query: SweptMotionQuery;
  step: ScheduleStep;
  date: string;
  method: ResolvedConstructionMethod;
  maneuver: ResolvedManeuverKind;
  element: IssueElementMeta;
  trajectory: BuiltManeuverTrajectory;
  preview: IssueManeuverPreview;
}

interface PendingCapsuleRecord {
  query: CapsuleObstacleQuery;
  step: ScheduleStep;
  date: string;
  method: ResolvedConstructionMethod;
  maneuver: ResolvedManeuverKind;
  element: IssueElementMeta;
  equipment: SiteEquipment;
  rig: EquipmentRigGeometry;
}

/**
 * Runs a full 4D Installation Constructability Audit across either the active timeline date
 * or the entire construction schedule, combining:
 * 1) Site Equipment Reach, Height, Capacity & Exact Boom/Hoist/Pump-Boom Collision Checks,
 * 2) Exact Rust/WASM Narrow-Phase Swept Trajectory & Rotation-in-Place Collision Checks,
 * 3) Construction Sequence Structural Support & Overhead Obstruction Checks,
 * 4) Concurrent Workspace & Stacked Overhead Hazard Checks.
 */
export async function runConstructabilityAudit(
  ctx: ConstructabilityAuditContext,
  options: ConstructabilityCheckOptions,
  onProgress?: ProgressHandler
): Promise<ConstructabilityReport> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const readyModels = ctx.models.filter((m) => m.status === 'ready');
  const readyModelIds = readyModels.map((m) => m.id);
  const equipment = ctx.schedule.site_equipment ?? [];
  const defaultClearanceM = options.defaultClearanceM ?? 0.05;
  const defaultWorkspaceMarginM = options.defaultWorkspaceMarginM ?? 1.0;
  const sampleSteps = options.sampleSteps ?? 14;
  const maxElementsPerStep = options.maxElementsPerStep ?? 250;

  const { metaByKey, minSceneZ } = collectMetaCatalog(
    readyModels,
    ctx.spatialTrees,
    ctx.elementBoxesByModel
  );

  // Determine which steps to audit.
  const allSteps = [...ctx.schedule.steps].sort(
    (a, b) => parseIsoDateUtc(a.start_date) - parseIsoDateUtc(b.start_date) || a.id.localeCompare(b.id)
  );
  const targetSteps =
    options.scope === 'active-date'
      ? allSteps.filter((step) => {
          const cur = parseIsoDateUtc(ctx.activeDate);
          const s = parseIsoDateUtc(step.start_date);
          const e = parseIsoDateUtc(step.end_date);
          return step.kind !== 'demolish' && cur >= s && cur < e;
        })
      : allSteps.filter((step) => step.kind !== 'demolish');

  const issues: ConstructabilityIssue[] = [];
  const pendingSwept: PendingSweptRecord[] = [];
  const pendingCapsules: PendingCapsuleRecord[] = [];
  const detailsCache = new Map<string, ElementDetails | null>();

  const loadDetails = async (ref: ElementRef): Promise<ElementDetails | null> => {
    const key = elemKey(ref.modelId, ref.expressId);
    if (detailsCache.has(key)) return detailsCache.get(key) ?? null;
    try {
      const d = await ctx.kernel.getElementDetails(ref);
      detailsCache.set(key, d ?? null);
      return d ?? null;
    } catch {
      detailsCache.set(key, null);
      return null;
    }
  };

  let checkedElements = 0;
  const missingEquipmentWarned = new Set<string>();
  const stepElementsMap = new Map<string, IssueElementMeta[]>();

  for (let sIdx = 0; sIdx < targetSteps.length; sIdx++) {
    const step = targetSteps[sIdx];
    const checkDate = options.scope === 'active-date' ? ctx.activeDate : step.start_date;
    onProgress?.('constructability', Math.round(((sIdx + 0.2) / Math.max(1, targetSteps.length)) * 45));

    // Resolve elements belonging to this step.
    const stepMatchesForStep = ctx.stepMatches[step.id];
    const stepElems: IssueElementMeta[] = [];
    const stepElemKeys = new Set<string>();
    if (stepMatchesForStep) {
      for (const [modelId, ids] of Object.entries(stepMatchesForStep)) {
        for (const id of ids) {
          const key = elemKey(modelId, id);
          const meta = metaByKey.get(key);
          if (meta) {
            stepElems.push(meta);
            stepElemKeys.add(key);
          }
          if (stepElems.length >= maxElementsPerStep) break;
        }
        if (stepElems.length >= maxElementsPerStep) break;
      }
    }
    stepElementsMap.set(step.id, stepElems);
    if (stepElems.length === 0) continue;

    // Build standing obstacles at `checkDate` (already completed elements + visible unscheduled context).
    const snap = build4dVisualSnapshot(
      ctx.schedule,
      checkDate,
      ctx.stepMatches,
      readyModelIds,
      { unscheduledMode: ctx.unscheduledMode }
    );
    const standingObstacles: IssueElementMeta[] = [];
    for (const [key, meta] of metaByKey.entries()) {
      if (stepElemKeys.has(key)) continue;
      const modelEntries = snap.displayByModel.get(meta.ref.modelId)?.entries;
      const scheduledHere = modelEntries?.has(meta.ref.expressId) ?? false;
      if (scheduledHere) {
        // Only completed elements count as already-standing obstacles (not active siblings of same/other step).
        const present = snap.presentMatches[meta.ref.modelId];
        if (!present || !present.includes(meta.ref.expressId)) continue;
        // Exclude elements that are in *other* active steps (they are checked by Workspace rules).
        const inActiveStep = snap.activeSteps.some((as) =>
          ctx.stepMatches[as.id]?.[meta.ref.modelId]?.includes(meta.ref.expressId)
        );
        if (inActiveStep) continue;
        standingObstacles.push(meta);
      } else if (ctx.unscheduledMode === 'show') {
        standingObstacles.push(meta);
      }
    }

    const clearanceM = step.install?.clearance_m ?? defaultClearanceM;
    const approachHeightM = step.install?.approach_height_m ?? 4.0;
    const approachDistanceM = step.install?.approach_distance_m ?? 3.0;

    for (const el of stepElems) {
      checkedElements++;
      const needsDetails =
        step.install?.method === 'auto' ||
        (!step.install?.method && (!ctx.schedule.default_method || ctx.schedule.default_method === 'auto')) ||
        equipment.some((e) => (e.kind === 'tower-crane' || e.kind === 'mobile-crane') && (e.maxCapacityKg || e.tipCapacityKg));
      const details = needsDetails ? await loadDetails(el.ref) : null;
      const { method } = resolveConstructionMethod(
        el.type,
        el.name,
        step.install,
        ctx.schedule.default_method,
        details
      );
      const maneuver = resolveInstallManeuver(el.type, method, step.install);
      const center = boxCenter(el.box);

      // Find nearest / assigned compatible site equipment
      const eq = selectEquipmentForElement(
        equipment,
        method,
        checkDate,
        center,
        step.install?.equipment_id
      );

      // ----------------------------------------------------------------------
      // A) EQUIPMENT REACH, HEIGHT, CAPACITY & BOOM/HOIST/PUMP-BOOM COLLISIONS
      // ----------------------------------------------------------------------
      if (options.checkEquipment) {
        if (!eq) {
          const warnKey = `${step.id}:${method}`;
          if (!missingEquipmentWarned.has(warnKey)) {
            missingEquipmentWarned.add(warnKey);
            issues.push({
              id: `eq-none:${step.id}:${method}`,
              severity: 'warning',
              category: 'equipment',
              code: method === 'cast-in-situ' ? 'no-pump-configured' : 'no-crane-configured',
              date: checkDate,
              stepId: step.id,
              stepName: step.name,
              method,
              maneuver,
              primaryElement: el,
              point: [center[0], center[1], el.box[5]]
            });
          }
        } else if (eq.kind === 'tower-crane' || eq.kind === 'mobile-crane') {
          const horizDist = Math.hypot(center[0] - eq.base[0], center[1] - eq.base[1]);
          const maxReach = eq.kind === 'tower-crane' ? eq.jibLengthM : eq.maxRadiusM;
          const maxHookZ =
            eq.base[2] + (eq.kind === 'tower-crane' ? eq.mastHeightM : eq.maxTipHeightM);
          const requiredHookZ = el.box[5] + 1.5;

          let inReach = true;
          if (horizDist > maxReach) {
            inReach = false;
            issues.push({
              id: `crane-reach:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
              severity: 'error',
              category: 'equipment',
              code: 'crane-out-of-reach',
              date: checkDate,
              stepId: step.id,
              stepName: step.name,
              method,
              maneuver,
              primaryElement: el,
              equipmentId: eq.id,
              equipmentName: eq.name,
              point: [center[0], center[1], el.box[5]],
              measuredM: horizDist,
              limitM: maxReach
            });
          } else if (horizDist < eq.minRadiusM) {
            inReach = false;
            issues.push({
              id: `crane-minr:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
              severity: 'error',
              category: 'equipment',
              code: 'crane-too-close',
              date: checkDate,
              stepId: step.id,
              stepName: step.name,
              method,
              maneuver,
              primaryElement: el,
              equipmentId: eq.id,
              equipmentName: eq.name,
              point: [center[0], center[1], el.box[5]],
              measuredM: horizDist,
              limitM: eq.minRadiusM
            });
          }

          if (requiredHookZ > maxHookZ) {
            issues.push({
              id: `crane-height:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
              severity: 'error',
              category: 'equipment',
              code: 'crane-height-exceeded',
              date: checkDate,
              stepId: step.id,
              stepName: step.name,
              method,
              maneuver,
              primaryElement: el,
              equipmentId: eq.id,
              equipmentName: eq.name,
              point: [center[0], center[1], el.box[5]],
              measuredM: requiredHookZ - eq.base[2],
              limitM: maxHookZ - eq.base[2]
            });
          }

          // Load capacity check
          const capKg = interpolateCraneCapacityKg(eq, horizDist);
          if (capKg !== null) {
            const weightKg = estimateElementWeightKg(el.type, el.box, details);
            if (weightKg !== null && weightKg > capKg) {
              issues.push({
                id: `crane-load:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
                severity: 'error',
                category: 'equipment',
                code: 'crane-overload',
                date: checkDate,
                stepId: step.id,
                stepName: step.name,
                method,
                maneuver,
                primaryElement: el,
                equipmentId: eq.id,
                equipmentName: eq.name,
                point: center,
                measuredM: weightKg,
                limitM: capKg
              });
            }
          }

          // Queue exact boom/hoist capsule collision check against standing obstacles
          if (inReach && standingObstacles.length > 0) {
            const rig = buildEquipmentRig(eq, el.box);
            const rigBox = aabbOfCapsules(rig.capsules, clearanceM);
            const candObstacles = standingObstacles
              .filter((obs) => aabbOverlaps(rigBox, obs.box, clearanceM))
              .map((obs) => obs.ref);
            if (candObstacles.length > 0) {
              pendingCapsules.push({
                query: {
                  queryId: `cap:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}:${eq.id}`,
                  capsulesFlat: rig.capsulesFlat,
                  obstacles: candObstacles,
                  clearanceM
                },
                step,
                date: checkDate,
                method,
                maneuver,
                element: el,
                equipment: eq,
                rig
              });
            }
          }
        } else if (eq.kind === 'concrete-pump') {
          const horizDist = Math.hypot(center[0] - eq.base[0], center[1] - eq.base[1]);
          const pourHeightAboveBase = el.box[5] - eq.base[2];
          let inReach = true;

          if (horizDist > eq.horizontalReachM) {
            inReach = false;
            issues.push({
              id: `pump-reach:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
              severity: 'error',
              category: 'equipment',
              code: 'pump-out-of-reach',
              date: checkDate,
              stepId: step.id,
              stepName: step.name,
              method,
              maneuver,
              primaryElement: el,
              equipmentId: eq.id,
              equipmentName: eq.name,
              point: [center[0], center[1], el.box[5]],
              measuredM: horizDist,
              limitM: eq.horizontalReachM
            });
          } else if (horizDist < eq.minReachM) {
            inReach = false;
            issues.push({
              id: `pump-minr:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
              severity: 'error',
              category: 'equipment',
              code: 'pump-too-close',
              date: checkDate,
              stepId: step.id,
              stepName: step.name,
              method,
              maneuver,
              primaryElement: el,
              equipmentId: eq.id,
              equipmentName: eq.name,
              point: [center[0], center[1], el.box[5]],
              measuredM: horizDist,
              limitM: eq.minReachM
            });
          }

          if (pourHeightAboveBase > eq.verticalReachM) {
            inReach = false;
            issues.push({
              id: `pump-height:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
              severity: 'error',
              category: 'equipment',
              code: 'pump-height-exceeded',
              date: checkDate,
              stepId: step.id,
              stepName: step.name,
              method,
              maneuver,
              primaryElement: el,
              equipmentId: eq.id,
              equipmentName: eq.name,
              point: [center[0], center[1], el.box[5]],
              measuredM: pourHeightAboveBase,
              limitM: eq.verticalReachM
            });
          }

          if (inReach && standingObstacles.length > 0) {
            const rig = buildConcretePumpRig(eq as ConcretePumpSpec, el.box);
            const rigBox = aabbOfCapsules(rig.capsules, clearanceM);
            const candObstacles = standingObstacles
              .filter((obs) => aabbOverlaps(rigBox, obs.box, clearanceM))
              .map((obs) => obs.ref);
            if (candObstacles.length > 0) {
              pendingCapsules.push({
                query: {
                  queryId: `cap:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}:${eq.id}`,
                  capsulesFlat: rig.capsulesFlat,
                  obstacles: candObstacles,
                  clearanceM
                },
                step,
                date: checkDate,
                method,
                maneuver,
                element: el,
                equipment: eq,
                rig
              });
            }
          }
        }
      }

      // ----------------------------------------------------------------------
      // B) SWEPT INSTALLATION TRAJECTORY & ROTATION-IN-PLACE COLLISIONS
      // ----------------------------------------------------------------------
      if (options.checkSwept && maneuver !== 'pour-in-place' && standingObstacles.length > 0) {
        const directionVec = resolveDirectionVec(step.install?.tilt_direction, el.box, eq?.base);
        const rotationDeg =
          step.install?.rotation_deg ?? (maneuver === 'tilt-up' ? 90 : maneuver === 'swing-in' ? 45 : 0);
        const trajectory = buildManeuverTrajectory(el.box, maneuver, {
          approachHeightM,
          approachDistanceM,
          rotationDeg,
          directionVec,
          sampleSteps
        });
        const candObstacles = standingObstacles
          .filter((obs) => aabbOverlaps(trajectory.sweptAabb, obs.box, clearanceM))
          .map((obs) => obs.ref);

        if (candObstacles.length > 0) {
          pendingSwept.push({
            query: {
              queryId: `swept:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
              movingElement: el.ref,
              posesFlat: trajectory.posesFlat,
              obstacles: candObstacles,
              clearanceM
            },
            step,
            date: checkDate,
            method,
            maneuver,
            element: el,
            trajectory,
            preview: {
              movingBox: el.box,
              maneuver,
              approachHeightM,
              approachDistanceM,
              rotationDeg,
              directionVec,
              pivotLine: trajectory.pivotLine,
              guidePath: trajectory.guidePath
            }
          });
        }
      }

      // ----------------------------------------------------------------------
      // C) SEQUENCE: STRUCTURAL SUPPORT & OVERHEAD OBSTRUCTION
      // ----------------------------------------------------------------------
      if (options.checkSequence) {
        const lowerType = el.type.toLowerCase();
        const isGroundLevel = el.box[2] <= minSceneZ + 0.35;

        if (
          SUPPORT_REQUIRED_CLASSES.has(lowerType) &&
          !FOUNDATION_CLASSES.has(lowerType) &&
          !isGroundLevel
        ) {
          // Find already-standing elements whose top face reaches close to `el.box[2]` underneath its XY footprint.
          const supports = standingObstacles.filter(
            (obs) =>
              obs.box[5] >= el.box[2] - 0.2 &&
              obs.box[2] < el.box[2] - 0.05 &&
              xyOverlap(el.box, obs.box, 0.2)
          );

          if (lowerType === 'ifcbeam') {
            const { supportedEnds, totalSupportCount } = checkBeamEndSupports(el.box, supports);
            if (totalSupportCount === 0 || supportedEnds === 0) {
              issues.push({
                id: `seq-sup:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
                severity: 'error',
                category: 'sequence',
                code: 'missing-support',
                date: checkDate,
                stepId: step.id,
                stepName: step.name,
                method,
                maneuver,
                primaryElement: el,
                point: [center[0], center[1], el.box[2]]
              });
            } else if (supportedEnds === 1) {
              issues.push({
                id: `seq-sup1:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
                severity: 'warning',
                category: 'sequence',
                code: 'single-end-support',
                date: checkDate,
                stepId: step.id,
                stepName: step.name,
                method,
                maneuver,
                primaryElement: el,
                point: [center[0], center[1], el.box[2]]
              });
            }
          } else if (supports.length === 0) {
            issues.push({
              id: `seq-sup:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}`,
              severity: 'error',
              category: 'sequence',
              code: 'missing-support',
              date: checkDate,
              stepId: step.id,
              stepName: step.name,
              method,
              maneuver,
              primaryElement: el,
              point: [center[0], center[1], el.box[2]]
            });
          }
        }

        // Overhead obstruction check for top-down vertical drops or top-down concrete pours.
        if (maneuver === 'vertical-drop' || maneuver === 'pour-in-place') {
          const checkTopZ = el.box[5] + Math.max(approachHeightM, 3.0);
          const overheadPrism: Aabb6 = [
            el.box[0] + 0.05,
            el.box[1] + 0.05,
            el.box[5] + 0.08,
            Math.max(el.box[0] + 0.06, el.box[3] - 0.05),
            Math.max(el.box[1] + 0.06, el.box[4] - 0.05),
            checkTopZ
          ];
          const blocker = standingObstacles.find((obs) => aabbOverlaps(overheadPrism, obs.box, 0));
          if (blocker) {
            issues.push({
              id: `seq-over:${step.id}:${elemKey(el.ref.modelId, el.ref.expressId)}:${elemKey(blocker.ref.modelId, blocker.ref.expressId)}`,
              severity: 'error',
              category: 'sequence',
              code: 'overhead-obstruction',
              date: checkDate,
              stepId: step.id,
              stepName: step.name,
              method,
              maneuver,
              primaryElement: el,
              obstacleElement: blocker,
              point: [center[0], center[1], blocker.box[2]]
            });
          }
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // EXECUTE BATCHED NARROW-PHASE SWEPT & CAPSULE CHECKS (RUST/WASM OR FALLBACK)
  // --------------------------------------------------------------------------
  let usedKernelNarrowPhase = false;
  if (pendingSwept.length > 0 || pendingCapsules.length > 0) {
    onProgress?.('narrow-phase', 55);
    const sweptById = new Map(pendingSwept.map((r) => [r.query.queryId, r]));
    const capsuleById = new Map(pendingCapsules.map((r) => [r.query.queryId, r]));

    if (ctx.kernel.detectSweptCollisions) {
      usedKernelNarrowPhase = true;
      // Send a hard-only query (`clearanceM: 0`) for every swept maneuver so an early soft
      // approach clearance hit can never mask a real interior penetration later along the path,
      // plus a companion `::soft` query when `clearanceM > 0`.
      const kernelSweptQueries: SweptMotionQuery[] = [];
      for (const r of pendingSwept) {
        kernelSweptQueries.push({ ...r.query, clearanceM: 0 });
        if (r.query.clearanceM > 0) {
          kernelSweptQueries.push({ ...r.query, queryId: `${r.query.queryId}::soft` });
        }
      }
      const report = await ctx.kernel.detectSweptCollisions(
        {
          sweptQueries: kernelSweptQueries,
          capsuleQueries: pendingCapsules.map((r) => r.query),
          maxHitsPerQuery: 3
        },
        (phase, pct) => onProgress?.(phase, 55 + Math.round(pct * 0.35))
      );

      const seenHardPairs = new Set<string>();
      const pushSweptHit = (baseQueryId: string, hit: (typeof report.sweptHits)[number]) => {
        const rec = sweptById.get(baseQueryId);
        const obs = metaByKey.get(elemKey(hit.obstacle.modelId, hit.obstacle.expressId));
        if (!rec || !obs) return;
        // Ignore soft-only proximity against a supporting element strictly underneath during final seating.
        if (hit.kind === 'soft' && obs.box[5] <= rec.element.box[2] + 0.02) return;
        const isRotation = rec.maneuver === 'tilt-up' || rec.maneuver === 'swing-in';
        issues.push({
          id: `sw:${baseQueryId}:${elemKey(obs.ref.modelId, obs.ref.expressId)}`,
          severity: hit.kind === 'hard' ? 'error' : 'warning',
          category: 'swept',
          code: isRotation ? 'rotation-collision' : 'swept-path-collision',
          date: rec.date,
          stepId: rec.step.id,
          stepName: rec.step.name,
          method: rec.method,
          maneuver: rec.maneuver,
          primaryElement: rec.element,
          obstacleElement: obs,
          point: hit.point,
          t: hit.tOrSegment,
          penetrationM: hit.penetrationM,
          gapM: hit.gapM,
          maneuverPreview: rec.preview
        });
      };

      // Pass 1: hard hits always take precedence.
      for (const hit of report.sweptHits) {
        if (hit.queryId.endsWith('::soft')) continue;
        const pairKey = `${hit.queryId}|${elemKey(hit.obstacle.modelId, hit.obstacle.expressId)}`;
        seenHardPairs.add(pairKey);
        pushSweptHit(hit.queryId, hit);
      }
      // Pass 2: soft clearance hits only for (query, obstacle) pairs with no hard penetration.
      for (const hit of report.sweptHits) {
        if (!hit.queryId.endsWith('::soft')) continue;
        const baseQueryId = hit.queryId.slice(0, -'::soft'.length);
        const pairKey = `${baseQueryId}|${elemKey(hit.obstacle.modelId, hit.obstacle.expressId)}`;
        if (seenHardPairs.has(pairKey)) continue;
        pushSweptHit(baseQueryId, hit);
      }

      for (const hit of report.capsuleHits) {
        const rec = capsuleById.get(hit.queryId);
        const obs = metaByKey.get(elemKey(hit.obstacle.modelId, hit.obstacle.expressId));
        if (!rec || !obs) continue;
        const seg = rec.rig.capsules[Math.round(hit.tOrSegment)];
        const code =
          rec.equipment.kind === 'concrete-pump'
            ? 'pump-boom-collision'
            : seg?.label === 'hoist'
              ? 'crane-hoist-collision'
              : 'crane-boom-collision';
        issues.push({
          id: `cp:${hit.queryId}:${elemKey(obs.ref.modelId, obs.ref.expressId)}`,
          severity: hit.kind === 'hard' ? 'error' : 'warning',
          category: 'equipment',
          code,
          date: rec.date,
          stepId: rec.step.id,
          stepName: rec.step.name,
          method: rec.method,
          maneuver: rec.maneuver,
          primaryElement: rec.element,
          obstacleElement: obs,
          equipmentId: rec.equipment.id,
          equipmentName: rec.equipment.name,
          point: hit.point,
          penetrationM: hit.penetrationM,
          gapM: hit.gapM
        });
      }
    } else {
      // Pure-TS OBB/capsule fallback for mock kernels in unit tests.
      for (const rec of pendingSwept) {
        let hits = 0;
        for (const obsRef of rec.query.obstacles) {
          if (hits >= 3) break;
          const obs = metaByKey.get(elemKey(obsRef.modelId, obsRef.expressId));
          if (!obs) continue;
          const hit = fallbackTestSweptBoxVsBox(
            rec.element.box,
            obs.box,
            rec.trajectory.poses,
            rec.query.clearanceM
          );
          if (!hit) continue;
          if (hit.kind === 'soft' && obs.box[5] <= rec.element.box[2] + 0.02) continue;
          hits++;
          const isRotation = rec.maneuver === 'tilt-up' || rec.maneuver === 'swing-in';
          issues.push({
            id: `sw:${rec.query.queryId}:${elemKey(obs.ref.modelId, obs.ref.expressId)}`,
            severity: hit.kind === 'hard' ? 'error' : 'warning',
            category: 'swept',
            code: isRotation ? 'rotation-collision' : 'swept-path-collision',
            date: rec.date,
            stepId: rec.step.id,
            stepName: rec.step.name,
            method: rec.method,
            maneuver: rec.maneuver,
            primaryElement: rec.element,
            obstacleElement: obs,
            point: hit.point,
            t: hit.t,
            penetrationM: hit.penetrationM,
            gapM: hit.gapM,
            maneuverPreview: rec.preview
          });
        }
      }

      for (const rec of pendingCapsules) {
        let hits = 0;
        for (const obsRef of rec.query.obstacles) {
          if (hits >= 3) break;
          const obs = metaByKey.get(elemKey(obsRef.modelId, obsRef.expressId));
          if (!obs) continue;
          const hit = fallbackTestCapsulesVsBox(rec.rig.capsules, obs.box, rec.query.clearanceM);
          if (!hit) continue;
          if (hit.kind === 'soft' && obs.box[5] <= rec.element.box[2] + 0.02) continue;
          hits++;
          const seg = rec.rig.capsules[hit.segmentIndex];
          const code =
            rec.equipment.kind === 'concrete-pump'
              ? 'pump-boom-collision'
              : seg?.label === 'hoist'
                ? 'crane-hoist-collision'
                : 'crane-boom-collision';
          issues.push({
            id: `cp:${rec.query.queryId}:${elemKey(obs.ref.modelId, obs.ref.expressId)}`,
            severity: hit.kind === 'hard' ? 'error' : 'warning',
            category: 'equipment',
            code,
            date: rec.date,
            stepId: rec.step.id,
            stepName: rec.step.name,
            method: rec.method,
            maneuver: rec.maneuver,
            primaryElement: rec.element,
            obstacleElement: obs,
            equipmentId: rec.equipment.id,
            equipmentName: rec.equipment.name,
            point: hit.point,
            penetrationM: hit.penetrationM,
            gapM: hit.gapM
          });
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // D) CONCURRENT WORKSPACE & STACKED OVERHEAD HAZARD CHECKS
  // --------------------------------------------------------------------------
  if (options.checkWorkspace && targetSteps.length > 1) {
    onProgress?.('workspace', 92);
    for (let i = 0; i < targetSteps.length; i++) {
      const a = targetSteps[i];
      const elemsA = stepElementsMap.get(a.id) ?? [];
      if (elemsA.length === 0) continue;
      const aStart = parseIsoDateUtc(a.start_date);
      const aEnd = parseIsoDateUtc(a.end_date);
      const marginA = a.install?.workspace_margin_m ?? defaultWorkspaceMarginM;

      for (let j = i + 1; j < targetSteps.length; j++) {
        const b = targetSteps[j];
        const elemsB = stepElementsMap.get(b.id) ?? [];
        if (elemsB.length === 0) continue;
        const bStart = parseIsoDateUtc(b.start_date);
        const bEnd = parseIsoDateUtc(b.end_date);
        // Check if active intervals overlap: [aStart, aEnd) ∩ [bStart, bEnd) ≠ ∅
        const overlapStart = Math.max(aStart, bStart);
        const overlapEnd = Math.min(aEnd, bEnd);
        if (overlapStart >= overlapEnd) continue;

        const margin = Math.max(marginA, b.install?.workspace_margin_m ?? defaultWorkspaceMarginM);
        const overlapDate =
          options.scope === 'active-date'
            ? ctx.activeDate
            : aStart >= bStart
              ? a.start_date
              : b.start_date;

        let foundLateral: { elA: IssueElementMeta; elB: IssueElementMeta; zone: Aabb6 } | null = null;
        let foundOverhead: { elA: IssueElementMeta; elB: IssueElementMeta; zone: Aabb6 } | null = null;

        for (const elA of elemsA) {
          for (const elB of elemsB) {
            if (elemKey(elA.ref.modelId, elA.ref.expressId) === elemKey(elB.ref.modelId, elB.ref.expressId)) {
              continue;
            }
            if (!xyOverlap(elA.box, elB.box, margin)) continue;

            // Stacked overhead work hazard: same XY zone, vertically separated by > 1.5 m
            const vertGap = Math.max(elA.box[2] - elB.box[5], elB.box[2] - elA.box[5]);
            if (vertGap > 1.5 && vertGap < 25) {
              if (!foundOverhead) {
                foundOverhead = {
                  elA,
                  elB,
                  zone: [
                    Math.min(elA.box[0], elB.box[0]) - margin * 0.5,
                    Math.min(elA.box[1], elB.box[1]) - margin * 0.5,
                    Math.min(elA.box[2], elB.box[2]),
                    Math.max(elA.box[3], elB.box[3]) + margin * 0.5,
                    Math.max(elA.box[4], elB.box[4]) + margin * 0.5,
                    Math.max(elA.box[5], elB.box[5])
                  ]
                };
              }
            } else if (aabbOverlaps(elA.box, elB.box, margin)) {
              if (!foundLateral) {
                foundLateral = {
                  elA,
                  elB,
                  zone: [
                    Math.max(elA.box[0] - margin, elB.box[0] - margin),
                    Math.max(elA.box[1] - margin, elB.box[1] - margin),
                    Math.max(elA.box[2] - margin, elB.box[2] - margin),
                    Math.min(elA.box[3] + margin, elB.box[3] + margin),
                    Math.min(elA.box[4] + margin, elB.box[4] + margin),
                    Math.min(elA.box[5] + margin, elB.box[5] + margin)
                  ]
                };
              }
            }
            if (foundLateral && foundOverhead) break;
          }
          if (foundLateral && foundOverhead) break;
        }

        if (foundOverhead) {
          const { elA, elB, zone } = foundOverhead;
          issues.push({
            id: `ws-over:${a.id}:${b.id}`,
            severity: 'warning',
            category: 'workspace',
            code: 'overhead-work-hazard',
            date: overlapDate,
            stepId: a.id,
            stepName: a.name,
            secondaryStepId: b.id,
            secondaryStepName: b.name,
            method: 'precast',
            maneuver: 'vertical-drop',
            primaryElement: elA,
            obstacleElement: elB,
            point: boxCenter(zone),
            zoneBox: zone
          });
        } else if (foundLateral) {
          const { elA, elB, zone } = foundLateral;
          issues.push({
            id: `ws-lat:${a.id}:${b.id}`,
            severity: 'warning',
            category: 'workspace',
            code: 'concurrent-workspace-clash',
            date: overlapDate,
            stepId: a.id,
            stepName: a.name,
            secondaryStepId: b.id,
            secondaryStepName: b.name,
            method: 'precast',
            maneuver: 'vertical-drop',
            primaryElement: elA,
            obstacleElement: elB,
            point: boxCenter(zone),
            zoneBox: zone
          });
        }
      }
    }
  }

  // Deterministic sort: errors first, then chronological date, then severity/penetration descending, then id.
  issues.sort((x, y) => {
    if (x.severity !== y.severity) return x.severity === 'error' ? -1 : 1;
    if (x.date !== y.date) return x.date.localeCompare(y.date);
    const px = x.penetrationM ?? 0;
    const py = y.penetrationM ?? 0;
    if (py !== px) return py - px;
    return x.id.localeCompare(y.id);
  });

  const byCategory: Record<ConstructabilityIssueCategory, number> = {
    equipment: 0,
    swept: 0,
    sequence: 0,
    workspace: 0
  };
  const byStepId: Record<string, StepIssueCounts> = {};
  let errors = 0;
  let warnings = 0;

  for (const issue of issues) {
    byCategory[issue.category]++;
    if (issue.severity === 'error') errors++;
    else warnings++;
    let bucket = byStepId[issue.stepId];
    if (!bucket) {
      bucket = { errors: 0, warnings: 0 };
      byStepId[issue.stepId] = bucket;
    }
    if (issue.severity === 'error') bucket.errors++;
    else bucket.warnings++;
  }

  onProgress?.('done', 100);
  const elapsedMs = Math.round(
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
  );

  return {
    scope: options.scope,
    activeDate: ctx.activeDate,
    issues,
    counts: {
      total: issues.length,
      errors,
      warnings,
      byCategory
    },
    byStepId,
    checkedSteps: targetSteps.length,
    checkedElements,
    elapsedMs,
    usedKernelNarrowPhase
  };
}
