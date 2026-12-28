import { resolveScheduleDates } from './schedule';
import { lateStarts } from './tracking';
import {
  normalizeStepLinks,
  type ConstructionSchedule,
  type ScheduleStep,
  type StepDependency
} from './types';

export type HealthCheckId =
  | 'open-start'
  | 'open-finish'
  | 'cycle'
  | 'missing-predecessor'
  | 'lead'
  | 'long-lag'
  | 'non-fs-links'
  | 'mandatory-date'
  | 'negative-float'
  | 'high-float'
  | 'long-duration'
  | 'invalid-actual'
  | 'missed-start'
  | 'no-elements';

export interface HealthFinding {
  check: HealthCheckId;
  severity: 'error' | 'warning' | 'info';
  stepIds: string[];
  /** Tasks examined, to display e.g. "3 of 120". */
  checked: number;
}

export interface HealthOptions {
  longLagDays?: number;
  highFloatDays?: number;
  longDurationDays?: number;
}

export const DEFAULT_LONG_LAG_DAYS = 10;
export const DEFAULT_HIGH_FLOAT_DAYS = 44;
export const DEFAULT_LONG_DURATION_DAYS = 44;

/** Matches `schedule.ts`: an actual finish only closes a task when actual start is on or before it. */
function isFinished(step: ScheduleStep): boolean {
  return Boolean(step.actual_start && step.actual_finish && step.actual_finish >= step.actual_start);
}

/**
 * Evaluates schedule logic and tracking health (DCMA 14-point style checks).
 * Runs from `resolveScheduleDates(schedule)` and returns only checks with findings.
 */
export function checkScheduleHealth(
  schedule: ConstructionSchedule,
  stepMatchCounts?: Record<string, number>,
  options?: HealthOptions
): HealthFinding[] {
  const resolved = resolveScheduleDates(schedule);
  const steps = resolved.schedule.steps;
  if (steps.length === 0) return [];

  const longLagDays = options?.longLagDays ?? DEFAULT_LONG_LAG_DAYS;
  const highFloatDays = options?.highFloatDays ?? DEFAULT_HIGH_FLOAT_DAYS;
  const longDurationDays = options?.longDurationDays ?? DEFAULT_LONG_DURATION_DAYS;
  const statusDate = resolved.schedule.status_date;
  const cpmByStepId = resolved.cpmByStepId ?? {};

  const stepById = new Map<string, ScheduleStep>();
  for (const step of steps) stepById.set(step.id, step);

  const cyclicSet = new Set(resolved.cyclicStepIds);
  const linksById = new Map<string, StepDependency[]>();
  const hasValidPred = new Set<string>();
  const hasValidSucc = new Set<string>();

  for (const step of steps) {
    const links = normalizeStepLinks(step);
    linksById.set(step.id, links);
    for (const link of links) {
      if (stepById.has(link.pred_id) && link.pred_id !== step.id) {
        hasValidPred.add(step.id);
        hasValidSucc.add(link.pred_id);
      }
    }
  }

  const findings: HealthFinding[] = [];
  const push = (
    check: HealthCheckId,
    severity: HealthFinding['severity'],
    stepIds: string[],
    checked: number
  ) => {
    if (stepIds.length > 0) findings.push({ check, severity, stepIds, checked });
  };

  const unfinished = steps.filter((s) => !isFinished(s));
  const unfinishedNonCyclic = unfinished.filter((s) => !cyclicSet.has(s.id));
  const nonMilestones = steps.filter((s) => s.duration_days > 0);

  // --- Errors --------------------------------------------------------------

  const cycleIds = steps.filter((s) => cyclicSet.has(s.id)).map((s) => s.id);
  push('cycle', 'error', cycleIds, steps.length);

  const missingPredIds = steps
    .filter((s) => (linksById.get(s.id) ?? []).some((l) => !stepById.has(l.pred_id)))
    .map((s) => s.id);
  push('missing-predecessor', 'error', missingPredIds, steps.length);

  const invalidActualIds = steps
    .filter((s) => {
      if (s.actual_finish && !s.actual_start) return true;
      if (s.actual_start && s.actual_finish && s.actual_finish < s.actual_start) return true;
      if (statusDate && s.actual_start && s.actual_start > statusDate) return true;
      if (statusDate && s.actual_finish && s.actual_finish > statusDate) return true;
      return false;
    })
    .map((s) => s.id);
  push('invalid-actual', 'error', invalidActualIds, steps.length);

  const negativeFloatIds = unfinishedNonCyclic
    .filter((s) => (cpmByStepId[s.id]?.totalFloatDays ?? 0) < 0)
    .map((s) => s.id);
  push('negative-float', 'error', negativeFloatIds, unfinishedNonCyclic.length);

  // --- Warnings ------------------------------------------------------------

  // One project start without predecessors is expected; flag only the extra open starts.
  const noPred = steps.filter((s) => !hasValidPred.has(s.id));
  if (noPred.length > 1) {
    let allowedStart = noPred[0];
    for (let i = 1; i < noPred.length; i++) {
      if (noPred[i].start_date < allowedStart.start_date) allowedStart = noPred[i];
    }
    push(
      'open-start',
      'warning',
      noPred.filter((s) => s.id !== allowedStart.id).map((s) => s.id),
      steps.length
    );
  }

  // One unfinished project finish without successors is expected; finished tasks do not count.
  const noSucc = unfinished.filter((s) => !hasValidSucc.has(s.id));
  if (noSucc.length > 1) {
    let allowedFinish = noSucc[0];
    for (let i = 1; i < noSucc.length; i++) {
      if (noSucc[i].end_date >= allowedFinish.end_date) allowedFinish = noSucc[i];
    }
    push(
      'open-finish',
      'warning',
      noSucc.filter((s) => s.id !== allowedFinish.id).map((s) => s.id),
      unfinished.length
    );
  }

  const leadIds = steps
    .filter((s) => (linksById.get(s.id) ?? []).some((l) => l.lag_days < 0))
    .map((s) => s.id);
  push('lead', 'warning', leadIds, steps.length);

  const longLagIds = steps
    .filter((s) => (linksById.get(s.id) ?? []).some((l) => l.lag_days > longLagDays))
    .map((s) => s.id);
  push('long-lag', 'warning', longLagIds, steps.length);

  const mandatoryIds = steps
    .filter((s) => s.constraint?.type === 'MSO' || s.constraint?.type === 'MFO')
    .map((s) => s.id);
  push('mandatory-date', 'warning', mandatoryIds, steps.length);

  const missedStartIds = lateStarts(resolved.schedule).map((s) => s.id);
  push('missed-start', 'warning', missedStartIds, steps.length);

  // --- Info ----------------------------------------------------------------

  const nonFsIds = steps
    .filter((s) => (linksById.get(s.id) ?? []).some((l) => l.type !== 'FS'))
    .map((s) => s.id);
  push('non-fs-links', 'info', nonFsIds, steps.length);

  const highFloatIds = unfinishedNonCyclic
    .filter((s) => (cpmByStepId[s.id]?.totalFloatDays ?? 0) > highFloatDays)
    .map((s) => s.id);
  push('high-float', 'info', highFloatIds, unfinishedNonCyclic.length);

  const longDurationIds = nonMilestones
    .filter((s) => s.duration_days > longDurationDays)
    .map((s) => s.id);
  push('long-duration', 'info', longDurationIds, nonMilestones.length);

  if (stepMatchCounts !== undefined) {
    const noElementsIds = nonMilestones
      .filter((s) => (stepMatchCounts[s.id] ?? 0) <= 0)
      .map((s) => s.id);
    push('no-elements', 'info', noElementsIds, nonMilestones.length);
  }

  return findings;
}
