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
  calendarOf,
  diffScheduleDays,
  sameWorkingDays,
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
  type ScheduleBaseline,
  type ScheduleStep,
  type StepDependency,
  type StepMatchesMap,
  type StepState,
  type WorkCalendar
} from './types';

const MS_PER_DAY = 86_400_000;
/** Longer than any closure between two calendars; only stops a search that has no end. */
const MAX_LINK_SEARCH_DAYS = 3_660;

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

/** Start of a task whose last day of work is `lastDay`. A milestone sits on that day. */
function startForLastDay(lastDay: string, durationDays: number, calendar?: WorkCalendar): string {
  if (durationDays === 0) return lastDay;
  return subtractWorkDuration(addDaysIso(lastDay, 1), durationDays, calendar);
}

/**
 * Earliest start that a link allows, given the resolved dates of its predecessor. The forward pass
 * takes the latest one of the task's links. The lag counts in `calendar`, that of the successor.
 */
export function linkCandidateStart(
  link: StepDependency,
  pred: Pick<ScheduleStep, 'start_date' | 'end_date'>,
  durationDays: number,
  calendar?: WorkCalendar
): string {
  switch (link.type) {
    case 'SS':
      return addScheduleDays(pred.start_date, link.lag_days, calendar, 'forward');
    case 'FF':
      return subtractWorkDuration(
        addScheduleDays(pred.end_date, link.lag_days, calendar, 'none'),
        durationDays,
        calendar
      );
    case 'SF':
      return subtractWorkDuration(
        addScheduleDays(pred.start_date, link.lag_days, calendar, 'none'),
        durationDays,
        calendar
      );
    case 'FS':
    default:
      return addScheduleDays(pred.end_date, link.lag_days, calendar, 'forward');
  }
}

/**
 * Latest date of the predecessor (its start or its end, whichever the link looks at) that lets the
 * successor start by `latestStart`. Undoing the lag is not enough in two cases. With another calendar
 * it misses the days on which only the predecessor works. And a milestone may have its latest date on
 * a day off, where a lag never lands: the way back would allow a date too many. `guess` is near it.
 */
function latestLinkDate(
  link: StepDependency,
  succDuration: number,
  succCalendar: WorkCalendar | undefined,
  latestStart: string,
  guess: string
): string {
  const allowed = (date: string) =>
    linkCandidateStart(link, { start_date: date, end_date: date }, succDuration, succCalendar) <= latestStart;
  let date = guess;
  for (let i = 0; i < MAX_LINK_SEARCH_DAYS && !allowed(date); i++) date = addDaysIso(date, -1);
  for (let i = 0; i < MAX_LINK_SEARCH_DAYS; i++) {
    const next = addDaysIso(date, 1);
    if (!allowed(next)) break;
    date = next;
  }
  return date;
}

/** Start imposed by a constraint, or null for the types that only limit the float. */
export function constraintStart(step: ScheduleStep, calendar?: WorkCalendar): string | null {
  const c = step.constraint;
  if (!c) return null;
  if (c.type === 'SNET' || c.type === 'MSO') return c.date;
  if (c.type === 'FNET' || c.type === 'MFO') return startForLastDay(c.date, step.duration_days, calendar);
  return null;
}

/** An actual finish counts only after an actual start. */
function isFinished(step: ScheduleStep): boolean {
  return Boolean(step.actual_start && step.actual_finish && step.actual_finish >= step.actual_start);
}

/** Days left of a task under way: those it states, or what its percentage leaves of the plan. */
export function remainingDays(
  step: Pick<ScheduleStep, 'duration_days' | 'percent_complete' | 'remaining_days'>
): number {
  const done = Math.round((step.duration_days * (step.percent_complete ?? 0)) / 100);
  return Math.max(1, Math.round(step.remaining_days ?? step.duration_days - done));
}

/**
 * End of a task that has started: its actual finish, or the forecast from what is left. Work left
 * is done after the status date; without one, the task takes its planned duration.
 */
function startedEnd(step: ScheduleStep, statusDate: string | undefined, calendar?: WorkCalendar): string {
  const start = step.actual_start!;
  if (step.duration_days === 0) return start;
  if (isFinished(step)) return addDaysIso(step.actual_finish!, 1);
  if (!statusDate) return addWorkDuration(start, step.duration_days, calendar);
  const dayAfter = addDaysIso(statusDate, 1);
  return addWorkDuration(dayAfter > start ? dayAfter : start, remainingDays(step), calendar);
}

export interface StepDates {
  start_date: string;
  end_date: string;
}

/**
 * Dates of one task from those of its predecessors, as the engine gives them: links, constraint,
 * levelling, working days of its own calendar and actual dates. `step` comes from a resolved plan, or
 * at least has a duration in whole days.
 */
export function placeStep(
  plan: ConstructionSchedule,
  step: ScheduleStep,
  /** Dates already calculated of its predecessors. */
  datesOf: (stepId: string) => StepDates | undefined,
  /** Not before this date. Like `leveling`, it moves no started or mandatory task. */
  notBefore?: string
): StepDates {
  const calendar = calendarOf(plan, step);
  const statusDate = isValidIsoDate(plan.status_date) ? plan.status_date : undefined;
  if (step.actual_start) {
    // A finished milestone happened on its finish day.
    const start = step.duration_days === 0 && isFinished(step) ? step.actual_finish! : step.actual_start;
    return { start_date: start, end_date: step.duration_days === 0 ? start : startedEnd(step, statusDate, calendar) };
  }

  let linked: string | null = null;
  for (const link of normalizeStepLinks(step)) {
    const pred = datesOf(link.pred_id);
    if (!pred) continue;
    const candidate = linkCandidateStart(link, pred, step.duration_days, calendar);
    if (linked === null || candidate > linked) linked = candidate;
  }
  // The start of a levelled task is the delayed one: its own is kept apart.
  const own = step.leveling?.original_date ?? step.start_date;
  let start =
    linked ??
    (isValidIsoDate(own)
      ? own
      : addScheduleDays(isValidIsoDate(plan.start_date) ? plan.start_date : todayIsoUtc(), step.lag_days, calendar, 'forward'));

  const imposed = constraintStart(step, calendar);
  const mandatory = step.constraint?.type === 'MSO' || step.constraint?.type === 'MFO';
  // Without links the constraint alone sets the date; with them, the later of the two wins.
  if (imposed && (mandatory || linked === null || imposed > start)) start = imposed;
  if (!mandatory) {
    for (const date of [step.leveling?.start_date, notBefore]) if (date && date > start) start = date;
  }
  if (calendar?.mode === 'workdays' && step.duration_days > 0) start = snapToWorkingDay(start, calendar, 'forward');
  return { start_date: start, end_date: addWorkDuration(start, step.duration_days, calendar) };
}

/** Latest starts allowed by the task's own constraint and deadline. */
function latestStartLimits(
  step: ScheduleStep,
  earlyStart: string,
  durationDays: number,
  calendar?: WorkCalendar
): string[] {
  const limits: string[] = [];
  // The end of a day is the start of the next one, so a milestone right after the last day is on time.
  const finishBy = (lastDay: string) =>
    subtractWorkDuration(addDaysIso(lastDay, 1), durationDays, calendar);
  const c = step.constraint;
  const started = Boolean(step.actual_start);
  if (!started && (c?.type === 'MSO' || c?.type === 'MFO')) limits.push(earlyStart);
  // A milestone may fall on a day off.
  if (!started && c?.type === 'SNLT') {
    limits.push(durationDays === 0 ? c.date : snapToWorkingDay(c.date, calendar, 'backward'));
  }
  if (c?.type === 'FNLT') limits.push(finishBy(c.date));
  if (step.deadline) limits.push(finishBy(step.deadline));
  return limits;
}

/**
 * Resolves typed dependencies (`FS`/`SS`/`FF`/`SF` + per-link lag) in topological order
 * under the calendar of each task (calendar days or working days), detects cycles safely,
 * computes CPM metrics (`ES/EF/LS/LF`, total & free float, critical path), and builds
 * phase `{ anchor_id, terminal_id }` summary groups.
 */
export function resolveScheduleDates(input: ConstructionSchedule): ResolvedScheduleResult {
  const baseStart = isValidIsoDate(input.start_date) ? input.start_date : todayIsoUtc();
  const calendar = sanitizeCalendar(input.calendar);
  const calendars = input.calendars?.map((c) => ({ ...sanitizeCalendar(c)!, id: c.id, name: c.name }));
  const statusDate = isValidIsoDate(input.status_date) ? input.status_date : undefined;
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
      ...(s.constraint ? { constraint: { ...s.constraint } } : {}),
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

  const calendarById = new Map(cloned.map((s) => [s.id, calendarOf({ calendar, calendars }, s)]));
  // Tasks share a few calendars: comparing them once per pair, and not once per link.
  const sameDays = new Map<WorkCalendar | undefined, Map<WorkCalendar | undefined, boolean>>();
  const workTheSameDays = (a?: WorkCalendar, b?: WorkCalendar): boolean => {
    if (a === b) return true;
    let known = sameDays.get(a);
    if (!known) sameDays.set(a, (known = new Map()));
    let same = known.get(b);
    if (same === undefined) known.set(b, (same = sameWorkingDays(a, b)));
    return same;
  };
  const placing: ConstructionSchedule = { ...input, start_date: baseStart, calendar, calendars, status_date: statusDate };

  // Forward pass: compute Early Start (ES) and Early Finish (EF) honoring FS/SS/FF/SF + calendar.
  const esById = new Map<string, string>();
  const efById = new Map<string, string>();

  for (const step of order) {
    const { start_date, end_date } = placeStep(placing, step, (id) => (efById.has(id) ? byId.get(id) : undefined));
    step.start_date = start_date;
    step.end_date = end_date;
    esById.set(step.id, start_date);
    efById.set(step.id, end_date);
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
    // A task that has started no longer waits for anything, so it limits none of its predecessors.
    if (cyclicSet.has(step.id) || step.actual_start) continue;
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
  // Only a limit or a mandatory date can make a schedule late against itself.
  const canBeLate = cloned.some(
    (s) => s.deadline || (s.constraint && s.constraint.type !== 'SNET' && s.constraint.type !== 'FNET')
  );

  for (let i = order.length - 1; i >= 0; i--) {
    const step = order[i];
    // Float counts in the days of the task's own calendar; the lag of a link, in the successor's.
    const calendar = calendarById.get(step.id);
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

    if (isFinished(step)) {
      // Nothing left to delay: no float, and never critical.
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

    // A started task takes as long as its forecast says, not its planned duration.
    const duration = step.actual_start
      ? Math.max(step.duration_days > 0 ? 1 : 0, diffScheduleDays(es, ef, calendar))
      : step.duration_days;
    let bestLs = subtractWorkDuration(projFinishIso, duration, calendar);
    if (calendar?.mode === 'workdays' && duration > 0) {
      bestLs = snapToWorkingDay(bestLs, calendar, 'backward');
    }
    let bestLsMs = parseIsoDateUtc(bestLs);

    for (const limit of latestStartLimits(step, es, duration, calendar)) {
      const limitMs = parseIsoDateUtc(limit);
      if (limitMs < bestLsMs) {
        bestLsMs = limitMs;
        bestLs = limit;
      }
    }

    const outgoing = outgoingById.get(step.id) ?? [];
    for (const { succId, link } of outgoing) {
      const succLs = lsById.get(succId);
      const succLf = lfById.get(succId);
      if (!succLs || !succLf) continue;
      const succCalendar = calendarById.get(succId);
      const toFinish = link.type === 'FF' || link.type === 'SF';
      let limit = addScheduleDays(toFinish ? succLf : succLs, -link.lag_days, succCalendar, 'none');
      const succDuration = byId.get(succId)!.duration_days;
      if (succDuration === 0 || !workTheSameDays(calendar, succCalendar)) {
        limit = latestLinkDate(link, succDuration, succCalendar, succLs, limit);
      }
      let candLs: string;
      if (link.type === 'SS' || link.type === 'SF') {
        candLs =
          calendar?.mode === 'workdays' && duration > 0 ? snapToWorkingDay(limit, calendar, 'backward') : limit;
      } else {
        candLs = subtractWorkDuration(limit, duration, calendar);
      }
      const candMs = parseIsoDateUtc(candLs);
      if (candMs < bestLsMs) {
        bestLsMs = candMs;
        bestLs = candLs;
      }
    }

    const bestLf = addWorkDuration(bestLs, duration, calendar);
    lsById.set(step.id, bestLs);
    lfById.set(step.id, bestLf);

    // `|| 0` turns -0 (only non-working days between both dates) into 0.
    const rawFloat = diffScheduleDays(es, bestLs, calendar) || 0;
    const totalFloatDays = canBeLate ? rawFloat : Math.max(0, rawFloat);
    let freeFloatDays = totalFloatDays;
    if (outgoing.length > 0) {
      let minSlack = Infinity;
      for (const { succId, link } of outgoing) {
        const succEs = esById.get(succId)!;
        const succEf = efById.get(succId)!;
        const succCalendar = calendarById.get(succId);
        let slack: number;
        if (!workTheSameDays(calendar, succCalendar)) {
          const fromStart = link.type === 'SS' || link.type === 'SF';
          const date = fromStart ? es : ef;
          let limit = latestLinkDate(link, byId.get(succId)!.duration_days, succCalendar, succEs, date);
          if (fromStart && calendar?.mode === 'workdays' && duration > 0) {
            limit = snapToWorkingDay(limit, calendar, 'backward');
          }
          slack = diffScheduleDays(date, limit, calendar);
          if (slack < minSlack) minSlack = slack;
          continue;
        }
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
    freeFloatDays = Math.max(0, freeFloatDays);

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
      ...(calendars?.length ? { calendars } : {}),
      ...(input.resources?.length ? { resources: input.resources } : {}),
      ...(statusDate ? { status_date: statusDate } : {}),
      ...(input.baseline ? { baseline: input.baseline } : {}),
      ...(input.baselines?.length ? { baselines: input.baselines } : {}),
      ...(input.crew_distance_m ? { crew_distance_m: input.crew_distance_m } : {}),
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

const resolvedPlans = new WeakMap<ConstructionSchedule, ResolvedScheduleResult>();

/** The plan of the store, calculated once for all the views that show it. Nobody may change either in place. */
export function resolveSharedPlan(schedule: ConstructionSchedule): ResolvedScheduleResult {
  let resolved = resolvedPlans.get(schedule);
  if (!resolved) resolvedPlans.set(schedule, (resolved = resolveScheduleDates(schedule)));
  return resolved;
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
  /** Colours by comparison with the baseline instead of by state. Needs `schedule.baseline`. */
  variance?: boolean;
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

const COLOR_AHEAD_HEX = '#38bdf8';

type BaselineTrack = 'behind' | 'ahead' | 'on-plan';

/** Before, during or after a task on a date, whatever its kind. */
function progressRank(dates: Pick<ScheduleStep, 'start_date' | 'end_date'>, currentDate: string): number {
  if (currentDate < dates.start_date) return 0;
  return currentDate < dates.end_date ? 1 : 2;
}

/** An element is behind as soon as one of its tasks is. Tasks added after the baseline say nothing. */
function baselineTrack(
  entries: readonly ElementStepState[],
  baseline: ScheduleBaseline,
  currentDate: string
): BaselineTrack {
  let ahead = false;
  for (const { step } of entries) {
    const planned = baseline.steps[step.id];
    if (!planned) continue;
    const delta = progressRank(step, currentDate) - progressRank(planned, currentDate);
    if (delta < 0) return 'behind';
    if (delta > 0) ahead = true;
  }
  return ahead ? 'ahead' : 'on-plan';
}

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
  const baseline = options.variance ? schedule.baseline : undefined;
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
        const track = baseline
          ? baselineTrack(stepsByModel.get(modelId)!.get(expressId)!, baseline, currentDate)
          : 'on-plan';
        if (track !== 'on-plan') {
          // Late work shows even where nothing has been built yet: that is where to look.
          const gone = info.state === 'removed' && track === 'ahead';
          entries.set(expressId, gone ? 'hidden' : 'visible');
          if (info.state === 'active' || info.state === 'completed') present.push(expressId);
          if (!gone) {
            const hex = track === 'behind' ? COLOR_DEMOLISH_HEX : COLOR_AHEAD_HEX;
            const rgba = hexToPackedRgba(hex);
            colorMap.set(expressId, rgba);
            bumpTaskLegend(hex, rgba, t(track === 'behind' ? 'schedule4d.stateBehind' : 'schedule4d.stateAhead'));
          }
          continue;
        }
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
  if (taskLegendMap.size > 0) {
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
