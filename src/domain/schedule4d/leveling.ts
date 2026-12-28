import { calendarOf, compileWorkCalendar, diffScheduleDays } from './calendar';
import {
  isOverloaded,
  LOAD_EPS,
  resourceLoads,
  sortedAvailability,
  type AvailabilitySegment,
  type LoadSpan
} from './resourceLoad';
import { demandOf } from './resources';
import {
  formatIsoDateUtc,
  parseIsoDateUtc,
  placeStep,
  resolveScheduleDates,
  type ResolvedScheduleResult,
  type StepDates
} from './schedule';
import {
  isValidIsoDate,
  normalizeStepLinks,
  withoutLeveling,
  type ConstructionSchedule,
  type PlanResource,
  type ScheduleStep,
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
  resourceIds: string[];
}

export type UnresolvedReason = 'exceeds-capacity' | 'fixed-tasks' | 'no-float';

export interface UnresolvedOverload {
  resourceId: string;
  span: LoadSpan;
  reason: UnresolvedReason;
}

export interface LevelingProposal {
  moves: LevelingMove[];
  finishBefore: string;
  finishAfter: string;
  unresolved: UnresolvedOverload[];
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
 * Applies a levelling proposal to the plan, replacing any previous levelling delays.
 * Preserves each task's original pre-levelling start date so `clearLeveling` restores it cleanly.
 */
export function applyLeveling(
  plan: ConstructionSchedule,
  proposal: LevelingProposal
): ConstructionSchedule {
  const moveById = new Map(proposal.moves.map((m) => [m.stepId, m]));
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
      unresolved: []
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

  const heap = new PriorityHeap((a, b) => {
    const fa = cpmById[steps[a].id]?.totalFloatDays ?? 0;
    const fb = cpmById[steps[b].id]?.totalFloatDays ?? 0;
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

    if (step.duration_days > 0 && demand.length > 0) {
      const cal = stepFastCal[idx];
      const earliestDay = dayNumber(earliest.start_date);
      const maxStartDay = options.withinFloat
        ? dayNumber(cpmById[step.id]?.lateStart ?? earliest.start_date)
        : null;

      // Filter out resources whose capacity can never satisfy this task alone from earliestDay onward,
      // so an impossible resource does not block resolving other resources on the same task.
      let activeDemand = demand.filter(({ resource_id, units }) =>
        hasAnyCapacityFrom(ledgers.get(resource_id)!, earliestDay, units)
      );

      let chosenDay: number | null = null;
      let blocking = new Set<string>();

      while (activeDemand.length > 0) {
        const res = findSlot(earliestDay, step.duration_days, cal, activeDemand, maxStartDay);
        blocking = res.blocking;
        if (res.startDay !== null) {
          chosenDay = res.startDay;
          break;
        }
        if (res.permanentFail.size > 0) {
          // Drop resources whose capacity permanently fell below this task's demand and retry remaining ones.
          activeDemand = activeDemand.filter((d) => !res.permanentFail.has(d.resource_id));
          continue;
        }
        break;
      }

      if (chosenDay !== null && chosenDay > earliestDay) {
        const targetIso = isoFromDay(chosenDay);
        placed = placeStep(basePlan, step, datesOf, targetIso);
        if (placed.start_date > earliest.start_date) {
          const orderedResIds = [...blocking].sort(
            (a, b) => (ledgers.get(a)?.orderIndex ?? 0) - (ledgers.get(b)?.orderIndex ?? 0)
          );
          moves.push({
            stepId: step.id,
            from_date: step.start_date,
            to_date: placed.start_date,
            delayDays: diffScheduleDays(step.start_date, placed.start_date, stepCalendar[idx]),
            resourceIds: orderedResIds
          });
        }
      }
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
    placedDates.set(id, placeStep(basePlan, step, datesOf));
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

  return {
    moves,
    finishBefore,
    finishAfter,
    unresolved
  };
}
