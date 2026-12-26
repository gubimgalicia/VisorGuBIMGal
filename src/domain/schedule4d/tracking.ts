import { addWorkDuration, diffScheduleDays, snapToWorkingDay } from './calendar';
import { addDaysIso, resolveScheduleDates } from './schedule';
import {
  normalizeStepLinks,
  type BaselineDates,
  type ConstructionSchedule,
  type ScheduleBaseline,
  type ScheduleStep,
  type WorkCalendar
} from './types';

/** Last day of work: `end_date` is exclusive. A milestone sits on its own day. */
export function lastDayOf(dates: Pick<BaselineDates, 'start_date' | 'end_date'>): string {
  return dates.end_date > dates.start_date ? addDaysIso(dates.end_date, -1) : dates.start_date;
}

/** Copies the current dates as the plan to compare with. */
export function makeBaseline(schedule: ConstructionSchedule, savedOn: string): ScheduleBaseline {
  const { steps } = resolveScheduleDates(schedule).schedule;
  return {
    saved_on: savedOn,
    steps: Object.fromEntries(
      steps.map((s) => [
        s.id,
        { start_date: s.start_date, end_date: s.end_date, duration_days: s.duration_days }
      ])
    )
  };
}

/**
 * Sets the percent complete and the actual dates that go with it: starting a task fixes its start,
 * 100 % its finish (no later than the status date), and 0 % clears both.
 */
export function withPercent(step: ScheduleStep, percent: number, statusDate?: string): ScheduleStep {
  const pct = Math.min(100, Math.max(0, Math.round(percent)));
  if (pct === (step.percent_complete ?? 0)) return step;
  if (pct === 0) {
    return { ...step, percent_complete: undefined, remaining_days: undefined, actual_start: undefined, actual_finish: undefined };
  }
  // Work done before its planned date started, at the latest, on the status date.
  const planned = statusDate && step.start_date > statusDate ? statusDate : step.start_date;
  const start = step.actual_start ?? planned;
  // The days left that an import stated belong to the old percentage.
  step = { ...step, remaining_days: undefined };
  if (pct < 100) return { ...step, percent_complete: pct, actual_start: start, actual_finish: undefined };
  let finish = lastDayOf(step);
  if (statusDate && finish > statusDate) finish = statusDate;
  if (finish < start) finish = start;
  return { ...step, percent_complete: 100, actual_start: start, actual_finish: finish };
}

/** Finish against the baseline in schedule days: positive is late. Undefined without a baseline. */
export function finishVariance(
  step: ScheduleStep,
  baseline: ScheduleBaseline | undefined,
  calendar?: WorkCalendar
): number | undefined {
  const planned = baseline?.steps[step.id];
  return planned ? diffScheduleDays(planned.end_date, step.end_date, calendar) || 0 : undefined;
}

/**
 * The deadline that goes on with a "no later than" constraint when another one takes its place, as
 * a task has only one. A limit on the start becomes the finish that it allows.
 */
export function limitAsDeadline(
  step: ScheduleStep,
  durationDays: number,
  calendar?: WorkCalendar
): Pick<ScheduleStep, 'deadline'> {
  const c = step.constraint;
  if (c?.type !== 'FNLT' && c?.type !== 'SNLT') return {};
  const last =
    c.type === 'FNLT'
      ? c.date
      : addDaysIso(addWorkDuration(snapToWorkingDay(c.date, calendar, 'backward'), durationDays, calendar), -1);
  return { deadline: step.deadline && step.deadline < last ? step.deadline : last };
}

const isMandatory = (s: ScheduleStep) => s.constraint?.type === 'MSO' || s.constraint?.type === 'MFO';

/** Tasks that should have started by the status date and have not. Mandatory dates stay out. */
export function lateStarts(schedule: ConstructionSchedule): ScheduleStep[] {
  const status = schedule.status_date;
  if (!status) return [];
  return schedule.steps.filter((s) => !s.actual_start && !isMandatory(s) && s.start_date <= status);
}

/**
 * Moves work that has not started to after the status date. Only the first tasks of each chain are
 * moved: the links bring the others along.
 */
export function rescheduleLateStarts(input: ConstructionSchedule): ConstructionSchedule {
  let schedule = resolveScheduleDates(input).schedule;
  for (;;) {
    const late = lateStarts(schedule);
    if (late.length === 0) return schedule;
    const next = snapToWorkingDay(addDaysIso(schedule.status_date!, 1), schedule.calendar, 'forward');
    const lateIds = new Set(late.map((s) => s.id));
    const first = late.filter((s) => !normalizeStepLinks(s).some((l) => lateIds.has(l.pred_id)));
    const move = new Set((first.length > 0 ? first : late).map((s) => s.id));
    schedule = resolveScheduleDates({
      ...schedule,
      steps: schedule.steps.map((s) => {
        if (!move.has(s.id)) return s;
        const pinned = normalizeStepLinks(s).length > 0 || s.constraint?.type === 'SNET' || s.constraint?.type === 'FNET';
        if (!pinned) return { ...s, start_date: next };
        return {
          ...s,
          start_date: next,
          constraint: { type: 'SNET' as const, date: next },
          ...limitAsDeadline(s, s.duration_days, schedule.calendar)
        };
      })
    }).schedule;
  }
}

export interface TrackingSummary {
  /** Last day of work, now and in the baseline. */
  finish: string;
  baselineFinish?: string;
  /** Schedule days, positive when late. */
  varianceDays?: number;
  /** Percent of the work done, weighted by duration. */
  actualPercent: number;
  /** Percent that the baseline had for the status date. */
  plannedPercent?: number;
}

/** Percent done of several tasks, weighted by duration; milestones count only among themselves. */
export function percentOf(steps: readonly ScheduleStep[]): number {
  const total = steps.reduce((sum, s) => sum + s.duration_days, 0);
  if (total === 0) {
    return steps.length === 0
      ? 0
      : Math.round(steps.reduce((sum, s) => sum + (s.percent_complete ?? 0), 0) / steps.length);
  }
  const done = steps.reduce((sum, s) => sum + (s.duration_days * (s.percent_complete ?? 0)) / 100, 0);
  // 100 % means finished: rounding up must not say so.
  const pct = (done / total) * 100;
  return pct < 100 ? Math.min(99, Math.round(pct)) : 100;
}

export function trackingSummary(schedule: ConstructionSchedule): TrackingSummary | null {
  const { steps, calendar, baseline, status_date: status } = schedule;
  if (steps.length === 0) return null;
  const latest = (list: readonly Pick<BaselineDates, 'start_date' | 'end_date'>[]) =>
    list.reduce((a, b) => (b.end_date > a.end_date ? b : a));
  const end = latest(steps);
  const summary: TrackingSummary = { finish: lastDayOf(end), actualPercent: percentOf(steps) };
  const planned = baseline ? Object.values(baseline.steps) : [];
  if (planned.length === 0) return summary;
  const plannedEnd = latest(planned);
  summary.baselineFinish = lastDayOf(plannedEnd);
  summary.varianceDays = diffScheduleDays(plannedEnd.end_date, end.end_date, calendar) || 0;
  if (status) {
    const cut = addDaysIso(status, 1);
    const total = planned.reduce((sum, p) => sum + p.duration_days, 0);
    const due = planned.reduce((sum, p) => {
      if (cut <= p.start_date) return sum;
      return sum + Math.min(p.duration_days, Math.max(0, diffScheduleDays(p.start_date, cut, calendar)));
    }, 0);
    summary.plannedPercent = total > 0 ? Math.round((due / total) * 100) : 0;
  }
  return summary;
}
