import { resolveScheduleDates } from './schedule';
import type { ConstructionSchedule } from './types';

export interface TimeLocationItem {
  stepId: string;
  name: string;
  color?: string;
  critical: boolean;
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
      fromStation: span.from,
      toStation: span.to,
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

/**
 * Returns pairs of tasks that occupy overlapping station ranges on overlapping dates.
 * Spans or dates that merely touch at their boundary are not conflicts.
 */
export function findStationConflicts(
  items: readonly TimeLocationItem[]
): Array<{ a: string; b: string }> {
  const conflicts: Array<{ a: string; b: string }> = [];
  for (let i = 0; i < items.length; i++) {
    const first = items[i];
    for (let j = i + 1; j < items.length; j++) {
      const second = items[j];
      if (
        stationSpansOverlap(first.fromStation, first.toStation, second.fromStation, second.toStation) &&
        dateRangesOverlap(first.start_date, first.end_date, second.start_date, second.end_date)
      ) {
        conflicts.push({ a: first.stepId, b: second.stepId });
      }
    }
  }
  return conflicts;
}
