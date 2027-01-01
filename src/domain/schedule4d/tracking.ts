import { addWorkDuration, baselineCalendarOf, calendarOf, diffScheduleDays, snapToWorkingDay } from './calendar';
import { frozenCost, type PlanCosts } from './earnedValue';
import { addDaysIso, resolveScheduleDates } from './schedule';
import { t } from '../../shared/i18n';
import {
  MAX_BASELINES,
  normalizeStepLinks,
  withoutLeveling,
  type BaselineDates,
  type ConstructionSchedule,
  type NamedBaseline,
  type ScheduleBaseline,
  type ScheduleStep,
  type WorkCalendar
} from './types';

/** Last day of work: `end_date` is exclusive. A milestone sits on its own day. */
export function lastDayOf(dates: Pick<BaselineDates, 'start_date' | 'end_date'>): string {
  return dates.end_date > dates.start_date ? addDaysIso(dates.end_date, -1) : dates.start_date;
}

/** The dates that end last. */
function latestOf<T extends Pick<BaselineDates, 'start_date' | 'end_date'>>(list: readonly T[]): T {
  return list.reduce((a, b) => (b.end_date > a.end_date ? b : a));
}

/** Last day of the project, undefined without tasks. */
export function projectLastDay(steps: readonly ScheduleStep[]): string | undefined {
  return steps.length > 0 ? lastDayOf(latestOf(steps)) : undefined;
}

/**
 * Copies the current dates as the plan to compare with, and freezes what each task costs. Without a budget
 * at hand it keeps the costs of the active baseline: that none is open does not make the work free.
 */
export function makeBaseline(
  schedule: ConstructionSchedule,
  savedOn: string,
  costs: PlanCosts | null = null
): ScheduleBaseline {
  const { steps } = resolveScheduleDates(schedule).schedule;
  // With the budget open and nothing linked, there is no cost to freeze.
  const none = costs !== null && Object.keys(costs.byStep).length === 0;
  const costOf = (id: string) => (costs ? (costs.byStep[id] ?? 0) : frozenCost(schedule.baseline, id));
  const cost = (id: string) => {
    const value = none ? undefined : costOf(id);
    return value === undefined ? {} : { cost: value };
  };
  const currency = none ? undefined : costs ? costs.currency : schedule.baseline?.currency;
  return {
    saved_on: savedOn,
    ...(currency === undefined ? {} : { currency }),
    work: structuredClone({
      ...(schedule.calendar ? { calendar: schedule.calendar } : {}),
      ...(schedule.calendars ? { calendars: schedule.calendars } : {})
    }),
    steps: Object.fromEntries(
      steps.map((s) => [
        s.id,
        {
          start_date: s.start_date,
          end_date: s.end_date,
          duration_days: s.duration_days,
          ...cost(s.id),
          ...(s.calendar_id ? { calendar_id: s.calendar_id } : {})
        }
      ])
    )
  };
}

/** Every saved baseline. The only one of an older plan has neither id nor name: it gets them here. */
export function baselinesOf(schedule: Pick<ConstructionSchedule, 'baseline' | 'baselines'>): NamedBaseline[] {
  const list = schedule.baselines ?? [];
  const active = schedule.baseline;
  if (!active || list.some((b) => b.id === active.id)) return list;
  return [{ ...active, id: active.id ?? freeBaselineId(list), name: active.name ?? t('gantt.baselineLabel') }, ...list];
}

function freeBaselineId(list: readonly NamedBaseline[]): string {
  let n = 1;
  while (list.some((b) => b.id === `B${n}`)) n++;
  return `B${n}`;
}

/** Both fields change together, so that the active baseline is always one of the list. */
export interface BaselinePatch {
  baseline: ScheduleBaseline | null;
  baselines: NamedBaseline[] | null;
}

/** The current dates as one more baseline, which becomes the active one. Null when no more fit. */
export function addBaseline(
  schedule: ConstructionSchedule,
  savedOn: string,
  costs: PlanCosts | null = null
): BaselinePatch | null {
  const list = baselinesOf(schedule);
  if (list.length >= MAX_BASELINES) return null;
  let n = list.length + 1;
  const nameOf = (i: number) => t('gantt.baselineName', { n: i });
  while (list.some((b) => b.name === nameOf(n))) n++;
  const added = { ...makeBaseline(schedule, savedOn, costs), id: freeBaselineId(list), name: nameOf(n) };
  return { baseline: added, baselines: [...list, added] };
}

export function selectBaseline(schedule: ConstructionSchedule, id: string): BaselinePatch | null {
  const list = baselinesOf(schedule);
  const chosen = list.find((b) => b.id === id);
  return chosen ? { baseline: chosen, baselines: list } : null;
}

/** Changes the active baseline: another name, or the current dates in place of its own. */
export function changeActiveBaseline(
  schedule: ConstructionSchedule,
  change: { name: string } | { savedOn: string; costs?: PlanCosts | null }
): BaselinePatch | null {
  const list = baselinesOf(schedule);
  const active = activeBaseline(schedule);
  if (!active) return null;
  const next =
    'name' in change
      ? { ...active, name: change.name.trim() || active.name }
      : { ...makeBaseline(schedule, change.savedOn, change.costs), id: active.id, name: active.name };
  return { baseline: next, baselines: list.map((b) => (b.id === active.id ? next : b)) };
}

/** Deletes the active baseline. The last of those left takes its place. */
export function removeActiveBaseline(schedule: ConstructionSchedule): BaselinePatch {
  const active = activeBaseline(schedule);
  const left = baselinesOf(schedule).filter((b) => b.id !== active?.id);
  return { baseline: left.at(-1) ?? null, baselines: left.length > 0 ? left : null };
}

export function activeBaseline(schedule: Pick<ConstructionSchedule, 'baseline' | 'baselines'>): NamedBaseline | undefined {
  if (!schedule.baseline) return undefined;
  const list = baselinesOf(schedule);
  return list.find((b) => b.id === schedule.baseline!.id) ?? list[0];
}

/** Tasks of every baseline, to keep a new task from taking the id of a deleted one. */
export function everyBaselineStep(schedule: Pick<ConstructionSchedule, 'baseline' | 'baselines'>): ScheduleBaseline {
  return { steps: Object.assign({}, ...baselinesOf(schedule).map((b) => b.steps)) };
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

/** Finish against the baseline in days of the task's calendar: positive is late. Undefined without a baseline. */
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
 * a task has only one. A limit on the start becomes the finish that it allows. That of a milestone is
 * the day before, as one right after its last day is on time (`latestStartLimits`).
 */
export function limitAsDeadline(
  step: ScheduleStep,
  durationDays: number,
  calendar?: WorkCalendar
): Pick<ScheduleStep, 'deadline'> {
  const c = step.constraint;
  if (c?.type !== 'FNLT' && c?.type !== 'SNLT') return {};
  const start = durationDays === 0 ? c.date : snapToWorkingDay(c.date, calendar, 'backward');
  const last = c.type === 'FNLT' ? c.date : addDaysIso(addWorkDuration(start, durationDays, calendar), -1);
  return { deadline: step.deadline && step.deadline < last ? step.deadline : last };
}

const isMandatory = (s: ScheduleStep) => s.constraint?.type === 'MSO' || s.constraint?.type === 'MFO';

/** Tasks that should have started by the status date and have not. Mandatory dates stay out. */
export function lateStarts(schedule: ConstructionSchedule): ScheduleStep[] {
  const status = schedule.status_date;
  if (!status) return [];
  return schedule.steps.filter((s) => !s.actual_start && !isMandatory(s) && s.start_date <= status);
}

export type ProgressState = 'pending' | 'active' | 'done' | 'overdue';

/** Real progress of a task. Overdue: by the end of the status date it should have started, or finished. */
export function progressState(step: ScheduleStep, statusDate?: string): ProgressState {
  const percent = step.percent_complete ?? 0;
  if (step.actual_finish || percent >= 100) return 'done';
  const started = Boolean(step.actual_start) || percent > 0;
  if (statusDate && (started ? lastDayOf(step) : step.start_date) <= statusDate) return 'overdue';
  return started ? 'active' : 'pending';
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
    const dayAfter = addDaysIso(schedule.status_date!, 1);
    const lateIds = new Set(late.map((s) => s.id));
    const first = late.filter((s) => !normalizeStepLinks(s).some((l) => lateIds.has(l.pred_id)));
    const move = new Set((first.length > 0 ? first : late).map((s) => s.id));
    schedule = resolveScheduleDates({
      ...schedule,
      steps: schedule.steps.map((step) => {
        if (!move.has(step.id)) return step;
        // The engine does not read the start of a levelled task: it would stay late for ever.
        const s = withoutLeveling(step);
        const calendar = calendarOf(schedule, s);
        const next = snapToWorkingDay(dayAfter, calendar, 'forward');
        const pinned = normalizeStepLinks(s).length > 0 || s.constraint?.type === 'SNET' || s.constraint?.type === 'FNET';
        if (!pinned) return { ...s, start_date: next };
        return {
          ...s,
          start_date: next,
          constraint: { type: 'SNET' as const, date: next },
          ...limitAsDeadline(s, s.duration_days, calendar)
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
  const end = latestOf(steps);
  const summary: TrackingSummary = { finish: lastDayOf(end), actualPercent: percentOf(steps) };
  const byId = new Map(steps.map((s) => [s.id, s]));
  const planned = Object.entries(baseline?.steps ?? {}).map(([id, dates]) => ({
    ...dates,
    calendar: baselineCalendarOf(schedule, id, byId.get(id))
  }));
  if (planned.length === 0) return summary;
  const plannedEnd = latestOf(planned);
  summary.baselineFinish = lastDayOf(plannedEnd);
  summary.varianceDays = diffScheduleDays(plannedEnd.end_date, end.end_date, calendar) || 0;
  if (status) {
    const cut = addDaysIso(status, 1);
    const total = planned.reduce((sum, p) => sum + p.duration_days, 0);
    const due = planned.reduce((sum, p) => {
      if (cut <= p.start_date) return sum;
      return sum + Math.min(p.duration_days, Math.max(0, diffScheduleDays(p.start_date, cut, p.calendar)));
    }, 0);
    summary.plannedPercent = total > 0 ? Math.round((due / total) * 100) : 0;
  }
  return summary;
}
