/**
 * Changes to several tasks at once, and copy and paste. They return the whole list of tasks, sent
 * as one command, so each is a single step to undo. No DOM (`test/t200-gantt-bulk-test.mjs`).
 */
import { addScheduleDays as shiftDays } from '../../../domain/schedule4d/calendar';
import { keepsDuration, type DurationReview } from '../../../domain/schedule4d/quantityDuration';
import { resolveScheduleDates } from '../../../domain/schedule4d/schedule';
import { lastDayOf, withPercent } from '../../../domain/schedule4d/tracking';
import {
  isValidScheduleStep,
  normalizeStepLinks,
  type ConstructionSchedule,
  type ScheduleBaseline,
  type ScheduleStep,
  type StationAdvance,
  type StepKind,
  type StepProduction,
  type WorkCalendar
} from '../../../domain/schedule4d/types';
import { WBS_SEPARATOR, wbsParts } from '../../../domain/schedule4d/wbs';
import { addScheduleDays, rescheduleStep, usedStepIds, withStepLinks } from './ganttLayout';

type Ids = ReadonlySet<string>;

export interface BulkResult {
  steps: ScheduleStep[];
  /** Tasks that ended up as asked. */
  done: number;
  changed: boolean;
}

/** Predecessors before their successors. Tasks in or after a cycle are left out. */
function linkOrder(steps: readonly ScheduleStep[]): string[] {
  const pending = new Map(steps.map((s) => [s.id, 0]));
  const successors = new Map<string, string[]>();
  for (const step of steps) {
    for (const { pred_id } of normalizeStepLinks(step)) {
      if (!pending.has(pred_id)) continue;
      pending.set(step.id, pending.get(step.id)! + 1);
      const list = successors.get(pred_id);
      if (list) list.push(step.id);
      else successors.set(pred_id, [step.id]);
    }
  }
  const order = steps.filter((s) => pending.get(s.id) === 0).map((s) => s.id);
  for (let i = 0; i < order.length; i++) {
    for (const id of successors.get(order[i]) ?? []) {
      const left = pending.get(id)! - 1;
      pending.set(id, left);
      if (left === 0) order.push(id);
    }
  }
  return order;
}

/**
 * Moves tasks by schedule days. Predecessors go first: a successor that already follows them to its
 * new date needs no constraint of its own. Started tasks stay, and links hold a task as in a drag.
 */
export function shiftSteps(input: ConstructionSchedule, ids: Ids, days: number): BulkResult {
  const schedule = resolveScheduleDates(input).schedule;
  const { calendar } = schedule;
  const before = new Map(schedule.steps.map((s) => [s.id, s]));
  const now = new Map(before);
  const targets = new Map(
    schedule.steps
      .filter((s) => ids.has(s.id) && !s.actual_start)
      .map((s) => [s.id, shiftDays(s.start_date, days, calendar)])
  );
  /**
   * The step where its predecessors, as they are now, let it be. Solving only these few tasks keeps
   * a long chain fast: the whole plan would have to be solved once for each of its links.
   */
  const settle = (step: ScheduleStep, preds: readonly ScheduleStep[]): ScheduleStep => {
    const fixed = preds.map((p) => ({ ...p, links: [], depends_on: [], lag_days: 0, constraint: undefined }));
    const local = resolveScheduleDates({ ...schedule, baseline: undefined, steps: [...fixed, step] });
    return local.schedule.steps.find((s) => s.id === step.id)!;
  };

  const order = linkOrder(schedule.steps);
  const ordered = new Set(order);
  const move = (id: string, preds: readonly ScheduleStep[]) => {
    const target = targets.get(id);
    let step = now.get(id)!;
    if (preds.some((p) => p !== before.get(p.id))) step = settle(step, preds);
    if (target !== undefined && step.start_date !== target) {
      const linkStart = preds.length > 0 ? settle({ ...step, constraint: undefined }, preds).start_date : undefined;
      const next = rescheduleStep(step, target, step.duration_days, calendar, linkStart);
      if (next !== step) step = settle(next, preds);
    }
    const old = before.get(id)!;
    const same =
      step.start_date === old.start_date &&
      step.end_date === old.end_date &&
      step.constraint?.type === old.constraint?.type &&
      step.constraint?.date === old.constraint?.date;
    if (!same) now.set(id, step);
  };
  for (const id of order) {
    const predIds = new Set(normalizeStepLinks(now.get(id)!).map((l) => l.pred_id));
    move(id, [...predIds].flatMap((pred) => now.get(pred) ?? []));
  }
  for (const id of targets.keys()) if (!ordered.has(id)) move(id, []);

  const steps = resolveScheduleDates({ ...schedule, steps: schedule.steps.map((s) => now.get(s.id)!) }).schedule.steps;
  return {
    steps,
    done: steps.filter((s) => targets.get(s.id) === s.start_date).length,
    changed: [...targets.keys()].some((id) => now.get(id) !== before.get(id))
  };
}

/** Where the bars go while a group is dragged. Links are applied on release. */
export function previewShift(
  steps: readonly ScheduleStep[],
  ids: Ids,
  days: number,
  calendar?: WorkCalendar
): Map<string, ScheduleStep> {
  const moved = new Map<string, ScheduleStep>();
  if (days === 0) return moved;
  for (const step of steps) {
    if (!ids.has(step.id) || step.actual_start) continue;
    const start_date = shiftDays(step.start_date, days, calendar);
    moved.set(step.id, { ...step, start_date, end_date: addScheduleDays(start_date, step.duration_days, calendar) });
  }
  return moved;
}

export type BulkChange =
  | { field: 'duration' | 'percent'; value: number }
  | { field: 'phase' | 'color'; value: string }
  | { field: 'kind'; value: StepKind }
  | { field: 'advance'; value: StationAdvance }
  | { field: 'production'; value: Pick<StepProduction, 'measure' | 'rate_per_day' | 'crews'> };

/** Gives the same value to every task. Finished tasks keep their duration. */
export function changeSteps(schedule: ConstructionSchedule, ids: Ids, change: BulkChange): BulkResult {
  let done = 0;
  let changed = false;
  const apply = (step: ScheduleStep): ScheduleStep => {
    switch (change.field) {
      case 'duration':
        return rescheduleStep(step, step.start_date, change.value, schedule.calendar);
      case 'percent':
        return withPercent(step, change.value, schedule.status_date);
      case 'phase': {
        const phase = wbsParts(change.value).join(WBS_SEPARATOR);
        return phase === step.phase ? step : { ...step, phase };
      }
      case 'color':
        return change.value === step.color ? step : { ...step, color: change.value };
      case 'kind':
        return change.value === step.kind ? step : { ...step, kind: change.value };
      case 'advance':
        return change.value === (step.station_advance ?? 'forward') ? step : { ...step, station_advance: change.value };
      case 'production': {
        // The quantity is worth keeping only in the same units. No duration changes yet, and one
        // written by hand gives way: the user is asking for the calculated one.
        const quantity = step.production?.measure === change.value.measure ? step.production.quantity : 0;
        return { ...step, production: { ...change.value, quantity } };
      }
    }
  };
  const steps = schedule.steps.map((step) => {
    if (!ids.has(step.id)) return step;
    const next = apply(step);
    if (next !== step) changed = true;
    if (change.field !== 'duration' || next.duration_days === Math.round(change.value)) done++;
    return next;
  });
  return { steps, done, changed };
}

/** Gives the chosen tasks the quantity and duration that the review proposes for them. */
export function applyDurations(
  schedule: ConstructionSchedule,
  reviews: readonly DurationReview[],
  ids: Ids
): ScheduleStep[] {
  const byId = new Map(reviews.filter((r) => r.status === 'change' && ids.has(r.stepId)).map((r) => [r.stepId, r]));
  return schedule.steps.map((step) => {
    const review = byId.get(step.id);
    if (!review || !step.production || keepsDuration(step)) return step;
    const { manual_duration: _, ...production } = step.production;
    return {
      ...rescheduleStep(step, step.start_date, review.newDays, schedule.calendar),
      production: { ...production, quantity: review.newQuantity }
    };
  });
}

/** Removes tasks and the links to them. */
export function removeSteps(steps: readonly ScheduleStep[], ids: Ids): ScheduleStep[] {
  return steps
    .filter((s) => !ids.has(s.id))
    .map((s) => {
      const links = normalizeStepLinks(s);
      const kept = links.filter((l) => !ids.has(l.pred_id));
      return kept.length === links.length ? s : withStepLinks(s, kept);
    });
}

// ---------------------------------------------------------------------------
// Copy and paste
// ---------------------------------------------------------------------------

/** Own clipboard format; other programs read the plain text that goes with it. */
export const TASKS_MIME = 'application/x-gubim-gantt-tasks';

export function tasksToClipboard(steps: readonly ScheduleStep[], ids: Ids): { tasks: string; text: string } {
  const copied = steps.filter((s) => ids.has(s.id));
  const cell = (value: string | number) => String(value).replace(/\s+/g, ' ');
  return {
    tasks: JSON.stringify({ version: 1, steps: copied }),
    text: copied
      .map((s) => [s.name, s.phase, s.start_date, lastDayOf(s), s.duration_days].map(cell).join('\t'))
      .join('\n')
  };
}

/** Tasks in `TASKS_MIME` text; empty when it is not ours. */
export function tasksFromClipboard(raw: string): ScheduleStep[] {
  try {
    const data = JSON.parse(raw) as { version?: unknown; steps?: unknown } | null;
    if (data?.version !== 1 || !Array.isArray(data.steps)) return [];
    return data.steps.filter(isValidScheduleStep);
  } catch {
    return [];
  }
}

/**
 * Adds copies after the last of `after`, or at the end. They keep the links among themselves. Links
 * to other tasks, progress and 3D elements stay behind: an element built by two tasks would have
 * two dates.
 */
export function pasteSteps(
  steps: readonly ScheduleStep[],
  copied: readonly ScheduleStep[],
  after: Ids,
  equipmentIds: Ids,
  baseline?: ScheduleBaseline
): { steps: ScheduleStep[]; added: string[] } {
  const used = usedStepIds(steps, baseline);
  const newIds = new Map<string, string>();
  let n = steps.length;
  for (const { id } of copied) {
    do n++;
    while (used.has(`T${n}`));
    newIds.set(id, `T${n}`);
  }
  const copies = copied.map((source) => {
    const copy: ScheduleStep = {
      ...source,
      id: newIds.get(source.id)!,
      ifc_guids: [],
      pset_filter: undefined,
      selection_set_id: undefined,
      ifc_classes: undefined,
      storey: undefined,
      percent_complete: undefined,
      remaining_days: undefined,
      actual_start: undefined,
      actual_finish: undefined
    };
    if (copy.install?.equipment_id && !equipmentIds.has(copy.install.equipment_id)) {
      copy.install = { ...copy.install, equipment_id: undefined };
    }
    const links = normalizeStepLinks(source).filter((l) => newIds.has(l.pred_id));
    return withStepLinks(copy, links.map((l) => ({ ...l, pred_id: newIds.get(l.pred_id)! })));
  });
  const last = steps.reduce((at, s, i) => (after.has(s.id) ? i + 1 : at), 0) || steps.length;
  return {
    steps: [...steps.slice(0, last), ...copies, ...steps.slice(last)],
    added: copies.map((s) => s.id)
  };
}
