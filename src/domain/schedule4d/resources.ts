import { calendarOf, isWorkingDay } from './calendar';
import { addDaysIso, type ResolvedScheduleResult } from './schedule';
import type { ConstructionSchedule, PlanResource, ScheduleStep, StepAssignment, WorkCalendar } from './types';

/**
 * Units that a task needs of each resource on a working day: its assignments and the crews of its
 * production, added up. Resources that no longer exist are left out.
 */
export function demandOf(
  plan: Pick<ConstructionSchedule, 'resources'>,
  step: Pick<ScheduleStep, 'assignments' | 'production'>
): StepAssignment[] {
  const known = new Set((plan.resources ?? []).map((r) => r.id));
  const units = new Map<string, number>();
  const add = (id: string, n: number) => {
    if (known.has(id) && n > 0) units.set(id, (units.get(id) ?? 0) + n);
  };
  for (const a of step.assignments ?? []) add(a.resource_id, a.units);
  if (step.production?.crew_id) add(step.production.crew_id, step.production.crews);
  return [...units].map(([resource_id, n]) => ({ resource_id, units: n }));
}

export const usesResource = (step: Pick<ScheduleStep, 'assignments' | 'production'>, id: string): boolean =>
  step.production?.crew_id === id || (step.assignments ?? []).some((a) => a.resource_id === id);

/** The task without the resources that `isKnown` rejects; the same object when it loses none. */
export function withKnownResources(step: ScheduleStep, isKnown: (id: string) => boolean): ScheduleStep {
  const { assignments, production } = step;
  const kept = assignments?.filter((a) => isKnown(a.resource_id));
  const crewGone = production?.crew_id !== undefined && !isKnown(production.crew_id);
  if (kept?.length === assignments?.length && !crewGone) return step;
  return {
    ...step,
    assignments: kept?.length ? kept : undefined,
    ...(crewGone ? { production: { ...production, crew_id: undefined } } : {})
  };
}

/**
 * Resources that each task lacks: on some working day of the task, more units are needed than there
 * are. Milestones and tasks in a cycle need nothing.
 */
export function overloadedSteps(resolved: ResolvedScheduleResult): Map<string, string[]> {
  const plan = resolved.schedule;
  const lacking = new Map<string, string[]>();
  if (!plan.resources?.length) return lacking;
  const cyclic = new Set(resolved.cyclicStepIds);
  const working = new Map<WorkCalendar | undefined, Map<string, boolean>>();
  const works = (calendar: WorkCalendar | undefined, date: string): boolean => {
    let days = working.get(calendar);
    if (!days) working.set(calendar, (days = new Map()));
    let is = days.get(date);
    if (is === undefined) days.set(date, (is = isWorkingDay(date, calendar)));
    return is;
  };
  const nextDay = new Map<string, string>();
  const after = (date: string): string => {
    let next = nextDay.get(date);
    if (next === undefined) nextDay.set(date, (next = addDaysIso(date, 1)));
    return next;
  };

  const loads = new Map<string, Map<string, { units: number; stepIds: string[] }>>();
  for (const step of plan.steps) {
    if (step.duration_days === 0 || cyclic.has(step.id)) continue;
    const demand = demandOf(plan, step);
    if (demand.length === 0) continue;
    const calendar = calendarOf(plan, step);
    for (let date = step.start_date; date < step.end_date; date = after(date)) {
      if (!works(calendar, date)) continue;
      for (const { resource_id, units } of demand) {
        let days = loads.get(resource_id);
        if (!days) loads.set(resource_id, (days = new Map()));
        const day = days.get(date);
        if (day) {
          day.units += units;
          day.stepIds.push(step.id);
        } else days.set(date, { units, stepIds: [step.id] });
      }
    }
  }
  for (const resource of plan.resources) {
    const short = new Set<string>();
    for (const [date, { units, stepIds }] of loads.get(resource.id) ?? []) {
      // 0.1 + 0.2 is not more than 0.3.
      if (units > unitsOn(resource, date) + 1e-6) for (const id of stepIds) short.add(id);
    }
    for (const id of short) lacking.set(id, [...(lacking.get(id) ?? []), resource.id]);
  }
  return lacking;
}

/** Units available on a date. The changes may come in any order. */
export function unitsOn(resource: PlanResource, date: string): number {
  let units = resource.units;
  let since = '';
  for (const change of resource.availability ?? []) {
    if (change.from_date > date || change.from_date < since) continue;
    since = change.from_date;
    units = change.units;
  }
  return units;
}
