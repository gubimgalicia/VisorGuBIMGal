import type { ModelId } from '../models/ModelRecord';
import {
  isValidConstructionMethod,
  isValidSiteEquipment,
  isValidStepInstallSpec,
  type ConstructionMethod,
  type SiteEquipment,
  type StepInstallSpec
} from './constructabilityTypes';

/** Construction activity type (compatible with godot_4d construction_steps.json). */
export type StepKind = 'construct' | 'demolish' | 'temporary';

/** Visual lifecycle state of a step or element at a given calendar date. */
export type StepState = 'pending' | 'active' | 'completed' | 'removed';

/** Standard CPM dependency link type between predecessor and successor tasks. */
export type LinkType = 'FS' | 'SS' | 'FF' | 'SF';

/** Per-predecessor dependency link with individual lag/lead in schedule days. */
export interface StepDependency {
  pred_id: string;
  type: LinkType;
  /** Positive = lag, negative = lead (working days when calendar.mode === 'workdays', else calendar days). */
  lag_days: number;
}

/**
 * Date constraint of a task, as in MS Project and P6:
 * - `SNET` / `FNET` start / finish no earlier than: moves the task later, never earlier than its links;
 * - `SNLT` / `FNLT` start / finish no later than: moves nothing, but limits the float (negative when missed);
 * - `MSO` / `MFO` must start / finish on: sets the date even against the links.
 */
export type ConstraintType = 'SNET' | 'SNLT' | 'FNET' | 'FNLT' | 'MSO' | 'MFO';

export const CONSTRAINT_TYPES: readonly ConstraintType[] = ['SNET', 'SNLT', 'FNET', 'FNLT', 'MSO', 'MFO'];

export interface StepConstraint {
  type: ConstraintType;
  /** ISO YYYY-MM-DD. For finish constraints it is the last day of work (inclusive, unlike `end_date`). */
  date: string;
}

/**
 * How a task occupies its stretch of the alignment: a crew that advances through it, towards higher
 * (`forward`) or lower stations, or a work that takes all of it all the time, such as a bridge.
 */
export type StationAdvance = 'forward' | 'backward' | 'fixed';

export const STATION_ADVANCES: readonly StationAdvance[] = ['forward', 'backward', 'fixed'];

/** What the output of a crew is measured in: m³, m², m or units. */
export type ProductionMeasure = 'volume' | 'area' | 'length' | 'count';

export const PRODUCTION_MEASURES: readonly ProductionMeasure[] = ['volume', 'area', 'length', 'count'];

/** The work of a task and how fast it is done, to calculate its duration. */
export interface StepProduction {
  measure: ProductionMeasure;
  /** Output of one crew in a day of the task's calendar. */
  rate_per_day: number;
  crews: number;
  /** Which resource those crews are. Their number is `crews`: it is not repeated in `assignments`. */
  crew_id?: string;
  /** Last quantity accepted, kept so that the plan works without the model. 0 until measured. */
  quantity: number;
  /** The user wrote another duration: it is kept, and the calculated one is only shown. */
  manual_duration?: boolean;
}

/** Calendar configuration controlling whether durations/lags count calendar days or working days. */
export interface WorkCalendar {
  mode: 'calendar' | 'workdays';
  /** JS UTC weekday numbers 0=Sun..6=Sat. Defaults to [1, 2, 3, 4, 5] when mode === 'workdays'. */
  workdays?: number[];
  /** Non-working ISO YYYY-MM-DD dates (holidays). */
  holidays?: string[];
}

/** One more calendar of the plan, for the tasks that name it in `calendar_id`. */
export interface NamedCalendar extends WorkCalendar {
  id: string;
  name: string;
}

export type ResourceKind = 'crew' | 'machine';

export const RESOURCE_KINDS: readonly ResourceKind[] = ['crew', 'machine'];

export interface PlanResource {
  id: string;
  name: string;
  kind: ResourceKind;
  /** Units available. May be 0 or have decimals (half a day). */
  units: number;
  /** Changes of availability, by date. `units` holds before the first one. */
  availability?: Array<{ from_date: string; units: number }>;
}

export interface StepAssignment {
  resource_id: string;
  units: number;
}

/** Part of an item of the budget that a task carries out (docs/21). */
export interface StepCostLink {
  /** `BudgetItem.id`: the codes from the first chapter down. */
  item_id: string;
  /** Above 0 and up to 1. All the tasks of an item add up to 1 at most; the rest is not scheduled. */
  share: number;
}

/** Delay given to a task by levelling. A field of its own, so that no user constraint is overwritten. */
export interface StepLeveling {
  /** The task does not start before this date. */
  start_date: string;
  /** Its start before levelling: the engine stores the calculated date, and the old one would be lost. */
  original_date: string;
}

/** High-level 3D visualization preset for inspecting the model on a specific 4D date. */
export type Visual4dPreset = 'status' | 'as-built' | 'task-colors' | 'variance';

/** Critical Path Method (CPM) metrics calculated for a single schedule step. */
export interface CpmStepMetrics {
  earlyStart: string;
  earlyFinish: string;
  lateStart: string;
  lateFinish: string;
  /** Negative when a constraint or deadline cannot be met: the days the task is late. */
  totalFloatDays: number;
  freeFloatDays: number;
  isCritical: boolean;
}

/** Generic property-set matching rule (IfcMapping / IFCScheduleGenerator). */
export interface StepPsetFilter {
  pset?: string;
  property: string;
  value: string;
}

/**
 * One construction task/step in a 4D schedule.
 * Field names match `construction_steps.json` from `godot_4d` v0.7.3 for direct interchange.
 */
export interface ScheduleStep {
  id: string;
  name: string;
  /** Place in the work breakdown structure: levels separated by ` / ` (see `wbs.ts`). */
  phase: string;
  kind: StepKind;
  /** Planned duration. `end_date` departs from it once the task has actual dates. */
  duration_days: number;
  /** ISO YYYY-MM-DD. Automatically recomputed from predecessors when dependencies exist. */
  start_date: string;
  /** ISO YYYY-MM-DD (exclusive end date = start_date + duration_days in schedule days). */
  end_date: string;
  /** Finish-to-Start predecessor step IDs (kept in sync with `links` for legacy interchange). */
  depends_on: string[];
  /** Default calendar lag in days after predecessor (kept in sync with `links[0]` when present). */
  lag_days: number;
  /** Canonical per-predecessor typed dependencies (FS/SS/FF/SF + individual lag). */
  links?: StepDependency[];
  /** Optional date constraint. Without one the task starts as soon as its links allow. */
  constraint?: StepConstraint;
  /** Optional deadline: last day (inclusive) to finish. Moves nothing, but limits the float. */
  deadline?: string;
  /** 0 to 100. */
  percent_complete?: number;
  /**
   * Days left after the status date, when they do not follow from the percentage (P6). Below 1 when
   * the task was shortened by more than it had left; it counts as 1 (see `remainingDays`).
   */
  remaining_days?: number;
  /** Real first day. It fixes the start: links and constraints no longer move the task. */
  actual_start?: string;
  /** Real last day of work (inclusive). Only with `actual_start`. */
  actual_finish?: string;
  /** Forward when absent. Only for the time-location chart. */
  station_advance?: StationAdvance;
  color?: string;
  ifc_guids: string[];
  pset_filter?: StepPsetFilter;
  /** Optional F6 Selection Set ID linked to this task. */
  selection_set_id?: string;
  /** Optional IFC classes matched by this task (e.g. `['IfcColumn']`). */
  ifc_classes?: string[];
  /** Optional storey name filter (used by auto-generation). */
  storey?: string;
  notes?: string;
  /** Optional 4D constructability installation method, equipment & maneuver overrides. */
  install?: StepInstallSpec;
  /** Quantity and output from which the duration is calculated. It changes no date by itself. */
  production?: StepProduction;
  /** One of the plan's `calendars`. Without it, or once deleted, the project calendar applies. */
  calendar_id?: string;
  /** Resources it needs every working day, besides the crews of `production` (see `demandOf`). */
  assignments?: StepAssignment[];
  /** Items of the budget that it carries out, whole or in part. They change no date. */
  cost_links?: StepCostLink[];
  /** What it has really cost so far, written by the user. Never calculated. */
  actual_cost?: number;
  /** Ignored by tasks that have started and by `MSO` and `MFO`. Remove it with `withoutLeveling`. */
  leveling?: StepLeveling;
}

/** Dates of a task in the baseline, with the same meaning as in `ScheduleStep`. */
export interface BaselineDates {
  start_date: string;
  end_date: string;
  duration_days: number;
  /** What it cost when the baseline was saved: a new price must not change the past. */
  cost?: number;
  /** Of `ScheduleBaseline.work`. */
  calendar_id?: string;
}

/** The approved plan, to compare the current dates with. */
export interface ScheduleBaseline {
  /** Which one of `baselines` it is. Absent in plans from before there were several. */
  id?: string;
  name?: string;
  saved_on?: string;
  /** Of the costs of its tasks: an ISO code, or empty when the budget named none. */
  currency?: string;
  /** Working days when it was saved: a new holiday must not change the past. Absent in older ones. */
  work?: Pick<ConstructionSchedule, 'calendar' | 'calendars'>;
  steps: Record<string, BaselineDates>;
}

export interface NamedBaseline extends ScheduleBaseline {
  id: string;
  name: string;
}

/** As many as MS Project keeps. */
export const MAX_BASELINES = 11;

/** Root 4D construction schedule document. */
export interface ConstructionSchedule {
  version: string;
  project_name: string;
  /** Project baseline start date (ISO YYYY-MM-DD). */
  start_date: string;
  /** Optional working-day calendar configuration (defaults to calendar days when omitted). */
  calendar?: WorkCalendar;
  /** Other calendars, for the tasks that do not follow the project one. */
  calendars?: NamedCalendar[];
  /** Crews and machines that the tasks share. */
  resources?: PlanResource[];
  /** Last day whose progress is recorded; remaining work is forecast from the next one. */
  status_date?: string;
  /** The active baseline: the one that the chart, the variance and the 3D view compare with. */
  baseline?: ScheduleBaseline;
  /** Every saved baseline, the active one included. Never changed in place: copies share them. */
  baselines?: NamedBaseline[];
  /** Metres to keep between two crews that advance along the alignment. None when absent. */
  crew_distance_m?: number;
  /** Optional project-wide default construction method (precast vs. cast-in-situ). */
  default_method?: ConstructionMethod;
  /** Optional site cranes and concrete pumps placed on the construction site. */
  site_equipment?: SiteEquipment[];
  steps: ScheduleStep[];
}

/** Phase summary anchor metadata for MS Project XML export. */
export interface PhaseAnchorGroup {
  phase: string;
  anchor_id: string;
  terminal_id: string;
  step_ids: string[];
  start_date: string;
  end_date: string;
}

/** Resolved element matches for each step ID: `stepId -> modelId -> expressIds[]`. */
export type StepMatchesMap = Record<string, Record<ModelId, number[]>>;

export const SCHEDULE_4D_VERSION = '1.0';

export const STEP_COLORS: readonly string[] = [
  '#f59e0b', // amber (active work)
  '#0099cc', // Galicia sky blue
  '#22c55e', // green
  '#a855f7', // purple
  '#f97316', // orange
  '#14b8a6', // teal
  '#ec4899', // pink
  '#ef4444'  // red (demolition)
];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function isValidIsoDate(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !ISO_DATE_RE.test(raw)) return false;
  return rollIsoDate(raw) === raw;
}

/** `2026-02-30` as `2026-03-02`; undefined for what is not a date at all. */
export function rollIsoDate(raw: string): string | undefined {
  if (!ISO_DATE_RE.test(raw)) return undefined;
  const [month, day] = [Number(raw.slice(5, 7)), Number(raw.slice(8))];
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  if (day <= 28) return raw;
  const date = new Date(`${raw.slice(0, 8)}01T00:00:00Z`);
  date.setUTCDate(day);
  return date.toISOString().slice(0, 10);
}

const DATE_KEY_RE = /^(?:date|deadline|saved_on|holidays|actual_(?:start|finish)|\w+_date|\w+Date|activeFrom|activeTo)$/;

/**
 * Copy of plan data with the impossible dates of its date fields rolled over. Files, and sessions
 * saved before those dates were refused, may hold one, and it must not cost the whole plan.
 */
export function rollPlanDates(raw: unknown, key = ''): unknown {
  if (typeof raw === 'string') return DATE_KEY_RE.test(key) ? (rollIsoDate(raw) ?? raw) : raw;
  if (Array.isArray(raw)) return raw.map((item) => rollPlanDates(item, key === 'holidays' ? key : ''));
  if (!isRecord(raw)) return raw;
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, rollPlanDates(v, k)]));
}

export function isValidStepKind(raw: unknown): raw is StepKind {
  return raw === 'construct' || raw === 'demolish' || raw === 'temporary';
}

export function isValidLinkType(raw: unknown): raw is LinkType {
  return raw === 'FS' || raw === 'SS' || raw === 'FF' || raw === 'SF';
}

export function isValidVisual4dPreset(raw: unknown): raw is Visual4dPreset {
  return raw === 'status' || raw === 'as-built' || raw === 'task-colors' || raw === 'variance';
}

export function isValidStepDependency(raw: unknown): raw is StepDependency {
  if (!isRecord(raw)) return false;
  if (typeof raw.pred_id !== 'string' || !raw.pred_id.trim()) return false;
  if (!isValidLinkType(raw.type)) return false;
  if (typeof raw.lag_days !== 'number' || !Number.isFinite(raw.lag_days)) return false;
  return true;
}

export function isValidStepConstraint(raw: unknown): raw is StepConstraint {
  return isRecord(raw) && CONSTRAINT_TYPES.includes(raw.type as ConstraintType) && isValidIsoDate(raw.date);
}

export function isValidStationAdvance(raw: unknown): raw is StationAdvance {
  return STATION_ADVANCES.includes(raw as StationAdvance);
}

export function isValidStepProduction(raw: unknown): raw is StepProduction {
  const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  return (
    isRecord(raw) &&
    PRODUCTION_MEASURES.includes(raw.measure as ProductionMeasure) &&
    positive(raw.rate_per_day) &&
    positive(raw.crews) &&
    (raw.quantity === 0 || positive(raw.quantity)) &&
    (raw.manual_duration === undefined || typeof raw.manual_duration === 'boolean') &&
    (raw.crew_id === undefined || typeof raw.crew_id === 'string')
  );
}

export function isValidCrewDistance(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0;
}

export function isValidWorkCalendar(raw: unknown): raw is WorkCalendar {
  if (!isRecord(raw)) return false;
  if (raw.mode !== 'calendar' && raw.mode !== 'workdays') return false;
  if (
    raw.workdays !== undefined &&
    (!Array.isArray(raw.workdays) ||
      !raw.workdays.every((d) => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6))
  ) {
    return false;
  }
  if (raw.holidays !== undefined && (!Array.isArray(raw.holidays) || !raw.holidays.every(isValidIsoDate))) {
    return false;
  }
  return true;
}

const hasIdAndName = (raw: Record<string, unknown>): boolean =>
  typeof raw.id === 'string' && Boolean(raw.id.trim()) && typeof raw.name === 'string';

const isValidUnits = (raw: unknown): raw is number =>
  typeof raw === 'number' && Number.isFinite(raw) && raw >= 0;

export function isValidNamedCalendar(raw: unknown): raw is NamedCalendar {
  return isRecord(raw) && hasIdAndName(raw) && isValidWorkCalendar(raw);
}

export function isValidPlanResource(raw: unknown): raw is PlanResource {
  return (
    isRecord(raw) &&
    hasIdAndName(raw) &&
    RESOURCE_KINDS.includes(raw.kind as ResourceKind) &&
    isValidUnits(raw.units) &&
    (raw.availability === undefined ||
      (Array.isArray(raw.availability) &&
        raw.availability.every((a) => isRecord(a) && isValidIsoDate(a.from_date) && isValidUnits(a.units))))
  );
}

export function isValidStepAssignment(raw: unknown): raw is StepAssignment {
  return (
    isRecord(raw) &&
    typeof raw.resource_id === 'string' &&
    Boolean(raw.resource_id.trim()) &&
    isValidUnits(raw.units)
  );
}

function isValidStepCostLink(raw: unknown): raw is StepCostLink {
  return (
    isRecord(raw) &&
    typeof raw.item_id === 'string' &&
    raw.item_id !== '' &&
    typeof raw.share === 'number' &&
    raw.share > 0 &&
    raw.share <= 1
  );
}

/** The good ones. A wrong link is no reason to reject the plan, so `isValidScheduleStep` does not look at them. */
export function cleanCostLinks(raw: unknown): StepCostLink[] | undefined {
  const links = (Array.isArray(raw) ? raw : []).filter(isValidStepCostLink);
  return links.length > 0 ? links.map(({ item_id, share }) => ({ item_id, share })) : undefined;
}

export function isValidStepLeveling(raw: unknown): raw is StepLeveling {
  return isRecord(raw) && isValidIsoDate(raw.start_date) && isValidIsoDate(raw.original_date);
}

/** All of them valid and no id twice. */
function isListOf<T extends { id: string }>(raw: unknown, isValid: (item: unknown) => item is T): raw is T[] {
  return Array.isArray(raw) && raw.every(isValid) && new Set(raw.map((item) => item.id)).size === raw.length;
}

/** The task without its levelling delay, back on the start it had: `start_date` holds the delayed one. */
export function withoutLeveling(step: ScheduleStep): ScheduleStep {
  if (!step.leveling) return step;
  const { leveling, ...rest } = step;
  // A real start is not the work of levelling.
  return step.actual_start ? rest : { ...rest, start_date: leveling.original_date };
}

/**
 * Returns the canonical list of typed predecessor links for a step.
 * Uses `step.links` when provided; otherwise upgrades legacy `depends_on` + `lag_days` into FS links.
 */
export function normalizeStepLinks(
  step: Pick<ScheduleStep, 'id' | 'depends_on' | 'lag_days' | 'links'>
): StepDependency[] {
  if (Array.isArray(step.links)) {
    const seen = new Map<string, StepDependency>();
    for (const link of step.links) {
      if (!link || typeof link.pred_id !== 'string') continue;
      const predId = link.pred_id.trim();
      if (!predId || predId === step.id) continue;
      const type: LinkType = isValidLinkType(link.type) ? link.type : 'FS';
      const lag = Math.round(Number.isFinite(link.lag_days) ? link.lag_days : 0);
      seen.set(`${predId}:${type}`, { pred_id: predId, type, lag_days: lag });
    }
    return [...seen.values()];
  }
  const lag = Math.round(Number.isFinite(step.lag_days) ? step.lag_days : 0);
  const uniquePreds = [...new Set((step.depends_on ?? []).map((d) => d.trim()).filter((d) => d && d !== step.id))];
  return uniquePreds.map((pred_id) => ({ pred_id, type: 'FS', lag_days: lag }));
}

export function isValidScheduleStep(raw: unknown): raw is ScheduleStep {
  if (!isRecord(raw)) return false;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return false;
  if (typeof raw.name !== 'string' || !raw.name.trim()) return false;
  if (typeof raw.phase !== 'string') return false;
  if (!isValidStepKind(raw.kind)) return false;
  if (typeof raw.duration_days !== 'number' || !Number.isFinite(raw.duration_days) || raw.duration_days < 0) {
    return false;
  }
  if (!isValidIsoDate(raw.start_date) || !isValidIsoDate(raw.end_date)) return false;
  if (!Array.isArray(raw.depends_on) || !raw.depends_on.every((d) => typeof d === 'string')) return false;
  if (typeof raw.lag_days !== 'number' || !Number.isFinite(raw.lag_days)) return false;
  if (raw.links !== undefined && (!Array.isArray(raw.links) || !raw.links.every(isValidStepDependency))) {
    return false;
  }
  if (raw.constraint !== undefined && !isValidStepConstraint(raw.constraint)) return false;
  if (raw.deadline !== undefined && !isValidIsoDate(raw.deadline)) return false;
  if (raw.station_advance !== undefined && !isValidStationAdvance(raw.station_advance)) return false;
  if (raw.actual_start !== undefined && !isValidIsoDate(raw.actual_start)) return false;
  if (raw.actual_finish !== undefined && !isValidIsoDate(raw.actual_finish)) return false;
  if (
    raw.percent_complete !== undefined &&
    !(typeof raw.percent_complete === 'number' && raw.percent_complete >= 0 && raw.percent_complete <= 100)
  ) {
    return false;
  }
  if (
    raw.remaining_days !== undefined &&
    !(typeof raw.remaining_days === 'number' && Number.isFinite(raw.remaining_days))
  ) {
    return false;
  }
  if (raw.install !== undefined && !isValidStepInstallSpec(raw.install)) {
    return false;
  }
  if (raw.production !== undefined && !isValidStepProduction(raw.production)) return false;
  if (raw.calendar_id !== undefined && typeof raw.calendar_id !== 'string') return false;
  if (
    raw.assignments !== undefined &&
    (!Array.isArray(raw.assignments) || !raw.assignments.every(isValidStepAssignment))
  ) {
    return false;
  }
  if (raw.leveling !== undefined && !isValidStepLeveling(raw.leveling)) return false;
  if (!Array.isArray(raw.ifc_guids) || !raw.ifc_guids.every((g) => typeof g === 'string')) return false;
  return true;
}

export function isValidBaseline(raw: unknown): raw is ScheduleBaseline {
  return (
    isRecord(raw) &&
    (raw.saved_on === undefined || isValidIsoDate(raw.saved_on)) &&
    (raw.id === undefined || typeof raw.id === 'string') &&
    (raw.name === undefined || typeof raw.name === 'string') &&
    (raw.work === undefined ||
      (isRecord(raw.work) &&
        (raw.work.calendar === undefined || isValidWorkCalendar(raw.work.calendar)) &&
        (raw.work.calendars === undefined || isListOf(raw.work.calendars, isValidNamedCalendar)))) &&
    isRecord(raw.steps) &&
    Object.values(raw.steps).every(
      (s) =>
        isRecord(s) &&
        isValidIsoDate(s.start_date) &&
        isValidIsoDate(s.end_date) &&
        typeof s.duration_days === 'number' &&
        s.duration_days >= 0
    )
  );
}

export function isValidBaselineList(raw: unknown): raw is NamedBaseline[] {
  return (
    Array.isArray(raw) &&
    raw.length <= MAX_BASELINES &&
    raw.every((b) => isValidBaseline(b) && Boolean(b.id) && b.name !== undefined) &&
    new Set(raw.map((b) => b.id)).size === raw.length
  );
}

export function isValidConstructionSchedule(raw: unknown): raw is ConstructionSchedule {
  if (!isRecord(raw)) return false;
  if (typeof raw.project_name !== 'string') return false;
  if (!isValidIsoDate(raw.start_date)) return false;
  if (raw.calendar !== undefined && !isValidWorkCalendar(raw.calendar)) return false;
  if (raw.calendars !== undefined && !isListOf(raw.calendars, isValidNamedCalendar)) return false;
  if (raw.resources !== undefined && !isListOf(raw.resources, isValidPlanResource)) return false;
  if (raw.status_date !== undefined && !isValidIsoDate(raw.status_date)) return false;
  if (raw.crew_distance_m !== undefined && !isValidCrewDistance(raw.crew_distance_m)) return false;
  if (raw.baseline !== undefined && !isValidBaseline(raw.baseline)) return false;
  if (raw.baselines !== undefined && !isValidBaselineList(raw.baselines)) return false;
  if (raw.default_method !== undefined && !isValidConstructionMethod(raw.default_method)) return false;
  if (
    raw.site_equipment !== undefined &&
    (!Array.isArray(raw.site_equipment) || !raw.site_equipment.every(isValidSiteEquipment))
  ) {
    return false;
  }
  if (!Array.isArray(raw.steps) || !raw.steps.every(isValidScheduleStep)) return false;
  return true;
}
