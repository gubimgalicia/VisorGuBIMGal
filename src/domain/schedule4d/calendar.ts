import { isValidIsoDate, type ConstructionSchedule, type ScheduleStep, type WorkCalendar } from './types';

const MS_PER_DAY = 86_400_000;
/** A century, as in `ganttLayout.ts`: stops the search when the holidays leave no working day. */
const MAX_SEARCH_DAYS = 36_600;

export const DEFAULT_WORKDAYS: readonly number[] = [1, 2, 3, 4, 5];

function parseUtcMs(iso: string): number {
  if (!isValidIsoDate(iso)) return Date.UTC(2026, 0, 1);
  return Date.parse(`${iso}T00:00:00Z`);
}

function formatUtcMs(utcMs: number): string {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addCalendarDaysMs(utcMs: number, days: number): number {
  return utcMs + Math.round(days) * MS_PER_DAY;
}

/** The calendars of a plan. */
export type PlanCalendars = Pick<ConstructionSchedule, 'calendar' | 'calendars'>;

/** The calendar of a task: its own, or the project one when it has none or it was deleted. */
export function calendarOf(
  plan: PlanCalendars,
  step: Pick<ScheduleStep, 'calendar_id'>
): WorkCalendar | undefined {
  if (!step.calendar_id) return plan.calendar;
  return plan.calendars?.find((c) => c.id === step.calendar_id) ?? plan.calendar;
}

/** The calendar that a task had in the baseline. Older ones did not keep it, and then it is the one of now. */
export function baselineCalendarOf(
  plan: PlanCalendars & Pick<ConstructionSchedule, 'baseline'>,
  id: string,
  step: Pick<ScheduleStep, 'calendar_id'> | undefined
): WorkCalendar | undefined {
  const { work, steps } = plan.baseline ?? {};
  if (work) return calendarOf(work, steps?.[id] ?? {});
  // A deleted task counts in the project calendar: its own is no longer known.
  return calendarOf(plan, step ?? {});
}

export interface CompiledWorkCalendar {
  isWorkdaysMode: boolean;
  workdayMask: number; // bitmask of UTC weekdays (0..6)
  holidays: ReadonlySet<string>;
  /** The same holidays as days since 1970: a search looks at many dates, and need not write each one. */
  holidayDays: ReadonlySet<number>;
}

const EVERY_DAY: CompiledWorkCalendar = {
  isWorkdaysMode: false,
  workdayMask: 0x7f,
  holidays: new Set(),
  holidayDays: new Set()
};

interface CompiledEntry {
  mode: WorkCalendar['mode'];
  workdays: WorkCalendar['workdays'];
  holidays: WorkCalendar['holidays'];
  compiled: CompiledWorkCalendar;
}
/** A plan asks for the same few calendars many thousands of times. Their lists are never changed in place. */
const compiledCalendars = new WeakMap<WorkCalendar, CompiledEntry>();

/** Precompiles a `WorkCalendar` into a fast weekday bitmask + holiday set. */
export function compileWorkCalendar(calendar?: WorkCalendar): CompiledWorkCalendar {
  if (!calendar || calendar.mode !== 'workdays') return EVERY_DAY;
  const { mode, workdays, holidays } = calendar;
  const known = compiledCalendars.get(calendar);
  if (known && known.mode === mode && known.workdays === workdays && known.holidays === holidays) return known.compiled;
  const compiled = compileWorkdays(calendar);
  compiledCalendars.set(calendar, { mode, workdays, holidays, compiled });
  return compiled;
}

function compileWorkdays(calendar: WorkCalendar): CompiledWorkCalendar {
  const days =
    calendar.workdays && calendar.workdays.length > 0 ? calendar.workdays : DEFAULT_WORKDAYS;
  let mask = 0;
  for (const d of days) {
    if (Number.isInteger(d) && d >= 0 && d <= 6) {
      mask |= 1 << d;
    }
  }
  // Safety guard: never allow an empty workday mask (would loop forever).
  if (mask === 0) mask = 0b0111110; // Mon–Fri
  const holidays = new Set<string>();
  for (const h of calendar.holidays ?? []) {
    if (isValidIsoDate(h)) holidays.add(h);
  }
  const holidayDays = new Set([...holidays].map((h) => parseUtcMs(h) / MS_PER_DAY));
  return { isWorkdaysMode: true, workdayMask: mask, holidays, holidayDays };
}

/** Whether both have the same working days, however they are written. */
export function sameWorkingDays(a?: WorkCalendar, b?: WorkCalendar): boolean {
  if (a === b) return true;
  const [x, y] = [compileWorkCalendar(a), compileWorkCalendar(b)];
  return (
    x.isWorkdaysMode === y.isWorkdaysMode &&
    x.workdayMask === y.workdayMask &&
    x.holidays.size === y.holidays.size &&
    [...x.holidays].every((day) => y.holidays.has(day))
  );
}

function isWorkingDayMs(utcMs: number, compiled: CompiledWorkCalendar): boolean {
  if (!compiled.isWorkdaysMode) return true;
  const day = utcMs / MS_PER_DAY;
  const dow = (((day + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
  if ((compiled.workdayMask & (1 << dow)) === 0) return false;
  return !compiled.holidayDays.has(day);
}

/** True when `isoDate` is a working day under `calendar` (always true in calendar-days mode). */
export function isWorkingDay(isoDate: string, calendar?: WorkCalendar): boolean {
  const compiled = compileWorkCalendar(calendar);
  return isWorkingDayMs(parseUtcMs(isoDate), compiled);
}

/**
 * Snaps `isoDate` to the nearest working day (inclusive) in the requested direction.
 * In calendar-days mode returns `isoDate` unchanged.
 */
export function snapToWorkingDay(
  isoDate: string,
  calendar?: WorkCalendar,
  direction: 'forward' | 'backward' = 'forward'
): string {
  const compiled = compileWorkCalendar(calendar);
  if (!compiled.isWorkdaysMode) return isoDate;
  const step = direction === 'backward' ? -1 : 1;
  let cur = parseUtcMs(isoDate);
  for (let i = 0; i < MAX_SEARCH_DAYS; i++) {
    if (isWorkingDayMs(cur, compiled)) return formatUtcMs(cur);
    cur = addCalendarDaysMs(cur, step);
  }
  return isoDate;
}

/**
 * Computes the exclusive end date of a task starting on `startIso` with `durationDays` schedule days.
 * - Calendar mode: `startIso + durationDays`.
 * - Workdays mode: snaps `startIso` forward if needed, counts `durationDays` working days, and returns
 *   the calendar day immediately after the last working day (half-open interval `[start, end)`).
 * - Milestone (`durationDays === 0`): returns `startIso` unchanged.
 */
export function addWorkDuration(
  startIso: string,
  durationDays: number,
  calendar?: WorkCalendar
): string {
  const dur = Math.max(0, Math.round(durationDays));
  if (dur === 0) return startIso;
  const compiled = compileWorkCalendar(calendar);
  const startMs = parseUtcMs(startIso);
  if (!compiled.isWorkdaysMode) {
    return formatUtcMs(addCalendarDaysMs(startMs, dur));
  }
  let cur = startMs;
  let counted = 0;
  for (let guard = 0; guard < MAX_SEARCH_DAYS && counted < dur; guard++) {
    if (isWorkingDayMs(cur, compiled)) {
      counted++;
      if (counted === dur) {
        return formatUtcMs(addCalendarDaysMs(cur, 1));
      }
    }
    cur = addCalendarDaysMs(cur, 1);
  }
  return formatUtcMs(addCalendarDaysMs(startMs, dur));
}

/**
 * Inverse of `addWorkDuration`: given an exclusive finish date `endIso` and `durationDays`,
 * returns the earliest working start date `startIso` such that `[startIso, endIso)` covers `durationDays`.
 */
export function subtractWorkDuration(
  endIso: string,
  durationDays: number,
  calendar?: WorkCalendar
): string {
  const dur = Math.max(0, Math.round(durationDays));
  if (dur === 0) return endIso;
  const compiled = compileWorkCalendar(calendar);
  const endMs = parseUtcMs(endIso);
  if (!compiled.isWorkdaysMode) {
    return formatUtcMs(addCalendarDaysMs(endMs, -dur));
  }
  let cur = addCalendarDaysMs(endMs, -1);
  let counted = 0;
  for (let guard = 0; guard < MAX_SEARCH_DAYS && counted < dur; guard++) {
    if (isWorkingDayMs(cur, compiled)) {
      counted++;
      if (counted === dur) {
        return formatUtcMs(cur);
      }
    }
    cur = addCalendarDaysMs(cur, -1);
  }
  return formatUtcMs(addCalendarDaysMs(endMs, -dur));
}

/**
 * Shifts a boundary date by `deltaDays` schedule days (used for lags/leads in FS/SS/FF/SF links).
 * - In calendar mode: exact calendar-day addition.
 * - In workdays mode:
 *   - `delta === 0`: snaps forward if `snapZero === 'forward'`, backward if `'backward'`, or leaves as-is.
 *   - `delta > 0`: steps forward `delta` working days, landing on the next working day.
 *   - `delta < 0`: steps backward `|delta|` working days.
 */
export function addScheduleDays(
  isoDate: string,
  deltaDays: number,
  calendar?: WorkCalendar,
  snapZero: 'none' | 'forward' | 'backward' = 'none'
): string {
  const delta = Math.round(deltaDays);
  const compiled = compileWorkCalendar(calendar);
  const startMs = parseUtcMs(isoDate);
  if (!compiled.isWorkdaysMode) {
    return formatUtcMs(addCalendarDaysMs(startMs, delta));
  }
  if (delta === 0) {
    if (snapZero === 'forward') return snapToWorkingDay(isoDate, calendar, 'forward');
    if (snapZero === 'backward') return snapToWorkingDay(isoDate, calendar, 'backward');
    return isoDate;
  }
  if (delta > 0) {
    // Advance `delta` working days, then land on the next working start day.
    let cur = startMs;
    let remaining = delta;
    for (let guard = 0; guard < MAX_SEARCH_DAYS && remaining > 0; guard++) {
      if (isWorkingDayMs(cur, compiled)) remaining--;
      cur = addCalendarDaysMs(cur, 1);
    }
    return snapToWorkingDay(formatUtcMs(cur), calendar, 'forward');
  }
  // delta < 0: move backward |delta| working days.
  let cur = startMs;
  let remaining = -delta;
  for (let guard = 0; guard < MAX_SEARCH_DAYS && remaining > 0; guard++) {
    cur = addCalendarDaysMs(cur, -1);
    if (isWorkingDayMs(cur, compiled)) remaining--;
  }
  return formatUtcMs(cur);
}

/**
 * Counts signed schedule days in the half-open interval `[fromIso, toIso)`.
 * Positive when `toIso > fromIso`, negative when `toIso < fromIso`, 0 when equal.
 */
export function diffScheduleDays(
  fromIso: string,
  toIso: string,
  calendar?: WorkCalendar
): number {
  const fromMs = parseUtcMs(fromIso);
  const toMs = parseUtcMs(toIso);
  if (fromMs === toMs) return 0;
  const compiled = compileWorkCalendar(calendar);
  if (!compiled.isWorkdaysMode) {
    return Math.round((toMs - fromMs) / MS_PER_DAY);
  }
  const sign = toMs > fromMs ? 1 : -1;
  const lo = Math.min(fromMs, toMs);
  const hi = Math.max(fromMs, toMs);
  let count = 0;
  for (let cur = lo; cur < hi; cur = addCalendarDaysMs(cur, 1)) {
    if (isWorkingDayMs(cur, compiled)) count++;
  }
  return sign * count;
}

export interface NonWorkingSpan {
  startDate: string;
  /** Exclusive end date. */
  endDate: string;
  days: number;
  isHoliday: boolean;
}

/**
 * Enumerates contiguous non-working spans (weekends & holidays) inside `[minDate, maxDate)`
 * so the Gantt timeline can shade non-working columns efficiently.
 */
export function enumerateNonWorkingRanges(
  minDate: string,
  maxDate: string,
  calendar?: WorkCalendar
): NonWorkingSpan[] {
  const compiled = compileWorkCalendar(calendar);
  if (!compiled.isWorkdaysMode) return [];
  const lo = parseUtcMs(minDate);
  const hi = parseUtcMs(maxDate);
  if (hi <= lo) return [];

  const spans: NonWorkingSpan[] = [];
  let spanStart: number | null = null;
  let spanDays = 0;
  let spanHasHoliday = false;

  for (let cur = lo; cur < hi; cur = addCalendarDaysMs(cur, 1)) {
    const working = isWorkingDayMs(cur, compiled);
    if (!working) {
      if (spanStart === null) {
        spanStart = cur;
        spanDays = 1;
        spanHasHoliday = compiled.holidays.has(formatUtcMs(cur));
      } else {
        spanDays++;
        if (compiled.holidays.has(formatUtcMs(cur))) spanHasHoliday = true;
      }
    } else if (spanStart !== null) {
      spans.push({
        startDate: formatUtcMs(spanStart),
        endDate: formatUtcMs(cur),
        days: spanDays,
        isHoliday: spanHasHoliday
      });
      spanStart = null;
      spanDays = 0;
      spanHasHoliday = false;
    }
  }
  if (spanStart !== null) {
    spans.push({
      startDate: formatUtcMs(spanStart),
      endDate: formatUtcMs(hi),
      days: spanDays,
      isHoliday: spanHasHoliday
    });
  }
  return spans;
}
