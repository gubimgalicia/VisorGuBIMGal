import { t } from '../../shared/i18n';
import type { KernelPort, SpatialNode, SpatialTree } from '../kernel/KernelPort';
import type { ElementDisplay } from '../kernel/RendererPort';
import type { ModelId, ModelRecord } from '../models/ModelRecord';
import {
  evaluateSelectionSet,
  hexToPackedRgba,
  type SelectionSet
} from '../selection/selectionSets';
import type { HorizontalAlignment } from '../alignment/landXml';
import {
  addScheduleDays,
  addWorkDuration,
  diffScheduleDays,
  snapToWorkingDay,
  subtractWorkDuration
} from './calendar';
import {
  isValidIsoDate,
  normalizeStepLinks,
  SCHEDULE_4D_VERSION,
  STEP_COLORS,
  type ConstructionSchedule,
  type CpmStepMetrics,
  type PhaseAnchorGroup,
  type ScheduleStep,
  type StepDependency,
  type StepMatchesMap,
  type StepState,
  type WorkCalendar
} from './types';

const MS_PER_DAY = 86_400_000;

export function parseIsoDateUtc(iso: string): number {
  if (!isValidIsoDate(iso)) return Date.UTC(2026, 0, 1);
  return Date.parse(`${iso}T00:00:00Z`);
}

export function formatIsoDateUtc(utcMs: number): string {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDaysIso(iso: string, days: number): string {
  return formatIsoDateUtc(parseIsoDateUtc(iso) + Math.round(days) * MS_PER_DAY);
}

export function diffDaysIso(fromIso: string, toIso: string): number {
  return Math.round((parseIsoDateUtc(toIso) - parseIsoDateUtc(fromIso)) / MS_PER_DAY);
}

export function todayIsoUtc(): string {
  return formatIsoDateUtc(Date.now());
}

export interface ResolvedScheduleResult {
  schedule: ConstructionSchedule;
  minDate: string;
  maxDate: string;
  totalDays: number;
  cyclicStepIds: string[];
  phaseGroups: PhaseAnchorGroup[];
  /** Critical Path Method (CPM) metrics per step ID (populated by Track A). */
  cpmByStepId?: Record<string, CpmStepMetrics>;
  /** Step IDs lying on the critical path (totalFloatDays <= 0). */
  criticalStepIds?: string[];
}

function sanitizeCalendar(cal?: WorkCalendar): WorkCalendar | undefined {
  if (!cal) return undefined;
  return {
    mode: cal.mode === 'workdays' ? 'workdays' : 'calendar',
    ...(cal.workdays ? { workdays: [...cal.workdays] } : {}),
    ...(cal.holidays ? { holidays: [...cal.holidays] } : {})
  };
}

/**
 * Resolves typed dependencies (`FS`/`SS`/`FF`/`SF` + per-link lag) in topological order
 * under the schedule's calendar (calendar days or working days), detects cycles safely,
 * computes CPM metrics (`ES/EF/LS/LF`, total & free float, critical path), and builds
 * phase `{ anchor_id, terminal_id }` summary groups.
 */
export function resolveScheduleDates(input: ConstructionSchedule): ResolvedScheduleResult {
  const baseStart = isValidIsoDate(input.start_date) ? input.start_date : todayIsoUtc();
  const calendar = sanitizeCalendar(input.calendar);
  const byId = new Map<string, ScheduleStep>();
  const linksById = new Map<string, StepDependency[]>();

  const cloned = input.steps.map((s) => {
    // A repeated id would replace the earlier step in `byId` and lose its dates: suffix it.
    let id = s.id;
    for (let n = 2; byId.has(id); n++) id = `${s.id}~${n}`;
    const normalizedLinks = normalizeStepLinks({ ...s, id });
    const copy: ScheduleStep = {
      ...s,
      id,
      // Zero days is a milestone.
      duration_days: Math.max(0, Math.round(Number.isFinite(s.duration_days) ? s.duration_days : 1)),
      lag_days:
        normalizedLinks.length > 0
          ? normalizedLinks[0].lag_days
          : Math.round(Number.isFinite(s.lag_days) ? s.lag_days : 0),
      depends_on: [...new Set(normalizedLinks.map((l) => l.pred_id))],
      links: normalizedLinks,
      ifc_guids: [...s.ifc_guids],
      ...(s.install ? { install: { ...s.install } } : {})
    };
    byId.set(copy.id, copy);
    linksById.set(copy.id, normalizedLinks);
    return copy;
  });

  // Kahn's topological sort over valid predecessor links.
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const step of cloned) {
    const uniquePreds = new Set<string>();
    for (const link of linksById.get(step.id) ?? []) {
      if (!byId.has(link.pred_id) || link.pred_id === step.id) continue;
      if (uniquePreds.has(link.pred_id)) continue;
      uniquePreds.add(link.pred_id);
      let list = dependents.get(link.pred_id);
      if (!list) {
        list = [];
        dependents.set(link.pred_id, list);
      }
      list.push(step.id);
    }
    inDegree.set(step.id, uniquePreds.size);
  }

  const queue: string[] = [];
  for (const step of cloned) {
    if ((inDegree.get(step.id) ?? 0) === 0) queue.push(step.id);
  }

  const order: ScheduleStep[] = [];
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    const step = byId.get(id)!;
    order.push(step);
    for (const nextId of dependents.get(id) ?? []) {
      const nextDeg = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) queue.push(nextId);
    }
  }

  const cyclicStepIds: string[] = [];
  const cyclicSet = new Set<string>();
  if (order.length < cloned.length) {
    const visited = new Set(order.map((s) => s.id));
    for (const step of cloned) {
      if (!visited.has(step.id)) {
        cyclicStepIds.push(step.id);
        cyclicSet.add(step.id);
        order.push(step);
      }
    }
  }

  // Forward pass: compute Early Start (ES) and Early Finish (EF) honoring FS/SS/FF/SF + calendar.
  const esById = new Map<string, string>();
  const efById = new Map<string, string>();

  for (const step of order) {
    const validLinks = (linksById.get(step.id) ?? []).filter(
      (l) => esById.has(l.pred_id) && efById.has(l.pred_id)
    );
    let startIso: string;

    if (validLinks.length > 0) {
      let latestStartMs = -Infinity;
      let latestStartIso = baseStart;
      for (const link of validLinks) {
        const predEs = esById.get(link.pred_id)!;
        const predEf = efById.get(link.pred_id)!;
        let candStart: string;
        switch (link.type) {
          case 'SS':
            candStart = addScheduleDays(predEs, link.lag_days, calendar, 'forward');
            break;
          case 'FF': {
            const candFinish = addScheduleDays(predEf, link.lag_days, calendar, 'none');
            candStart = subtractWorkDuration(candFinish, step.duration_days, calendar);
            break;
          }
          case 'SF': {
            const candFinish = addScheduleDays(predEs, link.lag_days, calendar, 'none');
            candStart = subtractWorkDuration(candFinish, step.duration_days, calendar);
            break;
          }
          case 'FS':
          default:
            candStart = addScheduleDays(predEf, link.lag_days, calendar, 'forward');
            break;
        }
        const candMs = parseIsoDateUtc(candStart);
        if (candMs > latestStartMs) {
          latestStartMs = candMs;
          latestStartIso = candStart;
        }
      }
      startIso = latestStartIso;
    } else if (isValidIsoDate(step.start_date)) {
      startIso = step.start_date;
    } else {
      startIso = addScheduleDays(baseStart, step.lag_days, calendar, 'forward');
    }

    if (calendar?.mode === 'workdays' && step.duration_days > 0) {
      startIso = snapToWorkingDay(startIso, calendar, 'forward');
    }
    const endIso = addWorkDuration(startIso, step.duration_days, calendar);
    step.start_date = startIso;
    step.end_date = endIso;
    esById.set(step.id, startIso);
    efById.set(step.id, endIso);
  }

  let minMs = Infinity;
  let maxMs = -Infinity;
  for (const step of cloned) {
    const s = parseIsoDateUtc(step.start_date);
    const e = parseIsoDateUtc(step.end_date);
    if (s < minMs) minMs = s;
    if (e > maxMs) maxMs = e;
  }
  const minDate = Number.isFinite(minMs) ? formatIsoDateUtc(minMs) : baseStart;
  const maxDate = Number.isFinite(maxMs) ? formatIsoDateUtc(maxMs) : addDaysIso(baseStart, 1);
  const totalDays = Math.max(1, diffDaysIso(minDate, maxDate));

  // Backward pass (CPM): compute Late Start (LS), Late Finish (LF), totalFloatDays, freeFloatDays.
  const outgoingById = new Map<string, Array<{ succId: string; link: StepDependency }>>();
  for (const step of cloned) {
    if (cyclicSet.has(step.id)) continue;
    for (const link of linksById.get(step.id) ?? []) {
      if (!byId.has(link.pred_id) || cyclicSet.has(link.pred_id)) continue;
      let list = outgoingById.get(link.pred_id);
      if (!list) {
        list = [];
        outgoingById.set(link.pred_id, list);
      }
      list.push({ succId: step.id, link });
    }
  }

  let projFinishMs = -Infinity;
  let projFinishIso = maxDate;
  for (const step of cloned) {
    if (cyclicSet.has(step.id)) continue;
    const eMs = parseIsoDateUtc(efById.get(step.id)!);
    if (eMs > projFinishMs) {
      projFinishMs = eMs;
      projFinishIso = efById.get(step.id)!;
    }
  }

  const lsById = new Map<string, string>();
  const lfById = new Map<string, string>();
  const cpmByStepId: Record<string, CpmStepMetrics> = {};
  const criticalStepIds: string[] = [];

  for (let i = order.length - 1; i >= 0; i--) {
    const step = order[i];
    const es = esById.get(step.id)!;
    const ef = efById.get(step.id)!;

    if (cyclicSet.has(step.id)) {
      cpmByStepId[step.id] = {
        earlyStart: es,
        earlyFinish: ef,
        lateStart: es,
        lateFinish: ef,
        totalFloatDays: 0,
        freeFloatDays: 0,
        isCritical: false
      };
      continue;
    }

    let bestLs = subtractWorkDuration(projFinishIso, step.duration_days, calendar);
    if (calendar?.mode === 'workdays' && step.duration_days > 0) {
      bestLs = snapToWorkingDay(bestLs, calendar, 'backward');
    }
    let bestLsMs = parseIsoDateUtc(bestLs);

    const outgoing = outgoingById.get(step.id) ?? [];
    for (const { succId, link } of outgoing) {
      const succLs = lsById.get(succId);
      const succLf = lfById.get(succId);
      if (!succLs || !succLf) continue;
      let candLs: string;
      switch (link.type) {
        case 'SS': {
          const raw = addScheduleDays(succLs, -link.lag_days, calendar, 'none');
          candLs =
            calendar?.mode === 'workdays' && step.duration_days > 0
              ? snapToWorkingDay(raw, calendar, 'backward')
              : raw;
          break;
        }
        case 'FF': {
          const candLf = addScheduleDays(succLf, -link.lag_days, calendar, 'none');
          candLs = subtractWorkDuration(candLf, step.duration_days, calendar);
          break;
        }
        case 'SF': {
          const raw = addScheduleDays(succLf, -link.lag_days, calendar, 'none');
          candLs =
            calendar?.mode === 'workdays' && step.duration_days > 0
              ? snapToWorkingDay(raw, calendar, 'backward')
              : raw;
          break;
        }
        case 'FS':
        default: {
          const candLf = addScheduleDays(succLs, -link.lag_days, calendar, 'none');
          candLs = subtractWorkDuration(candLf, step.duration_days, calendar);
          break;
        }
      }
      const candMs = parseIsoDateUtc(candLs);
      if (candMs < bestLsMs) {
        bestLsMs = candMs;
        bestLs = candLs;
      }
    }

    const bestLf = addWorkDuration(bestLs, step.duration_days, calendar);
    lsById.set(step.id, bestLs);
    lfById.set(step.id, bestLf);

    const totalFloatDays = Math.max(0, diffScheduleDays(es, bestLs, calendar));
    let freeFloatDays = totalFloatDays;
    if (outgoing.length > 0) {
      let minSlack = Infinity;
      for (const { succId, link } of outgoing) {
        const succEs = esById.get(succId)!;
        const succEf = efById.get(succId)!;
        let slack: number;
        switch (link.type) {
          case 'SS':
            slack = diffScheduleDays(addScheduleDays(es, link.lag_days, calendar, 'forward'), succEs, calendar);
            break;
          case 'FF':
            slack = diffScheduleDays(addScheduleDays(ef, link.lag_days, calendar, 'none'), succEf, calendar);
            break;
          case 'SF':
            slack = diffScheduleDays(addScheduleDays(es, link.lag_days, calendar, 'none'), succEf, calendar);
            break;
          case 'FS':
          default:
            slack = diffScheduleDays(addScheduleDays(ef, link.lag_days, calendar, 'forward'), succEs, calendar);
            break;
        }
        if (slack < minSlack) minSlack = slack;
      }
      freeFloatDays = Number.isFinite(minSlack) ? Math.max(0, Math.min(totalFloatDays, minSlack)) : totalFloatDays;
    }

    const isCritical = totalFloatDays <= 0;
    cpmByStepId[step.id] = {
      earlyStart: es,
      earlyFinish: ef,
      lateStart: bestLs,
      lateFinish: bestLf,
      totalFloatDays,
      freeFloatDays,
      isCritical
    };
  }

  for (const step of cloned) {
    if (cpmByStepId[step.id]?.isCritical) {
      criticalStepIds.push(step.id);
    }
  }

  // Build phase summary anchor/terminal groups (for MS Project XML summary tasks & UI grouping).
  const phaseOrder: string[] = [];
  const phaseMap = new Map<string, ScheduleStep[]>();
  for (const step of cloned) {
    const p = step.phase.trim() || t('schedule4d.defaultPhase');
    let list = phaseMap.get(p);
    if (!list) {
      list = [];
      phaseMap.set(p, list);
      phaseOrder.push(p);
    }
    list.push(step);
  }

  const phaseGroups: PhaseAnchorGroup[] = phaseOrder.map((phase) => {
    const steps = phaseMap.get(phase)!;
    let earliest = steps[0];
    let latest = steps[0];
    for (const st of steps) {
      if (parseIsoDateUtc(st.start_date) < parseIsoDateUtc(earliest.start_date)) earliest = st;
      if (parseIsoDateUtc(st.end_date) > parseIsoDateUtc(latest.end_date)) latest = st;
    }
    return {
      phase,
      anchor_id: earliest.id,
      terminal_id: latest.id,
      step_ids: steps.map((s) => s.id),
      start_date: earliest.start_date,
      end_date: latest.end_date
    };
  });

  return {
    schedule: {
      version: input.version || SCHEDULE_4D_VERSION,
      project_name: input.project_name || t('schedule4d.defaultProjectName'),
      start_date: baseStart,
      ...(calendar ? { calendar } : {}),
      ...(input.default_method ? { default_method: input.default_method } : {}),
      ...(input.site_equipment
        ? {
            site_equipment: input.site_equipment.map((eq) => ({
              ...eq,
              base: [eq.base[0], eq.base[1], eq.base[2]] as [number, number, number]
            }))
          }
        : {}),
      steps: cloned
    },
    minDate,
    maxDate,
    totalDays,
    cyclicStepIds,
    phaseGroups,
    cpmByStepId,
    criticalStepIds
  };
}

/** Evaluates a step's lifecycle state at `currentDate` (ISO YYYY-MM-DD). */
export function evaluateStepState(step: Pick<ScheduleStep, 'kind' | 'start_date' | 'end_date'>, currentDate: string): StepState {
  const cur = parseIsoDateUtc(currentDate);
  const start = parseIsoDateUtc(step.start_date);
  const end = parseIsoDateUtc(step.end_date);

  if (step.kind === 'demolish') {
    if (cur < start) return 'completed';
    if (cur < end) return 'active';
    return 'removed';
  }
  if (step.kind === 'temporary') {
    if (cur < start) return 'pending';
    if (cur < end) return 'active';
    return 'removed';
  }
  // 'construct'
  if (cur < start) return 'pending';
  if (cur < end) return 'active';
  return 'completed';
}

/** What decides which elements a step matches. Two steps with the same key match the same elements. */
export function stepBindingKey(
  step: Pick<ScheduleStep, 'selection_set_id' | 'ifc_guids' | 'pset_filter' | 'ifc_classes' | 'storey'>
): string {
  const filter = step.pset_filter;
  return JSON.stringify([
    step.selection_set_id ?? '',
    step.ifc_guids,
    filter ? [filter.pset ?? '', filter.property, filter.value] : [],
    step.ifc_classes ?? [],
    step.storey ?? ''
  ]);
}

/**
 * Everything a constructability audit reads from the schedule. While it stays the same, an existing
 * report is still valid: recolouring a task or hiding a crane in 3D does not outdate it.
 */
export function scheduleAuditKey(schedule: ConstructionSchedule): string {
  return JSON.stringify([
    schedule.default_method ?? 'auto',
    (schedule.site_equipment ?? []).map((equipment) => ({ ...equipment, visible: undefined })),
    schedule.steps.map((s) => [
      s.id,
      s.name,
      s.kind,
      s.start_date,
      s.end_date,
      s.install ?? null,
      stepBindingKey(s)
    ])
  ]);
}

/** GlobalId → expressId of each model. Keep it between calls while the models stay open. */
export type GuidIndexCache = Map<ModelId, Map<string, number>>;

/** Requests in flight at once: one at a time wastes a worker round trip per element. */
const DETAILS_BATCH = 64;

export interface ResolveStepMatchesContext {
  models: readonly ModelRecord[];
  spatialTrees: Readonly<Record<ModelId, SpatialTree | undefined>>;
  kernel: Pick<KernelPort, 'findElements' | 'getElementDetails' | 'elementMesh'>;
  selectionSets?: readonly SelectionSet[];
  alignments?: readonly HorizontalAlignment[];
  activeAlignmentName?: string;
  /** Filled and reused when given, so GlobalIds are read from each model only once. */
  guidCache?: GuidIndexCache;
}

function collectAllModelElements(tree: SpatialTree | undefined): Array<{
  expressId: number;
  type: string;
  name: string;
  storey: string;
}> {
  if (!tree) return [];
  const out: Array<{ expressId: number; type: string; name: string; storey: string }> = [];
  const seen = new Set<number>();
  const visit = (node: SpatialNode, curStorey: string) => {
    const nextStorey =
      node.type === 'IfcBuildingStorey' ? (node.name?.trim() || `#${node.expressId}`) : curStorey;
    for (const el of node.elements) {
      if (el.type === 'IfcSpace' || seen.has(el.expressId)) continue;
      seen.add(el.expressId);
      out.push({ expressId: el.expressId, type: el.type, name: el.name ?? '', storey: nextStorey });
    }
    for (const ch of node.children) visit(ch, nextStorey);
  };
  visit(tree.root, '');
  for (const el of tree.unassigned) {
    if (el.type === 'IfcSpace' || seen.has(el.expressId)) continue;
    seen.add(el.expressId);
    out.push({ expressId: el.expressId, type: el.type, name: el.name ?? '', storey: '' });
  }
  return out;
}

/**
 * Resolves every schedule step to matching IFC elements across all ready models using:
 * 1) `selection_set_id` (F6 Smart Selection Sets),
 * 2) explicit `ifc_guids`,
 * 3) `pset_filter` (`{ pset?, property, value }`),
 * 4) `ifc_classes` and/or `storey`.
 */
export async function resolveScheduleElementMatches(
  schedule: ConstructionSchedule,
  ctx: ResolveStepMatchesContext
): Promise<StepMatchesMap> {
  const readyModels = ctx.models.filter((m) => m.status === 'ready');
  const setById = new Map((ctx.selectionSets ?? []).map((s) => [s.id, s]));
  const result: StepMatchesMap = {};
  if (readyModels.length === 0) return result;

  // Build fast GlobalId -> ElementRef map only if any step lists explicit `ifc_guids`.
  const needsGuids = schedule.steps.some((s) => s.ifc_guids.length > 0);
  const needsPsets = schedule.steps.some((s) => Boolean(s.pset_filter?.property));
  const elementsByModel = new Map<ModelId, ReturnType<typeof collectAllModelElements>>();
  for (const m of readyModels) {
    elementsByModel.set(m.id, collectAllModelElements(ctx.spatialTrees[m.id]));
  }

  const guidIndexByModel: GuidIndexCache = ctx.guidCache ?? new Map();
  const detailsByModel = new Map<ModelId, Map<number, Awaited<ReturnType<KernelPort['getElementDetails']>>>>();

  if (needsGuids || needsPsets) {
    for (const m of readyModels) {
      if (!needsPsets && guidIndexByModel.has(m.id)) continue;
      const mDetails = new Map<number, Awaited<ReturnType<KernelPort['getElementDetails']>>>();
      const guids = new Map<string, number>();
      const elems = elementsByModel.get(m.id) ?? [];
      for (let from = 0; from < elems.length; from += DETAILS_BATCH) {
        const batch = elems.slice(from, from + DETAILS_BATCH);
        const details = await Promise.all(
          batch.map((el) => ctx.kernel.getElementDetails({ modelId: m.id, expressId: el.expressId }))
        );
        details.forEach((d, i) => {
          if (needsPsets) mDetails.set(batch[i].expressId, d);
          if (d?.globalId) guids.set(d.globalId.trim(), batch[i].expressId);
        });
      }
      if (needsPsets) detailsByModel.set(m.id, mDetails);
      guidIndexByModel.set(m.id, guids);
    }
  }

  for (const step of schedule.steps) {
    const byModel = new Map<ModelId, Set<number>>();
    const addMatch = (modelId: ModelId, expressId: number) => {
      let s = byModel.get(modelId);
      if (!s) {
        s = new Set<number>();
        byModel.set(modelId, s);
      }
      s.add(expressId);
    };

    // 1) F6 Selection Set link
    if (step.selection_set_id) {
      const selSet = setById.get(step.selection_set_id);
      if (selSet) {
        const evalRes = await evaluateSelectionSet(selSet, {
          models: readyModels,
          spatialTrees: ctx.spatialTrees,
          kernel: ctx.kernel,
          alignments: ctx.alignments,
          activeAlignmentName: ctx.activeAlignmentName
        });
        for (const [mid, ids] of Object.entries(evalRes.matches)) {
          for (const id of ids) addMatch(mid, id);
        }
      }
    }

    // 2) Explicit GlobalIds
    for (const rawGuid of step.ifc_guids) {
      const guid = rawGuid.trim();
      // The same GlobalId in two open models belongs to the last one.
      for (let i = readyModels.length - 1; i >= 0; i--) {
        const expressId = guidIndexByModel.get(readyModels[i].id)?.get(guid);
        if (expressId === undefined) continue;
        addMatch(readyModels[i].id, expressId);
        break;
      }
    }

    // 3) Generic Pset mapping (`pset_filter`)
    if (step.pset_filter?.property?.trim()) {
      const targetPset = step.pset_filter.pset?.trim().toLowerCase() ?? '';
      const targetProp = step.pset_filter.property.trim().toLowerCase();
      const targetVal = step.pset_filter.value.trim().toLowerCase();
      for (const m of readyModels) {
        const mDetails = detailsByModel.get(m.id);
        if (!mDetails) continue;
        for (const [expressId, d] of mDetails.entries()) {
          if (!d) continue;
          let matched = false;
          for (const ps of d.propertySets ?? []) {
            if (targetPset && !ps.name.toLowerCase().includes(targetPset)) continue;
            for (const prop of ps.properties) {
              if (prop.name.trim().toLowerCase() !== targetProp) continue;
              if (prop.value === null || prop.value === undefined) continue;
              const strVal = String(prop.value).trim().toLowerCase();
              if (!targetVal || strVal === targetVal || strVal.includes(targetVal)) {
                matched = true;
                break;
              }
            }
            if (matched) break;
          }
          if (matched) addMatch(m.id, expressId);
        }
      }
    }

    // 4) Class and/or storey filter
    const hasClasses = Boolean(step.ifc_classes && step.ifc_classes.length > 0);
    const hasStorey = Boolean(step.storey && step.storey.trim().length > 0);
    if (hasClasses || hasStorey) {
      const classSet = new Set((step.ifc_classes ?? []).map((c) => c.trim().toLowerCase()));
      const storeyNeedle = step.storey?.trim().toLowerCase() ?? '';
      for (const m of readyModels) {
        for (const el of elementsByModel.get(m.id) ?? []) {
          const classOk = !hasClasses || classSet.has(el.type.toLowerCase());
          const storeyOk = !hasStorey || el.storey.toLowerCase() === storeyNeedle;
          if (classOk && storeyOk) addMatch(m.id, el.expressId);
        }
      }
    }

    const stepRecord: Record<ModelId, number[]> = {};
    for (const [mid, set] of byModel.entries()) {
      stepRecord[mid] = [...set].sort((a, b) => a - b);
    }
    result[step.id] = stepRecord;
  }

  return result;
}

export interface Visual4dOptions {
  ghostPending?: boolean;
  colorCompletedOriginal?: boolean;
  useTaskColors?: boolean;
  unscheduledMode?: 'show' | 'ghost' | 'hide';
  labels?: {
    active: string;
    demolishing: string;
    completed: string;
    pending: string;
  };
}

export interface Visual4dSnapshot {
  displayByModel: Map<ModelId, { others: ElementDisplay; entries: Map<number, ElementDisplay> }>;
  colorsByModel: Map<ModelId, Map<number, number>>;
  legend: { label: string; hex: string; rgba: number; count: number }[];
  /** Elements physically on site at `currentDate` (active or completed) — for date-filtered clash detection! */
  presentMatches: Record<ModelId, number[]>;
  counts: {
    pending: number;
    active: number;
    completed: number;
    removed: number;
  };
  stepStates: Map<string, StepState>;
  activeSteps: ScheduleStep[];
}

const COLOR_ACTIVE_HEX = '#f59e0b';
const COLOR_DEMOLISH_HEX = '#ef4444';
const COLOR_COMPLETED_HEX = '#22c55e';
const COLOR_PENDING_HEX = '#64748b';

interface ElementStepState {
  step: ScheduleStep;
  state: StepState;
}

interface ResolvedElementState {
  state: StepState;
  isDemolish: boolean;
  colorHex?: string;
  stepName?: string;
}

/**
 * An element's state from every step that touches it, read as a lifecycle in time order:
 * - a step in progress wins (demolition over construction when both run);
 * - otherwise the most recently started step decides (built → completed, demolished or
 *   temporary-and-over → removed), so an element built and later demolished is pending before
 *   it is built, and one demolished and later rebuilt shows again;
 * - before any step starts, the first step decides: pending if it builds the element, already
 *   there (completed) if it demolishes it.
 */
function resolveElementState(entries: readonly ElementStepState[]): ResolvedElementState {
  const active = entries.filter((e) => e.state === 'active');
  if (active.length > 0) {
    const pick = active.find((e) => e.step.kind === 'demolish') ?? active[active.length - 1];
    return {
      state: 'active',
      isDemolish: pick.step.kind === 'demolish',
      colorHex: pick.step.color,
      stepName: pick.step.name
    };
  }
  let latest: ElementStepState | null = null;
  let latestStart = -Infinity;
  for (const e of entries) {
    const startMs = parseIsoDateUtc(e.step.start_date);
    // Started steps are 'completed' or 'removed' here; 'completed' on a demolish step means
    // "not started yet" (the element still stands), so it does not count as started.
    const started = e.state === 'removed' || (e.state === 'completed' && e.step.kind !== 'demolish');
    if (started && startMs >= latestStart) {
      latest = e;
      latestStart = startMs;
    }
  }
  if (latest) {
    return {
      state: latest.state,
      isDemolish: latest.step.kind === 'demolish',
      colorHex: latest.step.color,
      stepName: latest.step.name
    };
  }
  // Nothing has started: the first step decides. A demolition first means the element stands now.
  let first: ElementStepState | null = null;
  for (const e of entries) {
    if (!first || parseIsoDateUtc(e.step.start_date) < parseIsoDateUtc(first.step.start_date)) first = e;
  }
  if (first && first.step.kind !== 'demolish') {
    return { state: 'pending', isDemolish: false, colorHex: first.step.color, stepName: first.step.name };
  }
  return { state: 'completed', isDemolish: true, colorHex: first?.step.color, stepName: first?.step.name };
}

export interface UnlinkedElementsResult {
  unlinkedByModel: Record<ModelId, number[]>;
  unlinkedCount: number;
  totalElements: number;
}

/**
 * Finds all non-`IfcSpace` elements across ready models that are not matched by any 4D schedule step.
 */
export function findUnlinkedElements(
  models: readonly ModelRecord[],
  spatialTrees: Readonly<Record<ModelId, SpatialTree | undefined>>,
  stepMatches: StepMatchesMap
): UnlinkedElementsResult {
  const linkedByModel = new Map<ModelId, Set<number>>();
  for (const perModel of Object.values(stepMatches)) {
    if (!perModel) continue;
    for (const [modelId, ids] of Object.entries(perModel)) {
      let set = linkedByModel.get(modelId);
      if (!set) {
        set = new Set<number>();
        linkedByModel.set(modelId, set);
      }
      for (const id of ids) set.add(id);
    }
  }

  const unlinkedByModel: Record<ModelId, number[]> = {};
  let unlinkedCount = 0;
  let totalElements = 0;

  for (const m of models) {
    if (m.status !== 'ready') continue;
    const all = collectAllModelElements(spatialTrees[m.id]);
    totalElements += all.length;
    const linked = linkedByModel.get(m.id);
    const missing: number[] = [];
    for (const el of all) {
      if (!linked?.has(el.expressId)) {
        missing.push(el.expressId);
      }
    }
    if (missing.length > 0) {
      missing.sort((a, b) => a - b);
      unlinkedByModel[m.id] = missing;
      unlinkedCount += missing.length;
    }
  }

  return { unlinkedByModel, unlinkedCount, totalElements };
}

/** True when no step matched any element yet (the matches were never resolved for these models). */
export function stepMatchesAreEmpty(stepMatches: StepMatchesMap): boolean {
  return Object.values(stepMatches).every(
    (perModel) => !perModel || Object.values(perModel).every((ids) => !ids || ids.length === 0)
  );
}

/**
 * Keeps, in each clash set, only elements on site at the 4D date: scheduled elements that are in
 * progress or done. Elements no step touches are kept when the 4D view shows them
 * (`keepUnscheduled`), so site and context elements still take part. An empty `expressIds` means
 * the whole model, expanded with `allElementIds`.
 */
export function filterClashSetsBy4d(
  specs: readonly { modelId: ModelId; expressIds: readonly number[] }[],
  snap: Pick<Visual4dSnapshot, 'presentMatches' | 'displayByModel'>,
  options: { keepUnscheduled: boolean; allElementIds: (modelId: ModelId) => readonly number[] }
): { modelId: ModelId; expressIds: number[] }[] {
  const out: { modelId: ModelId; expressIds: number[] }[] = [];
  for (const spec of specs) {
    const present = new Set(snap.presentMatches[spec.modelId] ?? []);
    const scheduled = snap.displayByModel.get(spec.modelId)?.entries;
    const keep = (id: number) =>
      present.has(id) || (options.keepUnscheduled && !(scheduled?.has(id) ?? false));
    const base =
      spec.expressIds.length > 0
        ? spec.expressIds
        : options.keepUnscheduled
          ? options.allElementIds(spec.modelId)
          : [...present].sort((a, b) => a - b);
    const expressIds = base.filter(keep);
    if (expressIds.length > 0) out.push({ modelId: spec.modelId, expressIds });
  }
  return out;
}

/**
 * Computes per-model 3D visibility/ghost rules, status colors, legend, and on-site elements
 * for `currentDate` so both the 3D viewport and ClashPanel stay synchronized with the timeline.
 */
export function build4dVisualSnapshot(
  schedule: ConstructionSchedule,
  currentDate: string,
  stepMatches: StepMatchesMap,
  modelIds: readonly ModelId[],
  options: Visual4dOptions = {}
): Visual4dSnapshot {
  const ghostPending = options.ghostPending ?? true;
  const colorCompletedOriginal = options.colorCompletedOriginal ?? false;
  const useTaskColors = options.useTaskColors ?? false;
  const unscheduledMode = options.unscheduledMode ?? 'ghost';
  const labels = options.labels ?? {
    active: t('schedule4d.stateActive'),
    demolishing: t('schedule4d.stateDemolishing'),
    completed: t('schedule4d.stateCompleted'),
    pending: t('schedule4d.statePending')
  };

  const stepStates = new Map<string, StepState>();
  const activeSteps: ScheduleStep[] = [];
  for (const step of schedule.steps) {
    const st = evaluateStepState(step, currentDate);
    stepStates.set(step.id, st);
    if (st === 'active') activeSteps.push(step);
  }

  // Every step touching each (modelId, expressId), then one lifecycle state per element.
  const stepsByModel = new Map<ModelId, Map<number, ElementStepState[]>>();
  for (const step of schedule.steps) {
    const st = stepStates.get(step.id)!;
    const perModel = stepMatches[step.id];
    if (!perModel) continue;
    for (const [modelId, ids] of Object.entries(perModel)) {
      let map = stepsByModel.get(modelId);
      if (!map) {
        map = new Map();
        stepsByModel.set(modelId, map);
      }
      for (const id of ids) {
        let list = map.get(id);
        if (!list) {
          list = [];
          map.set(id, list);
        }
        list.push({ step, state: st });
      }
    }
  }
  const elemStateByModel = new Map<ModelId, Map<number, ResolvedElementState>>();
  for (const [modelId, map] of stepsByModel) {
    const resolved = new Map<number, ResolvedElementState>();
    for (const [id, list] of map) resolved.set(id, resolveElementState(list));
    elemStateByModel.set(modelId, resolved);
  }

  const othersDisplay: ElementDisplay =
    unscheduledMode === 'show' ? 'default' : unscheduledMode === 'ghost' ? 'ghost' : 'hidden';

  const displayByModel = new Map<ModelId, { others: ElementDisplay; entries: Map<number, ElementDisplay> }>();
  const colorsByModel = new Map<ModelId, Map<number, number>>();
  const presentMatches: Record<ModelId, number[]> = {};
  const counts = { pending: 0, active: 0, completed: 0, removed: 0 };
  const legendCounts = { active: 0, demolishing: 0, completed: 0, pending: 0 };
  const taskLegendMap = new Map<string, { label: string; hex: string; rgba: number; count: number }>();

  const activeRgba = hexToPackedRgba(COLOR_ACTIVE_HEX);
  const demolishRgba = hexToPackedRgba(COLOR_DEMOLISH_HEX);
  const completedRgba = hexToPackedRgba(COLOR_COMPLETED_HEX);
  const pendingRgba = hexToPackedRgba(COLOR_PENDING_HEX);

  const bumpTaskLegend = (hex: string, rgba: number, label: string) => {
    const key = `${label}::${hex.toLowerCase()}`;
    const existing = taskLegendMap.get(key);
    if (existing) {
      existing.count++;
    } else {
      taskLegendMap.set(key, { label, hex, rgba, count: 1 });
    }
  };

  for (const modelId of modelIds) {
    const entries = new Map<number, ElementDisplay>();
    const colorMap = new Map<number, number>();
    const present: number[] = [];

    const stateMap = elemStateByModel.get(modelId);
    if (stateMap) {
      for (const [expressId, info] of stateMap.entries()) {
        counts[info.state]++;
        switch (info.state) {
          case 'pending':
            entries.set(expressId, ghostPending ? 'ghost' : 'hidden');
            if (ghostPending) {
              colorMap.set(expressId, pendingRgba);
              legendCounts.pending++;
            }
            break;
          case 'active':
            entries.set(expressId, 'visible');
            present.push(expressId);
            if (info.isDemolish) {
              colorMap.set(expressId, demolishRgba);
              legendCounts.demolishing++;
            } else if (useTaskColors && info.colorHex) {
              const rgba = hexToPackedRgba(info.colorHex);
              colorMap.set(expressId, rgba);
              bumpTaskLegend(info.colorHex, rgba, info.stepName || labels.active);
            } else {
              colorMap.set(expressId, activeRgba);
              legendCounts.active++;
            }
            break;
          case 'completed':
            entries.set(expressId, 'visible');
            present.push(expressId);
            if (!colorCompletedOriginal) {
              if (useTaskColors && info.colorHex) {
                const rgba = hexToPackedRgba(info.colorHex);
                colorMap.set(expressId, rgba);
                bumpTaskLegend(info.colorHex, rgba, info.stepName || labels.completed);
              } else {
                colorMap.set(expressId, completedRgba);
                legendCounts.completed++;
              }
            }
            break;
          case 'removed':
            entries.set(expressId, 'hidden');
            break;
        }
      }
    }

    present.sort((a, b) => a - b);
    if (present.length > 0) presentMatches[modelId] = present;
    displayByModel.set(modelId, { others: othersDisplay, entries });
    colorsByModel.set(modelId, colorMap);
  }

  const legend: Visual4dSnapshot['legend'] = [];
  if (useTaskColors && taskLegendMap.size > 0) {
    for (const item of taskLegendMap.values()) {
      legend.push(item);
    }
  }
  if (legendCounts.active > 0) {
    legend.push({ label: labels.active, hex: COLOR_ACTIVE_HEX, rgba: activeRgba, count: legendCounts.active });
  }
  if (legendCounts.demolishing > 0) {
    legend.push({
      label: labels.demolishing,
      hex: COLOR_DEMOLISH_HEX,
      rgba: demolishRgba,
      count: legendCounts.demolishing
    });
  }
  if (legendCounts.completed > 0) {
    legend.push({
      label: labels.completed,
      hex: COLOR_COMPLETED_HEX,
      rgba: completedRgba,
      count: legendCounts.completed
    });
  }
  if (legendCounts.pending > 0) {
    legend.push({
      label: labels.pending,
      hex: COLOR_PENDING_HEX,
      rgba: pendingRgba,
      count: legendCounts.pending
    });
  }

  return {
    displayByModel,
    colorsByModel,
    legend,
    presentMatches,
    counts,
    stepStates,
    activeSteps
  };
}

/** Typical civil/building construction sequence order for automatic schedule generation. */
const CLASS_CONSTRUCTION_ORDER: readonly string[] = [
  'IfcFooting',
  'IfcPile',
  'IfcDeepFoundation',
  'IfcFoundation',
  'IfcColumn',
  'IfcWall',
  'IfcWallStandardCase',
  'IfcBeam',
  'IfcSlab',
  'IfcBridgePart',
  'IfcStair',
  'IfcRoof',
  'IfcCurtainWall',
  'IfcWindow',
  'IfcDoor',
  'IfcRailing',
  'IfcPipeSegment',
  'IfcDuctSegment',
  'IfcCableCarrierSegment'
];

export type AutoScheduleStrategy = 'storey' | 'class' | 'selectionSets';

/**
 * Generates an initial sequential FS 4D schedule automatically from the loaded IFC models
 * (by Storey, by IFC construction class order, or from saved F6 Selection Sets).
 */
export function generateScheduleFromModel(
  models: readonly ModelRecord[],
  spatialTrees: Readonly<Record<ModelId, SpatialTree | undefined>>,
  strategy: AutoScheduleStrategy,
  options: {
    startDate?: string;
    defaultDurationDays?: number;
    selectionSets?: readonly SelectionSet[];
    projectName?: string;
  } = {}
): ConstructionSchedule {
  const startDate = isValidIsoDate(options.startDate) ? options.startDate : todayIsoUtc();
  const dur = Math.max(1, Math.round(options.defaultDurationDays ?? 14));
  const ready = models.filter((m) => m.status === 'ready');
  const projectName = options.projectName ?? (ready[0]?.fileName.replace(/\.ifc$/i, '') || t('schedule4d.defaultProjectName'));
  const steps: ScheduleStep[] = [];

  if (strategy === 'selectionSets') {
    const sets = options.selectionSets ?? [];
    sets.forEach((set, idx) => {
      const id = `S${idx + 1}`;
      steps.push({
        id,
        name: set.name,
        phase: t('schedule4d.genPhaseSets'),
        kind: 'construct',
        duration_days: dur,
        start_date: startDate,
        end_date: addDaysIso(startDate, dur),
        depends_on: idx > 0 ? [`S${idx}`] : [],
        lag_days: 0,
        color: set.colorHex,
        ifc_guids: [],
        selection_set_id: set.id
      });
    });
  } else if (strategy === 'storey') {
    const storeyOrder: Array<{ name: string; elevation: number }> = [];
    const seen = new Set<string>();
    const visit = (node: SpatialNode) => {
      if (node.type === 'IfcBuildingStorey') {
        const name = node.name?.trim() || `#${node.expressId}`;
        if (!seen.has(name.toLowerCase())) {
          seen.add(name.toLowerCase());
          storeyOrder.push({ name, elevation: node.level ?? 0 });
        }
      }
      for (const ch of node.children) visit(ch);
    };
    for (const m of ready) {
      const tree = spatialTrees[m.id];
      if (tree) visit(tree.root);
    }
    storeyOrder.sort((a, b) => a.elevation - b.elevation || a.name.localeCompare(b.name));
    storeyOrder.forEach((st, idx) => {
      const id = `P${idx + 1}`;
      steps.push({
        id,
        name: st.name,
        phase: t('schedule4d.genPhaseStoreys'),
        kind: 'construct',
        duration_days: dur,
        start_date: startDate,
        end_date: addDaysIso(startDate, dur),
        depends_on: idx > 0 ? [`P${idx}`] : [],
        lag_days: 0,
        color: STEP_COLORS[idx % STEP_COLORS.length],
        ifc_guids: [],
        storey: st.name
      });
    });
  } else {
    const classesPresent = new Set<string>();
    for (const m of ready) {
      for (const el of collectAllModelElements(spatialTrees[m.id])) {
        classesPresent.add(el.type);
      }
    }
    const ordered = [...classesPresent].sort((a, b) => {
      const ia = CLASS_CONSTRUCTION_ORDER.indexOf(a);
      const ib = CLASS_CONSTRUCTION_ORDER.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.localeCompare(b);
    });
    ordered.forEach((cls, idx) => {
      const id = `C${idx + 1}`;
      steps.push({
        id,
        name: cls,
        phase: t('schedule4d.genPhaseClasses'),
        kind: 'construct',
        duration_days: dur,
        start_date: startDate,
        end_date: addDaysIso(startDate, dur),
        depends_on: idx > 0 ? [`C${idx}`] : [],
        lag_days: 0,
        color: STEP_COLORS[idx % STEP_COLORS.length],
        ifc_guids: [],
        ifc_classes: [cls]
      });
    });
  }

  return resolveScheduleDates({
    version: SCHEDULE_4D_VERSION,
    project_name: projectName,
    start_date: startDate,
    steps
  }).schedule;
}
