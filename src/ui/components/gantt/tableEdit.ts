/**
 * What the user types in the table of tasks, as changes to the plan: predecessors, actual dates,
 * a new task from its name. No DOM and no SolidJS (`test/t222-table-edit-test.mjs`).
 */
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import {
  normalizeStepLinks,
  STEP_COLORS,
  type LinkType,
  type ScheduleBaseline,
  type ScheduleStep,
  type StepDependency
} from '../../../domain/schedule4d/types';
import { dependentStepIds, newStepId } from './ganttLayout';

/** Also as they are abbreviated in Spanish and Galician: fin (F) and comienzo (C). */
const LINK_CODES: Readonly<Record<string, LinkType>> = {
  FS: 'FS', SS: 'SS', FF: 'FF', SF: 'SF', FC: 'FS', CC: 'SS', CF: 'SF'
};
const PREDECESSOR = /^(.+?)\s*(FS|SS|FF|SF|FC|CC|CF)?\s*(?:([+\-−])\s*(\d+)\s*d?)?$/i;

export type PredecessorError = { reason: 'unknown' | 'self' | 'cycle'; text: string };

/**
 * Reads `predecessorsText`: `1.2; 1.3SS+2`. A task is named by its outline number or by its id.
 * A link to a task that is not in the plan (`?A10`) can stay, but not be added.
 */
export function parsePredecessors(
  raw: string,
  step: ScheduleStep,
  steps: readonly ScheduleStep[],
  codes: ReadonlyMap<string, string>
): { links: StepDependency[] } | { error: PredecessorError } {
  const byName = new Map(steps.map((s) => [s.id.toLowerCase(), s.id]));
  // An id may look like a number of the outline, which is what the table shows.
  for (const [id, code] of codes) byName.set(code.toLowerCase(), id);
  const before = normalizeStepLinks(step);
  for (const { pred_id } of before) byName.set(`?${pred_id}`.toLowerCase(), pred_id);
  const known = new Set(before.map((l) => l.pred_id));
  const dependents = dependentStepIds(steps, step.id);

  const links = new Map<string, StepDependency>();
  for (const text of raw.split(/[;,]/).map((part) => part.trim()).filter(Boolean)) {
    const whole = byName.get(text.toLowerCase());
    const parts = whole ? null : PREDECESSOR.exec(text);
    const id = whole ?? byName.get(parts?.[1].toLowerCase() ?? '');
    if (!id) return { error: { reason: 'unknown', text } };
    if (id === step.id) return { error: { reason: 'self', text } };
    // A plan that came with a cycle can still be corrected one link at a time.
    if (!known.has(id) && dependents.has(id)) return { error: { reason: 'cycle', text } };
    const type = LINK_CODES[parts?.[2]?.toUpperCase() ?? 'FS'];
    const lag = Number(parts?.[4] ?? 0);
    links.set(`${id} ${type}`, { pred_id: id, type, lag_days: lag === 0 || parts?.[3] === '+' ? lag : -lag });
  }
  return { links: [...links.values()] };
}

/** Sets when the work started; an empty date takes all the progress away. Null if it ended before. */
export function withActualStart(step: ScheduleStep, date: string): ScheduleStep | null {
  if (date === (step.actual_start ?? '')) return step;
  if (!date) {
    return { ...step, percent_complete: undefined, remaining_days: undefined, actual_start: undefined, actual_finish: undefined };
  }
  return step.actual_finish && step.actual_finish < date ? null : { ...step, actual_start: date };
}

/** Sets the last day of work, and with it 100 %; an empty date opens the task again. Null if it started later. */
export function withActualFinish(step: ScheduleStep, date: string): ScheduleStep | null {
  if (date === (step.actual_finish ?? '')) return step;
  if (!date) {
    const percent = step.percent_complete ?? 0;
    return { ...step, actual_finish: undefined, percent_complete: percent >= 100 ? 99 : step.percent_complete };
  }
  if (step.actual_start && step.actual_start > date) return null;
  const start = step.actual_start ?? (step.start_date < date ? step.start_date : date);
  return { ...step, percent_complete: 100, remaining_days: undefined, actual_start: start, actual_finish: date };
}

/** A task that goes on from `last`, in its group. */
export function blankStep(
  steps: readonly ScheduleStep[],
  baseline?: ScheduleBaseline,
  last: ScheduleStep | undefined = steps[steps.length - 1]
): ScheduleStep {
  const start = last?.end_date ?? todayIsoUtc();
  return {
    id: newStepId(steps, baseline),
    name: '',
    phase: last?.phase ?? '',
    kind: 'construct',
    duration_days: 14,
    start_date: start,
    end_date: start,
    depends_on: last ? [last.id] : [],
    lag_days: 0,
    links: last ? [{ pred_id: last.id, type: 'FS', lag_days: 0 }] : [],
    color: STEP_COLORS[steps.length % STEP_COLORS.length],
    ifc_guids: []
  };
}
