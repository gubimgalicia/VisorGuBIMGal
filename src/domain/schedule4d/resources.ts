import type { ConstructionSchedule, PlanResource, ScheduleStep, StepAssignment } from './types';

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
