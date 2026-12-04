import type { ModelId } from '../models/ModelRecord';

/** Construction activity type (compatible with godot_4d construction_steps.json). */
export type StepKind = 'construct' | 'demolish' | 'temporary';

/** Visual lifecycle state of a step or element at a given calendar date. */
export type StepState = 'pending' | 'active' | 'completed' | 'removed';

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
  phase: string;
  kind: StepKind;
  duration_days: number;
  /** ISO YYYY-MM-DD. Automatically recomputed from `depends_on` + `lag_days` when predecessors exist. */
  start_date: string;
  /** ISO YYYY-MM-DD (exclusive end date = start_date + duration_days). */
  end_date: string;
  /** Finish-to-Start predecessor step IDs. */
  depends_on: string[];
  /** Calendar lag in days after the latest predecessor finishes (negative allowed for overlap). */
  lag_days: number;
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
}

/** Root 4D construction schedule document. */
export interface ConstructionSchedule {
  version: string;
  project_name: string;
  /** Project baseline start date (ISO YYYY-MM-DD). */
  start_date: string;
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
  const ms = Date.parse(`${raw}T00:00:00Z`);
  return Number.isFinite(ms);
}

export function isValidStepKind(raw: unknown): raw is StepKind {
  return raw === 'construct' || raw === 'demolish' || raw === 'temporary';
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
  if (!Array.isArray(raw.ifc_guids) || !raw.ifc_guids.every((g) => typeof g === 'string')) return false;
  return true;
}

export function isValidConstructionSchedule(raw: unknown): raw is ConstructionSchedule {
  if (!isRecord(raw)) return false;
  if (typeof raw.project_name !== 'string') return false;
  if (!isValidIsoDate(raw.start_date)) return false;
  if (!Array.isArray(raw.steps) || !raw.steps.every(isValidScheduleStep)) return false;
  return true;
}
