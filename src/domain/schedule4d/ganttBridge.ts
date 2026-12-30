import type { ModelId } from '../models/ModelRecord';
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
export function buildDetachedGanttUrl(baseHref: string, channelId: string): string {
  const url = new URL(baseHref);
  url.searchParams.set('view', 'gantt');
  url.searchParams.set('channel', channelId);
  return url.toString();
}

/** Minimal BroadcastChannel-compatible interface so tests can inject an in-memory bus. */
export interface BroadcastChannelLike {
  postMessage(data: unknown): void;
  close(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export type ChannelFactory = (name: string) => BroadcastChannelLike;

export interface GanttBridgeTransport<TOut, TIn> {
  send(msg: TOut): void;
  onMessage(listener: (msg: TIn) => void): () => void;
  dispose(): void;
}

function isEnvelope(raw: unknown): raw is GanttBridgeEnvelope {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    (obj.source === 'host' || obj.source === 'planner') &&
    typeof obj.msg === 'object' &&
    obj.msg !== null &&
    typeof (obj.msg as Record<string, unknown>).kind === 'string'
  );
}

function defaultChannelFactory(name: string): BroadcastChannelLike {
  if (typeof BroadcastChannel !== 'undefined') {
    const native = new BroadcastChannel(name);
    let currentHandler: ((ev: { data: unknown }) => void) | null = null;
    return {
      postMessage(data: unknown) {
        native.postMessage(data);
      },
      close() {
        currentHandler = null;
        native.onmessage = null;
        native.close();
      },
      get onmessage() {
        return currentHandler;
      },
      set onmessage(handler: ((ev: { data: unknown }) => void) | null) {
        currentHandler = handler;
        native.onmessage = handler ? (ev) => handler({ data: ev.data }) : null;
      }
    };
  }
  // Safe no-op fallback for non-browser environments without an injected test bus.
  return {
    postMessage() {},
    close() {},
    onmessage: null
  };
}

/**
 * Creates a typed one-sided bridge transport ('host' or 'planner') over BroadcastChannel.
 * Ignores messages originating from the same role so loopback never triggers self-handling.
 */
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
  factory: ChannelFactory = defaultChannelFactory
): GanttBridgeTransport<GanttHostToPlannerMsg | GanttPlannerToHostMsg, GanttHostToPlannerMsg | GanttPlannerToHostMsg> {
  const channel = factory(ganttChannelName(channelId));
  const listeners = new Set<(msg: GanttHostToPlannerMsg | GanttPlannerToHostMsg) => void>();
  let disposed = false;

  channel.onmessage = (ev) => {
    if (disposed || !isEnvelope(ev.data)) return;
    if (ev.data.source === role) return;
    for (const listener of listeners) {
      listener(ev.data.msg);
    }
  };

  return {
    send(msg) {
      if (disposed) return;
      const envelope = { source: role, msg } as GanttBridgeEnvelope;
      channel.postMessage(envelope);
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      channel.onmessage = null;
      channel.close();
    }
  };
}

/** In-memory BroadcastChannel hub for Node unit tests (zero browser globals required). */
export function createMemoryBroadcastHub(): ChannelFactory {
  const rooms = new Map<string, Set<BroadcastChannelLike>>();
  return (name: string): BroadcastChannelLike => {
    let peers = rooms.get(name);
    if (!peers) {
      peers = new Set();
      rooms.set(name, peers);
    }
    const ch: BroadcastChannelLike = {
      onmessage: null,
      postMessage(data: unknown) {
        const cloned = structuredClone(data);
        for (const peer of peers!) {
          if (peer === ch) continue;
          peer.onmessage?.({ data: cloned });
        }
      },
      close() {
        peers!.delete(ch);
      }
    };
    peers.add(ch);
    return ch;
  };
}
