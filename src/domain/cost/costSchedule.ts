import { calendarOf, isWorkingDay } from '../schedule4d/calendar';
import { addDaysIso, type ResolvedScheduleResult } from '../schedule4d/schedule';
import { isValidIsoDate } from '../schedule4d/types';
import type { CostAllocation } from './costTasks';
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

const MAX_TASK_DAYS = 36_600;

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

/**
 * Builds the cumulative S-curve (`points`) and monthly cash-flow bars (`monthly`) from a resolved
 * 4D schedule and its `CostAllocation`.
 *
 * Each task's cost spreads uniformly over the working days of its own calendar (`[start_date, end_date)`),
 * while milestones (`duration_days === 0`) place their entire cost on `start_date`.
 * Conservation: `linked + unlinked === total` always holds.
 */
export function costCurve(
  resolved: ResolvedScheduleResult,
  allocation: CostAllocation,
  options: CostCurveOptions = {}
): CostCurveResult {
  const decimals = options.decimals ?? 2;
  const dailyMap = new Map<string, number>();

  for (const step of resolved.schedule.steps) {
    const entries = allocation.byStep.get(step.id);
    if (!entries || entries.length === 0) continue;
    let stepAmount = 0;
    for (const c of entries) stepAmount += c.amount;
    if (stepAmount === 0 || !Number.isFinite(stepAmount)) continue;
    if (!isValidIsoDate(step.start_date)) continue;

    const days: string[] = [];
    if (
      step.duration_days === 0 ||
      !isValidIsoDate(step.end_date) ||
      step.end_date <= step.start_date
    ) {
      days.push(step.start_date);
    } else {
      const cal = calendarOf(resolved.schedule, step);
      let cursor = step.start_date;
      for (let guard = 0; guard < MAX_TASK_DAYS && cursor < step.end_date; guard++) {
        if (isWorkingDay(cursor, cal)) days.push(cursor);
        cursor = addDaysIso(cursor, 1);
      }
      if (days.length === 0) days.push(step.start_date);
    }

    const perDay = stepAmount / days.length;
    for (const d of days) {
      dailyMap.set(d, (dailyMap.get(d) ?? 0) + perDay);
    }
  }

  const certs = sortDatedSamples(options.certifications);
  const earnedSamples = sortDatedSamples(options.earnedByDate);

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

    const earned = latestAtOrBefore(earnedSamples, date);
    const certified = latestAtOrBefore(certs, date);
    const point: CostPoint = {
      date,
      planned,
      dailyPlanned: roundTo(dayAmount, decimals),
      ...(earned !== undefined ? { earned: roundTo(earned, decimals) } : {}),
      ...(certified !== undefined ? { certified: roundTo(certified, decimals) } : {})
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
        if (certAtEnd !== undefined) {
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
