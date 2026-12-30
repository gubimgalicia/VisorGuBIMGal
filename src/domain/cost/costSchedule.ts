import { calendarOf, isWorkingDay } from '../schedule4d/calendar';
import { addDaysIso, diffDaysIso, type ResolvedScheduleResult } from '../schedule4d/schedule';
import { isValidIsoDate, type WorkCalendar } from '../schedule4d/types';
import { roundTo } from './measurement';

export interface CostPoint {
  /** ISO YYYY-MM-DD date. */
  date: string;
  /** Cumulative planned cost through `date` (inclusive). */
  planned: number;
  /** Planned cost incurred on `date` alone. */
  dailyPlanned: number;
  /** Cumulative earned value (EV) through `date`, when provided. */
  earned?: number;
  /** Cumulative certified amount through `date`, when provided. */
  certified?: number;
  /** There is a certification of this very day. */
  certification?: true;
}

export interface MonthlyCost {
  /** Calendar month key (`YYYY-MM`). */
  month: string;
  /** First day of the month (`YYYY-MM-01`), inclusive. */
  startDate: string;
  /** First day of the following month (`YYYY-MM-01`), exclusive (for Gantt bar width). */
  endDate: string;
  /** Planned cost incurred within this month. */
  planned: number;
  /** Cumulative planned cost at the end of this month. */
  cumulativePlanned: number;
  /** Certified amount added during this month, when certifications are provided. */
  certified?: number;
  /** Cumulative certified amount at the end of this month, when certifications are provided. */
  cumulativeCertified?: number;
}

export interface DatedCostSample {
  /** ISO YYYY-MM-DD date. */
  date: string;
  /** Cumulative amount through `date`. */
  amount: number;
}

/** What the curve needs of a `CostAllocation`. The planner window only receives this much. */
export interface CurveCosts {
  byStep: ReadonlyMap<string, ReadonlyArray<{ amount: number }>>;
  linked: number;
  unlinked: number;
  total: number;
}

export interface CostCurveOptions {
  /** Optional cumulative certification samples (e.g. from B10) to overlay on the S-curve. */
  certifications?: readonly DatedCostSample[];
  /** Optional cumulative earned-value samples (e.g. from B11) to overlay on the S-curve. */
  earnedByDate?: readonly DatedCostSample[];
  /** Rounding decimals for currency amounts. Defaults to 2. */
  decimals?: number;
}

export interface CostCurveResult {
  points: CostPoint[];
  monthly: MonthlyCost[];
  /** `linked + unlinked === total`, always (directly from `CostAllocation`). */
  linked: number;
  unlinked: number;
  total: number;
}

const MAX_PLAN_DAYS = 366_000;

function monthKeyOf(isoDate: string): string {
  return isoDate.slice(0, 7);
}

function nextMonthKey(month: string): string {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  if (mon >= 12) return `${String(year + 1).padStart(4, '0')}-01`;
  return `${String(year).padStart(4, '0')}-${String(mon + 1).padStart(2, '0')}`;
}

function sortDatedSamples(samples: readonly DatedCostSample[] | undefined): DatedCostSample[] {
  if (!samples || samples.length === 0) return [];
  // Keep the latest entry when multiple samples share a date.
  const byDate = new Map<string, number>();
  for (const s of samples) {
    if (!isValidIsoDate(s.date) || !Number.isFinite(s.amount)) continue;
    byDate.set(s.date, s.amount);
  }
  return [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, amount]) => ({ date, amount }));
}

function latestAtOrBefore(samples: readonly DatedCostSample[], isoDate: string): number | undefined {
  if (samples.length === 0 || isoDate < samples[0].date) return undefined;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid].date <= isoDate) lo = mid;
    else hi = mid - 1;
  }
  return samples[lo].amount;
}

/** Cost of each day. The working days of a calendar are looked up once, and not again for every task. */
function dailyCosts(schedule: ResolvedScheduleResult['schedule'], allocation: CurveCosts): Map<string, number> {
  const daily = new Map<string, number>();
  const add = (date: string, amount: number) => daily.set(date, (daily.get(date) ?? 0) + amount);
  const spans: { start: string; end: string; amount: number; calendar: WorkCalendar | undefined }[] = [];
  for (const step of schedule.steps) {
    const amount = (allocation.byStep.get(step.id) ?? []).reduce((sum, c) => sum + c.amount, 0);
    if (amount === 0 || !Number.isFinite(amount) || !isValidIsoDate(step.start_date)) continue;
    if (step.duration_days === 0 || !isValidIsoDate(step.end_date) || step.end_date <= step.start_date) {
      add(step.start_date, amount);
    } else {
      spans.push({ start: step.start_date, end: step.end_date, amount, calendar: calendarOf(schedule, step) });
    }
  }
  if (spans.length === 0) return daily;

  const first = spans.reduce((min, s) => (s.start < min ? s.start : min), spans[0].start);
  const last = spans.reduce((max, s) => (s.end > max ? s.end : max), spans[0].end);
  const days = Math.min(diffDaysIso(first, last), MAX_PLAN_DAYS);
  const byCalendar = new Map<WorkCalendar | undefined, typeof spans>();
  for (const span of spans) {
    const list = byCalendar.get(span.calendar);
    if (list) list.push(span);
    else byCalendar.set(span.calendar, [span]);
  }
  const dates = Array.from({ length: days }, (_, i) => addDaysIso(first, i));
  for (const [calendar, list] of byCalendar) {
    const works = dates.map((date) => isWorkingDay(date, calendar));
    const before = new Uint32Array(days + 1);
    for (let i = 0; i < days; i++) before[i + 1] = before[i] + (works[i] ? 1 : 0);
    const amounts = new Float64Array(days);
    for (const { start, end, amount } of list) {
      const from = Math.min(diffDaysIso(first, start), days);
      const to = Math.min(diffDaysIso(first, end), days);
      const count = before[to] - before[from];
      if (count === 0) add(start, amount);
      else for (let i = from; i < to; i++) if (works[i]) amounts[i] += amount / count;
    }
    for (let i = 0; i < days; i++) if (amounts[i] !== 0) add(dates[i], amounts[i]);
  }
  return daily;
}

/**
 * Builds the cumulative S-curve (`points`) and monthly cash-flow bars (`monthly`) from a resolved
 * 4D schedule and its `CostAllocation`.
 *
 * Each task's cost spreads uniformly over the working days of its own calendar (`[start_date, end_date)`),
 * while milestones (`duration_days === 0`) place their entire cost on `start_date`.
 * Conservation: `linked + unlinked === total` always holds.
 */
export function costCurve(
  resolved: Pick<ResolvedScheduleResult, 'schedule'>,
  allocation: CurveCosts,
  options: CostCurveOptions = {}
): CostCurveResult {
  const decimals = options.decimals ?? 2;
  const dailyMap = dailyCosts(resolved.schedule, allocation);
  const certs = sortDatedSamples(options.certifications);
  const earnedSamples = sortDatedSamples(options.earnedByDate);

  const certDates = new Set(certs.map((c) => c.date));
  const dateSet = new Set<string>(dailyMap.keys());
  for (const c of certs) dateSet.add(c.date);
  for (const e of earnedSamples) dateSet.add(e.date);
  const allDates = [...dateSet].sort();

  const points: CostPoint[] = [];
  let runningPlanned = 0;
  const monthlyRaw = new Map<string, number>();

  for (let i = 0; i < allDates.length; i++) {
    const date = allDates[i];
    const dayAmount = dailyMap.get(date) ?? 0;
    runningPlanned += dayAmount;
    const isLast = i === allDates.length - 1;
    const snapToLinked =
      isLast && Math.abs(runningPlanned - allocation.linked) <= 0.01 + Math.abs(allocation.linked) * 1e-6;
    const planned = snapToLinked ? allocation.linked : roundTo(runningPlanned, decimals);

    // After the last sample nothing is known: a flat line would say that the work has stopped.
    const earned = date <= (earnedSamples.at(-1)?.date ?? '') ? latestAtOrBefore(earnedSamples, date) : undefined;
    const certified = date <= (certs.at(-1)?.date ?? '') ? latestAtOrBefore(certs, date) : undefined;
    const point: CostPoint = {
      date,
      planned,
      dailyPlanned: roundTo(dayAmount, decimals),
      ...(earned !== undefined ? { earned: roundTo(earned, decimals) } : {}),
      ...(certified !== undefined ? { certified: roundTo(certified, decimals) } : {}),
      ...(certDates.has(date) ? { certification: true as const } : {})
    };
    points.push(point);

    if (dayAmount !== 0) {
      const mKey = monthKeyOf(date);
      monthlyRaw.set(mKey, (monthlyRaw.get(mKey) ?? 0) + dayAmount);
    }
  }

  const monthly: MonthlyCost[] = [];
  if (allDates.length > 0) {
    const firstMonth = monthKeyOf(allDates[0]);
    const lastMonth = monthKeyOf(allDates[allDates.length - 1]);
    let cursor = firstMonth;
    let cumPlannedRaw = 0;
    let prevCumPlanned = 0;
    let prevCumCertified = 0;

    for (let guard = 0; guard < 1200 && cursor <= lastMonth; guard++) {
      const next = nextMonthKey(cursor);
      const rawMonth = monthlyRaw.get(cursor) ?? 0;
      cumPlannedRaw += rawMonth;
      const isLastMonth = cursor === lastMonth;
      const snapMonth =
        isLastMonth &&
        Math.abs(cumPlannedRaw - allocation.linked) <= 0.01 + Math.abs(allocation.linked) * 1e-6;
      const cumulativePlanned = snapMonth ? allocation.linked : roundTo(cumPlannedRaw, decimals);
      const planned = roundTo(cumulativePlanned - prevCumPlanned, decimals);
      prevCumPlanned = cumulativePlanned;

      const entry: MonthlyCost = {
        month: cursor,
        startDate: `${cursor}-01`,
        endDate: `${next}-01`,
        planned,
        cumulativePlanned
      };

      if (certs.length > 0) {
        const lastDayOfMonth = addDaysIso(`${next}-01`, -1);
        const certAtEnd = latestAtOrBefore(certs, lastDayOfMonth);
        // As in the curve, nothing is known after the last one.
        if (certAtEnd !== undefined && cursor <= monthKeyOf(certs.at(-1)!.date)) {
          const cumCert = roundTo(certAtEnd, decimals);
          entry.cumulativeCertified = cumCert;
          entry.certified = roundTo(cumCert - prevCumCertified, decimals);
          prevCumCertified = cumCert;
        }
      }

      monthly.push(entry);
      cursor = next;
    }
  }

  return {
    points,
    monthly,
    linked: allocation.linked,
    unlinked: allocation.unlinked,
    total: allocation.total
  };
}

/** Cumulative planned cost on or before `isoDate` (0 before the first scheduled cost day). */
export function plannedCostAt(curve: Pick<CostCurveResult, 'points'>, isoDate: string): number {
  const { points } = curve;
  if (points.length === 0 || !isValidIsoDate(isoDate) || isoDate < points[0].date) return 0;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid].date <= isoDate) lo = mid;
    else hi = mid - 1;
  }
  return points[lo].planned;
}
