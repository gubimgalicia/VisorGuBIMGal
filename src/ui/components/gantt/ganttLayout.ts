/**
 * Pure layout and edit math of the interactive Gantt chart: zoom scales, date ↔ pixel conversion,
 * calendar ticks and shading, row flattening, dependency routing, and drag previews.
 * No DOM and no SolidJS, so it runs under plain Node (`test/t191-gantt-layout-bridge-test.mjs`).
 */
import { intlTag } from '../../../shared/i18n/format';
import { buildWbsTree, type WbsGroup, type WbsStepNode } from '../../../domain/schedule4d/wbs';
import type { WbsPlace } from '../../../domain/schedule4d/wbsMove';
import { calendarOf, sameWorkingDays, type PlanCalendars } from '../../../domain/schedule4d/calendar';
import type { GanttPlannerToHostMsg } from '../../../domain/schedule4d/ganttBridge';
import { productionAfterResize } from '../../../domain/schedule4d/quantityDuration';
import {
  addDaysIso,
  diffDaysIso,
  formatIsoDateUtc,
  parseIsoDateUtc,
  remainingDays,
  resolveScheduleDates
} from '../../../domain/schedule4d/schedule';
import { limitAsDeadline } from '../../../domain/schedule4d/tracking';
import type { StepInstallSpec } from '../../../domain/schedule4d/constructabilityTypes';
import {
  isValidIsoDate,
  normalizeStepLinks,
  type ConstructionSchedule,
  type ScheduleBaseline,
  type LinkType,
  type ScheduleStep,
  type StepDependency,
  type StepPsetFilter,
  type WorkCalendar
} from '../../../domain/schedule4d/types';

const MS_PER_DAY = 86_400_000;

export const ROW_HEIGHT = 32;
export const HEADER_HEIGHT = 48;
export const BAR_HEIGHT = 16;
/** Half the width of a milestone diamond. */
export const MILESTONE_HALF = 8;

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** Whole days since 1970-01-01 (UTC). */
export function dayNumber(iso: string): number {
  return Math.round(parseIsoDateUtc(iso) / MS_PER_DAY);
}

export function isoFromDayNumber(day: number): string {
  return formatIsoDateUtc(day * MS_PER_DAY);
}

/**
 * A valid date with a sensible year. A date field reports years such as 0002 while the user is
 * still typing 2027; those must not reach the schedule.
 */
export function isPlausibleDate(raw: unknown): raw is string {
  if (!isValidIsoDate(raw)) return false;
  const year = Number(raw.slice(0, 4));
  return year >= 1900 && year <= 2200;
}

// ---------------------------------------------------------------------------
// Working calendar
// ---------------------------------------------------------------------------

const DEFAULT_WORKDAYS: readonly number[] = [1, 2, 3, 4, 5];
/** Stops the search for a working day when the holidays leave none. */
const MAX_DAY_SCAN = 36_600;

function weekday(day: number): number {
  return (((day + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}

function workdayTest(calendar: WorkCalendar | undefined): ((day: number) => boolean) | null {
  if (calendar?.mode !== 'workdays') return null;
  const week = new Set(calendar.workdays?.length ? calendar.workdays : DEFAULT_WORKDAYS);
  const holidays = new Set((calendar.holidays ?? []).map(dayNumber));
  return (day) => week.has(weekday(day)) && !holidays.has(day);
}

/** The date itself, or the next working day when the calendar counts working days. */
export function snapToWorkingDay(iso: string, calendar?: WorkCalendar): string {
  const works = workdayTest(calendar);
  if (!works) return iso;
  const from = dayNumber(iso);
  for (let i = 0; i < MAX_DAY_SCAN; i++) if (works(from + i)) return isoFromDayNumber(from + i);
  return iso;
}

/** Exclusive end date after `days` schedule days (calendar or working days) from `startIso`. */
export function addScheduleDays(startIso: string, days: number, calendar?: WorkCalendar): string {
  const works = workdayTest(calendar);
  if (!works || days <= 0) return addDaysIso(startIso, days);
  let day = dayNumber(startIso);
  let left = Math.round(days);
  for (let i = 0; left > 0 && i < MAX_DAY_SCAN; i++, day++) if (works(day)) left--;
  return isoFromDayNumber(day);
}

/** Signed schedule days in `[from, to)`: calendar days, or only working days. */
export function countScheduleDays(fromIso: string, toIso: string, calendar?: WorkCalendar): number {
  const works = workdayTest(calendar);
  if (!works) return diffDaysIso(fromIso, toIso);
  const a = dayNumber(fromIso);
  const b = dayNumber(toIso);
  let count = 0;
  for (let day = Math.min(a, b); day < Math.max(a, b); day++) if (works(day)) count++;
  return a <= b ? count : -count;
}

// ---------------------------------------------------------------------------
// Zoom and scale
// ---------------------------------------------------------------------------

export type GanttZoom = 'day' | 'week' | 'month' | 'quarter' | 'fit';
export const GANTT_ZOOMS: readonly GanttZoom[] = ['day', 'week', 'month', 'quarter', 'fit'];

const ZOOM_PX_PER_DAY: Record<Exclude<GanttZoom, 'fit'>, number> = {
  day: 32,
  week: 14,
  month: 4.5,
  quarter: 1.5
};
const ZOOM_PAD_DAYS: Record<GanttZoom, number> = { day: 7, week: 14, month: 31, quarter: 92, fit: 1 };
const MAX_FIT_PX_PER_DAY = 48;

export interface GanttScale {
  /** Day number at x = 0. */
  originDay: number;
  days: number;
  pxPerDay: number;
  width: number;
}

export interface GanttScaleInput {
  zoom: GanttZoom;
  minDate: string;
  maxDate: string;
  /** Extra dates that must be inside the range (the inspection date). */
  include?: readonly string[];
  viewportWidth: number;
}

export function createGanttScale(input: GanttScaleInput): GanttScale {
  let from = dayNumber(input.minDate);
  let to = Math.max(from + 1, dayNumber(input.maxDate));
  for (const iso of input.include ?? []) {
    if (!isValidIsoDate(iso)) continue;
    const day = dayNumber(iso);
    from = Math.min(from, day);
    to = Math.max(to, day + 1);
  }
  const pad = ZOOM_PAD_DAYS[input.zoom];
  from -= pad;
  to += pad;
  const viewport = Math.max(1, input.viewportWidth);
  const pxPerDay =
    input.zoom === 'fit'
      ? Math.min(MAX_FIT_PX_PER_DAY, viewport / (to - from))
      : ZOOM_PX_PER_DAY[input.zoom];
  // The chart always fills the viewport, even for a short schedule. The tolerance keeps a rounding
  // error in viewport / (viewport / days) from adding a day that would show a scroll bar in "fit".
  const days = Math.max(to - from, Math.ceil(viewport / pxPerDay - 1e-6));
  return { originDay: from, days, pxPerDay, width: days * pxPerDay };
}

export function sameScale(a: GanttScale, b: GanttScale): boolean {
  return a.originDay === b.originDay && a.days === b.days && a.pxPerDay === b.pxPerDay;
}

/** x of the start of a day. */
export function dateToPx(scale: GanttScale, iso: string): number {
  return (dayNumber(iso) - scale.originDay) * scale.pxPerDay;
}

/** x of the middle of a day: where the inspection-date and today lines are drawn. */
export function dateCenterPx(scale: GanttScale, iso: string): number {
  return dateToPx(scale, iso) + scale.pxPerDay / 2;
}

/** The day whose column contains `x`, kept inside the chart. */
export function pxToDate(scale: GanttScale, x: number): string {
  // The nudge keeps x = dateToPx(d) on day d despite floating-point division.
  const index = Math.floor(x / scale.pxPerDay + 1e-6);
  return isoFromDayNumber(scale.originDay + Math.max(0, Math.min(scale.days - 1, index)));
}

export function pxToDeltaDays(scale: GanttScale, dx: number): number {
  return Math.round(dx / scale.pxPerDay) || 0;
}

// ---------------------------------------------------------------------------
// Calendar ticks and shading
// ---------------------------------------------------------------------------

export type TickUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';

export interface GanttTick {
  x: number;
  width: number;
  date: string;
  /** Empty when the text does not fit. */
  label: string;
}

export interface GanttTicks {
  majorUnit: TickUnit;
  minorUnit: TickUnit;
  major: GanttTick[];
  minor: GanttTick[];
}

export function tickUnits(pxPerDay: number): { major: TickUnit; minor: TickUnit } {
  if (pxPerDay >= 22) return { major: 'month', minor: 'day' };
  if (pxPerDay >= 8) return { major: 'month', minor: 'week' };
  if (pxPerDay >= 3) return { major: 'year', minor: 'month' };
  if (pxPerDay >= 0.15) return { major: 'year', minor: 'quarter' };
  return { major: 'year', minor: 'year' };
}

const utcDay = (year: number, month: number): number => Date.UTC(year, month, 1) / MS_PER_DAY;

/** First day of the period that contains `day`, `offset` periods later. */
function periodStart(day: number, unit: TickUnit, offset = 0): number {
  if (unit === 'day') return day + offset;
  if (unit === 'week') return day - ((weekday(day) + 6) % 7) + offset * 7;
  const date = new Date(day * MS_PER_DAY);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  if (unit === 'month') return utcDay(year, month + offset);
  if (unit === 'quarter') return utcDay(year, month - (month % 3) + offset * 3);
  return utcDay(year + offset, 0);
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();
function formatDay(day: number, locale: string, id: string, options: Intl.DateTimeFormatOptions): string {
  const key = `${locale}|${id}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(intlTag(locale), { ...options, timeZone: 'UTC' });
    formatterCache.set(key, formatter);
  }
  return formatter.format(day * MS_PER_DAY);
}

function tickLabel(day: number, unit: TickUnit, major: boolean, locale: string): string {
  if (unit === 'day' || unit === 'week') return String(new Date(day * MS_PER_DAY).getUTCDate());
  if (unit === 'year') return String(new Date(day * MS_PER_DAY).getUTCFullYear());
  if (unit === 'month') {
    return major
      ? formatDay(day, locale, 'month-year', { month: 'long', year: 'numeric' })
      : formatDay(day, locale, 'month', { month: 'short' });
  }
  // "Q1" is "T1" in Spanish and Galician; a month range needs no translation.
  const last = periodStart(day, 'month', 2);
  const month: Intl.DateTimeFormatOptions = { month: 'short' };
  return `${formatDay(day, locale, 'month', month)}–${formatDay(last, locale, 'month', month)}`;
}

function buildTier(
  scale: GanttScale,
  unit: TickUnit,
  major: boolean,
  locale: string,
  fromDay: number,
  toDay: number
): GanttTick[] {
  const ticks: GanttTick[] = [];
  let day = periodStart(fromDay, unit);
  while (day < toDay) {
    const next = periodStart(day, unit, 1);
    // The first and last periods are cut at the edges of the chart.
    const start = Math.max(day, scale.originDay);
    const end = Math.min(next, scale.originDay + scale.days);
    if (end > start) {
      const width = (end - start) * scale.pxPerDay;
      const label = tickLabel(day, unit, major, locale);
      ticks.push({
        x: (start - scale.originDay) * scale.pxPerDay,
        width,
        date: isoFromDayNumber(start),
        label: label.length * 6.5 + 4 <= width ? label : ''
      });
    }
    day = next;
  }
  return ticks;
}

function windowDays(scale: GanttScale, fromPx: number, toPx: number): [number, number] {
  const from = Math.max(0, Math.floor(fromPx / scale.pxPerDay));
  const to = Math.min(scale.days, Math.ceil(toPx / scale.pxPerDay));
  return [scale.originDay + from, scale.originDay + to];
}

/** Two rows of calendar ticks for the visible part of the chart. */
export function buildTicks(
  scale: GanttScale,
  locale: string,
  fromPx = 0,
  toPx = scale.width
): GanttTicks {
  const units = tickUnits(scale.pxPerDay);
  const [from, to] = windowDays(scale, fromPx, toPx);
  return {
    majorUnit: units.major,
    minorUnit: units.minor,
    major: buildTier(scale, units.major, true, locale, from, to),
    minor: buildTier(scale, units.minor, false, locale, from, to)
  };
}

export interface ShadeRange {
  kind: 'weekend' | 'holiday';
  x: number;
  width: number;
  /** First day of the range. */
  date: string;
}

/**
 * Non-working days as merged ranges. Weekly rest days follow the working calendar (Saturday and
 * Sunday when it counts calendar days). Below 3 px per day only holidays are worth drawing.
 */
export function buildShading(
  scale: GanttScale,
  calendar?: WorkCalendar,
  fromPx = 0,
  toPx = scale.width
): ShadeRange[] {
  const week = new Set(
    calendar?.mode === 'workdays' && calendar.workdays?.length ? calendar.workdays : DEFAULT_WORKDAYS
  );
  const holidays = new Set((calendar?.holidays ?? []).map(dayNumber));
  const showWeekends = scale.pxPerDay >= 3;
  if (!showWeekends && holidays.size === 0) return [];
  const [from, to] = windowDays(scale, fromPx, toPx);
  const ranges: ShadeRange[] = [];
  let previousDay = NaN;
  for (let day = from; day < to; day++) {
    const kind = holidays.has(day) ? 'holiday' : showWeekends && !week.has(weekday(day)) ? 'weekend' : null;
    if (!kind) continue;
    const last = ranges[ranges.length - 1];
    if (last && last.kind === kind && previousDay === day - 1) last.width += scale.pxPerDay;
    else {
      ranges.push({
        kind,
        x: (day - scale.originDay) * scale.pxPerDay,
        width: scale.pxPerDay,
        date: isoFromDayNumber(day)
      });
    }
    previousDay = day;
  }
  return ranges;
}

/**
 * Shading of the row of a task with other working days than the project; null when they are the
 * same and that of the chart is right. Empty when the task works every day.
 */
export function buildRowShading(
  scale: GanttScale,
  plan: PlanCalendars,
  step: ScheduleStep,
  fromPx = 0,
  toPx = scale.width
): ShadeRange[] | null {
  const own = calendarOf(plan, step);
  if (sameWorkingDays(own, plan.calendar)) return null;
  return own?.mode === 'workdays' ? buildShading(scale, own, fromPx, toPx) : [];
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

export interface GanttPhaseRow {
  kind: 'phase';
  key: string;
  index: number;
  /** Path of the group in the work breakdown structure; empty for steps without a phase. */
  phase: string;
  /** Last part of the path. */
  name: string;
  /** 1 for the top level. */
  level: number;
  /** Outline number, e.g. `1.2`. */
  code: string;
  collapsed: boolean;
  /** Every task inside, at any depth. */
  stepIds: string[];
  start_date: string;
  end_date: string;
}

export interface GanttTaskRow {
  kind: 'task';
  key: string;
  index: number;
  /** Level of its group. */
  level: number;
  code: string;
  step: ScheduleStep;
}

export type GanttRow = GanttPhaseRow | GanttTaskRow;

/** Which tasks to draw and in what order; outline numbers and group totals stay those of the plan. */
export interface GanttRowView {
  /** Only these tasks, and the groups that hold one of them. */
  visible?: ReadonlySet<string>;
  /** Order of the tasks inside each group, before its subgroups. */
  compare?: (a: ScheduleStep, b: ScheduleStep) => number;
}

/** Groups in order of first appearance, each followed by its contents unless it is collapsed. */
export function flattenRows(
  steps: readonly ScheduleStep[],
  collapsed: ReadonlySet<string>,
  { visible, compare }: GanttRowView = {}
): GanttRow[] {
  const rows: GanttRow[] = [];
  const add = (group: WbsGroup) => {
    const { path, name, level, code, steps: inside } = group;
    if (visible && !inside.some((s) => visible.has(s.id))) return;
    const isCollapsed = collapsed.has(path);
    // ISO dates sort as text.
    rows.push({
      kind: 'phase',
      key: `p:${path}`,
      index: rows.length,
      phase: path,
      name,
      level,
      code,
      collapsed: isCollapsed,
      stepIds: inside.map((s) => s.id),
      start_date: inside.reduce((min, s) => (s.start_date < min ? s.start_date : min), inside[0].start_date),
      end_date: inside.reduce((max, s) => (s.end_date > max ? s.end_date : max), inside[0].end_date)
    });
    if (isCollapsed) return;
    const children = compare
      ? [
          ...group.children
            .filter((n): n is WbsStepNode => n.kind === 'step')
            .sort((a, b) => compare(a.step, b.step)),
          ...group.children.filter((n) => n.kind === 'group')
        ]
      : group.children;
    for (const node of children) {
      if (node.kind === 'group') add(node);
      else {
        const { step } = node;
        if (visible && !visible.has(step.id)) continue;
        rows.push({ kind: 'task', key: `t:${step.id}`, index: rows.length, level, code: node.code, step });
      }
    }
  };
  for (const group of buildWbsTree(steps)) add(group);
  return rows;
}

/** Where a dragged row would land, and where to draw it: a line above row `line`, or inside a group. */
export interface RowDrop {
  place: WbsPlace;
  line: number;
  level: number;
}

/** `position` is in rows from the top: its half of a row decides between before and after. */
export function rowDropAt(rows: readonly GanttRow[], position: number): RowDrop | null {
  if (rows.length === 0) return null;
  const index = Math.floor(Math.max(0, position));
  const row = rows[index];
  if (!row) return { place: { at: 'end', path: null }, line: rows.length, level: 1 };
  const upper = position - index < 0.5;
  if (row.kind === 'task') {
    return {
      place: { at: upper ? 'before' : 'after', stepId: row.step.id },
      line: index + (upper ? 0 : 1),
      level: row.level + 1
    };
  }
  if (upper) return { place: { at: 'before', path: row.phase }, line: index, level: row.level };
  return { place: { at: row.collapsed ? 'end' : 'start', path: row.phase }, line: index + 1, level: row.level + 1 };
}

export interface BarBox {
  x: number;
  width: number;
  milestone: boolean;
}

export function barBox(
  scale: GanttScale,
  item: Pick<ScheduleStep, 'start_date' | 'end_date'> & { duration_days?: number }
): BarBox {
  const x = dateToPx(scale, item.start_date);
  if (item.duration_days === 0) {
    return { x: x - MILESTONE_HALF, width: MILESTONE_HALF * 2, milestone: true };
  }
  return { x, width: Math.max(3, dateToPx(scale, item.end_date) - x), milestone: false };
}

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export type LinkSide = 'start' | 'end';

export function linkSides(type: LinkType): { from: LinkSide; to: LinkSide } {
  return {
    from: type === 'FS' || type === 'FF' ? 'end' : 'start',
    to: type === 'FS' || type === 'SS' ? 'start' : 'end'
  };
}

/** Link type drawn by dragging from one side of the predecessor to one side of the successor. */
export function linkTypeFromSides(from: LinkSide, to: LinkSide): LinkType {
  if (from === 'end') return to === 'start' ? 'FS' : 'FF';
  return to === 'start' ? 'SS' : 'SF';
}

export interface LinkRoute {
  points: Array<[number, number]>;
  /** SVG path of the line. */
  d: string;
  /** SVG path of the arrow head, at the successor. */
  arrow: string;
}

const LINK_STUB = 10;

/**
 * Right-angled route between two bar ends. It leaves and enters each bar outwards; when one
 * vertical segment cannot do both, it crosses along the boundary next to the predecessor row.
 */
export function routeLink(
  from: { x: number; y: number },
  to: { x: number; y: number },
  type: LinkType
): LinkRoute {
  const sides = linkSides(type);
  const outFrom = sides.from === 'end' ? 1 : -1;
  const outTo = sides.to === 'end' ? 1 : -1;
  const a = from.x + outFrom * LINK_STUB;
  const b = to.x + outTo * LINK_STUB;

  let points: Array<[number, number]>;
  const single =
    outFrom === outTo
      ? outFrom > 0
        ? Math.max(a, b)
        : Math.min(a, b)
      : (outFrom > 0 ? a <= b : a >= b)
        ? a
        : null;
  if (single !== null) {
    points = [[from.x, from.y], [single, from.y], [single, to.y], [to.x, to.y]];
  } else {
    const middle = from.y + (to.y >= from.y ? ROW_HEIGHT / 2 : -ROW_HEIGHT / 2);
    points = [[from.x, from.y], [a, from.y], [a, middle], [b, middle], [b, to.y], [to.x, to.y]];
  }
  const n = (v: number) => Math.round(v * 100) / 100;
  const tail = to.x + outTo * 6;
  return {
    points,
    d: points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${n(x)} ${n(y)}`).join(' '),
    arrow: `M${n(to.x)} ${n(to.y)} L${n(tail)} ${n(to.y - 4)} L${n(tail)} ${n(to.y + 4)} Z`
  };
}

export interface GanttLinkShape extends LinkRoute {
  key: string;
  predId: string;
  targetId: string;
  type: LinkType;
  lag_days: number;
  /** Rows the line spans, to skip links outside the viewport. */
  topIndex: number;
  bottomIndex: number;
}

/** Routes every link whose two tasks have a visible row (a collapsed phase hides its links). */
export function buildLinkShapes(scale: GanttScale, rows: readonly GanttRow[]): GanttLinkShape[] {
  const byId = new Map<string, GanttTaskRow>();
  for (const row of rows) if (row.kind === 'task') byId.set(row.step.id, row);
  const anchor = (row: GanttTaskRow, side: LinkSide) => {
    const box = barBox(scale, row.step);
    return { x: side === 'end' ? box.x + box.width : box.x, y: (row.index + 0.5) * ROW_HEIGHT };
  };
  const shapes: GanttLinkShape[] = [];
  for (const target of byId.values()) {
    for (const link of normalizeStepLinks(target.step)) {
      const pred = byId.get(link.pred_id);
      if (!pred) continue;
      const sides = linkSides(link.type);
      shapes.push({
        ...routeLink(anchor(pred, sides.from), anchor(target, sides.to), link.type),
        key: `${link.pred_id}\n${link.type}\n${target.step.id}`,
        predId: link.pred_id,
        targetId: target.step.id,
        type: link.type,
        lag_days: link.lag_days,
        topIndex: Math.min(pred.index, target.index),
        bottomIndex: Math.max(pred.index, target.index)
      });
    }
  }
  return shapes;
}

/** The step itself and every step that depends on it: none of them can be its predecessor. */
export function dependentStepIds(steps: readonly ScheduleStep[], stepId: string): Set<string> {
  const successors = new Map<string, string[]>();
  for (const step of steps) {
    for (const link of normalizeStepLinks(step)) {
      const list = successors.get(link.pred_id);
      if (list) list.push(step.id);
      else successors.set(link.pred_id, [step.id]);
    }
  }
  const found = new Set([stepId]);
  for (const id of found) for (const next of successors.get(id) ?? []) found.add(next);
  return found;
}

export interface LinkDropTarget {
  stepId: string;
  side: LinkSide;
}

/** Task bar under a point while a connector is dragged; the nearer half decides the side. */
export function linkDropTargetAt(
  scale: GanttScale,
  rows: readonly GanttRow[],
  x: number,
  y: number,
  slack = 16
): LinkDropTarget | null {
  const row = rows[Math.floor(y / ROW_HEIGHT)];
  if (!row || row.kind !== 'task') return null;
  const box = barBox(scale, row.step);
  if (x < box.x - slack || x > box.x + box.width + slack) return null;
  return { stepId: row.step.id, side: x < box.x + box.width / 2 ? 'start' : 'end' };
}

/** Sets the typed links of a step and keeps the legacy `depends_on` / `lag_days` in step with them. */
export function withStepLinks(step: ScheduleStep, links: readonly StepDependency[]): ScheduleStep {
  const clean = normalizeStepLinks({ ...step, links: [...links] });
  return {
    ...step,
    links: clean,
    depends_on: [...new Set(clean.map((l) => l.pred_id))],
    lag_days: clean[0]?.lag_days ?? 0
  };
}

const sameLink = (a: StepDependency, predId: string, type: LinkType) => a.pred_id === predId && a.type === type;

/**
 * Command that adds a link. The store's `add-step-link` replaces every link from the same
 * predecessor, so a second link type between two tasks (SS + FF) goes through `upsert-step`.
 */
export function addLinkCommand(target: ScheduleStep, link: StepDependency): GanttPlannerToHostMsg {
  const links = normalizeStepLinks(target);
  if (links.some((l) => l.pred_id === link.pred_id && l.type !== link.type)) {
    return { kind: 'upsert-step', step: withStepLinks(target, [...links, link]) };
  }
  return { kind: 'add-step-link', targetStepId: target.id, link };
}

export function replaceLinkCommand(
  target: ScheduleStep,
  previous: Pick<StepDependency, 'pred_id' | 'type'>,
  next: StepDependency
): GanttPlannerToHostMsg {
  const links = normalizeStepLinks(target).map((l) =>
    sameLink(l, previous.pred_id, previous.type) ? next : l
  );
  return { kind: 'upsert-step', step: withStepLinks(target, links) };
}

export function removeLinkCommand(
  target: ScheduleStep,
  link: Pick<StepDependency, 'pred_id' | 'type'>
): GanttPlannerToHostMsg {
  const links = normalizeStepLinks(target);
  if (links.some((l) => l.pred_id === link.pred_id && l.type !== link.type)) {
    return {
      kind: 'upsert-step',
      step: withStepLinks(target, links.filter((l) => !sameLink(l, link.pred_id, link.type)))
    };
  }
  return { kind: 'remove-step-link', targetStepId: target.id, predId: link.pred_id };
}

// ---------------------------------------------------------------------------
// Moving and resizing
// ---------------------------------------------------------------------------

/** Start that the links alone give a linked step, without constraint or levelling; undefined when it has no links. */
export function linkedStart(schedule: ConstructionSchedule, stepId: string): string | undefined {
  const step = schedule.steps.find((s) => s.id === stepId);
  if (!step) return undefined;
  const ids = new Set(schedule.steps.map((s) => s.id));
  if (!normalizeStepLinks(step).some((l) => ids.has(l.pred_id))) return undefined;
  const steps = schedule.steps.map((s) => (s === step ? { ...s, constraint: undefined, leveling: undefined } : s));
  return resolveScheduleDates({ ...schedule, steps }).schedule.steps.find((s) => s.id === stepId)?.start_date;
}

/** A mandatory date holds even before the predecessors; anything else waits for them. */
function clampToLinks(step: ScheduleStep, startIso: string, linkStart: string | undefined): string {
  const mandatory = step.constraint?.type === 'MSO' || step.constraint?.type === 'MFO';
  return linkStart && !mandatory && startIso < linkStart ? linkStart : startIso;
}

/**
 * Stated days left of a task whose duration changes: longer work has more left. Not limited to one
 * day here, or shortening the task and undoing it by hand would not give the same days back.
 */
export function remainingAfterResize(step: ScheduleStep, durationDays: number): Pick<ScheduleStep, 'remaining_days'> {
  return step.remaining_days === undefined
    ? {}
    : { remaining_days: step.remaining_days + durationDays - step.duration_days };
}

/**
 * Gives a step a new start and duration. The links and their lags never change: a linked step is
 * held at its new start by a "start no earlier than" constraint, and a constraint that already sets
 * the date moves with it. `linkStart` (see `linkedStart`) is the earliest the links allow; a step
 * put back there loses the constraint. A new start ends a levelling delay: the user has decided.
 * `calendar` is that of the task (`calendarOf`). Returns the same object when nothing changes.
 */
export function rescheduleStep(
  step: ScheduleStep,
  startIso: string,
  durationDays: number,
  calendar?: WorkCalendar,
  linkStart?: string
): ScheduleStep {
  const duration = Math.max(0, Math.round(durationDays));
  if (step.actual_start) {
    // What has happened does not move: only the length of unfinished work can change.
    if (step.actual_finish || duration === step.duration_days) return step;
    const span = countScheduleDays(step.start_date, step.end_date, calendar);
    const days = Math.max(1, span + duration - step.duration_days);
    return {
      ...step,
      duration_days: duration,
      ...productionAfterResize(step.production, duration),
      ...remainingAfterResize(step, duration),
      end_date: addScheduleDays(step.start_date, days, calendar)
    };
  }
  const start = clampToLinks(step, startIso, linkStart);
  if (start === step.start_date && duration === step.duration_days) return step;
  const moved: ScheduleStep = {
    ...step,
    start_date: start,
    duration_days: duration,
    ...(duration === step.duration_days ? {} : productionAfterResize(step.production, duration)),
    end_date: addScheduleDays(start, duration, calendar)
  };
  if (start === step.start_date) return moved;
  if (moved.leveling) delete moved.leveling;
  const type = step.constraint?.type;
  if (type === 'MSO') return { ...moved, constraint: { type, date: start } };
  if (type === 'MFO' || type === 'FNET') {
    const lastDay = duration === 0 ? start : addDaysIso(moved.end_date, -1);
    return { ...moved, constraint: { type, date: lastDay } };
  }
  const linked = normalizeStepLinks(step).length > 0;
  if (linked && start === linkStart) {
    return type === 'SNET' ? { ...moved, constraint: undefined } : moved;
  }
  if (!linked && type !== 'SNET') return moved;
  return {
    ...moved,
    constraint: { type: 'SNET', date: start },
    ...limitAsDeadline(step, duration, calendar)
  };
}

export type BarDragMode = 'move' | 'resize-start' | 'resize-end';

/**
 * Applies the dates of a dragged bar. Dragging the finish moves a constraint on it too: otherwise
 * the old date would hold the finish and push the start back. An FNET that the links already meet
 * holds nothing, and stays. In a task under way the percentage also takes its part of the new days,
 * so the days left are stated when it would not give all of them.
 */
export function applyBarDrag(
  step: ScheduleStep,
  mode: BarDragMode,
  startIso: string,
  durationDays: number,
  calendar?: WorkCalendar,
  linkStart?: string
): ScheduleStep {
  const next = rescheduleStep(step, startIso, durationDays, calendar, linkStart);
  if (next !== step && mode === 'resize-end' && next.actual_start) {
    const left = Math.max(1, remainingDays(step) + next.duration_days - step.duration_days);
    return remainingDays(next) === left ? next : { ...next, remaining_days: left };
  }
  const type = next.constraint?.type;
  if (next === step || mode !== 'resize-end' || next.actual_start || (type !== 'MFO' && type !== 'FNET')) return next;
  const lastDay = addDaysIso(next.end_date, -1);
  // With FF or SF links the start would follow the new finish, so there the date has to hold it.
  const startLinked = step.start_date === linkStart && normalizeStepLinks(step).every((l) => l.type === 'FS' || l.type === 'SS');
  if (type === 'FNET' && startLinked && next.constraint!.date <= lastDay) return next;
  return { ...next, constraint: { type, date: lastDay } };
}

/**
 * A dragged step with the dates the schedule gives it once saved. They may differ from those under
 * the pointer: an FF or SF link ties the finish, so a longer task starts earlier, and a task under
 * way ends by the work its percentage leaves.
 */
export function savedStepDates(schedule: ConstructionSchedule, dragged: ScheduleStep): ScheduleStep {
  const steps = schedule.steps.map((s) => (s.id === dragged.id ? dragged : s));
  const saved = resolveScheduleDates({ ...schedule, steps }).schedule.steps.find((s) => s.id === dragged.id);
  return saved ? { ...dragged, start_date: saved.start_date, end_date: saved.end_date } : dragged;
}

/** The step as it would be after dragging its bar or one of its edges by `deltaDays`. */
export function previewBarDrag(
  step: ScheduleStep,
  mode: BarDragMode,
  deltaDays: number,
  calendar?: WorkCalendar,
  linkStart?: string
): ScheduleStep {
  if (deltaDays === 0 || (step.actual_start && mode !== 'resize-end')) return step;
  if (mode === 'move') {
    const start = snapToWorkingDay(addDaysIso(step.start_date, deltaDays), calendar);
    return rescheduleStep(step, start, step.duration_days, calendar, linkStart);
  }
  if (step.duration_days === 0) return step; // a milestone has no edges
  if (mode === 'resize-end') {
    const end = addDaysIso(step.end_date, deltaDays);
    // A started task ends by its forecast, not its planned duration: apply the difference.
    const days = Math.max(
      1,
      step.actual_start
        ? step.duration_days +
            countScheduleDays(step.start_date, end, calendar) -
            countScheduleDays(step.start_date, step.end_date, calendar)
        : countScheduleDays(step.start_date, end, calendar)
    );
    return applyBarDrag(step, mode, step.start_date, days, calendar, linkStart);
  }
  let start = clampToLinks(
    step,
    snapToWorkingDay(addDaysIso(step.start_date, deltaDays), calendar),
    linkStart
  );
  let days = countScheduleDays(start, step.end_date, calendar);
  if (days < 1) {
    // Dragged past the finish: keep the last schedule day of the task.
    start = step.end_date;
    for (let i = 0; i < MAX_DAY_SCAN && countScheduleDays(start, step.end_date, calendar) < 1; i++) {
      start = addDaysIso(start, -1);
    }
    days = 1;
  }
  return rescheduleStep(step, start, days, calendar, linkStart);
}

// ---------------------------------------------------------------------------
// Task form helpers
// ---------------------------------------------------------------------------

/** Ids that a new task cannot take: a deleted task keeps its dates in the baseline. */
export function usedStepIds(steps: readonly ScheduleStep[], baseline?: ScheduleBaseline): Set<string> {
  return new Set([...steps.map((s) => s.id), ...Object.keys(baseline?.steps ?? {})]);
}

/** The installation data of a task with the fields of the form replaced; the others stay. */
export function mergeInstall(
  current: StepInstallSpec | undefined,
  form: Omit<StepInstallSpec, 'approach_distance_m' | 'clearance_m'>
): StepInstallSpec | undefined {
  const { approach_distance_m, clearance_m } = current ?? {};
  const merged: StepInstallSpec = {
    ...form,
    ...(approach_distance_m !== undefined ? { approach_distance_m } : {}),
    ...(clearance_m !== undefined ? { clearance_m } : {})
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

export function newStepId(steps: readonly ScheduleStep[], baseline?: ScheduleBaseline): string {
  const used = usedStepIds(steps, baseline);
  let n = steps.length + 1;
  while (used.has(`T${n}`)) n++;
  return `T${n}`;
}

/** `Prop=value`, or `Pset.Prop=value` when the filter names a property set. */
export function formatPsetFilter(filter: StepPsetFilter | undefined): string {
  if (!filter?.property) return '';
  const value = filter.value ? `=${filter.value}` : '';
  return `${filter.pset ? `${filter.pset}.` : ''}${filter.property}${value}`;
}

/**
 * Reads `formatPsetFilter` text. Property names may contain dots, so the part before a dot is a
 * property set only when it is `knownPset` or has a standard `Pset_` / `Qto_` prefix.
 */
export function parsePsetFilter(raw: string, knownPset?: string): StepPsetFilter | undefined {
  const equals = raw.indexOf('=');
  const left = (equals < 0 ? raw : raw.slice(0, equals)).trim();
  const value = equals < 0 ? '' : raw.slice(equals + 1).trim();
  if (!left) return undefined;
  const pset =
    knownPset && left.startsWith(`${knownPset}.`) ? knownPset : left.match(/^((?:Pset|Qto)_[^.]+)\./i)?.[1];
  const property = pset ? left.slice(pset.length + 1).trim() : left;
  if (!property) return undefined;
  return pset ? { pset, property, value } : { property, value };
}
