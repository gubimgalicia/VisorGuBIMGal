/** What the importers of other programs share: exceptions of calendars, and dates that do not match the file. */
import { addDaysIso, diffDaysIso, parseIsoDateUtc } from './schedule';
import type { ScheduleStep } from './types';

/** An exception that the plan cannot hold, between two dates (both inclusive). */
export interface LeftOutException {
  /** The same in every calendar that inherits it. */
  key: string;
  from: string;
  to: string;
}

/**
 * Exceptions left out that touch the dates of the project. A calendar has only weekdays and holidays:
 * a day worked outside its weekdays (`worked`, date → key) has no place in it.
 */
export function countLeftOut(
  calendars: Iterable<{ workdays: readonly number[]; worked: ReadonlyMap<string, string>; skipped: readonly LeftOutException[] }>,
  steps: readonly ScheduleStep[]
): number {
  let first = '9999-12-31';
  let last = '';
  for (const s of steps) {
    if (s.start_date < first) first = s.start_date;
    if (s.end_date > last) last = s.end_date;
  }
  const keys = new Set<string>();
  for (const { workdays, worked, skipped } of calendars) {
    for (const [date, key] of worked) {
      if (date >= first && date <= last && !workdays.includes(new Date(parseIsoDateUtc(date)).getUTCDay())) keys.add(key);
    }
    for (const { key, from, to } of skipped) if (from <= last && to >= first) keys.add(key);
  }
  return keys.size;
}

/**
 * Whether a task finishes on another day than in the file. Only for whole days from the start of a
 * working day, where our days can be exact, and for work not started: the rest ends by its forecast.
 */
export function finishMoved(
  step: ScheduleStep,
  file: { lastDay: string; startTime: string; finishTime: string; days: number }
): boolean {
  if (!file.lastDay || step.duration_days === 0 || step.actual_start) return false;
  if (Math.abs(file.days - Math.round(file.days)) > 1e-6) return false;
  // Whole days from the middle of one end in the middle of another.
  if (file.finishTime && file.finishTime <= file.startTime) return false;
  return step.end_date !== addDaysIso(file.lastDay, 1);
}

/** Kinds of repeated exception of MS Project with a documented example. */
const DAILY = 1;
const YEARLY_BY_DATE = 2;
const YEARLY_BY_POSITION = 3;
const WEEKLY = 6;
/** More dates than this are a pattern of work, not holidays. */
const MAX_REPEATS = 1000;
const MAX_SPAN_DAYS = 36_600;
const LAST_POSITION = 4;

export interface RepeatedException {
  type: number;
  from: string;
  to: string;
  /** Every how many days or weeks. */
  period: number;
  /** Stops after this many; undefined when only `to` ends it. */
  occurrences?: number;
  /** Sum of 1 for Sunday, 2 for Monday … 64 for Saturday. */
  daysOfWeek: number;
  /** 0 is January. */
  month: number;
  monthDay: number;
  /** 0 day, 1 weekday, 2 weekend day, 3 Sunday … 9 Saturday. */
  monthItem: number;
  /** 0 first … 3 fourth, 4 last. */
  monthPosition: number;
}

/** Dates of a repeated exception of MS Project, or null for one that is not supported. */
export function repeatedDates(e: RepeatedException): string[] | null {
  const span = diffDaysIso(e.from, e.to);
  const period = Math.max(1, Math.round(e.period));
  if (span < 0 || span > MAX_SPAN_DAYS) return null;
  const firstWeekday = new Date(parseIsoDateUtc(e.from)).getUTCDay();
  const isItem = (weekday: number): boolean => {
    if (e.monthItem === 0) return true;
    const weekend = weekday === 0 || weekday === 6;
    if (e.monthItem === 1) return !weekend;
    return e.monthItem === 2 ? weekend : weekday === e.monthItem - 3;
  };
  const inPosition = (date: Date): boolean => {
    const day = date.getUTCDate();
    if (!isItem(date.getUTCDay())) return false;
    const monthDays = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    const itemsIn = (from: number, to: number) => {
      let n = 0;
      for (let d = from; d <= to; d++) if (isItem((date.getUTCDay() + d - day + 35) % 7)) n++;
      return n;
    };
    return e.monthPosition === LAST_POSITION ? itemsIn(day + 1, monthDays) === 0 : itemsIn(1, day - 1) === e.monthPosition;
  };
  let falls: (date: Date, index: number) => boolean;
  if (e.type === DAILY) falls = (_, i) => i % period === 0;
  else if (e.type === WEEKLY && e.daysOfWeek > 0) {
    falls = (date, i) => (e.daysOfWeek & (1 << date.getUTCDay())) !== 0 && Math.floor((i + firstWeekday) / 7) % period === 0;
  } else if (e.type === YEARLY_BY_DATE && e.month >= 0 && e.monthDay > 0) {
    falls = (date) => date.getUTCMonth() === e.month && date.getUTCDate() === e.monthDay;
  } else if (e.type === YEARLY_BY_POSITION && e.month >= 0 && e.monthItem >= 0 && e.monthPosition >= 0) {
    falls = (date) => date.getUTCMonth() === e.month && inPosition(date);
  } else return null;

  const dates: string[] = [];
  for (let i = 0; i <= span && dates.length < (e.occurrences ?? Infinity); i++) {
    const iso = addDaysIso(e.from, i);
    if (falls(new Date(parseIsoDateUtc(iso)), i)) dates.push(iso);
    if (dates.length > MAX_REPEATS) return null;
  }
  return dates;
}
