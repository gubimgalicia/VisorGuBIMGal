import { calendarOf, compileWorkCalendar, diffScheduleDays, snapToWorkingDay } from './calendar';
import {
  isOverloaded,
  LOAD_EPS,
  resourceLoads,
  shortageOf,
  sortedAvailability,
  type AvailabilitySegment,
  type LoadSpan
} from './resourceLoad';
import { demandOf } from './resources';
import {
  addDaysIso,
  formatIsoDateUtc,
  linkCandidateStart,
  parseIsoDateUtc,
  placeStep,
  resolveScheduleDates,
  type ResolvedScheduleResult,
  type StepDates
} from './schedule';
import { projectLastDay } from './tracking';
import {
  isValidIsoDate,
  normalizeStepLinks,
  withoutLeveling,
  type ConstructionSchedule,
  type PlanResource,
  type ScheduleStep,
  type StepDependency,
  type WorkCalendar
} from './types';

const MS_PER_DAY = 86_400_000;
/** Safety bound matching `calendar.ts` so a calendar with all days as holidays never loops forever. */
const MAX_WORKDAY_SCAN = 36_600;

export interface LevelingOptions {
  /** true: use only float and keep project finish unchanged. Remaining overloads are returned. */
  withinFloat: boolean;
  /** Resources to level; defaults to all resources of the plan. */
  resourceIds?: string[];
}

export interface LevelingMove {
  stepId: string;
  from_date: string;
  to_date: string;
  delayDays: number;
  /** Resources that directly delayed this task; empty when pushed only by predecessor links. */
  resourceIds: string[];
}

export type UnresolvedReason = 'exceeds-capacity' | 'fixed-tasks' | 'no-float';

export interface UnresolvedOverload {
  resourceId: string;
  span: LoadSpan;
  reason: UnresolvedReason;
}

/** `link`: a mandatory task that waits for this one starts too soon for it. */
export type MissedLimitKind = 'deadline' | 'SNLT' | 'FNLT' | 'link';

export interface MissedLimit {
  stepId: string;
  kind: MissedLimitKind;
  /** The mandatory task, for `link`. */
  successorId?: string;
  /** Inclusive limit date from the task's deadline or SNLT/FNLT constraint; for `link`, the start of the successor. */
  limit_date: string;
  /**
   * Proposed date after levelling (`start_date` for SNLT; inclusive finish day for deadline/FNLT). For
   * `link`, the earliest start that the link would give the successor.
   */
  actual_date: string;
  /** Schedule days past the limit, in the task's own calendar; for `link`, in that of the successor. */
  lateDays: number;
}

/** Units short times days, over the whole plan. */
export interface WorseShortage {
  resourceId: string;
  before: number;
  after: number;
}

export interface LevelingProposal {
  moves: LevelingMove[];
  /** Exclusive, except when a milestone is the last thing: to show them, use the last days. */
  finishBefore: string;
  finishAfter: string;
  lastDayBefore: string;
  lastDayAfter: string;
  unresolved: UnresolvedOverload[];
  /** Deadlines, SNLT, and FNLT limits missed by tasks moved during levelling. */
  missedLimits: MissedLimit[];
  /** Resources that would lack more in total than now: a delayed task can land on days already short. */
  worse: WorseShortage[];
}

interface FastCalendar {
  isWorkdaysMode: boolean;
  workdayMask: number;
  holidayDays: Set<number>;
}

interface ResourceLedger {
  resource: PlanResource;
  orderIndex: number;
  changes: AvailabilitySegment[];
  used: Map<number, number>;
  maxBookedDay: number;
  lastChangeDay: number;
  finalAvail: number;
}

function dayNumber(iso: string): number {
  return Math.round(parseIsoDateUtc(iso) / MS_PER_DAY);
}

function isoFromDay(day: number): string {
  return formatIsoDateUtc(day * MS_PER_DAY);
}

function isFixedStep(step: ScheduleStep): boolean {
  return Boolean(
    step.actual_start || step.constraint?.type === 'MSO' || step.constraint?.type === 'MFO'
  );
}

function isWorkingDayNum(day: number, cal: FastCalendar): boolean {
  if (!cal.isWorkdaysMode) return true;
  const dow = (((day + 4) % 7) + 7) % 7;
  if ((cal.workdayMask & (1 << dow)) === 0) return false;
  if (cal.holidayDays.size > 0 && cal.holidayDays.has(day)) return false;
  return true;
}

function nextWorkingDayNum(fromDay: number, cal: FastCalendar): number {
  if (!cal.isWorkdaysMode) return fromDay;
  for (let i = 0; i < MAX_WORKDAY_SCAN; i++) {
    if (isWorkingDayNum(fromDay + i, cal)) return fromDay + i;
  }
  return fromDay;
}

function availOnDay(ledger: ResourceLedger, day: number): number {
  const changes = ledger.changes;
  if (changes.length === 0 || day < changes[0].day) return ledger.resource.units;
  let lo = 0;
  let hi = changes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (changes[mid].day <= day) lo = mid;
    else hi = mid - 1;
  }
  return changes[lo].units;
}

/** First availability change day > `afterDay` where capacity reaches at least `units`, or null. */
function nextSufficientAvailDay(ledger: ResourceLedger, afterDay: number, units: number): number | null {
  for (const ch of ledger.changes) {
    if (ch.day > afterDay && ch.units + LOAD_EPS >= units) return ch.day;
  }
  return null;
}

/** Whether `ledger` ever has at least `units` available on or after `fromDay`. */
function hasAnyCapacityFrom(ledger: ResourceLedger, fromDay: number, units: number): boolean {
  if (availOnDay(ledger, fromDay) + LOAD_EPS >= units) return true;
  return nextSufficientAvailDay(ledger, fromDay, units) !== null;
}

/** Min-heap ordered by: lowest totalFloatDays, earliest earlyStart, then plan order. */
class PriorityHeap {
  private items: number[] = [];
  private readonly cmp: (a: number, b: number) => number;

  constructor(cmp: (a: number, b: number) => number) {
    this.cmp = cmp;
  }

  get size(): number {
    return this.items.length;
  }

  push(index: number): void {
    this.items.push(index);
    let i = this.items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      if (this.cmp(this.items[i], this.items[parent]) >= 0) break;
      const tmp = this.items[i];
      this.items[i] = this.items[parent];
      this.items[parent] = tmp;
      i = parent;
    }
  }

  pop(): number {
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      const n = this.items.length;
      while (true) {
        const left = (i << 1) + 1;
        const right = left + 1;
        let smallest = i;
        if (left < n && this.cmp(this.items[left], this.items[smallest]) < 0) smallest = left;
        if (right < n && this.cmp(this.items[right], this.items[smallest]) < 0) smallest = right;
        if (smallest === i) break;
        const tmp = this.items[i];
        this.items[i] = this.items[smallest];
        this.items[smallest] = tmp;
        i = smallest;
      }
    }
    return top;
  }
}

/** Removes all levelling delays and restores each task's pre-levelling start date. */
export function clearLeveling(plan: ConstructionSchedule): ConstructionSchedule {
  return {
    ...plan,
    steps: plan.steps.map(withoutLeveling)
  };
}

/**
 * An edit that takes away the last link or the constraint of a task leaves it where it is. A levelled
 * one would go back to the dates of the day it was levelled, so a delay that no longer held it ends.
 */
export function endOvertakenLeveling(
  before: ConstructionSchedule | null,
  after: ConstructionSchedule
): ConstructionSchedule {
  if (!before || !after.steps.some((s) => s.leveling)) return after;
  const old = new Map(before.steps.map((s) => [s.id, s]));
  const ids = new Set(after.steps.map((s) => s.id));
  const overtaken = (step: ScheduleStep): boolean => {
    const was = old.get(step.id);
    if (!step.leveling || !was?.leveling || step.actual_start || step.start_date !== was.start_date) return false;
    if (normalizeStepLinks(step).some((l) => ids.has(l.pred_id))) return false;
    const freed =
      normalizeStepLinks(was).length > 0 || (was.constraint !== undefined && step.constraint === undefined);
    // After a change of holidays the delay itself may start later than its date.
    return freed && was.start_date > snapToWorkingDay(step.leveling.start_date, calendarOf(before, was));
  };
  return {
    ...after,
    steps: after.steps.map((s) => (overtaken(s) ? { ...s, leveling: undefined } : s))
  };
}

/**
 * Applies a levelling proposal to the plan, replacing any previous levelling delays.
 * Only tasks directly held back by resources (`resourceIds.length > 0`) receive `step.leveling`;
 * tasks pushed solely by predecessor links follow automatically through `resolveScheduleDates`.
 */
export function applyLeveling(
  plan: ConstructionSchedule,
  proposal: LevelingProposal
): ConstructionSchedule {
  const moveById = new Map(
    proposal.moves.filter((m) => m.resourceIds.length > 0).map((m) => [m.stepId, m])
  );
  return {
    ...plan,
    steps: plan.steps.map((raw) => {
      const clean = withoutLeveling(raw);
      const move = moveById.get(clean.id);
      if (!move || isFixedStep(clean)) return clean;
      const originalDate = isValidIsoDate(clean.start_date) ? clean.start_date : move.from_date;
      return {
        ...clean,
        leveling: {
          start_date: move.to_date,
          original_date: originalDate
        }
      };
    })
  };
}

/** Whether the plan already has the delays of the proposal, so that applying it would change nothing. */
export function isLevelingApplied(plan: ConstructionSchedule, proposal: LevelingProposal): boolean {
  const wanted = new Map(
    proposal.moves.filter((m) => m.resourceIds.length > 0).map((m) => [m.stepId, m.to_date])
  );
  return plan.steps.every((s) => isFixedStep(s) || s.leveling?.start_date === wanted.get(s.id));
}

/**
 * Computes a resource-levelling proposal using a serial schedule generation scheme (priority order:
 * lowest total float, earliest start, plan order). Always starts from the unlevelled plan so
 * levelling twice yields the same result as once.
 */
export function levelSchedule(
  plan: ConstructionSchedule,
  options: LevelingOptions
): LevelingProposal {
  const unlevelled = clearLeveling(plan);
  const baseResolved = resolveScheduleDates(unlevelled);
  const basePlan = baseResolved.schedule;
  const steps = basePlan.steps;
  const finishBefore = baseResolved.maxDate;
  const lastDayBefore = projectLastDay(steps) ?? finishBefore;

  const allResources = basePlan.resources ?? [];
  const requestedIds = options.resourceIds ? new Set(options.resourceIds) : null;
  const targetResources = requestedIds
    ? allResources.filter((r) => requestedIds.has(r.id))
    : allResources;

  if (steps.length === 0 || targetResources.length === 0) {
    return {
      moves: [],
      finishBefore,
      finishAfter: finishBefore,
      lastDayBefore,
      lastDayAfter: lastDayBefore,
      unresolved: [],
      missedLimits: [],
      worse: []
    };
  }

  const ledgers = new Map<string, ResourceLedger>();
  targetResources.forEach((resource, idx) => {
    const changes = sortedAvailability(resource);
    const lastChangeDay = changes.length > 0 ? changes[changes.length - 1].day : -Infinity;
    const finalAvail = changes.length > 0 ? changes[changes.length - 1].units : resource.units;
    ledgers.set(resource.id, {
      resource,
      orderIndex: idx,
      changes,
      used: new Map(),
      maxBookedDay: -Infinity,
      lastChangeDay,
      finalAvail
    });
  });

  const compiledCache = new Map<WorkCalendar | undefined, FastCalendar>();
  const getFastCalendar = (cal: WorkCalendar | undefined): FastCalendar => {
    let fast = compiledCache.get(cal);
    if (!fast) {
      const compiled = compileWorkCalendar(cal);
      const holidayDays = new Set<number>();
      for (const h of compiled.holidays) holidayDays.add(dayNumber(h));
      fast = {
        isWorkdaysMode: compiled.isWorkdaysMode,
        workdayMask: compiled.workdayMask,
        holidayDays
      };
      compiledCache.set(cal, fast);
    }
    return fast;
  };

  const cyclicSet = new Set(baseResolved.cyclicStepIds);
  const cpmById = baseResolved.cpmByStepId ?? {};
  const stepIndexById = new Map<string, number>();
  steps.forEach((s, idx) => stepIndexById.set(s.id, idx));

  const stepCalendar: Array<WorkCalendar | undefined> = steps.map((s) => calendarOf(basePlan, s));
  const stepFastCal: FastCalendar[] = stepCalendar.map(getFastCalendar);
  const stepDemand = steps.map((s) =>
    s.duration_days === 0 || cyclicSet.has(s.id)
      ? []
      : demandOf(basePlan, s).filter((a) => ledgers.has(a.resource_id))
  );

  const placedDates = new Map<string, StepDates>();
  const fixedMask = new Uint8Array(steps.length);

  const bookStep = (idx: number, dates: StepDates) => {
    const demand = stepDemand[idx];
    if (demand.length === 0) return;
    const startDay = dayNumber(dates.start_date);
    const endDay = dayNumber(dates.end_date);
    if (endDay <= startDay) return;
    const cal = stepFastCal[idx];
    for (let d = startDay; d < endDay; d++) {
      if (!isWorkingDayNum(d, cal)) continue;
      for (const { resource_id, units } of demand) {
        const ledger = ledgers.get(resource_id)!;
        ledger.used.set(d, (ledger.used.get(d) ?? 0) + units);
        if (d > ledger.maxBookedDay) ledger.maxBookedDay = d;
      }
    }
  };

  // Fixed tasks (started, finished, MSO, MFO) occupy their resources before any movable task is placed.
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (cyclicSet.has(s.id)) continue;
    if (isFixedStep(s)) {
      fixedMask[i] = 1;
      const dates = { start_date: s.start_date, end_date: s.end_date };
      placedDates.set(s.id, dates);
      bookStep(i, dates);
    }
  }

  // Build precedence graph over non-cyclic movable tasks (fixed predecessors are already placed).
  const inDegree = new Int32Array(steps.length);
  const dependents: number[][] = Array.from({ length: steps.length }, () => []);
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (cyclicSet.has(s.id) || fixedMask[i]) continue;
    const seenPreds = new Set<number>();
    for (const link of normalizeStepLinks(s)) {
      const pIdx = stepIndexById.get(link.pred_id);
      if (pIdx === undefined || pIdx === i || cyclicSet.has(link.pred_id) || fixedMask[pIdx]) continue;
      if (seenPreds.has(pIdx)) continue;
      seenPreds.add(pIdx);
      inDegree[i]++;
      dependents[pIdx].push(i);
    }
  }

  // The float ignores tasks in a cycle and those after them, so what leads to them has none to use.
  const heldByCycle = new Set<number>();
  if (options.withinFloat) {
    const pending = baseResolved.cyclicStepIds.map((id) => stepIndexById.get(id)!);
    while (pending.length > 0) {
      const i = pending.pop()!;
      if (steps[i].actual_start) continue; // it waits for nobody
      for (const link of normalizeStepLinks(steps[i])) {
        const pIdx = stepIndexById.get(link.pred_id);
        if (pIdx === undefined || fixedMask[pIdx] || cyclicSet.has(link.pred_id) || heldByCycle.has(pIdx)) continue;
        heldByCycle.add(pIdx);
        pending.push(pIdx);
      }
    }
  }
  const floatOf = (i: number): number => {
    const float = cpmById[steps[i].id]?.totalFloatDays ?? 0;
    return heldByCycle.has(i) ? Math.min(0, float) : float;
  };

  const heap = new PriorityHeap((a, b) => {
    const fa = floatOf(a);
    const fb = floatOf(b);
    if (fa !== fb) return fa - fb;
    const ea = cpmById[steps[a].id]?.earlyStart ?? steps[a].start_date;
    const eb = cpmById[steps[b].id]?.earlyStart ?? steps[b].start_date;
    if (ea !== eb) return ea < eb ? -1 : 1;
    return a - b;
  });

  for (let i = 0; i < steps.length; i++) {
    if (!cyclicSet.has(steps[i].id) && !fixedMask[i] && inDegree[i] === 0) {
      heap.push(i);
    }
  }

  const finishBeforeDay = dayNumber(finishBefore);
  const moves: LevelingMove[] = [];
  const datesOf = (id: string) => placedDates.get(id);

  /**
   * Sliding-window scan over working days of `cal` to find the earliest start day >= `earliestDay`
   * where all resources in `demand` stay within capacity across `duration` consecutive working days.
   */
  const findSlot = (
    earliestDay: number,
    duration: number,
    cal: FastCalendar,
    demand: ReadonlyArray<{ resource_id: string; units: number }>,
    maxStartDay: number | null
  ): { startDay: number | null; blocking: Set<string>; permanentFail: Set<string> } => {
    const blocking = new Set<string>();
    const permanentFail = new Set<string>();
    if (demand.length === 0) return { startDay: earliestDay, blocking, permanentFail };

    let horizonDay = earliestDay;
    for (const { resource_id } of demand) {
      const ledger = ledgers.get(resource_id)!;
      if (Number.isFinite(ledger.maxBookedDay) && ledger.maxBookedDay + 1 > horizonDay) {
        horizonDay = ledger.maxBookedDay + 1;
      }
      if (Number.isFinite(ledger.lastChangeDay) && ledger.lastChangeDay + 1 > horizonDay) {
        horizonDay = ledger.lastChangeDay + 1;
      }
    }

    let w = nextWorkingDayNum(earliestDay, cal);
    let windowStart = w;
    let goodCount = 0;

    while (true) {
      if (goodCount === 0) {
        windowStart = w;
        if (maxStartDay !== null && windowStart > maxStartDay) {
          return { startDay: null, blocking, permanentFail };
        }
        // Once past all booked days and availability changes, capacity is constant forever.
        if (w >= horizonDay) {
          let allFit = true;
          for (const { resource_id, units } of demand) {
            const ledger = ledgers.get(resource_id)!;
            if (ledger.finalAvail + LOAD_EPS < units) {
              blocking.add(resource_id);
              permanentFail.add(resource_id);
              allFit = false;
            }
          }
          if (!allFit) return { startDay: null, blocking, permanentFail };
          // Verify project finish bound when `withinFloat` is enabled.
          if (maxStartDay !== null) {
            let endCheck = w;
            for (let k = 1; k < duration; k++) endCheck = nextWorkingDayNum(endCheck + 1, cal);
            if (endCheck + 1 > finishBeforeDay) return { startDay: null, blocking, permanentFail };
          }
          return { startDay: windowStart, blocking, permanentFail };
        }
      }

      let dayConflict = false;
      let jumpToDay = w + 1;
      for (const { resource_id, units } of demand) {
        const ledger = ledgers.get(resource_id)!;
        const avail = availOnDay(ledger, w);
        const used = ledger.used.get(w) ?? 0;
        if (used + units > avail + LOAD_EPS) {
          dayConflict = true;
          blocking.add(resource_id);
          if (avail + LOAD_EPS < units) {
            const nextOk = nextSufficientAvailDay(ledger, w, units);
            if (nextOk === null) {
              permanentFail.add(resource_id);
            } else if (nextOk > jumpToDay) {
              jumpToDay = nextOk;
            }
          }
        }
      }

      if (permanentFail.size > 0) {
        return { startDay: null, blocking, permanentFail };
      }

      if (dayConflict) {
        goodCount = 0;
        w = nextWorkingDayNum(jumpToDay, cal);
      } else {
        goodCount++;
        if (goodCount === duration) {
          if (maxStartDay !== null && w + 1 > finishBeforeDay) {
            return { startDay: null, blocking, permanentFail };
          }
          return { startDay: windowStart, blocking, permanentFail };
        }
        w = nextWorkingDayNum(w + 1, cal);
      }
    }
  };

  while (heap.size > 0) {
    const idx = heap.pop();
    const step = steps[idx];
    const earliest = placeStep(basePlan, step, datesOf);
    const demand = stepDemand[idx];

    let placed = earliest;
    let blockingResIds: string[] = [];

    if (step.duration_days > 0 && demand.length > 0) {
      const cal = stepFastCal[idx];
      const earliestDay = dayNumber(earliest.start_date);
      const maxStartDay = options.withinFloat
        ? heldByCycle.has(idx)
          ? earliestDay
          : dayNumber(cpmById[step.id]?.lateStart ?? earliest.start_date)
        : null;

      // Only move the task if ALL of its target resources can be satisfied simultaneously;
      // ignoring an impossible resource could push the task onto a worse shortage on that resource.
      const allSatisfiable = demand.every(({ resource_id, units }) =>
        hasAnyCapacityFrom(ledgers.get(resource_id)!, earliestDay, units)
      );

      if (allSatisfiable) {
        const res = findSlot(earliestDay, step.duration_days, cal, demand, maxStartDay);
        if (res.startDay !== null && res.startDay > earliestDay) {
          const targetIso = isoFromDay(res.startDay);
          placed = placeStep(basePlan, step, datesOf, targetIso);
          if (placed.start_date > earliest.start_date) {
            blockingResIds = [...res.blocking].sort(
              (a, b) => (ledgers.get(a)?.orderIndex ?? 0) - (ledgers.get(b)?.orderIndex ?? 0)
            );
          }
        }
      }
    }

    if (placed.start_date > step.start_date) {
      moves.push({
        stepId: step.id,
        from_date: step.start_date,
        to_date: placed.start_date,
        delayDays: diffScheduleDays(step.start_date, placed.start_date, stepCalendar[idx]),
        resourceIds: blockingResIds
      });
    }

    placedDates.set(step.id, placed);
    bookStep(idx, placed);

    for (const nextIdx of dependents[idx]) {
      inDegree[nextIdx]--;
      if (inDegree[nextIdx] === 0) heap.push(nextIdx);
    }
  }

  // Place cyclic tasks in plan order with `placeStep` (matching `resolveScheduleDates`), never moving them for resources.
  for (const id of baseResolved.cyclicStepIds) {
    const idx = stepIndexById.get(id)!;
    const step = steps[idx];
    const placed = placeStep(basePlan, step, datesOf);
    placedDates.set(id, placed);
    if (placed.start_date > step.start_date) {
      moves.push({
        stepId: id,
        from_date: step.start_date,
        to_date: placed.start_date,
        delayDays: diffScheduleDays(step.start_date, placed.start_date, stepCalendar[idx]),
        resourceIds: []
      });
    }
  }

  // Build final resolved view without re-running full CPM so 2,000-task levelling stays fast.
  let finishAfter = '';
  const finalSteps: ScheduleStep[] = steps.map((s) => {
    const dates = placedDates.get(s.id) ?? { start_date: s.start_date, end_date: s.end_date };
    if (!finishAfter || dates.end_date > finishAfter) finishAfter = dates.end_date;
    return { ...s, start_date: dates.start_date, end_date: dates.end_date };
  });
  if (!finishAfter) finishAfter = finishBefore;

  const finalResolved: ResolvedScheduleResult = {
    ...baseResolved,
    maxDate: finishAfter,
    schedule: {
      ...basePlan,
      steps: finalSteps
    }
  };

  // Compute remaining overloads via `resourceLoads` for exact parity with G8.
  const finalLoads = resourceLoads(finalResolved);
  const shortBefore = new Map(resourceLoads(baseResolved).map((l) => [l.resourceId, shortageOf(l)]));
  const worse: WorseShortage[] = [];
  for (const load of finalLoads) {
    // Resources left out of the levelling count too: moving a task moves all that it uses.
    const before = shortBefore.get(load.resourceId) ?? 0;
    const after = shortageOf(load);
    if (after > before + LOAD_EPS) worse.push({ resourceId: load.resourceId, before, after });
  }
  const demandByStepAndRes = new Map<string, Map<string, number>>();
  for (let i = 0; i < steps.length; i++) {
    if (stepDemand[i].length === 0) continue;
    const m = new Map<string, number>();
    for (const d of stepDemand[i]) m.set(d.resource_id, d.units);
    demandByStepAndRes.set(steps[i].id, m);
  }

  const unresolved: UnresolvedOverload[] = [];
  for (const load of finalLoads) {
    if (!ledgers.has(load.resourceId)) continue;
    for (const span of load.spans) {
      if (!isOverloaded(span.demand, span.available)) continue;
      let singleExceeds = false;
      let fixedDemand = 0;
      let allFixed = span.stepIds.length > 0;
      for (const sid of span.stepIds) {
        const units = demandByStepAndRes.get(sid)?.get(load.resourceId) ?? 0;
        if (units > span.available + LOAD_EPS) singleExceeds = true;
        const sIdx = stepIndexById.get(sid);
        if (sIdx !== undefined && fixedMask[sIdx]) {
          fixedDemand += units;
        } else {
          allFixed = false;
        }
      }
      let reason: UnresolvedReason;
      if (singleExceeds) {
        reason = 'exceeds-capacity';
      } else if (allFixed || fixedDemand > span.available + LOAD_EPS) {
        reason = 'fixed-tasks';
      } else if (options.withinFloat) {
        reason = 'no-float';
      } else {
        // Movable task could not find any future capacity window (e.g. availability dropped below demand).
        reason = 'exceeds-capacity';
      }
      unresolved.push({ resourceId: load.resourceId, span, reason });
    }
  }

  /** Links to mandatory tasks not started, which stay on their date whatever their predecessors do. */
  const mandatoryLinks = new Map<string, Array<{ idx: number; link: StepDependency }>>();
  steps.forEach((s, idx) => {
    if (!isFixedStep(s) || s.actual_start) return;
    for (const link of normalizeStepLinks(s)) {
      const list = mandatoryLinks.get(link.pred_id);
      if (list) list.push({ idx, link });
      else mandatoryLinks.set(link.pred_id, [{ idx, link }]);
    }
  });

  // Detect the limits missed by tasks shifted during levelling: their own, and mandatory tasks after them.
  const missedLimits: MissedLimit[] = [];
  for (let i = 0; i < finalSteps.length; i++) {
    const step = finalSteps[i];
    const baseStep = steps[i];
    if (cyclicSet.has(step.id)) continue;
    if (step.start_date <= baseStep.start_date && step.end_date <= baseStep.end_date) continue;

    const cal = stepCalendar[i];
    const isMilestone = step.duration_days === 0;
    const checkFinishLimit = (kind: 'deadline' | 'FNLT', limitDate: string) => {
      const limitExclusive = addDaysIso(limitDate, 1);
      if (isMilestone) {
        // Matches `latestStartLimits` in schedule.ts: a milestone right after the last day is on time.
        if (step.start_date > limitExclusive) {
          missedLimits.push({
            stepId: step.id,
            kind,
            limit_date: limitDate,
            actual_date: step.start_date,
            lateDays: Math.max(1, diffScheduleDays(limitExclusive, step.start_date, cal))
          });
        }
      } else if (step.end_date > limitExclusive) {
        missedLimits.push({
          stepId: step.id,
          kind,
          limit_date: limitDate,
          actual_date: addDaysIso(step.end_date, -1),
          lateDays: Math.max(1, diffScheduleDays(limitExclusive, step.end_date, cal))
        });
      }
    };

    if (!step.actual_start && step.constraint?.type === 'SNLT') {
      const limitDate = step.constraint.date;
      const latestAllowed = isMilestone
        ? limitDate
        : snapToWorkingDay(limitDate, cal, 'backward');
      if (step.start_date > latestAllowed) {
        missedLimits.push({
          stepId: step.id,
          kind: 'SNLT',
          limit_date: limitDate,
          actual_date: step.start_date,
          lateDays: Math.max(1, diffScheduleDays(latestAllowed, step.start_date, cal))
        });
      }
    }
    if (step.constraint?.type === 'FNLT') {
      checkFinishLimit('FNLT', step.constraint.date);
    }
    if (step.deadline) {
      checkFinishLimit('deadline', step.deadline);
    }
    for (const { idx, link } of mandatoryLinks.get(step.id) ?? []) {
      const next = steps[idx];
      const allowed = linkCandidateStart(link, step, next.duration_days, stepCalendar[idx]);
      if (allowed <= next.start_date) continue;
      missedLimits.push({
        stepId: step.id,
        kind: 'link',
        successorId: next.id,
        limit_date: next.start_date,
        actual_date: allowed,
        lateDays: Math.max(1, diffScheduleDays(next.start_date, allowed, stepCalendar[idx]))
      });
    }
  }

  return {
    moves,
    finishBefore,
    finishAfter,
    lastDayBefore,
    lastDayAfter: projectLastDay(finalSteps) ?? finishAfter,
    unresolved,
    missedLimits,
    worse
  };
}
