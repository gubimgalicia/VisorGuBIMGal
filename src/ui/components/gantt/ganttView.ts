/**
 * What the Gantt table shows: which tasks, in what order and with which columns. Nothing here
 * changes the schedule. No DOM and no SolidJS (`test/t199-gantt-view-test.mjs`).
 */
import { calendarOf } from '../../../domain/schedule4d/calendar';
import { frozenCost, type PlanCosts } from '../../../domain/schedule4d/earnedValue';
import { demandOf } from '../../../domain/schedule4d/resources';
import { addDaysIso } from '../../../domain/schedule4d/schedule';
import { finishVariance, lastDayOf } from '../../../domain/schedule4d/tracking';
import {
  normalizeStepLinks,
  type ConstructionSchedule,
  type CpmStepMetrics,
  type ScheduleStep
} from '../../../domain/schedule4d/types';
import { buildWbsTree, type WbsNode } from '../../../domain/schedule4d/wbs';

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

export type GanttColumnId =
  | 'start' | 'finish' | 'duration' | 'percent' | 'variance' | 'float' | 'count'
  | 'calendar' | 'resources' | 'predecessors' | 'actualStart' | 'actualFinish' | 'baselineFinish' | 'deadline'
  | 'cost' | 'earned' | 'actualCost';

/** Every column in the order it is drawn, with its width in pixels. */
export const GANTT_COLUMNS: ReadonlyArray<{ id: GanttColumnId; width: number }> = [
  { id: 'start', width: 116 },
  { id: 'finish', width: 92 },
  { id: 'duration', width: 60 },
  { id: 'percent', width: 58 },
  { id: 'variance', width: 60 },
  { id: 'float', width: 60 },
  { id: 'calendar', width: 120 },
  { id: 'resources', width: 150 },
  { id: 'predecessors', width: 110 },
  { id: 'actualStart', width: 116 },
  { id: 'actualFinish', width: 116 },
  { id: 'baselineFinish', width: 92 },
  { id: 'deadline', width: 92 },
  { id: 'cost', width: 108 },
  { id: 'earned', width: 108 },
  { id: 'actualCost', width: 108 },
  { id: 'count', width: 48 }
];

export const DEFAULT_COLUMNS: readonly GanttColumnId[] = ['start', 'duration', 'percent', 'variance', 'float', 'cost', 'count'];

/** The task name takes what the other columns leave, and starts at this width. */
export const NAME_COLUMN_WIDTH = 220;

export const columnWidth = (id: GanttColumnId): number => GANTT_COLUMNS.find((c) => c.id === id)!.width;

/** Known columns in drawing order, whatever order or leftovers a saved list has. */
export function cleanColumns(raw: unknown): GanttColumnId[] {
  if (!Array.isArray(raw)) return [...DEFAULT_COLUMNS];
  return GANTT_COLUMNS.filter((c) => raw.includes(c.id)).map((c) => c.id);
}

/** What the plan has, besides its tasks. */
export interface ColumnData {
  baseline: boolean;
  /** The budget is open, with items in the plan. */
  costs: boolean;
  /** The active baseline has costs. */
  frozenCosts: boolean;
  /** Somebody wrote what a task has cost. */
  actualCosts: boolean;
}

/** Columns of the baseline or the budget say nothing until there is one. */
export function columnHasData(id: GanttColumnId, data: ColumnData): boolean {
  if (id === 'variance' || id === 'baselineFinish') return data.baseline;
  if (id === 'cost') return data.costs;
  if (id === 'earned') return data.frozenCosts;
  if (id === 'actualCost') return data.costs || data.frozenCosts || data.actualCosts;
  return true;
}

export function shownColumns(chosen: readonly GanttColumnId[], data: ColumnData): GanttColumnId[] {
  return cleanColumns(chosen).filter((id) => columnHasData(id, data));
}

/** Cost of the work done in a task, at the cost of the baseline. */
export function earnedOf(schedule: ConstructionSchedule, step: ScheduleStep): number | undefined {
  const cost = frozenCost(schedule.baseline, step.id);
  return cost === undefined ? undefined : (cost * (step.percent_complete ?? 0)) / 100;
}

// ---------------------------------------------------------------------------
// Filter
// ---------------------------------------------------------------------------

export type GanttStatusFilter = 'all' | 'not-started' | 'in-progress' | 'finished' | 'late';

export interface GanttFilter {
  text: string;
  status: GanttStatusFilter;
  criticalOnly: boolean;
  /** Only tasks without 3D elements. */
  unlinkedOnly: boolean;
  /** Only tasks that lack a resource on some day. */
  overloadedOnly: boolean;
  /** Look-ahead: work in the next weeks after the status date, or after today. 0 for all. */
  weeks: number;
}

export const NO_FILTER: GanttFilter = {
  text: '',
  status: 'all',
  criticalOnly: false,
  unlinkedOnly: false,
  overloadedOnly: false,
  weeks: 0
};

export function isFiltering(f: GanttFilter): boolean {
  return f.text.trim() !== '' || f.status !== 'all' || f.criticalOnly || f.unlinkedOnly || f.overloadedOnly || f.weeks > 0;
}

export interface GanttViewContext {
  schedule: ConstructionSchedule;
  cpmByStepId?: Record<string, CpmStepMetrics>;
  stepMatchCounts: Record<string, number>;
  costs?: PlanCosts | null;
  today: string;
  /** Resources that each task lacks (`overloadedSteps`). */
  overloaded?: ReadonlyMap<string, readonly string[]>;
}

/** What the task uses: "Cuadrilla ×2, Grúa ×1". Undefined when it uses nothing. */
export function resourcesText(
  schedule: ConstructionSchedule,
  step: ScheduleStep,
  format: (units: number) => string = String
): string | undefined {
  const names = new Map(schedule.resources?.map((r) => [r.id, r.name]));
  const parts = demandOf(schedule, step).map((d) => `${names.get(d.resource_id)} ×${format(d.units)}`);
  return parts.length > 0 ? parts.join(', ') : undefined;
}

/** Name of the task's own calendar; undefined when it follows that of the project. */
export const calendarName = (schedule: ConstructionSchedule, step: ScheduleStep): string | undefined =>
  schedule.calendars?.find((c) => c.id === step.calendar_id)?.name;

/** Text without case or accents: "hormigon" finds "Hormigón". */
const fold = (text: string): string =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Behind its baseline, unable to meet a date, or due to have started by the status date. */
export function isLate(step: ScheduleStep, ctx: GanttViewContext): boolean {
  const { baseline, status_date: status } = ctx.schedule;
  if ((finishVariance(step, baseline, calendarOf(ctx.schedule, step)) ?? 0) > 0) return true;
  if (step.actual_finish) return false;
  if ((ctx.cpmByStepId?.[step.id]?.totalFloatDays ?? 0) < 0) return true;
  return Boolean(status && !step.actual_start && step.start_date <= status);
}

function hasStatus(step: ScheduleStep, status: GanttStatusFilter, ctx: GanttViewContext): boolean {
  switch (status) {
    case 'not-started':
      return !step.actual_start;
    case 'in-progress':
      return Boolean(step.actual_start && !step.actual_finish);
    case 'finished':
      return Boolean(step.actual_finish);
    case 'late':
      return isLate(step, ctx);
    default:
      return true;
  }
}

/** Ids of the tasks that pass, or undefined when nothing is filtered. */
export function filterSteps(filter: GanttFilter, ctx: GanttViewContext): Set<string> | undefined {
  if (!isFiltering(filter)) return undefined;
  const words = fold(filter.text).split(/\s+/).filter(Boolean);
  const from = ctx.schedule.status_date ? addDaysIso(ctx.schedule.status_date, 1) : ctx.today;
  const to = addDaysIso(from, filter.weeks * 7);
  const passes = (step: ScheduleStep): boolean => {
    if (words.length > 0) {
      const text = fold(`${step.name} ${step.id} ${step.phase} ${step.notes ?? ''}`);
      if (!words.every((word) => text.includes(word))) return false;
    }
    if (!hasStatus(step, filter.status, ctx)) return false;
    if (filter.criticalOnly && !ctx.cpmByStepId?.[step.id]?.isCritical) return false;
    if (filter.unlinkedOnly && (ctx.stepMatchCounts[step.id] ?? 0) > 0) return false;
    if (filter.overloadedOnly && !ctx.overloaded?.has(step.id)) return false;
    // Unfinished work only, and a milestone on the first day counts.
    if (filter.weeks > 0) {
      if (step.actual_finish || step.start_date >= to || lastDayOf(step) < from) return false;
    }
    return true;
  };
  return new Set(ctx.schedule.steps.filter(passes).map((s) => s.id));
}

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

export type GanttSortKey = 'name' | Exclude<GanttColumnId, 'predecessors'>;

export interface GanttSort {
  key: GanttSortKey;
  descending: boolean;
}

/** Ascending, then descending, then the order of the schedule again. */
export function nextSort(current: GanttSort | null, key: GanttSortKey): GanttSort | null {
  if (current?.key !== key) return { key, descending: false };
  return current.descending ? null : { key, descending: true };
}

function sortValue(step: ScheduleStep, key: GanttSortKey, ctx: GanttViewContext): string | number | undefined {
  const { baseline } = ctx.schedule;
  const planned = baseline?.steps[step.id];
  switch (key) {
    case 'name':
      return step.name;
    case 'start':
      return step.start_date;
    case 'finish':
      return lastDayOf(step);
    case 'duration':
      return step.duration_days;
    case 'percent':
      return step.percent_complete ?? 0;
    case 'variance':
      return finishVariance(step, baseline, calendarOf(ctx.schedule, step));
    case 'float':
      return step.actual_finish ? undefined : ctx.cpmByStepId?.[step.id]?.totalFloatDays;
    case 'calendar':
      return calendarName(ctx.schedule, step);
    case 'resources':
      return resourcesText(ctx.schedule, step);
    case 'count':
      return ctx.stepMatchCounts[step.id] ?? 0;
    case 'actualStart':
      return step.actual_start;
    case 'actualFinish':
      return step.actual_finish;
    case 'baselineFinish':
      return planned && lastDayOf(planned);
    case 'deadline':
      return step.deadline;
    case 'cost':
      return ctx.costs?.byStep[step.id];
    case 'earned':
      return earnedOf(ctx.schedule, step);
    case 'actualCost':
      return step.actual_cost;
  }
}

/** Order of the tasks inside a group. Those without a value go last both ways. */
export function compareSteps(
  sort: GanttSort | null,
  ctx: GanttViewContext,
  locale?: string
): ((a: ScheduleStep, b: ScheduleStep) => number) | undefined {
  if (!sort) return undefined;
  const values = new Map(ctx.schedule.steps.map((s) => [s.id, sortValue(s, sort.key, ctx)]));
  const text = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const sign = sort.descending ? -1 : 1;
  return (a, b) => {
    const x = values.get(a.id);
    const y = values.get(b.id);
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    if (typeof x === 'number' && typeof y === 'number') return sign * (x - y);
    return sign * text.compare(String(x), String(y));
  };
}

// ---------------------------------------------------------------------------
// Predecessors
// ---------------------------------------------------------------------------

/** Outline number of every task, filtered or not. */
export function stepCodes(steps: readonly ScheduleStep[]): Map<string, string> {
  const codes = new Map<string, string>();
  const visit = (node: WbsNode) => {
    if (node.kind === 'step') codes.set(node.step.id, node.code);
    else node.children.forEach(visit);
  };
  buildWbsTree(steps).forEach(visit);
  return codes;
}

/** As planners write them: `1.2`, `1.3SS+2`. A plain finish-to-start link shows only its number. */
export function predecessorsText(step: ScheduleStep, codes: ReadonlyMap<string, string>): string {
  return normalizeStepLinks(step)
    .map((link) => {
      const code = codes.get(link.pred_id) ?? `?${link.pred_id}`;
      if (link.type === 'FS' && link.lag_days === 0) return code;
      const lag = link.lag_days === 0 ? '' : link.lag_days > 0 ? `+${link.lag_days}` : `−${-link.lag_days}`;
      return `${code}${link.type}${lag}`;
    })
    .join('; ');
}
