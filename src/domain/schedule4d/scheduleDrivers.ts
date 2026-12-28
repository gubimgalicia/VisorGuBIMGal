import {
  calendarOf,
  compileWorkCalendar,
  snapToWorkingDay,
  type CompiledWorkCalendar
} from './calendar';
import {
  constraintStart,
  linkCandidateStart,
  type ResolvedScheduleResult
} from './schedule';
import {
  isValidIsoDate,
  normalizeStepLinks,
  type ScheduleStep,
  type StepConstraint,
  type StepDependency,
  type WorkCalendar
} from './types';

export type StartDriver =
  | { kind: 'actual'; date: string }
  | { kind: 'constraint'; constraint: StepConstraint }
  | { kind: 'link'; link: StepDependency; candidateStart: string }
  /** Delayed by levelling, to wait for its resources. */
  | { kind: 'leveling'; date: string }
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

const MS_PER_DAY = 86_400_000;

interface CalendarIndex {
  compiledCal: CompiledWorkCalendar;
  workdaysPerWeek: number;
  /** Sorted UTC ms of holidays falling on configured working weekdays, for O(log H) day diffs. */
  workingHolidayMs: number[];
}

interface ResolvedIndex {
  stepsRef: readonly ScheduleStep[];
  stepById: Map<string, ScheduleStep>;
  cyclicSet: ReadonlySet<string>;
  /** Filled as tasks ask for theirs: a plan has a few calendars. */
  calendars: Map<WorkCalendar | undefined, CalendarIndex>;
  /** Memoized ISO-to-UTC-ms conversions for dates seen in this schedule. */
  isoMsCache: Map<string, number>;
}

function isoToUtcMs(iso: string, cache?: Map<string, number>): number {
  const hit = cache?.get(iso);
  if (hit !== undefined) return hit;
  const ms = isValidIsoDate(iso)
    ? Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))
    : Date.UTC(2026, 0, 1);
  cache?.set(iso, ms);
  return ms;
}

function utcDayOfWeek(utcMs: number): number {
  // 1970-01-01 was Thursday (4).
  const dayNum = Math.round(utcMs / MS_PER_DAY);
  return (((dayNum + 4) % 7) + 7) % 7;
}

function lowerBound(sorted: readonly number[], target: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** O(log H) working-day count in `[fromIso, toIso)`, equivalent to `diffScheduleDays`. */
function fastDiffScheduleDays(
  fromIso: string,
  toIso: string,
  index: CalendarIndex,
  isoMsCache: Map<string, number>
): number {
  if (fromIso === toIso) return 0;
  const fromMs = isoToUtcMs(fromIso, isoMsCache);
  const toMs = isoToUtcMs(toIso, isoMsCache);
  if (fromMs === toMs) return 0;
  if (!index.compiledCal.isWorkdaysMode) {
    return Math.round((toMs - fromMs) / MS_PER_DAY) || 0;
  }
  const sign = toMs > fromMs ? 1 : -1;
  const lo = Math.min(fromMs, toMs);
  const hi = Math.max(fromMs, toMs);
  const totalDays = Math.round((hi - lo) / MS_PER_DAY);
  const fullWeeks = Math.floor(totalDays / 7);
  const rem = totalDays - fullWeeks * 7;
  let count = fullWeeks * index.workdaysPerWeek;
  if (rem > 0) {
    const startDow = utcDayOfWeek(lo);
    const mask = index.compiledCal.workdayMask;
    for (let k = 0; k < rem; k++) {
      if ((mask & (1 << ((startDow + k) % 7))) !== 0) count++;
    }
  }
  if (index.workingHolidayMs.length > 0) {
    count -= lowerBound(index.workingHolidayMs, hi) - lowerBound(index.workingHolidayMs, lo);
  }
  return sign * count || 0;
}

// Cache per-result lookup tables so repeated explainStart calls (e.g. from criticalPaths) stay fast.
const indexCache = new WeakMap<ResolvedScheduleResult, ResolvedIndex>();

function calendarIndexOf(index: ResolvedIndex, calendar: WorkCalendar | undefined): CalendarIndex {
  const known = index.calendars.get(calendar);
  if (known) return known;
  const compiledCal = compileWorkCalendar(calendar);
  let workdaysPerWeek = 0;
  for (let d = 0; d < 7; d++) {
    if ((compiledCal.workdayMask & (1 << d)) !== 0) workdaysPerWeek++;
  }
  const workingHolidayMs: number[] = [];
  for (const h of compiledCal.holidays) {
    const ms = isoToUtcMs(h, index.isoMsCache);
    if ((compiledCal.workdayMask & (1 << utcDayOfWeek(ms))) !== 0) workingHolidayMs.push(ms);
  }
  workingHolidayMs.sort((a, b) => a - b);
  const entry = { compiledCal, workdaysPerWeek, workingHolidayMs };
  index.calendars.set(calendar, entry);
  return entry;
}

function getResolvedIndex(resolved: ResolvedScheduleResult): ResolvedIndex {
  const cached = indexCache.get(resolved);
  if (cached && cached.stepsRef === resolved.schedule.steps) return cached;
  const stepById = new Map<string, ScheduleStep>();
  for (const s of resolved.schedule.steps) stepById.set(s.id, s);
  const entry: ResolvedIndex = {
    stepsRef: resolved.schedule.steps,
    stepById,
    cyclicSet: new Set(resolved.cyclicStepIds),
    calendars: new Map(),
    isoMsCache: new Map()
  };
  indexCache.set(resolved, entry);
  return entry;
}

/**
 * Explains why `stepId` starts on its resolved date using the engine's `linkCandidateStart`
 * and `constraintStart`. Returns null when the task does not exist or belongs to a cycle.
 */
export function explainStart(
  resolved: ResolvedScheduleResult,
  stepId: string
): StartExplanation | null {
  const index = getResolvedIndex(resolved);
  const { stepById, cyclicSet, isoMsCache } = index;
  if (cyclicSet.has(stepId)) return null;

  const step = stepById.get(stepId);
  if (!step) return null;

  const calendar = calendarOf(resolved.schedule, step);
  const days = calendarIndexOf(index, calendar);
  const { compiledCal } = days;
  const start = step.start_date;
  const snapsToWorkday = compiledCal.isWorkdaysMode && step.duration_days > 0;
  const snap = (iso: string): string => {
    if (!snapsToWorkday) return iso;
    // Resolved start dates (without actual_start) are already working days; skip work on exact matches.
    if (iso === start && !step.actual_start) return iso;
    const ms = isoToUtcMs(iso, isoMsCache);
    if (
      (compiledCal.workdayMask & (1 << utcDayOfWeek(ms))) !== 0 &&
      !compiledCal.holidays.has(iso)
    ) {
      return iso;
    }
    return snapToWorkingDay(iso, calendar, 'forward');
  };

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
    fastDiffScheduleDays(effectiveCandidate, start, days, isoMsCache);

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

  const levelled = step.leveling ? snap(step.leveling.start_date) : null;
  // Without valid links or an imposing constraint (SNET/FNET), the task keeps its own start date.
  const ownDate = step.leveling ? snap(step.leveling.original_date) : start;
  if (evaluatedLinks.length === 0 && !imposed && ownDate === start) {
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

  if (step.leveling && levelled === start) {
    const { start_date: date } = step.leveling;
    drivers.push({ kind: 'leveling', date });
    if (maxRawDriver === null || date > maxRawDriver) maxRawDriver = date;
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
