import { diffScheduleDays, snapToWorkingDay } from './calendar';
import {
  constraintStart,
  linkCandidateStart,
  type ResolvedScheduleResult
} from './schedule';
import {
  normalizeStepLinks,
  type ScheduleStep,
  type StepConstraint,
  type StepDependency
} from './types';

export type StartDriver =
  | { kind: 'actual'; date: string }
  | { kind: 'constraint'; constraint: StepConstraint }
  | { kind: 'link'; link: StepDependency; candidateStart: string }
  | { kind: 'own-date' }
  | { kind: 'calendar'; from: string; to: string };

export interface StartExplanation {
  stepId: string;
  start: string;
  /** All causes that pin the start date (may include tied links and/or a constraint). */
  drivers: StartDriver[];
  /** Non-driving links with schedule days of slack (negative when unmet under MSO/MFO/actual). */
  slackLinks: Array<{ link: StepDependency; slackDays: number }>;
}

/**
 * Explains why `stepId` starts on its resolved date using the engine's `linkCandidateStart`
 * and `constraintStart`. Returns null when the task does not exist or belongs to a cycle.
 */
export function explainStart(
  resolved: ResolvedScheduleResult,
  stepId: string
): StartExplanation | null {
  if (resolved.cyclicStepIds.includes(stepId)) return null;

  const steps = resolved.schedule.steps;
  const stepById = new Map<string, ScheduleStep>();
  for (const s of steps) stepById.set(s.id, s);

  const step = stepById.get(stepId);
  if (!step) return null;

  const calendar = resolved.schedule.calendar;
  const start = step.start_date;
  const snapsToWorkday = calendar?.mode === 'workdays' && step.duration_days > 0;
  const snap = (iso: string) =>
    snapsToWorkday ? snapToWorkingDay(iso, calendar, 'forward') : iso;

  const validLinks = normalizeStepLinks(step).filter(
    (link) => link.pred_id !== step.id && stepById.has(link.pred_id)
  );

  const evaluatedLinks = validLinks.map((link) => {
    const pred = stepById.get(link.pred_id)!;
    const candidateStart = linkCandidateStart(link, pred, step.duration_days, calendar);
    const effective = snap(candidateStart);
    return { link, candidateStart, effective };
  });

  const slackOf = (effectiveCandidate: string) =>
    diffScheduleDays(effectiveCandidate, start, calendar) || 0;

  const sortSlack = (items: Array<{ link: StepDependency; slackDays: number }>) =>
    items.sort((a, b) => a.slackDays - b.slackDays);

  // Actual start overrides links, constraints, and working-day snapping.
  if (step.actual_start) {
    const slackLinks = sortSlack(
      evaluatedLinks.map(({ link, effective }) => ({
        link: { ...link },
        slackDays: slackOf(effective)
      }))
    );
    return {
      stepId: step.id,
      start,
      drivers: [{ kind: 'actual', date: start }],
      slackLinks
    };
  }

  const imposed = constraintStart(step, calendar);
  const effectiveImposed = imposed ? snap(imposed) : null;
  const mandatory = step.constraint?.type === 'MSO' || step.constraint?.type === 'MFO';

  // Mandatory constraints override all links; working-day snapping still applies when non-milestone.
  if (mandatory && imposed && step.constraint) {
    const drivers: StartDriver[] = [{ kind: 'constraint', constraint: { ...step.constraint } }];
    if (snapsToWorkday && imposed < start) {
      drivers.push({ kind: 'calendar', from: imposed, to: start });
    }
    const slackLinks = sortSlack(
      evaluatedLinks.map(({ link, effective }) => ({
        link: { ...link },
        slackDays: slackOf(effective)
      }))
    );
    return { stepId: step.id, start, drivers, slackLinks };
  }

  // Without valid links or an imposing constraint (SNET/FNET), the task keeps its own start date.
  if (evaluatedLinks.length === 0 && !imposed) {
    return {
      stepId: step.id,
      start,
      drivers: [{ kind: 'own-date' }],
      slackLinks: []
    };
  }

  // Compare causes after snapping to working days so a Saturday constraint and a Monday link tie.
  const drivers: StartDriver[] = [];
  const slackLinks: Array<{ link: StepDependency; slackDays: number }> = [];
  let maxRawDriver: string | null = null;

  for (const { link, candidateStart, effective } of evaluatedLinks) {
    if (effective === start) {
      drivers.push({ kind: 'link', link: { ...link }, candidateStart });
      if (maxRawDriver === null || candidateStart > maxRawDriver) maxRawDriver = candidateStart;
    } else {
      slackLinks.push({ link: { ...link }, slackDays: slackOf(effective) });
    }
  }

  if (imposed && effectiveImposed === start && step.constraint) {
    drivers.push({ kind: 'constraint', constraint: { ...step.constraint } });
    if (maxRawDriver === null || imposed > maxRawDriver) maxRawDriver = imposed;
  }

  // Calendar shifted the start only if every driving cause asked for an earlier non-working date.
  if (snapsToWorkday && maxRawDriver !== null && maxRawDriver < start) {
    drivers.push({ kind: 'calendar', from: maxRawDriver, to: start });
  }

  return {
    stepId: step.id,
    start,
    drivers,
    slackLinks: sortSlack(slackLinks)
  };
}
