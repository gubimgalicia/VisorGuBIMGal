import { baselineCalendarOf, calendarOf, compileWorkCalendar, diffScheduleDays, isWorkingDay } from './calendar';
import { addDaysIso, diffDaysIso } from './schedule';
import type { BaselineDates, ConstructionSchedule, ScheduleBaseline, WorkCalendar } from './types';

/** What each task costs now, from the budget that is open. */
export interface PlanCosts {
  /** ISO code, or empty when the budget names none. */
  currency: string;
  /** Decimals of its amounts. */
  decimals: number;
  byStep: Readonly<Record<string, number>>;
  /** Money of the budget with a task, and without one. */
  linked: number;
  unlinked: number;
  /** Certified up to each date, of all the certifications. */
  certified?: ReadonlyArray<{ date: string; amount: number }>;
}

/** The same costs, or null while no task has any. */
export const linkedCosts = (costs: PlanCosts | null | undefined): PlanCosts | null =>
  costs && Object.keys(costs.byStep).length > 0 ? costs : null;

/** A file may say anything: only a number is a cost. */
const amount = (raw: unknown): number | undefined =>
  typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;

/** What the baseline froze for a task. Undefined when it was saved without costs, or without the task. */
export const frozenCost = (baseline: ScheduleBaseline | undefined, stepId: string): number | undefined =>
  baseline && Object.hasOwn(baseline.steps, stepId) ? amount(baseline.steps[stepId].cost) : undefined;

export const hasFrozenCosts = (baseline: ScheduleBaseline | undefined): boolean =>
  Boolean(baseline && Object.values(baseline.steps).some((s) => amount(s.cost) !== undefined));

/**
 * Part of a task that its dates leave behind by the end of `day`, from 0 to 1: the same for each working
 * day of its calendar. A milestone is all done on its day.
 */
export function elapsedPart(
  dates: Pick<BaselineDates, 'start_date' | 'end_date'>,
  day: string,
  calendar?: WorkCalendar
): number {
  if (day < dates.start_date) return 0;
  const cut = addDaysIso(day, 1);
  if (cut >= dates.end_date) return 1;
  const total = diffScheduleDays(dates.start_date, dates.end_date, calendar);
  // Real work on a holiday has no working day to spread over.
  return total > 0 ? Math.min(1, diffScheduleDays(dates.start_date, cut, calendar) / total) : 1;
}

/**
 * Cost of the plan up to the end of a day, with its current dates and costs. Asked for every day while the
 * plan plays: the working days of each calendar are counted only once.
 */
export function costMeter(schedule: ConstructionSchedule, costs: PlanCosts): (day: string) => number {
  const paid = schedule.steps.filter((s) => costs.byStep[s.id]);
  if (paid.length === 0) return () => 0;
  const first = paid.reduce((min, s) => (s.start_date < min ? s.start_date : min), paid[0].start_date);
  const last = paid.reduce((max, s) => (s.end_date > max ? s.end_date : max), paid[0].end_date);
  const days = diffDaysIso(first, last);
  /** Working days from `first` to before each day. */
  const counts = new Map<WorkCalendar | undefined, Uint32Array>();
  const countOf = (calendar: WorkCalendar | undefined): Uint32Array => {
    let count = counts.get(calendar);
    if (!count) {
      count = new Uint32Array(days + 1);
      const everyDay = !compileWorkCalendar(calendar).isWorkdaysMode;
      for (let i = 0; i < days; i++) {
        count[i + 1] = count[i] + (everyDay || isWorkingDay(addDaysIso(first, i), calendar) ? 1 : 0);
      }
      counts.set(calendar, count);
    }
    return count;
  };
  const parts = paid.map((s) => {
    const count = countOf(calendarOf(schedule, s));
    const start = diffDaysIso(first, s.start_date);
    const end = diffDaysIso(first, s.end_date);
    return { cost: costs.byStep[s.id], count, start, end, total: count[end] - count[start] };
  });
  return (day) => {
    const cut = diffDaysIso(first, day) + 1;
    return parts.reduce((sum, { cost, count, start, end, total }) => {
      if (cut <= start) return sum;
      return sum + (cut >= end || total === 0 ? cost : (cost * (count[cut] - count[start])) / total);
    }, 0);
  };
}

export interface EarnedValue {
  /** Budget at completion: all that the baseline froze. */
  budget: number;
  /** Of the work that the baseline had for the status date. Undefined without one. */
  planned?: number;
  /** Of the work done, at the cost of the baseline. */
  earned: number;
  /** Earned by planned: below 1, late. */
  spi?: number;
  /**
   * Only of the tasks whose real cost somebody wrote: it is never taken from the progress. What was spent
   * outside the baseline counts and earns nothing.
   */
  actual?: {
    cost: number;
    earned: number;
    /** Earned by spent: below 1, over the budget. */
    cpi?: number;
    tasks: number;
    /** Tasks with progress and a frozen cost: how many could have a real cost. */
    of: number;
  };
  /** Tasks with a cost now, or with money spent, that the baseline has without a cost or not at all. */
  outside: number;
}

/** Null until the active baseline has costs. */
export function earnedValue(schedule: ConstructionSchedule, costs: PlanCosts | null): EarnedValue | null {
  const { baseline, status_date: status, steps } = schedule;
  if (!baseline || !hasFrozenCosts(baseline)) return null;
  const byId = new Map(steps.map((s) => [s.id, s]));
  let budget = 0;
  let planned = 0;
  let earned = 0;
  let started = 0;
  const actual = { cost: 0, earned: 0, tasks: 0 };
  for (const [id, dates] of Object.entries(baseline.steps)) {
    const cost = frozenCost(baseline, id);
    if (cost === undefined) continue;
    budget += cost;
    const step = byId.get(id);
    if (status) planned += cost * elapsedPart(dates, status, baselineCalendarOf(schedule, id, step));
    if (!step || cost === 0) continue;
    const value = (cost * (step.percent_complete ?? 0)) / 100;
    earned += value;
    if (step.percent_complete || step.actual_cost !== undefined) started++;
    if (step.actual_cost !== undefined) {
      actual.cost += step.actual_cost;
      actual.earned += value;
      actual.tasks++;
    }
  }
  const others = steps.filter((s) => !frozenCost(baseline, s.id));
  for (const { actual_cost: spent } of others) {
    if (spent === undefined) continue;
    started++;
    actual.cost += spent;
    actual.tasks++;
  }
  return {
    budget,
    earned,
    ...(status ? { planned, ...(planned > 0 ? { spi: earned / planned } : {}) } : {}),
    ...(actual.tasks > 0
      ? { actual: { ...actual, of: started, ...(actual.cost > 0 ? { cpi: actual.earned / actual.cost } : {}) } }
      : {}),
    outside: others.filter((s) => (costs?.byStep[s.id] ?? 0) !== 0 || Boolean(s.actual_cost)).length
  };
}
