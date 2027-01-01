import { calendarOf, compileWorkCalendar } from './calendar';
import { demandOf } from './resources';
import { formatIsoDateUtc, parseIsoDateUtc, type ResolvedScheduleResult } from './schedule';
import type { PlanResource, WorkCalendar } from './types';

const MS_PER_DAY = 86_400_000;

/** Tolerance matching `resources.ts` so decimal sums like 0.1 + 0.2 do not exceed 0.3. */
export const LOAD_EPS = 1e-6;

export interface LoadSpan {
  /** [from_date, to_date): consecutive calendar days with the same demand, availability and tasks. */
  from_date: string;
  to_date: string;
  demand: number;
  available: number;
  stepIds: string[];
}

export interface ResourceLoad {
  resourceId: string;
  /** In chronological order with no gaps between the resource's first and last active task day. */
  spans: LoadSpan[];
  peak: number;
  /** Calendar days with `demand > available` (beyond decimal tolerance). */
  overloadedDays: number;
}

export interface AvailabilitySegment {
  day: number;
  from_date: string;
  units: number;
}

interface FastCalendar {
  isWorkdaysMode: boolean;
  workdayMask: number;
  holidayDays: Set<number>;
}

interface RawSpan {
  fromDay: number;
  toDay: number;
  demand: number;
  available: number;
  stepIds: string[];
}

function dayNumber(iso: string): number {
  return Math.round(parseIsoDateUtc(iso) / MS_PER_DAY);
}

function isoFromDay(day: number): string {
  return formatIsoDateUtc(day * MS_PER_DAY);
}

function cleanUnits(units: number): number {
  return Math.round(units * 1e9) / 1e9;
}

export function isOverloaded(demand: number, available: number): boolean {
  return demand > available + LOAD_EPS;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isWorkingDayNumber(day: number, cal: FastCalendar): boolean {
  if (!cal.isWorkdaysMode) return true;
  // 1970-01-01 (day 0) was a Thursday (4).
  const dow = (((day + 4) % 7) + 7) % 7;
  if ((cal.workdayMask & (1 << dow)) === 0) return false;
  if (cal.holidayDays.size > 0 && cal.holidayDays.has(day)) return false;
  return true;
}

/** Availability changes sorted by date; duplicate dates keep the last entry, matching `unitsOn`. */
export function sortedAvailability(resource: PlanResource): AvailabilitySegment[] {
  if (!resource.availability?.length) return [];
  const byDay = new Map<number, AvailabilitySegment>();
  for (const change of resource.availability) {
    const day = dayNumber(change.from_date);
    byDay.set(day, { day, from_date: change.from_date, units: change.units });
  }
  return [...byDay.values()].sort((a, b) => a.day - b.day);
}

/**
 * Computes daily resource demand vs. availability across the schedule, returning one entry per
 * resource in `plan.resources` order. Tasks demand resources only on working days of their own
 * calendar; milestones and cyclic tasks contribute nothing.
 */
export function resourceLoads(resolved: ResolvedScheduleResult): ResourceLoad[] {
  const plan = resolved.schedule;
  const resources = plan.resources ?? [];
  if (resources.length === 0) return [];

  const cyclic = new Set(resolved.cyclicStepIds);
  const compiledCache = new Map<WorkCalendar | undefined, FastCalendar>();
  const getCalendar = (cal: WorkCalendar | undefined): FastCalendar => {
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

  const byResource = new Map<string, Map<number, { demand: number; stepIds: string[] }>>();
  for (const r of resources) {
    byResource.set(r.id, new Map());
  }

  for (const step of plan.steps) {
    if (step.duration_days === 0 || cyclic.has(step.id)) continue;
    const demand = demandOf(plan, step);
    if (demand.length === 0) continue;
    const startDay = dayNumber(step.start_date);
    const endDay = dayNumber(step.end_date);
    if (endDay <= startDay) continue;
    const cal = getCalendar(calendarOf(plan, step));
    for (let d = startDay; d < endDay; d++) {
      if (!isWorkingDayNumber(d, cal)) continue;
      for (const { resource_id, units } of demand) {
        const days = byResource.get(resource_id);
        if (!days) continue;
        const entry = days.get(d);
        if (entry) {
          entry.demand += units;
          entry.stepIds.push(step.id);
        } else {
          days.set(d, { demand: units, stepIds: [step.id] });
        }
      }
    }
  }

  return resources.map((resource) => {
    const activeMap = byResource.get(resource.id)!;
    if (activeMap.size === 0) {
      return { resourceId: resource.id, spans: [], peak: 0, overloadedDays: 0 };
    }

    const activeDays = [...activeMap.keys()].sort((a, b) => a - b);
    const changes = sortedAvailability(resource);
    const rawSpans: RawSpan[] = [];

    const pushSpan = (
      fromDay: number,
      toDay: number,
      demand: number,
      available: number,
      stepIds: string[]
    ) => {
      if (toDay <= fromDay) return;
      const last = rawSpans[rawSpans.length - 1];
      if (
        last &&
        last.toDay === fromDay &&
        Math.abs(last.demand - demand) <= LOAD_EPS &&
        Math.abs(last.available - available) <= LOAD_EPS &&
        sameIds(last.stepIds, stepIds)
      ) {
        last.toDay = toDay;
        return;
      }
      rawSpans.push({ fromDay, toDay, demand, available, stepIds });
    };

    let availIdx = 0;
    const availAt = (day: number): number => {
      while (availIdx < changes.length && changes[availIdx].day <= day) availIdx++;
      return availIdx === 0 ? resource.units : changes[availIdx - 1].units;
    };

    for (let i = 0; i < activeDays.length; i++) {
      const d = activeDays[i];
      if (i > 0 && d > activeDays[i - 1] + 1) {
        // Fill non-working or idle days between active spans, splitting at any availability change.
        let segStart = activeDays[i - 1] + 1;
        let curAvail = availAt(segStart);
        while (availIdx < changes.length && changes[availIdx].day < d) {
          const cut = changes[availIdx].day;
          pushSpan(segStart, cut, 0, curAvail, []);
          segStart = cut;
          curAvail = changes[availIdx].units;
          availIdx++;
        }
        pushSpan(segStart, d, 0, curAvail, []);
      }

      const available = availAt(d);
      const entry = activeMap.get(d)!;
      pushSpan(d, d + 1, cleanUnits(entry.demand), available, entry.stepIds);
    }

    let peak = 0;
    let overloadedDays = 0;
    const spans: LoadSpan[] = rawSpans.map((s) => {
      if (s.demand > peak) peak = s.demand;
      if (isOverloaded(s.demand, s.available)) overloadedDays += s.toDay - s.fromDay;
      return {
        from_date: isoFromDay(s.fromDay),
        to_date: isoFromDay(s.toDay),
        demand: s.demand,
        available: s.available,
        stepIds: s.stepIds
      };
    });

    return { resourceId: resource.id, spans, peak, overloadedDays };
  });
}

/** Resources that each task lacks: on some working day of the task, more units are needed than there are. */
export function overloadedSteps(loads: readonly ResourceLoad[]): Map<string, string[]> {
  const lacking = new Map<string, string[]>();
  for (const { resourceId, spans } of loads) {
    const short = new Set(spans.flatMap((s) => (isOverloaded(s.demand, s.available) ? s.stepIds : [])));
    for (const id of short) lacking.set(id, [...(lacking.get(id) ?? []), resourceId]);
  }
  return lacking;
}

/** What is missing of a resource over the whole plan: units short times days. */
export function shortageOf(load: ResourceLoad): number {
  return load.spans.reduce(
    (sum, s) =>
      isOverloaded(s.demand, s.available)
        ? sum + (s.demand - s.available) * (dayNumber(s.to_date) - dayNumber(s.from_date))
        : sum,
    0
  );
}
