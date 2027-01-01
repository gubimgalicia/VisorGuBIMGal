import type { ModelId } from '../models/ModelRecord';
import { buildWindowUrl, createBridge, type BridgeTransport, type ChannelFactory } from '../windowBridge';
import type { PlanCosts } from './earnedValue';
import type { GanttPrintOptions } from './ganttPrint';
import type { ImportReport } from './importPlan';
import type { MeasureState } from './quantityDuration';
import type { StepStations } from './timeLocation';
import type {
  ConstructionSchedule,
  NamedBaseline,
  NamedCalendar,
  PlanResource,
  ScheduleBaseline,
  ScheduleStep,
  StepDependency,
  Visual4dPreset,
  WorkCalendar
} from './types';

export type Unscheduled4dMode = 'show' | 'ghost' | 'hide';

export type GanttBridgeLocale = 'es' | 'gl' | 'en';

export type AutoScheduleStrategyKind = 'storey' | 'class' | 'selectionSets';

export type ScheduleExportFormat = 'json' | 'xml' | 'csv';

/** Lightweight summary of the currently selected 3D element on Monitor 1. */
export interface DetachedSelectionSummary {
  modelId: ModelId;
  expressId: number;
  globalId?: string;
  type?: string;
  name?: string;
  storey?: string;
}

/** Summary of loaded IFC models and F6 selection sets sent to the detached Gantt planner. */
export interface DetachedModelSummary {
  readyCount: number;
  totalElements: number;
  unlinkedCount: number;
  storeys: string[];
  classes: string[];
  selectionSets: Array<{ id: string; name: string; colorHex: string }>;
}

export type GanttPrintRequest = Omit<GanttPrintOptions, 'locale' | 'title'>;

/** Full read-only state snapshot pushed from the main 3D viewer window to the detached Gantt planner. */
export interface GanttHostSnapshot {
  schedule: ConstructionSchedule | null;
  activeDate: string;
  /** Who plays the simulation: the planner or the 4D panel, never both. */
  playback: 'planner' | 'panel' | null;
  enabled: boolean;
  visualPreset: Visual4dPreset;
  ghostPending: boolean;
  colorCompletedOriginal: boolean;
  useTaskColors: boolean;
  unscheduledMode: Unscheduled4dMode;
  showCriticalPath: boolean;
  selectedStepId: string | null;
  /** The browser could not keep the plan as it is now for the next session. */
  notSaved?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  stepMatchCounts: Record<string, number>;
  /** From the budget; null until it has some item in the plan. */
  costs?: PlanCosts | null;
  /** Optional per-step constructability issue counts from the latest 4D audit. */
  issueCountsByStepId?: Record<string, { errors: number; warnings: number }>;
  modelSummary: DetachedModelSummary;
  selectedElement: DetachedSelectionSummary | null;
  /** Alignments loaded in the viewer, for the time-location chart. */
  alignments?: ReadonlyArray<{ id: string; name: string }>;
  activeAlignmentId?: string | null;
  /** Stretch of the active alignment of each task; only while the time-location chart is open. */
  stations?: StepStations;
  /** Quantities of the tasks last measured in the model; null when the models changed since. */
  measured?: MeasureState | null;
  /** What the last import changed or left out, until the user closes it. */
  importReport?: ImportReport | null;
  /** What came of the last file saved for the planner. Each one has its own `id`. */
  notice?: { id: number; text: string; failed?: boolean } | null;
  locale: GanttBridgeLocale;
}

const sameValue = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));

/**
 * `next` with the objects of `previous` where they hold the same. Every message brings new ones, so
 * without this a change of date would calculate and draw the whole plan again.
 */
export function keepUnchanged(previous: GanttHostSnapshot | null, next: GanttHostSnapshot): GanttHostSnapshot {
  if (!previous) return next;
  const kept = Object.entries(next).map(([key, value]) => {
    const old = previous[key as keyof GanttHostSnapshot];
    return [key, sameValue(old, value) ? old : value];
  });
  return Object.fromEntries(kept) as GanttHostSnapshot;
}

/** Messages sent from the main 3D viewer (host) to the detached Gantt planner window. */
export type GanttHostToPlannerMsg =
  | { kind: 'snapshot'; payload: GanttHostSnapshot }
  | { kind: 'pong'; ts: number }
  | { kind: 'host-closing' };

/** Commands sent from the detached Gantt planner window back to the main 3D viewer (host). */
export type GanttPlannerToHostMsg =
  | { kind: 'ready' }
  | { kind: 'ping'; ts: number }
  | { kind: 'planner-closing' }
  /** The planner goes on under the 3D model; its window closes next. */
  | { kind: 'dock-planner' }
  | { kind: 'set-playing'; playing: boolean }
  | { kind: 'set-active-date'; date: string }
  | { kind: 'set-enabled'; enabled: boolean }
  | { kind: 'set-visual-preset'; preset: Visual4dPreset }
  | {
      kind: 'set-visual-opts';
      patch: Partial<
        Pick<
          GanttHostSnapshot,
          'ghostPending' | 'colorCompletedOriginal' | 'useTaskColors' | 'unscheduledMode' | 'showCriticalPath'
        >
      >;
    }
  | { kind: 'select-step'; stepId: string | null }
  | { kind: 'upsert-step'; step: ScheduleStep }
  | { kind: 'batch-update-steps'; steps: ScheduleStep[] }
  | { kind: 'remove-step'; stepId: string }
  | { kind: 'add-step-link'; targetStepId: string; link: StepDependency }
  | { kind: 'remove-step-link'; targetStepId: string; predId: string }
  | { kind: 'set-calendar'; calendar: WorkCalendar }
  /** The whole list. Tasks with one that is no longer in it go back to the project calendar. */
  | { kind: 'set-calendars'; calendars: NamedCalendar[] }
  /** The whole list. Tasks lose the resources that are no longer in it. */
  | { kind: 'set-resources'; resources: PlanResource[] }
  /** null clears a value; a missing one stays as it is. */
  | { kind: 'set-tracking'; patch: { status_date?: string | null; baseline?: ScheduleBaseline | null; baselines?: NamedBaseline[] | null; crew_distance_m?: number } }
  | { kind: 'set-schedule'; schedule: ConstructionSchedule | null; enable?: boolean }
  | { kind: 'auto-generate'; strategy: AutoScheduleStrategyKind }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'link-selected-3d'; stepId: string }
  | { kind: 'unlink-guid'; stepId: string; guid: string }
  | { kind: 'focus-step-3d'; stepId: string; isolate: boolean }
  | { kind: 'highlight-unlinked-3d' }
  | { kind: 'print-gantt'; request: GanttPrintRequest }
  | { kind: 'show-time-location'; open: boolean }
  /** The answer comes in `measured` of the snapshot. A new request replaces the one under way. */
  | { kind: 'measure-steps'; requestId: string; stepIds: string[] }
  | { kind: 'cancel-measure'; requestId: string }
  | { kind: 'set-active-alignment'; alignmentId: string }
  | { kind: 'export-schedule'; format: ScheduleExportFormat }
  | { kind: 'import-schedule'; name: string; bytes: Uint8Array }
  | { kind: 'choose-import-project'; projectId: string }
  | { kind: 'close-import-report' };

export { createMemoryBroadcastHub, type BroadcastChannelLike, type ChannelFactory } from '../windowBridge';

export type GanttBridgeEnvelope =
  | { source: 'host'; msg: GanttHostToPlannerMsg }
  | { source: 'planner'; msg: GanttPlannerToHostMsg };

export const GANTT_CHANNEL_PREFIX = 'gubim-gantt-4d:';

/** Builds a deterministic same-origin channel name from a session token. */
export function ganttChannelName(channelId: string): string {
  const clean = channelId.trim() || 'default';
  return clean.startsWith(GANTT_CHANNEL_PREFIX) ? clean : `${GANTT_CHANNEL_PREFIX}${clean}`;
}

/** Builds the URL to open the detached Gantt planner window for a given channel ID. */
export const buildDetachedGanttUrl = (baseHref: string, channelId: string): string => buildWindowUrl(baseHref, 'gantt', channelId);

export type GanttBridgeTransport<TOut, TIn> = BridgeTransport<TOut, TIn>;

/** Creates a typed one-sided bridge transport ('host' or 'planner') over BroadcastChannel. */
export function createGanttBridgeTransport(
  channelId: string,
  role: 'host',
  factory?: ChannelFactory
): GanttBridgeTransport<GanttHostToPlannerMsg, GanttPlannerToHostMsg>;
export function createGanttBridgeTransport(
  channelId: string,
  role: 'planner',
  factory?: ChannelFactory
): GanttBridgeTransport<GanttPlannerToHostMsg, GanttHostToPlannerMsg>;
export function createGanttBridgeTransport(
  channelId: string,
  role: 'host' | 'planner',
  factory?: ChannelFactory
): GanttBridgeTransport<GanttHostToPlannerMsg | GanttPlannerToHostMsg, GanttHostToPlannerMsg | GanttPlannerToHostMsg> {
  return createBridge(ganttChannelName(channelId), role, role === 'host' ? 'planner' : 'host', factory);
}
