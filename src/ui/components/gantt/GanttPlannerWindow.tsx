import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type Component } from 'solid-js';
import {
  createGanttBridgeTransport,
  keepUnchanged,
  type AutoScheduleStrategyKind,
  type GanttHostSnapshot,
  type GanttPlannerToHostMsg
} from '../../../domain/schedule4d/ganttBridge';
import { applyLeveling, clearLeveling, isLevelingApplied, levelSchedule } from '../../../domain/schedule4d/leveling';
import { isOverloaded, overloadedSteps, resourceLoads } from '../../../domain/schedule4d/resourceLoad';
import { criticalPaths } from '../../../domain/schedule4d/criticalPaths';
import { PLAN_FILES } from '../../../domain/schedule4d/importPlan';
import { reviewDurations } from '../../../domain/schedule4d/quantityDuration';
import { addDaysIso, resolveSharedPlan, stepBindingKey, todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { explainStart } from '../../../domain/schedule4d/scheduleDrivers';
import type { ConstructionSchedule, ScheduleStep } from '../../../domain/schedule4d/types';
import { everyBaselineStep } from '../../../domain/schedule4d/tracking';
import { wbsParts } from '../../../domain/schedule4d/wbs';
import { buildTimeLocation, findStationConflicts } from '../../../domain/schedule4d/timeLocation';
import {
  moveInWbs,
  placeInWbs,
  type WbsMove,
  type WbsMoveResult,
  type WbsPlace,
  type WbsSource
} from '../../../domain/schedule4d/wbsMove';
import { getIntlLocale, setLocale, t } from '../../i18n';
import { AlertTriangle, CheckCircle2, ExternalLink, FileUp, Maximize2, Minimize2, PanelBottom, Plus, Sparkles, X, XCircle } from '../icons';
import styles from './GanttChart.module.css';
import { GanttBulkBar } from './GanttBulkBar';
import {
  applyDurations,
  changeSteps,
  linkInSequence,
  pasteSteps,
  removeSteps,
  shiftSteps,
  TASKS_MIME,
  tasksFromClipboard,
  tasksToClipboard,
  type BulkResult
} from './ganttBulk';
import { CalendarsPanel } from './CalendarsPanel';
import { CompareSidebar } from './CompareSidebar';
import { CriticalPathsPanel } from './CriticalPathsPanel';
import { DurationReviewPanel } from './DurationReviewPanel';
import type { GanttZoom } from './ganttLayout';
import { newMeasureId } from './production';
import { ImportReportView } from './ImportReportView';
import { GanttTaskEditor } from './GanttTaskEditor';
import { STATION_ADVANCES, type StationAdvance } from '../../../domain/schedule4d/types';
import { advanceLabel, GanttTimeline } from './GanttTimeline';
import { LevelingPanel } from './LevelingPanel';
import { ResourceHistogram } from './ResourceHistogram';
import { ResourcesPanel } from './ResourcesPanel';
import { ScheduleHealthPanel } from './ScheduleHealthPanel';
import { stepCodes } from './ganttView';
import { blankStep } from './tableEdit';
import { costCurve } from '../../../domain/cost/costSchedule';
import { earnedValue, hasFrozenCosts, linkedCosts } from '../../../domain/schedule4d/earnedValue';
import { CostCurveChart } from '../cost/CostCurveChart';
import { StatusLine } from './StatusLine';
import { TaskDriversPanel } from './TaskDriversPanel';
import { TimeLocationChart } from './TimeLocationChart';
import { GanttToolbar, type SidePanel } from './GanttToolbar';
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
  /** Shown as buttons when given: to its own window, under the 3D model, over it, and closed. */
  onDetach?: () => void;
  onDock?: () => void;
  maximised?: boolean;
  onMaximise?: (maximised: boolean) => void;
  onClose?: () => void;
  /** The planner fills its own window: undo and redo keys work wherever the focus is. */
  standalone?: boolean;
}

type EditorTarget = { stepId: string | null };

const isTextField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

const isInGroup = (step: ScheduleStep, source: WbsSource): boolean =>
  source.kind === 'group' &&
  wbsParts(source.path).every((part, i) => wbsParts(step.phase)[i] === part);

/** Copy and paste belong to a field with selected text, and to any field outside the task table. */
const ownsClipboard = (target: EventTarget | null, copying: boolean): boolean => {
  const text = () => window.getSelection()?.toString() !== '';
  if (!isTextField(target)) return copying && text();
  if (!(target as HTMLElement).closest('[role="row"]')) return true;
  if (!copying) return false;
  const { selectionStart, selectionEnd } = target as HTMLInputElement; // null in date and number fields
  return selectionStart !== selectionEnd || text();
};

const EmptySchedule: Component<{
  snapshot: GanttHostSnapshot;
  onCommand: GanttWorkspaceProps['onCommand'];
  onImport: () => void;
  onNewStep: () => void;
}> = (props) => {
  const generate = (strategy: AutoScheduleStrategyKind) => props.onCommand({ kind: 'auto-generate', strategy });
  const hasModel = () => props.snapshot.modelSummary.readyCount > 0;
  return (
    <div class={styles.empty} data-testid="gantt-empty">
      <p>{t('gantt.emptyPlan')}</p>
      <div class={styles.group}>
        <button type="button" class="btn btn-primary btn-xs" data-testid="gantt-empty-import" onClick={() => props.onImport()}>
          <FileUp size={12} />
          <span>{t('gantt.importPlan')}</span>
        </button>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="gantt-empty-new" onClick={() => props.onNewStep()}>
          <Plus size={12} />
          <span>{t('schedule4d.newStepBtn')}</span>
        </button>
      </div>
      <Show when={hasModel()} fallback={<p>{t('gantt.emptyNoModel')}</p>}>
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
  /** The plan also without tasks: it keeps its calendars, resources, equipment and baselines. */
  const plan = (): Partial<ConstructionSchedule> => props.snapshot.schedule ?? {};
  const resolved = createMemo(() => {
    const current = schedule();
    return current ? resolveSharedPlan(current) : null;
  });
  const steps = (): ScheduleStep[] => schedule()?.steps ?? [];

  const [filter, setFilter] = createSignal<GanttFilter>(NO_FILTER);
  // Without resources the box of this filter is not shown, so it goes off and stays off.
  createEffect(() => {
    if (filter().overloadedOnly && !schedule()?.resources?.length) setFilter({ ...filter(), overloadedOnly: false });
  });
  const [sort, setSort] = createSignal<GanttSort | null>(null);
  const [columns, setColumns] = createSignal<GanttColumnId[]>(loadColumns());
  const changeColumns = (next: GanttColumnId[]) => {
    const clean = cleanColumns(next);
    setColumns(clean);
    saveColumns(clean);
  };
  // Every snapshot brings new objects: the same loads must not draw the histogram again.
  const loads = createMemo(
    () => {
      const plan = resolved();
      return plan ? resourceLoads(plan) : [];
    },
    [],
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) }
  );
  const overloaded = createMemo((): ReadonlyMap<string, readonly string[]> => overloadedSteps(loads()));
  const costs = () => linkedCosts(props.snapshot.costs);
  const viewContext = createMemo<GanttViewContext | null>(() => {
    const current = schedule();
    return current
      ? {
          schedule: current,
          cpmByStepId: resolved()?.cpmByStepId,
          stepMatchCounts: props.snapshot.stepMatchCounts,
          costs: costs(),
          today: todayIsoUtc(),
          overloaded: overloaded()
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
  const columnData = createMemo(() => ({
    baseline: Boolean(schedule()?.baseline),
    costs: Boolean(costs()),
    frozenCosts: hasFrozenCosts(schedule()?.baseline),
    actualCosts: Boolean(schedule()?.steps.some((s) => s.actual_cost !== undefined))
  }));
  const drawnColumns = createMemo(() => shownColumns(columns(), columnData()));

  // --- Selection and bulk edits -------------------------------------------

  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [notice, setNotice] = createSignal('');
  const primaryId = createMemo(() => props.snapshot.selectedStepId);
  // A task selected elsewhere (3D panel, other window) replaces the selection.
  createEffect(
    on(primaryId, (id) => {
      if (id === null) setPicked(new Set<string>());
      else if (!picked().has(id)) {
        setPicked(new Set([id]));
        setPickedGroup(null);
      }
    })
  );
  /** Only tasks that exist and pass the filter: nobody should change what they cannot see. */
  const selection = createMemo<ReadonlySet<string>>(() => {
    const ids = picked();
    const shown = visible();
    return new Set(steps().flatMap((s) => (ids.has(s.id) && (!shown || shown.has(s.id)) ? [s.id] : [])));
  });
  const [pickedGroup, setPickedGroup] = createSignal<string | null>(null);
  const select = (ids: ReadonlySet<string>, primary: string | null, group: string | null = null) => {
    setNotice('');
    setPickedGroup(group);
    setPicked(ids);
    if (primary !== primaryId()) props.onCommand({ kind: 'select-step', stepId: primary });
  };
  const applyBulk = (result: BulkResult) => {
    const total = selection().size;
    if (result.changed) props.onCommand({ kind: 'batch-update-steps', steps: result.steps });
    setNotice(result.done < total ? t('gantt.bulkPartial', { done: result.done, total }) : '');
  };
  const canReorder = () => sort() === null && !isFiltering(filter());
  const applyOutline = (result: WbsMoveResult | null) => {
    if (!result) return;
    props.onCommand({ kind: 'batch-update-steps', steps: result.steps });
    if (result.path !== undefined) setPickedGroup(result.path);
  };
  const moveOutline = (move: WbsMove) => {
    if (!canReorder() || selection().size === 0) return;
    const path = pickedGroup();
    applyOutline(
      moveInWbs(steps(), path === null ? { kind: 'steps', ids: selection() } : { kind: 'group', path }, move)
    );
  };
  const placeOutline = (source: WbsSource, place: WbsPlace) => {
    const result = placeInWbs(steps(), source, place);
    if (result?.path !== undefined) {
      const ids = steps().filter((s) => isInGroup(s, source)).map((s) => s.id);
      select(new Set(ids), ids[0] ?? null);
    } else if (source.kind === 'steps') {
      select(source.ids, primaryId() && source.ids.has(primaryId()!) ? primaryId() : [...source.ids][0]);
    }
    applyOutline(result);
  };
  /** Alt+Shift+arrows, as in other planners. They work from the fields of a row too. */
  const handleOutlineKey = (event: KeyboardEvent) => {
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || editing()) return;
    const move = ({ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'outdent', ArrowRight: 'indent' } as const)[event.key];
    if (!move || rootRef.closest('[inert]')) return;
    if (isTextField(event.target) && !(event.target as HTMLElement).closest('[role="row"]')) return;
    event.preventDefault();
    rootRef.focus({ preventScroll: true }); // commits the field, whose row is about to move
    moveOutline(move);
  };
  const moveSelection = (days: number) => {
    const current = schedule();
    if (current && selection().size > 0) applyBulk(shiftSteps(current, selection(), days));
  };
  /** In the order of the outline, whatever the order in which they were picked. */
  const linkSelection = () => {
    if (selection().size < 2) return;
    const order = [...stepCodes(steps()).keys()].filter((id) => selection().has(id));
    const result = linkInSequence(steps(), order);
    if (result.added > 0) props.onCommand({ kind: 'batch-update-steps', steps: result.steps });
    setNotice(
      [
        t('gantt.bulkLinked', { count: result.added }),
        ...(result.skipped > 0 ? [t('gantt.bulkLinkSkipped', { count: result.skipped })] : [])
      ].join('. ')
    );
  };
  /** Tasks sent to a viewer in another window that are not back yet: the next one goes on from them. */
  let sent: ScheduleStep[] = [];
  createEffect(() => {
    const here = new Set(steps().map((s) => s.id));
    sent = sent.filter((s) => !here.has(s.id));
  });
  const addStep = (name: string) => {
    const all = [...steps(), ...sent];
    const lastId = [...stepCodes(steps()).keys()].at(-1);
    const last = sent.at(-1) ?? steps().find((s) => s.id === lastId);
    const step = { ...blankStep(all, everyBaselineStep(plan()), last), name, duration_days: 1 };
    sent.push(step);
    props.onCommand({ kind: 'upsert-step', step });
    setRevealed({ stepId: step.id });
  };
  const deleteSelection = () => {
    if (selection().size === 0) return;
    props.onCommand({ kind: 'batch-update-steps', steps: removeSteps(steps(), selection()) });
    select(new Set<string>(), null);
  };
  const addCopies = (copied: readonly ScheduleStep[]) => {
    if (copied.length === 0) return;
    const equipment = new Set((plan().site_equipment ?? []).map((e) => e.id));
    const next = pasteSteps(steps(), copied, selection(), equipment, everyBaselineStep(plan()), plan());
    props.onCommand({ kind: 'batch-update-steps', steps: next.steps });
    setFilter(NO_FILTER);
    select(new Set(next.added), next.added[0]);
    setNotice(
      [
        t('gantt.bulkPasted', { count: next.added.length }),
        ...(next.incomplete > 0 ? [t('planning.resources.pasteIncomplete', { count: next.incomplete })] : [])
      ].join('. ')
    );
  };
  const handleCopy = (event: ClipboardEvent) => {
    if (editing() || selection().size === 0 || ownsClipboard(event.target, true)) return;
    if (!event.clipboardData || rootRef.closest('[inert]')) return;
    const { tasks, text } = tasksToClipboard(steps(), selection(), schedule() ?? {});
    event.clipboardData.setData(TASKS_MIME, tasks);
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    event.stopPropagation();
  };
  const handlePaste = (event: ClipboardEvent) => {
    if (editing() || ownsClipboard(event.target, false) || rootRef.closest('[inert]')) return;
    const copied = tasksFromClipboard(event.clipboardData?.getData(TASKS_MIME) ?? '', plan());
    if (copied.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    addCopies(copied);
  };
  const handleSelectionKey = (event: KeyboardEvent) => {
    if (editing() || event.defaultPrevented || event.altKey || isTextField(event.target)) return;
    if (rootRef.closest('[inert]')) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && !event.shiftKey && event.key.toLowerCase() === 'a' && steps().length > 0) {
      const shown = visible();
      const all = steps().filter((s) => !shown || shown.has(s.id)).map((s) => s.id);
      const primary = primaryId();
      select(new Set(all), primary && all.includes(primary) ? primary : (all[0] ?? null));
    } else if (event.key === 'F2' && event.ctrlKey && !event.shiftKey && selection().size > 1) {
      linkSelection();
    } else if (event.key === 'Delete' && !command && selection().size > 0) {
      deleteSelection();
    } else if (event.key === 'Escape' && selection().size > 1) {
      const primary = primaryId();
      select(new Set(primary ? [primary] : []), primary);
      event.stopPropagation(); // the next one may close the planner
    } else {
      return;
    }
    event.preventDefault();
  };

  // --- Quality check and time-location chart ------------------------------

  const [side, setSide] = createSignal<SidePanel | null>(null);
  const toggleSide = (panel: SidePanel) => {
    closeReview();
    setSide(side() === panel ? null : panel);
  };
  const closeSide = () => setSide(null);
  /** The plan that those panels study. A new snapshot of the same plan must not make them start again. */
  const studied = createMemo(
    () => (side() === null ? null : resolved()),
    null,
    { equals: (a, b) => a === b || (!!a && !!b && JSON.stringify(a.schedule) === JSON.stringify(b.schedule)) }
  );
  const stepNames = createMemo(() =>
    Object.fromEntries((studied()?.schedule.steps ?? []).map((s) => [s.id, s.name]))
  );
  const explanation = createMemo(() => {
    const plan = side() === 'drivers' ? studied() : null;
    const id = primaryId();
    return plan && id ? explainStart(plan, id) : null;
  });
  const paths = createMemo(() => {
    const plan = side() === 'paths' ? studied() : null;
    return plan ? criticalPaths(plan) : [];
  });
  const [withinFloat, setWithinFloat] = createSignal(true);
  /** Resources taken out of the levelling. The others count, even those added later. */
  const [notLevelled, setNotLevelled] = createSignal<ReadonlySet<string>>(new Set<string>());
  const resourceNames = createMemo(() =>
    Object.fromEntries((studied()?.schedule.resources ?? []).map((r) => [r.id, r.name]))
  );
  const levelingOptions = createMemo(() => {
    const ids = Object.keys(resourceNames());
    const chosen = ids.filter((id) => !notLevelled().has(id));
    return { withinFloat: withinFloat(), resourceIds: chosen.length === ids.length ? undefined : chosen };
  });
  const leveling = createMemo(() => {
    const plan = side() === 'leveling' ? studied()?.schedule : null;
    if (!plan) return null;
    const proposal = levelSchedule(plan, levelingOptions());
    return {
      proposal,
      applied: isLevelingApplied(plan, proposal),
      hasLeveling: plan.steps.some((s) => s.leveling)
    };
  });

  const [loadOpen, setLoadOpen] = createSignal(false);
  const [loadResource, setLoadResource] = createSignal<string | null>(null);
  /** The histogram lies under the bars, so it takes the place of the time-location chart. */
  const loadShown = () => loadOpen() && !timeLocationOpen();
  const toggleLoad = () => {
    const open = !loadShown();
    if (open && timeLocationOpen()) toggleTimeLocation();
    if (open) setCurveOpen(false);
    setLoadOpen(open);
  };

  // The cost curve goes in the place of the histogram: with both there would be no room for the tasks.
  const [curveOpen, setCurveOpen] = createSignal(false);
  const curveShown = () => curveOpen() && !timeLocationOpen() && Boolean(costs());
  const toggleCurve = () => {
    const open = !curveShown();
    if (open && timeLocationOpen()) toggleTimeLocation();
    if (open) setLoadOpen(false);
    setCurveOpen(open);
  };
  const curve = createMemo(() => {
    const current = schedule();
    const now = costs();
    if (!curveShown() || !current || !now) return null;
    // Money of another budget does not go in the same axis.
    const sameMoney = (current.baseline?.currency ?? now.currency) === now.currency;
    const earned = current.status_date && sameMoney ? earnedValue(current, now)?.earned : undefined;
    return costCurve(
      { schedule: resolved()?.schedule ?? current },
      {
        byStep: new Map(Object.entries(now.byStep).map(([id, amount]) => [id, [{ amount }]])),
        linked: now.linked,
        unlinked: now.unlinked,
        total: now.linked + now.unlinked
      },
      {
        decimals: now.decimals,
        certifications: now.certified,
        ...(earned === undefined ? {} : { earnedByDate: [{ date: current.status_date!, amount: earned }] })
      }
    );
  });

  const [highlight, setHighlight] = createSignal<ReadonlySet<string> | null>(null);
  const highlightPath = (ids: string[] | null) => {
    const first = highlight() === null;
    setHighlight(ids ? new Set(ids) : null);
    if (!ids || !first) return;
    if (timeLocationOpen()) toggleTimeLocation();
    if (ids.some((id) => visible() && !visible()!.has(id))) setFilter(NO_FILTER);
    setRevealed({ stepId: ids[0] });
  };

  /** Tasks under review and the measurement they wait for; null when the panel is closed. */
  const [review, setReview] = createSignal<{ requestId: string; stepIds: readonly string[] } | null>(null);
  const hasModel = () => props.snapshot.modelSummary.readyCount > 0;
  const measureForReview = (stepIds: readonly string[]) => {
    const requestId = newMeasureId();
    setReview({ requestId, stepIds });
    closeSide();
    if (hasModel()) props.onCommand({ kind: 'measure-steps', requestId, stepIds: [...stepIds] });
  };
  const cancelMeasure = () => {
    const requestId = review()?.requestId;
    if (requestId) props.onCommand({ kind: 'cancel-measure', requestId });
  };
  const closeReview = () => {
    if (!review()) return;
    cancelMeasure();
    setReview(null);
  };
  onCleanup(closeReview);
  const withProduction = () => steps().filter((s) => s.production).map((s) => s.id);
  const reviewState = createMemo(() => {
    const state = props.snapshot.measured;
    return state && state.requestId === review()?.requestId ? state : null;
  });
  // The same rows keep their boxes, and the focus, when a snapshot changes something else.
  const reviews = createMemo(
    () => {
      const ids = new Set(review()?.stepIds);
      const state = reviewState();
      return state?.status === 'done'
        ? reviewDurations(steps().filter((s) => ids.has(s.id)), state.steps, stepBindingKey)
        : [];
    },
    [],
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) }
  );
  const [timeLocationOpen, setTimeLocationOpen] = createSignal(false);
  const toggleTimeLocation = () => {
    const open = !timeLocationOpen();
    setTimeLocationOpen(open);
    props.onCommand({ kind: 'show-time-location', open });
  };
  onCleanup(() => {
    if (timeLocationOpen()) props.onCommand({ kind: 'show-time-location', open: false });
  });
  // Every snapshot brings new objects: the same contents must not draw the chart again.
  const timeLocationItems = createMemo(
    () => {
      const current = schedule();
      if (!current || !timeLocationOpen()) return [];
      const shown = visible();
      return buildTimeLocation(current, props.snapshot.stations ?? {}).filter((i) => !shown || shown.has(i.stepId));
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) }
  );
  const stationConflicts = createMemo(() =>
    findStationConflicts(timeLocationItems(), schedule()?.crew_distance_m)
  );
  /** The one selected task, to say on the chart how it advances. */
  const advancing = createMemo(() => {
    const [id] = selection();
    return selection().size === 1 ? steps().find((s) => s.id === id) : undefined;
  });
  const [revealed, setRevealed] = createSignal<{ stepId: string } | null>(null);
  /** Selects a task from a list outside the table, and makes sure that its row can be seen. */
  const showStep = (stepId: string) => {
    if (visible() && !visible()!.has(stepId)) setFilter(NO_FILTER);
    select(new Set([stepId]), stepId);
    setRevealed({ stepId });
  };

  const showSteps = (ids: readonly string[]) => {
    if (ids.length === 0) return;
    if (ids.some((id) => visible() && !visible()!.has(id))) setFilter(NO_FILTER);
    select(new Set(ids), ids[0]);
    setRevealed({ stepId: ids[0] });
  };

  /** Selects tasks of a report or count in the table, which the time-location chart may be covering. */
  const showInTable = (ids: readonly string[]) => {
    const known = new Set(steps().map((s) => s.id));
    if (timeLocationOpen()) toggleTimeLocation();
    showSteps(ids.filter((id) => known.has(id)));
  };

  const [trackingOpen, setTrackingOpen] = createSignal(false);
  /** Opened from the other end of the window: the focus goes there too. */
  const openTracking = () => {
    setTrackingOpen(true);
    rootRef.querySelector<HTMLElement>('[data-testid="gantt-status-date"]')?.focus();
  };
  const showOverload = (resourceId: string) => {
    setLoadResource(resourceId);
    if (!loadShown()) toggleLoad();
    const over = loads()
      .find((l) => l.resourceId === resourceId)
      ?.spans.find((s) => isOverloaded(s.demand, s.available));
    if (over) setRevealed({ stepId: over.stepIds[0] });
  };

  let fileRef!: HTMLInputElement;
  /** The 3D window reads the file, as it keeps the plan. What it found comes in `importReport`. */
  const importFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      props.onCommand({ kind: 'import-schedule', name: file.name, bytes });
    } catch (err) {
      const message = err instanceof Error ? err.message : t('common.unknownError');
      setToast({ id: 0, text: t('schedule4d.importError', { message }), failed: true });
    }
  };
  // Memos: every change of the plan brings a new snapshot, mostly with the same report and notice.
  const importReport = createMemo(() => props.snapshot.importReport);
  const hostNotice = createMemo(() => props.snapshot.notice);
  // Nothing of the plan before goes on in the imported one.
  createEffect(
    on(
      importReport,
      (report) => {
        if (!report || report.error !== undefined) return;
        setPlaying(false);
        setFilter(NO_FILTER);
        setEditing(null);
      },
      { defer: true }
    )
  );
  const [toast, setToast] = createSignal<GanttHostSnapshot['notice']>(null);
  let rejectTimer = 0;
  const reject = (text: string) => {
    const shown = { id: 0, text, failed: true };
    setToast(shown);
    window.clearTimeout(rejectTimer);
    rejectTimer = window.setTimeout(() => {
      if (toast() === shown) setToast(null);
    }, 10_000);
  };
  onCleanup(() => window.clearTimeout(rejectTimer));
  createEffect(
    on(
      hostNotice,
      (next) => {
        setToast(next);
        if (!next || next.failed) return;
        const timer = window.setTimeout(() => setToast(null), 6000);
        onCleanup(() => window.clearTimeout(timer));
      },
      { defer: true }
    )
  );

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

  // Only the last one to start plays: the planner or the 4D panel.
  createEffect(on(playing, (on) => props.onCommand({ kind: 'set-playing', playing: on }), { defer: true }));
  onCleanup(() => {
    if (playing()) props.onCommand({ kind: 'set-playing', playing: false });
  });
  const playback = createMemo(() => props.snapshot.playback);
  createEffect(() => {
    if (playback() === 'panel') setPlaying(false);
  });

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
    const listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener('keydown', handleHistoryKey, { signal });
    window.addEventListener('keydown', handleSelectionKey, { signal });
    window.addEventListener('keydown', handleOutlineKey, { signal });
    window.addEventListener('copy', handleCopy, { signal });
    window.addEventListener('paste', handlePaste, { signal });
    onCleanup(() => listeners.abort());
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
        handleSelectionKey(event);
        handleOutlineKey(event);
        // The viewer's one-letter CAD shortcuts must not fire from the planner.
        if (event.key !== 'Escape') event.stopPropagation();
      }}
      onCopy={handleCopy}
      onPaste={handlePaste}
    >
      <GanttToolbar
        snapshot={props.snapshot}
        windowControls={
          <div class={styles.windowControls}>
            <Show when={props.onDetach}>
              <button
                type="button"
                class={styles.iconBtn}
                disabled={editing() !== null}
                title={editing() ? t('gantt.placeWithForm') : t('gantt.detachTitle')}
                aria-label={t('gantt.detachTitle')}
                data-testid="gantt-detach"
                onClick={() => props.onDetach?.()}
              >
                <ExternalLink size={14} />
              </button>
            </Show>
            <Show when={props.onDock}>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                disabled={editing() !== null}
                title={editing() ? t('gantt.placeWithForm') : t('gantt.dockTitle')}
                data-testid="gantt-dock-btn"
                onClick={() => props.onDock?.()}
              >
                <PanelBottom size={12} />
                <span>{t('gantt.dockBtn')}</span>
              </button>
            </Show>
            <Show when={props.onMaximise}>
              <button
                type="button"
                class={styles.iconBtn}
                title={props.maximised ? t('gantt.dockRestore') : t('gantt.dockMaximise')}
                aria-label={props.maximised ? t('gantt.dockRestore') : t('gantt.dockMaximise')}
                data-testid="gantt-maximise"
                onClick={() => props.onMaximise?.(!props.maximised)}
              >
                <Show when={props.maximised} fallback={<Maximize2 size={14} />}>
                  <Minimize2 size={14} />
                </Show>
              </button>
            </Show>
            <Show when={props.onClose}>
              <button
                type="button"
                class={styles.iconBtn}
                title={t('gantt.closeModalBtn')}
                aria-label={t('gantt.closeModalBtn')}
                data-testid="gantt-close"
                onClick={() => props.onClose?.()}
              >
                <X size={14} />
              </button>
            </Show>
          </div>
        }
        zoom={zoom()}
        onZoom={setZoom}
        playing={playing()}
        speed={speed()}
        onTogglePlay={togglePlay}
        onSpeed={setSpeed}
        onActiveDate={setActiveDate}
        onNewStep={() => setEditing({ stepId: null })}
        side={side()}
        onToggleSide={toggleSide}
        loadOpen={loadShown()}
        onToggleLoad={toggleLoad}
        curveOpen={curveShown()}
        onToggleCurve={toggleCurve}
        durationsOpen={review() !== null}
        onToggleDurations={() => (review() ? closeReview() : measureForReview(withProduction()))}
        timeLocationOpen={timeLocationOpen()}
        onToggleTimeLocation={toggleTimeLocation}
        trackingOpen={trackingOpen()}
        onTrackingOpen={setTrackingOpen}
        onImport={() => fileRef.click()}
        onCommand={(msg) => props.onCommand(msg)}
      />

      <input
        ref={fileRef}
        type="file"
        accept={PLAN_FILES}
        hidden
        data-testid="gantt-import-file"
        onChange={(e) => void importFile(e.currentTarget)}
      />
      <div class={`${styles.toast} ${toast()?.failed ? styles.toastFailed : ''}`} role="status" data-testid="gantt-toast">
        <Show when={toast()}>
          {(shown) => (
            <>
              <Show when={shown().failed} fallback={<CheckCircle2 size={14} />}>
                <XCircle size={14} />
              </Show>
              <span>{shown().text}</span>
              <button
                type="button"
                class={styles.iconBtn}
                title={t('common.close')}
                aria-label={t('common.close')}
                onClick={() => setToast(null)}
              >
                <X size={12} />
              </button>
            </>
          )}
        </Show>
      </div>

      <Show when={importReport()}>
        {(report) => (
          <ImportReportView
            report={report()}
            onShowSteps={showInTable}
            onProject={(projectId) => props.onCommand({ kind: 'choose-import-project', projectId })}
            onClose={() => props.onCommand({ kind: 'close-import-report' })}
          />
        )}
      </Show>

      <Show when={schedule()}>
        <GanttViewBar
          filter={filter()}
          onFilter={setFilter}
          shown={visible()?.size ?? steps().length}
          total={steps().length}
          columns={columns()}
          onColumns={changeColumns}
          data={columnData()}
          hasResources={(schedule()?.resources?.length ?? 0) > 0}
          canMove={selection().size > 0}
          canReorder={canReorder()}
          onMove={moveOutline}
        />
      </Show>

      <Show when={(resolved()?.cyclicStepIds.length ?? 0) > 0}>
        <div class={styles.warning} role="alert">
          <AlertTriangle size={14} />
          <span>{t('schedule4d.cycleWarning', { count: resolved()?.cyclicStepIds.length ?? 0 })}</span>
        </div>
      </Show>

      <div class={styles.main}>
        <Show when={schedule()} fallback={
            <EmptySchedule
              snapshot={props.snapshot}
              onCommand={props.onCommand}
              onImport={() => fileRef.click()}
              onNewStep={() => setEditing({ stepId: null })}
            />
          }>
          {(current) => (
            <Show
              when={!timeLocationOpen()}
              fallback={
                <div class={styles.timeLocation} data-testid="gantt-time-location-view">
                  <Show
                    when={(props.snapshot.alignments ?? []).length > 0}
                    fallback={<p class={styles.timeLocationEmpty}>{t('gantt.alignmentNone')}</p>}
                  >
                    <div class={styles.group}>
                      <label class={styles.inlineField}>
                        <span>{t('gantt.alignmentLabel')}</span>
                        <select
                          class="select"
                          value={props.snapshot.activeAlignmentId ?? ''}
                          data-testid="gantt-alignment"
                          onChange={(e) =>
                            props.onCommand({ kind: 'set-active-alignment', alignmentId: e.currentTarget.value })
                          }
                        >
                          {/* `selected`: every snapshot makes the options again. */}
                          <For each={props.snapshot.alignments}>
                            {(a) => (
                              <option value={a.id} selected={a.id === props.snapshot.activeAlignmentId}>
                                {a.name}
                              </option>
                            )}
                          </For>
                        </select>
                      </label>
                      <label class={styles.inlineField} title={t('gantt.crewDistanceTitle')}>
                        <span>{t('gantt.crewDistance')}</span>
                        <input
                          type="number"
                          class="input"
                          min={0}
                          step="any"
                          value={schedule()?.crew_distance_m ?? 0}
                          data-testid="gantt-crew-distance"
                          onChange={(e) => {
                            const metres = e.currentTarget.valueAsNumber;
                            if (metres >= 0) props.onCommand({ kind: 'set-tracking', patch: { crew_distance_m: metres } });
                            else e.currentTarget.value = String(schedule()?.crew_distance_m ?? 0);
                          }}
                        />
                      </label>
                      <Show when={advancing()} fallback={<span>{t('gantt.advanceHint')}</span>}>
                        {(step) => (
                          <label class={styles.inlineField} title={t('gantt.advanceTitle')}>
                            <span>{t('gantt.advanceOf', { name: step().name })}</span>
                            <select
                              class="select"
                              value={step().station_advance ?? 'forward'}
                              data-testid="gantt-advance"
                              onChange={(e) => {
                                const current = schedule();
                                const value = e.currentTarget.value as StationAdvance;
                                if (current) applyBulk(changeSteps(current, selection(), { field: 'advance', value }));
                              }}
                            >
                              <For each={STATION_ADVANCES}>{(id) => <option value={id}>{advanceLabel(id)}</option>}</For>
                            </select>
                          </label>
                        )}
                      </Show>
                    </div>
                    <TimeLocationChart
                      items={timeLocationItems()}
                      conflicts={stationConflicts()}
                      activeDate={props.snapshot.activeDate}
                      selectedStepId={advancing()?.id}
                      onSelectStep={showStep}
                    />
                  </Show>
                </div>
              }
            >
              <GanttTimeline
                reveal={revealed()}
                schedule={current()}
                minDate={resolved()?.minDate ?? current().start_date}
                maxDate={resolved()?.maxDate ?? current().start_date}
                activeDate={props.snapshot.activeDate}
                zoom={zoom()}
                selectedStepId={props.snapshot.selectedStepId}
                showCriticalPath={props.snapshot.showCriticalPath}
                useTaskColors={props.snapshot.useTaskColors}
                playing={playing() || playback() === 'panel'}
                stepMatchCounts={props.snapshot.stepMatchCounts}
                overloaded={overloaded()}
                issueCounts={props.snapshot.issueCountsByStepId}
                cpmByStepId={resolved()?.cpmByStepId}
                costs={costs()}
                highlight={highlight()}
                onCommand={(msg) => props.onCommand(msg)}
                onActiveDate={setActiveDate}
                onEditStep={(stepId) => setEditing({ stepId })}
                columns={drawnColumns()}
                view={{ visible: visible(), compare: compare() }}
                filterKey={isFiltering(filter()) ? JSON.stringify(filter()) : ''}
                sort={sort()}
                onSort={(key) => setSort(nextSort(sort(), key))}
                onClearFilter={() => setFilter(NO_FILTER)}
                selection={selection()}
                onSelect={(ids, primary, extended) => {
                  select(ids, primary);
                  // Out of the field being edited, which commits it, so keys act on the tasks.
                  if (extended) rootRef.focus({ preventScroll: true });
                }}
                onMoveSelection={moveSelection}
                onAddStep={addStep}
                onReject={reject}
                selectedGroup={pickedGroup()}
                onSelectGroup={(path, ids, primary) => {
                  select(ids, primary, path);
                  rootRef.focus({ preventScroll: true });
                }}
                canReorder={canReorder()}
                onPlace={placeOutline}
                footer={(view) => (
                  <>
                  <Show when={curve()}>
                    {(shown) => (
                      <CostCurveChart
                        curve={shown()}
                        scale={view.scale()}
                        scrollLeft={view.scrollLeft()}
                        inset={view.tableWidth()}
                        currency={costs()?.currency}
                        decimals={costs()?.decimals}
                        activeDate={props.snapshot.activeDate}
                        statusDate={current().status_date}
                        onSelectDate={setActiveDate}
                        onClose={() => setCurveOpen(false)}
                      />
                    )}
                  </Show>
                  <Show when={loadOpen()}>
                    <ResourceHistogram
                      loads={loads()}
                      resources={schedule()?.resources ?? []}
                      scale={view.scale()}
                      scrollLeft={view.scrollLeft()}
                      inset={view.tableWidth()}
                      selectedResourceId={loadResource()}
                      onSelectResource={setLoadResource}
                      onSelectSteps={showSteps}
                      onClose={() => setLoadOpen(false)}
                    />
                  </Show>
                  </>
                )}
              />
            </Show>
          )}
        </Show>
        <Show when={side() === 'calendars' && !editing() ? props.snapshot.schedule : null}>
          {(current) => (
            <CalendarsPanel
              schedule={current()}
              onProjectCalendar={(calendar) => props.onCommand({ kind: 'set-calendar', calendar })}
              onCalendars={(calendars) => props.onCommand({ kind: 'set-calendars', calendars })}
              onClose={closeSide}
            />
          )}
        </Show>
        <Show when={side() === 'resources' && !editing() ? schedule() : null}>
          {(current) => (
            <ResourcesPanel
              schedule={current()}
              overloaded={overloaded()}
              onResources={(resources) => props.onCommand({ kind: 'set-resources', resources })}
              onClose={closeSide}
            />
          )}
        </Show>
        <Show when={!editing() ? leveling() : null}>
          {(state) => (
            <LevelingPanel
              proposal={state().proposal}
              options={levelingOptions()}
              stepNames={stepNames()}
              resourceNames={resourceNames()}
              hasLeveling={state().hasLeveling}
              applied={state().applied}
              onOptions={(next) => {
                setWithinFloat(next.withinFloat);
                const chosen = next.resourceIds;
                setNotLevelled(new Set(chosen ? Object.keys(resourceNames()).filter((id) => !chosen.includes(id)) : []));
              }}
              onApply={() => {
                const current = schedule();
                if (!current) return;
                props.onCommand({ kind: 'batch-update-steps', steps: applyLeveling(current, state().proposal).steps });
              }}
              onClear={() => {
                const current = schedule();
                if (current) props.onCommand({ kind: 'batch-update-steps', steps: clearLeveling(current).steps });
              }}
              onSelectStep={showStep}
              onClose={closeSide}
            />
          )}
        </Show>
        <Show when={side() === 'quality' && !editing() ? schedule() : null}>
          {(current) => (
            <ScheduleHealthPanel
              schedule={current()}
              // Without a model every task would lack elements.
              stepMatchCounts={props.snapshot.modelSummary.readyCount > 0 ? props.snapshot.stepMatchCounts : undefined}
              onSelectStep={showStep}
              onClose={closeSide}
            />
          )}
        </Show>
        <Show when={side() === 'compare' && !editing() ? studied() : null}>
          {(plan) => <CompareSidebar schedule={plan().schedule} onSelectStep={showStep} onClose={closeSide} />}
        </Show>
        <Show when={side() === 'drivers' && !editing()}>
          <TaskDriversPanel
            explanation={explanation()}
            stepNames={stepNames()}
            onSelectStep={showStep}
            onClose={closeSide}
          />
        </Show>
        <Show when={side() === 'paths' && !editing()}>
          <CriticalPathsPanel
            paths={paths()}
            stepNames={stepNames()}
            onSelectStep={showStep}
            onHighlight={highlightPath}
            onClose={closeSide}
          />
        </Show>
        <Show when={review() && !editing()}>
          <DurationReviewPanel
            reviews={reviews()}
            state={reviewState()}
            hasModel={hasModel()}
            onMeasure={() => measureForReview(review()?.stepIds ?? [])}
            onCancel={cancelMeasure}
            onApply={(ids) => {
              const current = schedule();
              if (current) {
                props.onCommand({ kind: 'batch-update-steps', steps: applyDurations(current, reviews(), ids) });
              }
            }}
            onSelectStep={showStep}
            onClose={closeReview}
          />
        </Show>
        {/* Keyed: each opening mounts a new form with its own draft. */}
        <Show when={editing()} keyed>
          {(target) => (
            <GanttTaskEditor
              step={steps().find((s) => s.id === target.stepId) ?? null}
              steps={steps()}
              plan={plan()}
              statusDate={plan().status_date}
              baseline={everyBaselineStep(plan())}
              equipment={plan().site_equipment ?? []}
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
              matchCount={target.stepId === null ? 0 : (props.snapshot.stepMatchCounts[target.stepId] ?? 0)}
              measured={props.snapshot.measured ?? null}
              onMeasure={(requestId, stepId) =>
                props.onCommand({ kind: 'measure-steps', requestId, stepIds: [stepId] })
              }
              onCancelMeasure={(requestId) => props.onCommand({ kind: 'cancel-measure', requestId })}
            />
          )}
        </Show>
      </div>

      <Show when={selection().size > 1 || (notice() !== '' && selection().size > 0)}>
        <GanttBulkBar
          count={selection().size}
          notice={notice()}
          calendars={schedule()?.calendars ?? []}
          resources={schedule()?.resources ?? []}
          phases={[...new Set(steps().map((s) => s.phase).filter(Boolean))]}
          onMove={moveSelection}
          onChange={(change) => {
            const current = schedule();
            if (!current) return;
            applyBulk(changeSteps(current, selection(), change));
            if (change.field === 'production') measureForReview([...selection()]);
          }}
          onLink={linkSelection}
          onDuplicate={() => addCopies(steps().filter((s) => selection().has(s.id)))}
          onDelete={deleteSelection}
          onClear={() => select(new Set<string>(), null)}
        />
      </Show>

      <Show when={schedule()}>
        {(current) => (
          <StatusLine
            schedule={current()}
            loads={loads()}
            costs={costs()}
            activeDate={props.snapshot.activeDate}
            onFinish={() => toggleSide('paths')}
            onVariance={() => toggleSide('compare')}
            onTracking={openTracking}
            onOverload={showOverload}
            onLate={(ids) => {
              showInTable(ids);
              openTracking();
            }}
            element={props.snapshot.selectedElement}
            selectedStepId={props.snapshot.selectedStepId}
            onLink={(stepId) => props.onCommand({ kind: 'link-selected-3d', stepId })}
          />
        )}
      </Show>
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
    if (msg.kind === 'snapshot') setSnapshot((previous) => keepUnchanged(previous, msg.payload));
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
            <GanttWorkspace
              snapshot={current()}
              onCommand={(msg) => transport.send(msg)}
              onDock={() => {
                transport.send({ kind: 'dock-planner' });
                window.close();
              }}
              standalone
            />
          </div>
        )}
      </Show>
    </div>
  );
};
