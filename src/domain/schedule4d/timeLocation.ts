import { resolveScheduleDates } from './schedule';
import type { ConstructionSchedule } from './types';

export interface TimeLocationItem {
  stepId: string;
  name: string;
  color?: string;
  critical: boolean;
  /** Takes the whole stretch all the time; otherwise a crew goes from `fromStation` to `toStation`. */
  fixed?: boolean;
  fromStation: number;
  toStation: number;
  start_date: string;
  end_date: string;
}

export type StepStations = Record<string, { from: number; to: number }>;

/**
 * Resolves schedule dates and CPM criticality, then maps every task that has finite station bounds
 * into a time-location entry ready for conflict checks and plotting.
 */
export function buildTimeLocation(
  schedule: ConstructionSchedule,
  stations: StepStations
): TimeLocationItem[] {
  const resolved = resolveScheduleDates(schedule);
  const steps = resolved.schedule.steps;
  if (steps.length === 0) return [];

  const criticalSet = new Set(resolved.criticalStepIds ?? []);
  const items: TimeLocationItem[] = [];

  for (const step of steps) {
    const span = stations[step.id];
    if (!span || !Number.isFinite(span.from) || !Number.isFinite(span.to)) continue;
    items.push({
      stepId: step.id,
      name: step.name,
      ...(step.color ? { color: step.color } : {}),
      critical: criticalSet.has(step.id),
      ...(step.station_advance === 'fixed' ? { fixed: true } : {}),
      fromStation: step.station_advance === 'backward' ? span.to : span.from,
      toStation: step.station_advance === 'backward' ? span.from : span.to,
      start_date: step.start_date,
      end_date: step.end_date
    });
  }

  return items;
}

function stationSpansOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
  const aLo = Math.min(aFrom, aTo);
  const aHi = Math.max(aFrom, aTo);
  const bLo = Math.min(bFrom, bTo);
  const bHi = Math.max(bFrom, bTo);
  // Two point-location tasks at the exact same station occupy the same place; spans touching only at a boundary do not overlap.
  if (aLo === aHi && bLo === bHi) return aLo === bLo;
  return aLo < bHi && bLo < aHi;
}

function dateRangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  // Milestones (`end_date <= start_date`) occupy zero working days and do not create space-time conflicts.
  if (aEnd <= aStart || bEnd <= bStart) return false;
  // `end_date` is exclusive, so touching boundaries (`aEnd === bStart`) naturally evaluate to false.
  return aStart < bEnd && bStart < aEnd;
}

/** Part of the chart where two tasks are too close. Days count from 1970-01-01, with decimals. */
export interface ConflictZone {
  fromStation: number;
  toStation: number;
  fromDay: number;
  toDay: number;
}

export interface StationConflict {
  a: string;
  b: string;
  zone: ConflictZone;
}

export const dayNumber = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

const EPSILON_M = 1e-6;

/** Where a crew is on a day, at a steady pace from the start to the end of its stretch. */
function stationAt(item: TimeLocationItem, day: number): number {
  const start = dayNumber(item.start_date);
  const done = (day - start) / (dayNumber(item.end_date) - start);
  return item.fromStation + (item.toStation - item.fromStation) * done;
}

/** Common days when two crews meet, or are nearer than `distance` metres. */
function crewsTooClose(
  a: TimeLocationItem,
  b: TimeLocationItem,
  startDay: number,
  endDay: number,
  distance: number
): ConflictZone | null {
  const gap = stationAt(b, startDay) - stationAt(a, startDay);
  const change = stationAt(b, endDay) - stationAt(a, endDay) - gap;
  // Keeping exactly the distance is right; with no distance, only meeting is wrong.
  const limit = distance > EPSILON_M ? distance - EPSILON_M : EPSILON_M;
  let from = 0;
  let to = 1;
  if (Math.abs(change) <= EPSILON_M) {
    if (Math.abs(gap) > limit) return null;
  } else {
    const t1 = (-limit - gap) / change;
    const t2 = (limit - gap) / change;
    from = Math.max(0, Math.min(t1, t2));
    to = Math.min(1, Math.max(t1, t2));
    if (from > to) return null;
  }
  const fromDay = startDay + (endDay - startDay) * from;
  const toDay = startDay + (endDay - startDay) * to;
  const stations = [a, b].flatMap((item) => [stationAt(item, fromDay), stationAt(item, toDay)]);
  return { fromStation: Math.min(...stations), toStation: Math.max(...stations), fromDay, toDay };
}

/**
 * Pairs of tasks that get in each other's way. Two crews that advance conflict when they meet or are
 * nearer than `distance` metres, so works that follow each other along a road do not. A fixed work
 * conflicts with all that shares its stretch on its dates. Merely touching is not a conflict.
 */
export function findStationConflicts(items: readonly TimeLocationItem[], distance = 0): StationConflict[] {
  const conflicts: StationConflict[] = [];
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      if (!dateRangesOverlap(a.start_date, a.end_date, b.start_date, b.end_date)) continue;
      const fromDay = Math.max(dayNumber(a.start_date), dayNumber(b.start_date));
      const toDay = Math.min(dayNumber(a.end_date), dayNumber(b.end_date));
      let zone: ConflictZone | null = null;
      if (!a.fixed && !b.fixed) {
        zone = crewsTooClose(a, b, fromDay, toDay, distance);
      } else if (stationSpansOverlap(a.fromStation, a.toStation, b.fromStation, b.toStation)) {
        zone = {
          fromStation: Math.max(Math.min(a.fromStation, a.toStation), Math.min(b.fromStation, b.toStation)),
          toStation: Math.min(Math.max(a.fromStation, a.toStation), Math.max(b.fromStation, b.toStation)),
          fromDay,
          toDay
        };
      }
      if (zone) conflicts.push({ a: a.stepId, b: b.stepId, zone });
    }
  }
  return conflicts;
}
