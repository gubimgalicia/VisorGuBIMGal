/**
 * Changes to several tasks at once, and copy and paste. They return the whole list of tasks, sent
 * as one command, so each is a single step to undo. No DOM (`test/t200-gantt-bulk-test.mjs`).
 */
import { addScheduleDays as shiftDays, calendarOf, type PlanCalendars } from '../../../domain/schedule4d/calendar';
import { keepsDuration, type DurationReview } from '../../../domain/schedule4d/quantityDuration';
import { usesResource, withKnownResources } from '../../../domain/schedule4d/resources';
import { placeStep, resolveScheduleDates } from '../../../domain/schedule4d/schedule';
import { lastDayOf, withPercent } from '../../../domain/schedule4d/tracking';
import {
  isValidScheduleStep,
  normalizeStepLinks,
  type ConstructionSchedule,
  type ScheduleBaseline,
  type ScheduleStep,
  type StationAdvance,
  type StepKind,
  type StepAssignment,
  type StepProduction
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

/**
 * Links each task to the one before it, in the order given. A link between the two that already
 * exists stays as it is; `skipped` counts those that would close a cycle.
 */
export function linkInSequence(
  steps: readonly ScheduleStep[],
  order: readonly string[]
): { steps: ScheduleStep[]; added: number; skipped: number } {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const successors = new Map<string, string[]>();
  const connect = (from: string, to: string) => {
    const list = successors.get(from);
    if (list) list.push(to);
    else successors.set(from, [to]);
  };
  for (const step of steps) for (const l of normalizeStepLinks(step)) connect(l.pred_id, step.id);
  const leadsTo = (from: string, to: string): boolean => {
    const seen = new Set([from]);
    for (const id of seen) {
      if (id === to) return true;
      for (const next of successors.get(id) ?? []) seen.add(next);
    }
    return false;
  };
  let added = 0;
  let skipped = 0;
  order.slice(1).forEach((id, i) => {
    const previous = order[i];
    const step = byId.get(id);
    if (!step || !byId.has(previous)) return;
    const links = normalizeStepLinks(step);
    if (links.some((l) => l.pred_id === previous)) return;
    if (leadsTo(id, previous)) {
      skipped++;
      return;
    }
    byId.set(id, withStepLinks(step, [...links, { pred_id: previous, type: 'FS', lag_days: 0 }]));
    connect(previous, id);
    added++;
  });
  return { steps: steps.map((s) => byId.get(s.id)!), added, skipped };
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
 * Moves each task by days of its own calendar. Predecessors go first: a successor that already follows them to its
 * new date needs no constraint of its own. Started tasks stay, and links hold a task as in a drag.
 */
export function shiftSteps(input: ConstructionSchedule, ids: Ids, days: number): BulkResult {
  const schedule = resolveScheduleDates(input).schedule;
  const before = new Map(schedule.steps.map((s) => [s.id, s]));
  const now = new Map(before);
  const targets = new Map(
    schedule.steps
      .filter((s) => ids.has(s.id) && !s.actual_start)
      .map((s) => [s.id, shiftDays(s.start_date, days, calendarOf(schedule, s))])
  );
  /**
   * The step where its predecessors, as they are now, let it be. Placing it alone keeps a long chain
   * fast: the whole plan would have to be solved once for each of its links.
   */
  const settle = (step: ScheduleStep, preds: readonly ScheduleStep[]): ScheduleStep => {
    const dates = new Map(preds.map((p) => [p.id, p]));
    return { ...step, ...placeStep(schedule, step, (id) => dates.get(id)) };
  };

  const order = linkOrder(schedule.steps);
  const ordered = new Set(order);
  const move = (id: string, preds: readonly ScheduleStep[]) => {
    const target = targets.get(id);
    let step = now.get(id)!;
    // The user has decided its date, even when a link already takes it there.
    const freed = step.leveling !== undefined && target !== undefined && target !== step.start_date;
    if (freed) step = { ...step, leveling: undefined };
    if (freed || preds.some((p) => p !== before.get(p.id))) step = settle(step, preds);
    if (target !== undefined && step.start_date !== target) {
      const linkStart = preds.length > 0 ? settle({ ...step, constraint: undefined, leveling: undefined }, preds).start_date : undefined;
      const next = rescheduleStep(step, target, step.duration_days, calendarOf(schedule, step), linkStart);
      if (next !== step) step = settle(next, preds);
    }
    const old = before.get(id)!;
    const same =
      step.start_date === old.start_date &&
      step.end_date === old.end_date &&
      step.constraint?.type === old.constraint?.type &&
      step.constraint?.date === old.constraint?.date &&
      step.leveling?.start_date === old.leveling?.start_date;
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
  plan: PlanCalendars
): Map<string, ScheduleStep> {
  const moved = new Map<string, ScheduleStep>();
  if (days === 0) return moved;
  for (const step of steps) {
    if (!ids.has(step.id) || step.actual_start) continue;
    const calendar = calendarOf(plan, step);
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
  /** Id of one of the plan's calendars; empty for that of the project. */
  | { field: 'calendar'; value: string }
  /** 0 units take the resource away. The others of the task stay. */
  | { field: 'resource'; value: StepAssignment }
  | { field: 'production'; value: Pick<StepProduction, 'measure' | 'rate_per_day' | 'crews'> };

/** Gives the same value to every task. Finished tasks keep their duration. */
export function changeSteps(schedule: ConstructionSchedule, ids: Ids, change: BulkChange): BulkResult {
  let done = 0;
  let changed = false;
  const apply = (step: ScheduleStep): ScheduleStep => {
    switch (change.field) {
      case 'duration':
        return rescheduleStep(step, step.start_date, change.value, calendarOf(schedule, step));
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
      case 'calendar':
        return change.value === (step.calendar_id ?? '') ? step : { ...step, calendar_id: change.value || undefined };
      case 'resource': {
        const { resource_id, units } = change.value;
        const old = step.assignments ?? [];
        const at = old.findIndex((a) => a.resource_id === resource_id);
        if (units > 0 ? old[at]?.units === units : at < 0) return step;
        const rest = old.filter((a) => a.resource_id !== resource_id);
        if (units > 0) rest.splice(at < 0 ? rest.length : at, 0, { resource_id, units });
        return { ...step, assignments: rest.length > 0 ? rest : undefined };
      }
      case 'production': {
        // The quantity is worth keeping only in the same units. No duration changes yet, and one
        // written by hand gives way: the user is asking for the calculated one.
        const quantity = step.production?.measure === change.value.measure ? step.production.quantity : 0;
        const crew = step.production?.crew_id;
        return { ...step, production: { ...change.value, quantity, ...(crew ? { crew_id: crew } : {}) } };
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
      ...rescheduleStep(step, step.start_date, review.newDays, calendarOf(schedule, step)),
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

/** What the tasks of a plan name by id: two plans may give the same id to different things. */
type PlanReferences = Pick<ConstructionSchedule, 'calendars' | 'resources'>;
interface Named {
  id: string;
  name: string;
}

const namesOf = (list: readonly Named[] | undefined, used: ReadonlySet<string | undefined>): Named[] =>
  (list ?? []).flatMap(({ id, name }) => (used.has(id) ? [{ id, name }] : []));

export function tasksToClipboard(
  steps: readonly ScheduleStep[],
  ids: Ids,
  plan: PlanReferences = {}
): { tasks: string; text: string } {
  const copied = steps.filter((s) => ids.has(s.id));
  const calendars = namesOf(plan.calendars, new Set(copied.map((s) => s.calendar_id)));
  const resources = (plan.resources ?? []).filter((r) => copied.some((s) => usesResource(s, r.id)));
  const cell = (value: string | number) => String(value).replace(/\s+/g, ' ');
  return {
    tasks: JSON.stringify({ version: 1, steps: copied, calendars, resources: namesOf(resources, new Set(resources.map((r) => r.id))) }),
    text: copied
      .map((s) => [s.name, s.phase, s.start_date, lastDayOf(s), s.duration_days].map(cell).join('\t'))
      .join('\n')
  };
}

/** Id of an item of another plan in this one: the same id and name, or the same name. */
function translator(source: unknown, here: readonly Named[] | undefined): (id: string) => string {
  const names = new Map(
    (Array.isArray(source) ? source : []).map((item: Partial<Named> | null) => [item?.id, item?.name])
  );
  return (id) => {
    const name = names.get(id);
    // Without a name nothing says that it is another one.
    if (name === undefined || here?.some((h) => h.id === id && h.name === name)) return id;
    return here?.find((h) => h.name === name)?.id ?? `${id} (${name})`;
  };
}

/**
 * Tasks in `TASKS_MIME` text; empty when it is not ours. Their calendars and resources get the ids they
 * have in `plan`, and one that it lacks an id that is in no list, which `pasteSteps` takes away.
 */
export function tasksFromClipboard(raw: string, plan: PlanReferences = {}): ScheduleStep[] {
  try {
    const data = JSON.parse(raw) as { version?: unknown; steps?: unknown; calendars?: unknown; resources?: unknown } | null;
    if (data?.version !== 1 || !Array.isArray(data.steps)) return [];
    const calendar = translator(data.calendars, plan.calendars);
    const resource = translator(data.resources, plan.resources);
    return data.steps.filter(isValidScheduleStep).map((s) => ({
      ...s,
      ...(s.calendar_id ? { calendar_id: calendar(s.calendar_id) } : {}),
      ...(s.assignments
        ? { assignments: s.assignments.map((a) => ({ ...a, resource_id: resource(a.resource_id) })) }
        : {}),
      ...(s.production?.crew_id ? { production: { ...s.production, crew_id: resource(s.production.crew_id) } } : {})
    }));
  } catch {
    return [];
  }
}

/**
 * Adds copies after the last of `after`, or at the end. They keep the links among themselves. Links
 * to other tasks, progress, costs and 3D elements stay behind: an element built by two tasks would
 * have two dates, and a cost would be paid twice. So does what `plan` does not have: `incomplete` counts the tasks that lost something.
 */
export function pasteSteps(
  steps: readonly ScheduleStep[],
  copied: readonly ScheduleStep[],
  after: Ids,
  equipmentIds: Ids,
  baseline?: ScheduleBaseline,
  plan: PlanReferences = {}
): { steps: ScheduleStep[]; added: string[]; incomplete: number } {
  const used = usedStepIds(steps, baseline);
  const newIds = new Map<string, string>();
  let n = steps.length;
  for (const { id } of copied) {
    do n++;
    while (used.has(`T${n}`));
    newIds.set(id, `T${n}`);
  }
  const calendars = new Set(plan.calendars?.map((c) => c.id));
  const resources = new Set(plan.resources?.map((r) => r.id));
  let incomplete = 0;
  const copies = copied.map((source) => {
    const equipped = withKnownResources(source, (id) => resources.has(id));
    const copy: ScheduleStep = {
      ...equipped,
      id: newIds.get(source.id)!,
      ifc_guids: [],
      pset_filter: undefined,
      selection_set_id: undefined,
      ifc_classes: undefined,
      storey: undefined,
      cost_links: undefined,
      actual_cost: undefined,
      percent_complete: undefined,
      remaining_days: undefined,
      actual_start: undefined,
      actual_finish: undefined,
      leveling: undefined
    };
    const calendarGone = Boolean(copy.calendar_id && !calendars.has(copy.calendar_id));
    if (calendarGone) copy.calendar_id = undefined;
    if (calendarGone || equipped !== source) incomplete++;
    if (copy.install?.equipment_id && !equipmentIds.has(copy.install.equipment_id)) {
      copy.install = { ...copy.install, equipment_id: undefined };
    }
    const links = normalizeStepLinks(source).filter((l) => newIds.has(l.pred_id));
    // A copy keeps its date. Without links it does so alone; with them, only the delay holds it there.
    if (links.length > 0 && !source.actual_start) copy.leveling = source.leveling;
    return withStepLinks(copy, links.map((l) => ({ ...l, pred_id: newIds.get(l.pred_id)! })));
  });
  const last = steps.reduce((at, s, i) => (after.has(s.id) ? i + 1 : at), 0) || steps.length;
  return {
    steps: [...steps.slice(0, last), ...copies, ...steps.slice(last)],
    added: copies.map((s) => s.id),
    incomplete
  };
}
