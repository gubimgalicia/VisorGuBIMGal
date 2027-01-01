import { calendarOf, diffScheduleDays, sameWorkingDays } from './calendar';
import { resolveScheduleDates } from './schedule';
import {
  normalizeStepLinks,
  type BaselineDates,
  type ConstructionSchedule,
  type ScheduleBaseline,
  type ScheduleStep,
  type StepDependency,
  type WorkCalendar
} from './types';

export type StepChangeField =
  | 'name'
  | 'phase'
  | 'start'
  | 'finish'
  | 'duration'
  | 'links'
  | 'constraint'
  | 'deadline'
  | 'percent'
  | 'calendar'
  | 'elements';

export interface StepChange {
  stepId: string;
  name: string;
  status: 'added' | 'removed' | 'changed';
  fields: StepChangeField[];
  /** Days of the task's calendar in the newer plan; positive = later or longer. */
  startDeltaDays?: number;
  finishDeltaDays?: number;
  durationDeltaDays?: number;
}

export interface ScheduleComparison {
  /** Order of the newer plan; removed tasks appear at the end in the older plan's order. */
  changes: StepChange[];
  unchanged: number;
  projectFinishDeltaDays: number;
}

function sortedLinks(step: ScheduleStep): StepDependency[] {
  return normalizeStepLinks(step).sort(
    (a, b) =>
      a.pred_id.localeCompare(b.pred_id) ||
      a.type.localeCompare(b.type) ||
      a.lag_days - b.lag_days
  );
}

function sameLinks(a: ScheduleStep, b: ScheduleStep): boolean {
  const la = sortedLinks(a);
  const lb = sortedLinks(b);
  if (la.length !== lb.length) return false;
  for (let i = 0; i < la.length; i++) {
    if (
      la[i].pred_id !== lb[i].pred_id ||
      la[i].type !== lb[i].type ||
      la[i].lag_days !== lb[i].lag_days
    ) {
      return false;
    }
  }
  return true;
}

function sameConstraint(a: ScheduleStep, b: ScheduleStep): boolean {
  return (a.constraint?.type ?? '') === (b.constraint?.type ?? '') &&
    (a.constraint?.date ?? '') === (b.constraint?.date ?? '');
}

/** Order-independent signature of every model-element binding on a step. */
function normalizedElementsKey(step: ScheduleStep): string {
  const guids = [...new Set(step.ifc_guids.map((g) => g.trim()).filter(Boolean))].sort();
  const classes = [...new Set((step.ifc_classes ?? []).map((c) => c.trim()).filter(Boolean))].sort();
  const filter = step.pset_filter?.property?.trim()
    ? [
        step.pset_filter.pset?.trim() ?? '',
        step.pset_filter.property.trim(),
        step.pset_filter.value.trim()
      ]
    : null;
  return JSON.stringify([
    (step.selection_set_id ?? '').trim(),
    guids,
    filter,
    classes,
    (step.storey ?? '').trim()
  ]);
}

function latestEndDate(list: readonly Pick<BaselineDates, 'end_date'>[]): string | null {
  if (list.length === 0) return null;
  let latest = list[0].end_date;
  for (let i = 1; i < list.length; i++) {
    if (list[i].end_date > latest) latest = list[i].end_date;
  }
  return latest;
}

function computeProjectFinishDelta(
  beforeEnds: readonly Pick<BaselineDates, 'end_date'>[],
  afterEnds: readonly Pick<BaselineDates, 'end_date'>[],
  calendar?: WorkCalendar
): number {
  const beforeMax = latestEndDate(beforeEnds);
  const afterMax = latestEndDate(afterEnds);
  if (!beforeMax || !afterMax) return 0;
  // `|| 0` avoids `-0` when only non-working days separate two boundaries.
  return diffScheduleDays(beforeMax, afterMax, calendar) || 0;
}

/**
 * Compares two schedule versions after resolving both with `resolveScheduleDates`.
 * Tasks are matched by `id`; link and GUID ordering differences are ignored.
 */
export function compareSchedules(
  before: ConstructionSchedule,
  after: ConstructionSchedule
): ScheduleComparison {
  const beforePlan = resolveScheduleDates(before).schedule;
  const beforeSteps = beforePlan.steps;
  const afterResolved = resolveScheduleDates(after);
  const afterSteps = afterResolved.schedule.steps;
  const afterPlan = afterResolved.schedule;

  const beforeById = new Map<string, ScheduleStep>();
  for (const step of beforeSteps) beforeById.set(step.id, step);

  const afterIds = new Set<string>();
  const changes: StepChange[] = [];
  let unchanged = 0;

  for (const afterStep of afterSteps) {
    afterIds.add(afterStep.id);
    const beforeStep = beforeById.get(afterStep.id);
    if (!beforeStep) {
      changes.push({
        stepId: afterStep.id,
        name: afterStep.name,
        status: 'added',
        fields: []
      });
      continue;
    }

    const cal = calendarOf(afterPlan, afterStep);
    const fields: StepChangeField[] = [];
    let startDeltaDays: number | undefined;
    let finishDeltaDays: number | undefined;
    let durationDeltaDays: number | undefined;

    if (beforeStep.name !== afterStep.name) fields.push('name');
    if (beforeStep.phase !== afterStep.phase) fields.push('phase');
    if (beforeStep.start_date !== afterStep.start_date) {
      fields.push('start');
      startDeltaDays = diffScheduleDays(beforeStep.start_date, afterStep.start_date, cal) || 0;
    }
    if (beforeStep.end_date !== afterStep.end_date) {
      fields.push('finish');
      finishDeltaDays = diffScheduleDays(beforeStep.end_date, afterStep.end_date, cal) || 0;
    }
    if (beforeStep.duration_days !== afterStep.duration_days) {
      fields.push('duration');
      durationDeltaDays = afterStep.duration_days - beforeStep.duration_days;
    }
    if (!sameLinks(beforeStep, afterStep)) fields.push('links');
    if (!sameConstraint(beforeStep, afterStep)) fields.push('constraint');
    if ((beforeStep.deadline ?? '') !== (afterStep.deadline ?? '')) fields.push('deadline');
    if ((beforeStep.percent_complete ?? 0) !== (afterStep.percent_complete ?? 0)) fields.push('percent');
    // Another project calendar is a change of the plan, not one of each task.
    const ownCalendar = Boolean(beforeStep.calendar_id || afterStep.calendar_id);
    if (ownCalendar && !sameWorkingDays(calendarOf(beforePlan, beforeStep), cal)) fields.push('calendar');
    if (normalizedElementsKey(beforeStep) !== normalizedElementsKey(afterStep)) fields.push('elements');

    if (fields.length === 0) {
      unchanged++;
    } else {
      const change: StepChange = {
        stepId: afterStep.id,
        name: afterStep.name,
        status: 'changed',
        fields
      };
      if (startDeltaDays !== undefined) change.startDeltaDays = startDeltaDays;
      if (finishDeltaDays !== undefined) change.finishDeltaDays = finishDeltaDays;
      if (durationDeltaDays !== undefined) change.durationDeltaDays = durationDeltaDays;
      changes.push(change);
    }
  }

  for (const beforeStep of beforeSteps) {
    if (!afterIds.has(beforeStep.id)) {
      changes.push({
        stepId: beforeStep.id,
        name: beforeStep.name,
        status: 'removed',
        fields: []
      });
    }
  }

  return {
    changes,
    unchanged,
    projectFinishDeltaDays: computeProjectFinishDelta(beforeSteps, afterSteps, afterPlan.calendar)
  };
}

/**
 * Compares a saved baseline against the current schedule.
 * A baseline stores only dates and durations, so only those fields plus added/removed tasks are reported.
 */
export function compareWithBaseline(
  baseline: ScheduleBaseline,
  current: ConstructionSchedule
): ScheduleComparison {
  const afterResolved = resolveScheduleDates(current);
  const afterSteps = afterResolved.schedule.steps;
  const afterPlan = afterResolved.schedule;

  const afterIds = new Set<string>();
  const changes: StepChange[] = [];
  let unchanged = 0;

  for (const afterStep of afterSteps) {
    afterIds.add(afterStep.id);
    const planned = baseline.steps[afterStep.id];
    if (!planned) {
      changes.push({
        stepId: afterStep.id,
        name: afterStep.name,
        status: 'added',
        fields: []
      });
      continue;
    }

    const cal = calendarOf(afterPlan, afterStep);
    const fields: StepChangeField[] = [];
    let startDeltaDays: number | undefined;
    let finishDeltaDays: number | undefined;
    let durationDeltaDays: number | undefined;

    if (planned.start_date !== afterStep.start_date) {
      fields.push('start');
      startDeltaDays = diffScheduleDays(planned.start_date, afterStep.start_date, cal) || 0;
    }
    if (planned.end_date !== afterStep.end_date) {
      fields.push('finish');
      finishDeltaDays = diffScheduleDays(planned.end_date, afterStep.end_date, cal) || 0;
    }
    if (planned.duration_days !== afterStep.duration_days) {
      fields.push('duration');
      durationDeltaDays = afterStep.duration_days - planned.duration_days;
    }

    if (fields.length === 0) {
      unchanged++;
    } else {
      const change: StepChange = {
        stepId: afterStep.id,
        name: afterStep.name,
        status: 'changed',
        fields
      };
      if (startDeltaDays !== undefined) change.startDeltaDays = startDeltaDays;
      if (finishDeltaDays !== undefined) change.finishDeltaDays = finishDeltaDays;
      if (durationDeltaDays !== undefined) change.durationDeltaDays = durationDeltaDays;
      changes.push(change);
    }
  }

  const baselineEntries = Object.entries(baseline.steps);
  for (const [stepId] of baselineEntries) {
    if (!afterIds.has(stepId)) {
      changes.push({
        stepId,
        name: stepId,
        status: 'removed',
        fields: []
      });
    }
  }

  return {
    changes,
    unchanged,
    projectFinishDeltaDays: computeProjectFinishDelta(
      baselineEntries.map(([, dates]) => dates),
      afterSteps,
      afterPlan.calendar
    )
  };
}
