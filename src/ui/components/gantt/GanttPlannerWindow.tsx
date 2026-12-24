import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, type Component } from 'solid-js';
import {
  createGanttBridgeTransport,
  type AutoScheduleStrategyKind,
  type GanttHostSnapshot,
  type GanttPlannerToHostMsg
} from '../../../domain/schedule4d/ganttBridge';
import { addDaysIso, resolveScheduleDates, todayIsoUtc } from '../../../domain/schedule4d/schedule';
import type { ConstructionSchedule, ScheduleStep } from '../../../domain/schedule4d/types';
import { getIntlLocale, setLocale, t } from '../../i18n';
import { AlertTriangle, CheckCircle2, ExternalLink, Sparkles, X } from '../icons';
import styles from './GanttChart.module.css';
import type { GanttZoom } from './ganttLayout';
import { GanttTaskEditor } from './GanttTaskEditor';
import { GanttTimeline } from './GanttTimeline';
import { GanttToolbar } from './GanttToolbar';
import {
  cleanColumns,
  compareSteps,
  filterSteps,
  isFiltering,
  nextSort,
  NO_FILTER,
  shownColumns,
  type GanttColumnId,
  type GanttFilter,
  type GanttSort,
  type GanttViewContext
} from './ganttView';
import { GanttViewBar } from './GanttViewBar';

const COLUMNS_KEY = 'gubim-gantt-columns';

/** The columns are a preference of this computer, the same in both windows; storage may be blocked. */
function loadColumns(): GanttColumnId[] {
  try {
    return cleanColumns(JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? 'null'));
  } catch {
    return cleanColumns(null);
  }
}

function saveColumns(columns: readonly GanttColumnId[]): void {
  try {
    localStorage.setItem(COLUMNS_KEY, JSON.stringify(columns));
  } catch {
    // They last until the planner closes.
  }
}

export interface GanttWorkspaceProps {
  /** State of the 4D schedule and the 3D viewer. The workspace keeps no copy of it. */
  snapshot: GanttHostSnapshot;
  /** Every edit leaves as a bridge command: apply it to the store, or send it to the 3D window. */
  onCommand: (msg: GanttPlannerToHostMsg) => void;
  /** Shown as buttons when given (embedded planner). */
  onDetach?: () => void;
  onClose?: () => void;
  /** The planner fills its own window: undo and redo keys work wherever the focus is. */
  standalone?: boolean;
}

type EditorTarget = { stepId: string | null };

const isTextField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

const EmptySchedule: Component<{ snapshot: GanttHostSnapshot; onCommand: GanttWorkspaceProps['onCommand'] }> = (
  props
) => {
  const generate = (strategy: AutoScheduleStrategyKind) => props.onCommand({ kind: 'auto-generate', strategy });
  const hasModel = () => props.snapshot.modelSummary.readyCount > 0;
  return (
    <div class={styles.empty} data-testid="gantt-empty">
      <p>{hasModel() ? t('schedule4d.emptyHint') : t('schedule4d.needModel')}</p>
      <Show when={hasModel()}>
        <div class={styles.group}>
          <Sparkles size={14} />
          <span>{t('schedule4d.autoGenLabel')}</span>
          <button type="button" class="btn btn-secondary btn-xs" onClick={() => generate('storey')}>
            {t('schedule4d.autoGenStorey')}
          </button>
          <button type="button" class="btn btn-secondary btn-xs" onClick={() => generate('class')}>
            {t('schedule4d.autoGenClass')}
          </button>
          <Show when={props.snapshot.modelSummary.selectionSets.length > 0}>
            <button type="button" class="btn btn-secondary btn-xs" onClick={() => generate('selectionSets')}>
              {t('schedule4d.autoGenSets')}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
};

/** Gantt planner: toolbar, chart and task form. Used inside the viewer and in its own window. */
export const GanttWorkspace: Component<GanttWorkspaceProps> = (props) => {
  let rootRef!: HTMLDivElement;
  const [zoom, setZoom] = createSignal<GanttZoom>('week');
  const [playing, setPlaying] = createSignal(false);
  const [speed, setSpeed] = createSignal(5);
  const [editing, setEditing] = createSignal<EditorTarget | null>(null);

  const schedule = createMemo<ConstructionSchedule | null>(() => {
    const current = props.snapshot.schedule;
    return current && current.steps.length > 0 ? current : null;
  });
  const resolved = createMemo(() => {
    const current = schedule();
    return current ? resolveScheduleDates(current) : null;
  });
  const steps = (): ScheduleStep[] => schedule()?.steps ?? [];

  const [filter, setFilter] = createSignal<GanttFilter>(NO_FILTER);
  const [sort, setSort] = createSignal<GanttSort | null>(null);
  const [columns, setColumns] = createSignal<GanttColumnId[]>(loadColumns());
  const changeColumns = (next: GanttColumnId[]) => {
    const clean = cleanColumns(next);
    setColumns(clean);
    saveColumns(clean);
  };
  const viewContext = createMemo<GanttViewContext | null>(() => {
    const current = schedule();
    return current
      ? {
          schedule: current,
          cpmByStepId: resolved()?.cpmByStepId,
          stepMatchCounts: props.snapshot.stepMatchCounts,
          today: todayIsoUtc()
        }
      : null;
  });
  const visible = createMemo(() => {
    const ctx = viewContext();
    return ctx ? filterSteps(filter(), ctx) : undefined;
  });
  const compare = createMemo(() => {
    const ctx = viewContext();
    return ctx ? compareSteps(sort(), ctx, getIntlLocale()) : undefined;
  });
  const drawnColumns = createMemo(() => shownColumns(columns(), Boolean(schedule()?.baseline)));

  /** A date chosen by the user stops playback. */
  const setActiveDate = (date: string) => {
    setPlaying(false);
    if (date !== props.snapshot.activeDate) props.onCommand({ kind: 'set-active-date', date });
  };

  const togglePlay = () => {
    const range = resolved();
    if (playing() || !range) {
      setPlaying(false);
      return;
    }
    if (!props.snapshot.enabled) props.onCommand({ kind: 'set-enabled', enabled: true });
    if (props.snapshot.activeDate >= range.maxDate || props.snapshot.activeDate < range.minDate) {
      props.onCommand({ kind: 'set-active-date', date: range.minDate });
    }
    setPlaying(true);
  };

  createEffect(() => {
    if (!playing()) return;
    const timer = window.setInterval(() => {
      const range = resolved();
      // Each tick starts from the date the 3D window confirmed, so a slow scene slows playback
      // down instead of piling up dates.
      if (!range || props.snapshot.activeDate >= range.maxDate) {
        setPlaying(false);
        return;
      }
      props.onCommand({ kind: 'set-active-date', date: addDaysIso(props.snapshot.activeDate, 1) });
    }, 1000 / speed());
    onCleanup(() => window.clearInterval(timer));
  });

  // The form closes when its task is deleted, here or in the other window.
  createEffect(() => {
    const id = editing()?.stepId;
    if (id && !steps().some((s) => s.id === id)) setEditing(null);
  });

  const handleHistoryKey = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || isTextField(event.target)) return;
    if (rootRef.closest('[inert]')) return;
    const key = event.key.toLowerCase();
    const redo = key === 'y' || (key === 'z' && event.shiftKey);
    if (!redo && key !== 'z') return;
    event.preventDefault();
    if (redo ? props.snapshot.canRedo : props.snapshot.canUndo) {
      props.onCommand({ kind: redo ? 'redo' : 'undo' });
    }
  };
  onMount(() => {
    if (!props.standalone) return;
    // Keys pressed inside the workspace are handled, and stopped, by its own listener.
    window.addEventListener('keydown', handleHistoryKey);
    onCleanup(() => window.removeEventListener('keydown', handleHistoryKey));
  });

  const saveStep = (step: ScheduleStep) => {
    const created = editing()?.stepId === null;
    setEditing(null);
    props.onCommand({ kind: 'upsert-step', step });
    if (!created) return;
    props.onCommand({ kind: 'select-step', stepId: step.id });
    // A detached planner gets the task later: its own filter would then hide what was just added.
    setFilter(NO_FILTER);
  };

  return (
    <div
      class={styles.workspace}
      ref={rootRef}
      tabIndex={-1}
      data-testid="gantt-workspace"
      onKeyDown={(event) => {
        handleHistoryKey(event);
        // The viewer's one-letter CAD shortcuts must not fire from the planner. Escape goes on, so
        // the dialog around an embedded planner can close.
        if (event.key !== 'Escape') event.stopPropagation();
      }}
    >
      <Show when={props.onDetach || props.onClose}>
        <div class={styles.titleBar}>
          <span>{t('gantt.windowTitle')}</span>
          <div class={styles.group}>
            <Show when={props.onDetach}>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                title={t('gantt.detachTitle')}
                data-testid="gantt-detach"
                onClick={() => props.onDetach?.()}
              >
                <ExternalLink size={12} />
                <span>{t('gantt.detachBtn')}</span>
              </button>
            </Show>
            <Show when={props.onClose}>
              <button
                type="button"
                class="btn btn-ghost btn-icon"
                title={t('gantt.closeModalBtn')}
                aria-label={t('gantt.closeModalBtn')}
                data-testid="gantt-close"
                onClick={() => props.onClose?.()}
              >
                <X size={14} />
              </button>
            </Show>
          </div>
        </div>
      </Show>

      <GanttToolbar
        snapshot={props.snapshot}
        zoom={zoom()}
        onZoom={setZoom}
        playing={playing()}
        speed={speed()}
        onTogglePlay={togglePlay}
        onSpeed={setSpeed}
        onActiveDate={setActiveDate}
        onNewStep={() => setEditing({ stepId: null })}
        onCommand={(msg) => props.onCommand(msg)}
      />

      <Show when={schedule()}>
        <GanttViewBar
          filter={filter()}
          onFilter={setFilter}
          shown={visible()?.size ?? steps().length}
          total={steps().length}
          columns={columns()}
          onColumns={changeColumns}
          hasBaseline={Boolean(schedule()?.baseline)}
        />
      </Show>

      <Show when={(resolved()?.cyclicStepIds.length ?? 0) > 0}>
        <div class={styles.warning} role="alert">
          <AlertTriangle size={14} />
          <span>{t('schedule4d.cycleWarning', { count: resolved()?.cyclicStepIds.length ?? 0 })}</span>
        </div>
      </Show>

      <div class={styles.main}>
        <Show when={schedule()} fallback={<EmptySchedule snapshot={props.snapshot} onCommand={props.onCommand} />}>
          {(current) => (
            <GanttTimeline
              schedule={current()}
              minDate={resolved()?.minDate ?? current().start_date}
              maxDate={resolved()?.maxDate ?? current().start_date}
              activeDate={props.snapshot.activeDate}
              zoom={zoom()}
              selectedStepId={props.snapshot.selectedStepId}
              showCriticalPath={props.snapshot.showCriticalPath}
              useTaskColors={props.snapshot.useTaskColors}
              stepMatchCounts={props.snapshot.stepMatchCounts}
              issueCounts={props.snapshot.issueCountsByStepId}
              cpmByStepId={resolved()?.cpmByStepId}
              onCommand={(msg) => props.onCommand(msg)}
              onActiveDate={setActiveDate}
              onEditStep={(stepId) => setEditing({ stepId })}
              columns={drawnColumns()}
              view={{ visible: visible(), compare: compare() }}
              filterKey={isFiltering(filter()) ? JSON.stringify(filter()) : ''}
              sort={sort()}
              onSort={(key) => setSort(nextSort(sort(), key))}
              onClearFilter={() => setFilter(NO_FILTER)}
            />
          )}
        </Show>
        {/* Keyed: each opening mounts a new form with its own draft. */}
        <Show when={editing()} keyed>
          {(target) => (
            <GanttTaskEditor
              step={steps().find((s) => s.id === target.stepId) ?? null}
              steps={steps()}
              calendar={schedule()?.calendar}
              statusDate={schedule()?.status_date}
              equipment={schedule()?.site_equipment ?? []}
              modelSummary={props.snapshot.modelSummary}
              selectedElement={props.snapshot.selectedElement}
              onSave={saveStep}
              onCancel={() => setEditing(null)}
              onDelete={(stepId) => {
                setEditing(null);
                props.onCommand({ kind: 'remove-step', stepId });
              }}
              onLinkSelected={(stepId) => props.onCommand({ kind: 'link-selected-3d', stepId })}
              onUnlinkGuid={(stepId, guid) => props.onCommand({ kind: 'unlink-guid', stepId, guid })}
            />
          )}
        </Show>
      </div>
    </div>
  );
};

const PING_INTERVAL_MS = 2000;
/** Unanswered pings before the viewer counts as gone: loading a large IFC can block it for a while. */
const MAX_UNANSWERED_PINGS = 5;

export interface GanttPlannerWindowProps {
  /** Defaults to the `channel` parameter of the page URL. */
  channelId?: string;
}

/** The planner on its own page (`?view=gantt&channel=<id>`), driven by the 3D viewer window. */
export const GanttPlannerWindow: Component<GanttPlannerWindowProps> = (props) => {
  const channelId = props.channelId ?? new URLSearchParams(window.location.search).get('channel') ?? '';
  const [snapshot, setSnapshot] = createSignal<GanttHostSnapshot | null>(null);
  const [connected, setConnected] = createSignal(true);

  const transport = createGanttBridgeTransport(channelId, 'planner');
  // Counting pings rather than time: browsers slow the timers of a hidden window down.
  let unanswered = 0;

  transport.onMessage((msg) => {
    if (msg.kind === 'host-closing') {
      setConnected(false);
      return;
    }
    unanswered = 0;
    if (msg.kind === 'snapshot') setSnapshot(msg.payload);
    // Back after an interruption: what is on screen may be out of date.
    else if (!connected()) transport.send({ kind: 'ready' });
    setConnected(true);
  });

  onMount(() => {
    transport.send({ kind: 'ready' });
    const timer = window.setInterval(() => {
      if (unanswered >= MAX_UNANSWERED_PINGS) setConnected(false);
      unanswered++;
      transport.send(snapshot() ? { kind: 'ping', ts: Date.now() } : { kind: 'ready' });
    }, PING_INTERVAL_MS);
    const onPageHide = () => transport.send({ kind: 'planner-closing' });
    // A page restored from the back/forward cache has already said goodbye.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) transport.send({ kind: 'ready' });
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    onCleanup(() => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      transport.send({ kind: 'planner-closing' });
      transport.dispose();
    });
  });

  const locale = createMemo(() => snapshot()?.locale);
  createEffect(() => {
    const next = locale();
    if (next) setLocale(next);
    document.title = t('gantt.windowTitle'); // setLocale writes the viewer's title
  });

  return (
    <div class={styles.window} data-testid="gantt-planner-window">
      <div class={styles.titleBar}>
        <span>{t('gantt.windowTitle')}</span>
        <Show when={snapshot() && connected()}>
          <span class={styles.connected} data-testid="gantt-connected">
            <CheckCircle2 size={12} />
            <span>{t('gantt.connectedBadge')}</span>
          </span>
        </Show>
      </div>
      <Show when={!connected()}>
        <div class={styles.warning} role="alert" data-testid="gantt-disconnected">
          <AlertTriangle size={14} />
          <span>{t('gantt.disconnectedWarning')}</span>
        </div>
      </Show>
      <Show when={snapshot()}>
        {(current) => (
          // Without the viewer there is nothing to apply an edit to.
          <div class={styles.windowBody} inert={!connected()}>
            <GanttWorkspace snapshot={current()} onCommand={(msg) => transport.send(msg)} standalone />
          </div>
        )}
      </Show>
    </div>
  );
};
