import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
  type Accessor,
  type Component,
  type JSX
} from 'solid-js';
import { calendarOf } from '../../../domain/schedule4d/calendar';
import type { GanttPlannerToHostMsg } from '../../../domain/schedule4d/ganttBridge';
import { addDaysIso, evaluateStepState, todayIsoUtc } from '../../../domain/schedule4d/schedule';
import {
  normalizeStepLinks,
  type ConstraintType,
  type ConstructionSchedule,
  type CpmStepMetrics,
  type LinkType,
  type ScheduleStep
} from '../../../domain/schedule4d/types';
import type { StationAdvance } from '../../../domain/schedule4d/types';
import { finishVariance, lastDayOf, percentOf, progressState, withPercent, type ProgressState } from '../../../domain/schedule4d/tracking';
import { wbsParts, WBS_SEPARATOR, renameWbsGroup } from '../../../domain/schedule4d/wbs';
import { formatDay, formatNumber, getIntlLocale, t } from '../../i18n';
import { dismissable } from '../dismissable';
import { AlertTriangle, ChevronDown, ChevronRight, Pencil, Pin, Plus, Trash2, X } from '../icons';
import type { PlanCosts } from '../../../domain/schedule4d/earnedValue';
import { formatMoney, parseAmount } from '../cost/costFormat';
import { earnedOf } from './ganttView';
import styles from './GanttChart.module.css';
import {
  calendarName,
  resourcesText,
  columnWidth,
  NAME_COLUMN_WIDTH,
  predecessorsText,
  stepCodes,
  type GanttColumnId,
  type GanttSort,
  type GanttSortKey
} from './ganttView';
import { placeInWbs, type WbsPlace, type WbsSource } from '../../../domain/schedule4d/wbsMove';
import { previewShift } from './ganttBulk';
import { parsePredecessors, withActualFinish, withActualStart, type PredecessorError } from './tableEdit';
import { columnLabel, columnTitle } from './GanttViewBar';
import {
  addLinkCommand,
  applyBarDrag,
  BAR_HEIGHT,
  barBox,
  buildLinkShapes,
  buildRowShading,
  buildShading,
  buildTicks,
  countScheduleDays,
  createGanttScale,
  dateCenterPx,
  dateToPx,
  dayNumber,
  dependentStepIds,
  flattenRows,
  HEADER_HEIGHT,
  isoFromDayNumber,
  isPlausibleDate,
  linkDropTargetAt,
  linkedStart,
  linkTypeFromSides,
  previewBarDrag,
  pxToDate,
  pxToDeltaDays,
  removeLinkCommand,
  replaceLinkCommand,
  rescheduleStep,
  savedStepDates,
  withStepLinks,
  ROW_HEIGHT,
  sameScale,
  type BarDragMode,
  type GanttLinkShape,
  type GanttPhaseRow,
  rowDropAt,
  snapToWorkingDay,
  type RowDrop,
  type GanttRow,
  type GanttRowView,
  type GanttScale,
  type GanttTaskRow,
  type GanttZoom,
  type LinkDropTarget,
  type LinkSide
} from './ganttLayout';

export const LINK_TYPES: readonly LinkType[] = ['FS', 'SS', 'FF', 'SF'];

export function linkTypeLabel(type: LinkType): string {
  switch (type) {
    case 'SS':
      return t('gantt.linkTypeSS');
    case 'FF':
      return t('gantt.linkTypeFF');
    case 'SF':
      return t('gantt.linkTypeSF');
    default:
      return t('gantt.linkTypeFS');
  }
}

export function advanceLabel(advance: StationAdvance): string {
  if (advance === 'fixed') return t('gantt.advanceFixed');
  return advance === 'backward' ? t('gantt.advanceBackward') : t('gantt.advanceForward');
}

export function constraintLabel(type: ConstraintType): string {
  switch (type) {
    case 'SNET':
      return t('gantt.constraintSNET');
    case 'SNLT':
      return t('gantt.constraintSNLT');
    case 'FNET':
      return t('gantt.constraintFNET');
    case 'FNLT':
      return t('gantt.constraintFNLT');
    case 'MSO':
      return t('gantt.constraintMSO');
    default:
      return t('gantt.constraintMFO');
  }
}

/** The constraint and deadline of a task as one line of text; empty without either. */
function dateLimitsText(step: ScheduleStep): string {
  return [
    step.constraint ? `${constraintLabel(step.constraint.type)}: ${formatDay(step.constraint.date)}` : '',
    step.deadline ? `${t('gantt.deadlineLabel')}: ${formatDay(step.deadline)}` : ''
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface GanttTimelineProps {
  schedule: ConstructionSchedule;
  minDate: string;
  maxDate: string;
  activeDate: string;
  zoom: GanttZoom;
  selectedStepId: string | null;
  showCriticalPath: boolean;
  useTaskColors: boolean;
  /** While the simulation plays, the bars follow the 3D date instead of the real progress. */
  playing: boolean;
  stepMatchCounts: Record<string, number>;
  /** Problems found by the latest constructability audit, per task. */
  /** Resources that each task lacks (`overloadedSteps`). */
  overloaded?: ReadonlyMap<string, readonly string[]>;
  issueCounts?: Record<string, { errors: number; warnings: number }>;
  cpmByStepId?: Record<string, CpmStepMetrics>;
  costs?: PlanCosts | null;
  /** Tasks of the path being shown; the others fade. Null: no path. */
  highlight: ReadonlySet<string> | null;
  onCommand: (msg: GanttPlannerToHostMsg) => void;
  /** Separate from `onCommand` so the workspace can stop playback when the user scrubs. */
  onActiveDate: (date: string) => void;
  onEditStep: (stepId: string) => void;
  /** Columns after the task name, in drawing order. */
  columns: readonly GanttColumnId[];
  view: GanttRowView;
  /** Changes with the filter: a new one opens every group, so no match stays hidden. Empty: none. */
  filterKey: string;
  sort: GanttSort | null;
  onSort: (key: GanttSortKey) => void;
  onClearFilter: () => void;
  /** A task to bring into view, opening the groups that hide it. */
  reveal: { stepId: string } | null;
  /** Selected tasks; `selectedStepId` is the one that the 3D window follows. */
  selection: ReadonlySet<string>;
  /** `extended`: picked with Ctrl or Shift, so the keyboard should act on the tasks from now on. */
  onSelect: (ids: ReadonlySet<string>, primary: string | null, extended: boolean) => void;
  /** Group picked by its number: outline moves take it whole. */
  selectedGroup: string | null;
  onSelectGroup: (path: string, ids: ReadonlySet<string>, primary: string) => void;
  /** False while the rows are sorted or filtered, when their order is not that of the plan. */
  canReorder: boolean;
  onPlace: (source: WbsSource, place: WbsPlace) => void;
  /** A name typed in the row under the last task. */
  onAddStep: (name: string) => void;
  /** Why something typed in the table was not accepted. */
  onReject: (message: string) => void;
  /** Schedule days, after dragging one of several selected bars. */
  onMoveSelection: (days: number) => void;
  /** Drawn under the chart, on the same scale and scroll. */
  footer?: (view: TimelineView) => JSX.Element;
}

export interface TimelineView {
  scale: Accessor<GanttScale>;
  scrollLeft: Accessor<number>;
  tableWidth: Accessor<number>;
}

type PickKeys = Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>;
const isExtending = (e: PickKeys): boolean => e.ctrlKey || e.metaKey || e.shiftKey;

const DRAG_THRESHOLD_PX = 3;
const TABLE_MIN_WIDTH = 160;
const TABLE_MAX_WIDTH = 1400;
/** Extra pixels drawn around the viewport, and the step in which the drawn window moves. */
const OVERSCAN_PX = 400;
const WINDOW_STEP_PX = 200;

interface LinkDraft {
  fromId: string;
  fromSide: LinkSide;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  drop: LinkDropTarget | null;
  /** The bar under the pointer cannot be the successor: it would close a cycle. */
  invalid: boolean;
}

interface LinkEditorState {
  targetId: string;
  predId: string;
  type: LinkType;
  x: number;
  y: number;
}

/** What the row components need from the chart. */
interface GanttContext {
  props: GanttTimelineProps;
  scale: Accessor<GanttScale>;
  rowByKey: Accessor<Map<string, GanttRow>>;
  /** Outline number of every task, shown or not. */
  codes: Accessor<Map<string, string>>;
  /** Dragged tasks as they would be. */
  barPreview: Accessor<ReadonlyMap<string, ScheduleStep>>;
  pickStep: (event: PickKeys, stepId: string) => void;
  pickGroup: (event: PickKeys, path: string, stepIds: readonly string[]) => void;
  startRowDrag: (event: PointerEvent, row: GanttRow) => void;
  linkDraft: Accessor<LinkDraft | null>;
  togglePhase: (phase: string) => void;
  /** The same column of the next or previous task. False when there is none. */
  moveCell: (input: HTMLInputElement, step: 1 | -1) => boolean;
  startBarDrag: (event: PointerEvent, step: ScheduleStep, mode: BarDragMode) => void;
  startLinkDrag: (event: PointerEvent, step: ScheduleStep, side: LinkSide) => void;
}

/**
 * Follows one pointer on `window` until it is released, so a drag survives its row being drawn
 * again. Escape and pointercancel end it with `commit = false`. Returns a function that cancels it.
 */
function trackPointer(
  event: PointerEvent,
  onMove: (event: PointerEvent) => void,
  onEnd: (commit: boolean) => void
): () => void {
  const finish = (commit: boolean) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key, true);
    onEnd(commit);
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId === event.pointerId) onMove(e);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId === event.pointerId) finish(true);
  };
  const cancel = (e: PointerEvent) => {
    if (e.pointerId === event.pointerId) finish(false);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    finish(false);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key, true);
  return () => finish(false);
}

const phaseLabel = (row: GanttPhaseRow): string => row.name || t('schedule4d.defaultPhase');

/** Pixels per level of the outline. */
const INDENT_PX = 14;

/** Days against the baseline: late in red, early or on time plain. */
const Variance: Component<{ days: number | undefined }> = (p) => (
  <Show when={p.days !== undefined} fallback="—">
    <span class={classes(p.days! > 0 && styles.criticalText)}>
      {p.days! > 0
        ? t('gantt.varianceLate', { days: p.days! })
        : p.days! < 0
          ? t('gantt.varianceEarly', { days: -p.days! })
          : t('gantt.varianceNone')}
    </span>
  </Show>
);

/** Commits a text field on Enter and restores it on Escape. */
const restoreOnEscape = (saved: () => string) => (event: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
  if (event.key !== 'Enter' && event.key !== 'Escape') return;
  if (event.key === 'Escape') {
    event.stopPropagation();
    event.currentTarget.value = saved();
  }
  event.currentTarget.blur();
};

/**
 * Keys of a field of the task table: up and down go to the task above or below, and so do Shift+Enter
 * and Enter, which save as leaving the field does. On a number or a date the browser would use the
 * arrows to change the value, and with it the plan.
 */
const cellKeys =
  (ctx: GanttContext, saved: () => string) => (event: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
    if (event.key === 'Enter' && !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      const input = event.currentTarget;
      if (ctx.moveCell(input, event.shiftKey ? -1 : 1)) return;
      // The first or last task: it is saved, and the keyboard stays in the table.
      input.blur();
      input.focus({ preventScroll: true });
      input.select();
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : null;
    if (step === null) return restoreOnEscape(saved)(event);
    // Alt+Shift moves the task, and Alt opens the calendar of a date.
    if (event.altKey && (event.shiftKey || event.currentTarget.type === 'date')) return;
    event.preventDefault();
    if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) ctx.moveCell(event.currentTarget, step);
  };

function predecessorError({ reason, text }: PredecessorError): string {
  if (reason === 'self') return t('gantt.predecessorSelf', { text });
  return reason === 'cycle' ? t('gantt.predecessorCycle', { text }) : t('gantt.predecessorUnknown', { text });
}

/** A date of the table. A native field, which shows the date as everywhere else until it is edited. */
const DateCell: Component<{
  ctx: GanttContext;
  /** Empty when there is none. */
  value: string;
  label: string;
  testid: string;
  disabled?: boolean;
  /** An empty date when the user deletes it. */
  onCommit: (date: string) => void;
}> = (p) => {
  /** A date being typed is complete, and wrong, at every digit: it is saved on leaving the field. */
  let typing = false;
  const commit = (input: HTMLInputElement) => {
    // Half a date reads as empty too.
    if (input.value === p.value || input.validity.badInput) return;
    if (input.value === '' || isPlausibleDate(input.value)) p.onCommit(input.value);
  };
  return (
    <span class={styles.dateCell}>
      <input
        type="date"
        class={styles.cellInput}
        value={p.value}
        disabled={p.disabled}
        min="1900-01-01"
        max="2200-12-31"
        aria-label={p.label}
        onChange={(e) => {
          if (!typing) commit(e.currentTarget);
        }}
        onBlur={(e) => {
          if (typing) commit(e.currentTarget);
          typing = false;
          e.currentTarget.value = p.value;
        }}
        onKeyDown={(e) => {
          if (/^(\d|Backspace|Delete)$/.test(e.key)) typing = true;
          cellKeys(p.ctx, () => p.value)(e);
        }}
      />
      <span class={styles.dateText} aria-hidden="true" data-testid={p.testid}>
        {p.value && formatDay(p.value)}
      </span>
    </span>
  );
};

const classes = (...names: Array<string | false | undefined>): string => names.filter(Boolean).join(' ');

function activateOnKey(event: KeyboardEvent, action: () => void): void {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  action();
}

/** The row for a key; keeps the last one while a removed row is being taken off the screen. */
function useRow<R extends GanttRow>(ctx: GanttContext, key: string): Accessor<R> {
  const first = untrack(ctx.rowByKey).get(key) as R;
  return createMemo<R>((previous) => (ctx.rowByKey().get(key) as R | undefined) ?? previous, first);
}

// ---------------------------------------------------------------------------
// Table side
// ---------------------------------------------------------------------------

/** One cell per chosen column. Columns are plain ids, so a cell stays mounted when others change. */
const Cells: Component<{ ctx: GanttContext; render: (id: GanttColumnId) => JSX.Element }> = (p) => (
  <For each={p.ctx.props.columns}>
    {(id) => (
      <div
        class={classes(styles.cell, NUMERIC_COLUMNS.has(id) && styles.cellNumber)}
        style={{ flex: `0 0 ${columnWidth(id)}px` }}
        role="cell"
        data-column={id}
      >
        {p.render(id)}
      </div>
    )}
  </For>
);

const SortHeader: Component<{
  class: string;
  width?: number;
  /** Without one the column cannot be sorted. */
  sortKey: GanttSortKey | undefined;
  title: string;
  sort: GanttSort | null;
  onSort: (key: GanttSortKey) => void;
  children: JSX.Element;
}> = (p) => {
  const active = () => (p.sort && p.sort.key === p.sortKey ? p.sort : null);
  const arrow = () => (active() ? (active()!.descending ? ' ▼' : ' ▲') : '');
  const label = () =>
    active()
      ? `${p.title}: ${active()!.descending ? t('gantt.sortedDescending') : t('gantt.sortedAscending')}`
      : p.title;
  return (
    <div class={p.class} style={p.width ? { flex: `0 0 ${p.width}px` } : undefined}>
      <Show when={p.sortKey} fallback={<span title={p.title}>{p.children}</span>}>
        {(key) => (
          <button
            type="button"
            class={styles.sortBtn}
            title={t('gantt.sortTitle', { column: label() })}
            aria-label={label()}
            aria-pressed={active() !== null}
            data-testid={`gantt-sort-${key()}`}
            onClick={() => p.onSort(key())}
          >
            {p.children}
            {arrow()}
          </button>
        )}
      </Show>
    </div>
  );
};

const NUMERIC_COLUMNS: ReadonlySet<GanttColumnId> = new Set(['variance', 'float', 'count', 'cost', 'earned', 'actualCost']);

/** Money of the budget or, when it was earned or spent, of the baseline that it is compared with. */
const moneyText = (ctx: GanttContext, value: number | undefined, of: 'budget' | 'baseline'): string | undefined => {
  if (value === undefined) return undefined;
  const { costs, schedule } = ctx.props;
  const [first, other] = of === 'budget' ? [costs, schedule.baseline] : [schedule.baseline, costs];
  return formatMoney(value, {
    currency: first?.currency ?? other?.currency ?? '',
    decimals: { amount: costs?.decimals ?? 2 }
  });
};

/** Undefined when none has a value, which is not the same as zero. */
const sumOf = (values: ReadonlyArray<number | undefined>): number | undefined => {
  const known = values.filter((v) => v !== undefined);
  return known.length > 0 ? known.reduce((a, b) => a + b, 0) : undefined;
};

const PhaseTableRow: Component<{ ctx: GanttContext; rowKey: string }> = (p) => {
  const row = useRow<GanttPhaseRow>(p.ctx, p.rowKey);
  const elements = () =>
    row().stepIds.reduce((sum, id) => sum + (p.ctx.props.stepMatchCounts[id] ?? 0), 0);
  const steps = createMemo(() => {
    const ids = new Set(row().stepIds);
    return p.ctx.props.schedule.steps.filter((s) => ids.has(s.id));
  });
  /** Dates that the tasks of the group have in the baseline. */
  const planned = () => {
    const { baseline } = p.ctx.props.schedule;
    const dates = steps().flatMap((s) => baseline?.steps[s.id] ?? []);
    return dates.length > 0 ? dates.reduce((a, b) => (b.end_date > a.end_date ? b : a)) : undefined;
  };
  const variance = () => {
    const last = planned();
    return last && (countScheduleDays(last.end_date, row().end_date, p.ctx.props.schedule.calendar) || 0);
  };
  const text = (value: () => string | number | undefined) => <span class={styles.cellText}>{value() ?? ''}</span>;
  const cell = (id: GanttColumnId): JSX.Element => {
    switch (id) {
      case 'start':
        return text(() => formatDay(row().start_date));
      case 'finish':
        return text(() => formatDay(lastDayOf(row())));
      case 'duration':
        return text(() => countScheduleDays(row().start_date, row().end_date, p.ctx.props.schedule.calendar));
      case 'percent':
        return text(() => percentOf(steps()));
      case 'variance':
        return <Variance days={variance()} />;
      case 'count':
        return <>{elements()}</>;
      case 'baselineFinish':
        return text(() => {
          const last = planned();
          return last && formatDay(lastDayOf(last));
        });
      case 'cost':
        return text(() => moneyText(p.ctx, sumOf(steps().map((s) => p.ctx.props.costs?.byStep[s.id])), 'budget'));
      case 'earned':
        return text(() => moneyText(p.ctx, sumOf(steps().map((s) => earnedOf(p.ctx.props.schedule, s))), 'baseline'));
      case 'actualCost':
        return text(() => moneyText(p.ctx, sumOf(steps().map((s) => s.actual_cost)), 'baseline'));
      default:
        return null;
    }
  };
  const rename = (input: HTMLInputElement) => {
    const { schedule, onCommand } = p.ctx.props;
    const next = input.value.trim() === phaseLabel(row()) ? schedule.steps : renameWbsGroup(schedule.steps, row().phase, input.value);
    if (next !== schedule.steps) onCommand({ kind: 'batch-update-steps', steps: next });
    else input.value = phaseLabel(row());
  };
  const toggleTitle = () => (row().collapsed ? t('gantt.expandPhaseTitle') : t('gantt.collapsePhaseTitle'));
  return (
    <div class={classes(styles.tableRow, styles.phaseRow, p.ctx.props.selectedGroup === row().phase && styles.rowSelected)} role="row" style={{ top: `${row().index * ROW_HEIGHT}px` }}>
      <div class={styles.cellName} role="cell" style={{ 'padding-left': `${8 + (row().level - 1) * INDENT_PX}px` }}>
        <button
          type="button"
          class={styles.iconBtn}
          aria-expanded={!row().collapsed}
          title={toggleTitle()}
          aria-label={`${toggleTitle()}: ${phaseLabel(row())}`}
          onClick={() => p.ctx.togglePhase(row().phase)}
        >
          <Show when={row().collapsed} fallback={<ChevronDown size={14} />}>
            <ChevronRight size={14} />
          </Show>
        </button>
        <button
          type="button"
          class={classes(styles.wbsCode, styles.wbsCodeBtn, p.ctx.props.canReorder && styles.rowHandle)}
          title={p.ctx.props.canReorder ? t('gantt.dragGroupTitle') : t('gantt.selectGroupTitle')}
          aria-label={`${t('gantt.selectGroupTitle')}: ${phaseLabel(row())}`}
          data-testid="gantt-select-group"
          onPointerDown={(e) => p.ctx.startRowDrag(e, row())}
          onClick={(e) => p.ctx.pickGroup(e, row().phase, row().stepIds)}
        >
          {row().code}
        </button>
        <input
          class={classes(styles.cellInput, styles.phaseName)}
          value={phaseLabel(row())}
          title={row().phase || phaseLabel(row())}
          aria-label={t('gantt.renameGroupLabel')}
          data-testid="gantt-group-name"
          onChange={(e) => rename(e.currentTarget)}
          onKeyDown={(e) => restoreOnEscape(() => phaseLabel(row()))(e)}
        />
      </div>
      <Cells ctx={p.ctx} render={cell} />
    </div>
  );
};

const TaskTableRow: Component<{ ctx: GanttContext; rowKey: string }> = (p) => {
  const row = useRow<GanttTaskRow>(p.ctx, p.rowKey);
  // Memos: a new snapshot with the same values must not overwrite what the user is typing.
  const name = createMemo(() => row().step.name);
  const calendar = () => calendarOf(p.ctx.props.schedule, row().step);
  const start = createMemo(() => row().step.start_date);
  const duration = createMemo(() => row().step.duration_days);
  const cpm = () => p.ctx.props.cpmByStepId?.[row().step.id];
  const critical = () => p.ctx.props.showCriticalPath && Boolean(cpm()?.isCritical);
  const selected = () => p.ctx.props.selection.has(row().step.id);
  const save = (next: ScheduleStep) => {
    if (next !== row().step) p.ctx.props.onCommand({ kind: 'upsert-step', step: next });
  };
  const commitName = (input: HTMLInputElement) => {
    const value = input.value.trim();
    if (value && value !== name()) save({ ...row().step, name: value });
    else input.value = name();
  };
  const commitStart = (date: string) => {
    if (!date) return;
    const { schedule } = p.ctx.props;
    save(
      rescheduleStep(row().step, date, duration(), calendar(), linkedStart(schedule, row().step.id))
    );
  };
  const percent = createMemo(() => row().step.percent_complete ?? 0);
  const commitPercent = (input: HTMLInputElement) => {
    const value = Number(input.value);
    if (input.value.trim() && Number.isFinite(value)) {
      save(withPercent(row().step, value, p.ctx.props.schedule.status_date));
    }
    input.value = String(percent());
  };
  const commitActual = (next: ScheduleStep | null) => {
    if (next) save(next);
    else p.ctx.props.onReject(t('gantt.actualDatesOrder', { name: name() }));
  };
  const actualStart = createMemo(() => row().step.actual_start ?? '');
  const actualFinish = createMemo(() => row().step.actual_finish ?? '');
  const actualCost = createMemo(() => {
    const cost = row().step.actual_cost;
    return cost === undefined ? '' : formatNumber(cost, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
      useGrouping: true
    });
  });
  const commitActualCost = (input: HTMLInputElement) => {
    const typed = input.value.trim();
    const value = typed === '' ? undefined : parseAmount(typed, getIntlLocale());
    if (value === null || (value ?? 0) < 0) p.ctx.props.onReject(t('cost.actualCostWrong', { name: name() }));
    else if (typed !== actualCost()) save({ ...row().step, actual_cost: value ?? undefined });
    input.value = actualCost();
  };
  const predecessors = createMemo(() => predecessorsText(row().step, p.ctx.codes()));
  const predecessorNames = () => {
    const names = new Map(p.ctx.props.schedule.steps.map((s) => [s.id, s.name]));
    const list = normalizeStepLinks(row().step).map((l) => names.get(l.pred_id) ?? l.pred_id);
    return list.length > 0 ? list.join('; ') : t('gantt.predecessorsHint');
  };
  const commitPredecessors = (input: HTMLInputElement) => {
    const { step } = row();
    const read = parsePredecessors(input.value, step, p.ctx.props.schedule.steps, p.ctx.codes());
    if ('error' in read) p.ctx.props.onReject(predecessorError(read.error));
    else if (JSON.stringify(read.links) !== JSON.stringify(normalizeStepLinks(step))) save(withStepLinks(step, read.links));
    input.value = predecessors();
  };
  const variance = () => finishVariance(row().step, p.ctx.props.schedule.baseline, calendar());
  const varianceTitle = () => {
    const planned = p.ctx.props.schedule.baseline?.steps[row().step.id];
    return planned
      ? t('gantt.varianceTitle', {
          planned: formatDay(lastDayOf(planned)),
          current: formatDay(lastDayOf(row().step))
        })
      : undefined;
  };
  const commitDuration = (input: HTMLInputElement) => {
    const value = Number(input.value);
    if (input.value.trim() && Number.isFinite(value) && value >= 0) {
      save(rescheduleStep(row().step, start(), value, calendar()));
    }
    input.value = String(duration());
  };
  const lacking = () => {
    const ids = p.ctx.props.overloaded?.get(row().step.id);
    const names = p.ctx.props.schedule.resources?.flatMap((r) => (ids?.includes(r.id) ? [r.name] : []));
    return names?.length ? t('planning.resources.lacking', { names: names.join(', ') }) : undefined;
  };
  const text = (value: () => string | undefined) => (
    <span class={styles.cellText} title={value()}>
      {value() ?? ''}
    </span>
  );
  const day = (value: () => string | undefined) => text(() => value() && formatDay(value()!));
  const cell = (id: GanttColumnId): JSX.Element => {
    switch (id) {
      case 'start':
        return (
          <DateCell
            ctx={p.ctx}
            value={start()}
            disabled={Boolean(row().step.actual_start)}
            label={`${t('gantt.colStart')}: ${name()}`}
            testid="gantt-start-text"
            onCommit={commitStart}
          />
        );
      case 'duration':
        return (
          <input
            type="number"
            min={0}
            step={1}
            class={styles.cellInput}
            disabled={Boolean(row().step.actual_finish)}
            value={duration()}
            aria-label={`${t('schedule4d.stepDurationLabel')}: ${name()}`}
            onChange={(e) => commitDuration(e.currentTarget)}
            onKeyDown={(e) => cellKeys(p.ctx, () => String(duration()))(e)}
          />
        );
      case 'percent':
        return (
          <input
            type="number"
            min={0}
            max={100}
            step={5}
            class={styles.cellInput}
            value={percent()}
            aria-label={`${t('gantt.percentLabel')}: ${name()}`}
            data-testid="gantt-percent"
            onChange={(e) => commitPercent(e.currentTarget)}
            onKeyDown={(e) => cellKeys(p.ctx, () => String(percent()))(e)}
          />
        );
      case 'variance':
        return (
          <span title={varianceTitle()} data-testid="gantt-variance">
            <Variance days={variance()} />
          </span>
        );
      case 'float':
        return (
          <Show when={cpm() && !row().step.actual_finish ? cpm() : undefined} fallback="—">
            {(metrics) => (
              <Show
                when={metrics().totalFloatDays >= 0}
                fallback={
                  <span class={styles.criticalText} title={t('gantt.floatLateTitle')}>
                    {t('gantt.floatLate', { days: -metrics().totalFloatDays })}
                  </span>
                }
              >
                <Show when={critical()} fallback={t('gantt.floatDays', { days: metrics().totalFloatDays })}>
                  <span class={styles.criticalText}>{t('gantt.criticalBadge')}</span>
                </Show>
              </Show>
            )}
          </Show>
        );
      case 'finish':
        return text(() => formatDay(lastDayOf(row().step)));
      case 'calendar':
        return text(() => calendarName(p.ctx.props.schedule, row().step) ?? t('planning.calendars.project'));
      case 'resources':
        return (
          <>
            <Show when={lacking()}>
              {(names) => (
                <span role="img" title={names()} aria-label={names()} data-testid="gantt-row-overloaded">
                  <AlertTriangle size={12} class={styles.shortIcon} aria-hidden="true" />
                </span>
              )}
            </Show>
            {text(() => resourcesText(p.ctx.props.schedule, row().step, formatNumber))}
          </>
        );
      case 'predecessors':
        return (
          <input
            class={styles.cellInput}
            value={predecessors()}
            title={predecessorNames()}
            aria-label={`${t('gantt.colPredecessors')}: ${name()}`}
            data-testid="gantt-predecessors"
            onChange={(e) => commitPredecessors(e.currentTarget)}
            onKeyDown={(e) => cellKeys(p.ctx, predecessors)(e)}
          />
        );
      case 'actualStart':
        return (
          <DateCell
            ctx={p.ctx}
            value={actualStart()}
            label={`${t('gantt.actualStartLabel')}: ${name()}`}
            testid="gantt-actual-start-text"
            onCommit={(date) => commitActual(withActualStart(row().step, date))}
          />
        );
      case 'actualFinish':
        return (
          <DateCell
            ctx={p.ctx}
            value={actualFinish()}
            label={`${t('gantt.actualFinishLabel')}: ${name()}`}
            testid="gantt-actual-finish-text"
            onCommit={(date) => commitActual(withActualFinish(row().step, date))}
          />
        );
      case 'deadline':
        return day(() => row().step.deadline);
      case 'baselineFinish':
        return text(() => {
          const dates = p.ctx.props.schedule.baseline?.steps[row().step.id];
          return dates && formatDay(lastDayOf(dates));
        });
      case 'cost':
        return text(() => moneyText(p.ctx, p.ctx.props.costs?.byStep[row().step.id], 'budget'));
      case 'earned':
        return text(() => moneyText(p.ctx, earnedOf(p.ctx.props.schedule, row().step), 'baseline'));
      case 'actualCost':
        return (
          <input
            type="text"
            inputmode="decimal"
            class={classes(styles.cellInput, styles.cellMoney)}
            value={actualCost()}
            aria-label={`${t('cost.colActualCost')}: ${name()}`}
            data-testid="gantt-actual-cost"
            onChange={(e) => commitActualCost(e.currentTarget)}
            onKeyDown={(e) => cellKeys(p.ctx, actualCost)(e)}
          />
        );
      default:
        return <>{p.ctx.props.stepMatchCounts[row().step.id] ?? 0}</>;
    }
  };
  return (
    <div
      class={classes(styles.tableRow, selected() && styles.rowSelected)}
      role="row"
      data-testid="gantt-row"
      data-step-id={row().step.id}
      style={{ top: `${row().index * ROW_HEIGHT}px` }}
      aria-selected={selected()}
      onPointerDown={(e) => {
        if (e.button === 0) p.ctx.pickStep(e, row().step.id);
      }}
      onMouseDown={(e) => {
        // Otherwise the field under the pointer takes the focus, or the browser selects text.
        if (isExtending(e)) e.preventDefault();
      }}
      onFocusIn={() => {
        if (!selected()) p.ctx.pickStep({ ctrlKey: false, metaKey: false, shiftKey: false }, row().step.id);
      }}
    >
      <div class={styles.cellName} role="cell" data-column="name" style={{ 'padding-left': `${26 + (row().level - 1) * INDENT_PX}px` }}>
        <span
          class={classes(styles.wbsCode, p.ctx.props.canReorder && styles.rowHandle)}
          title={p.ctx.props.canReorder ? t('gantt.dragRowTitle') : undefined}
          data-testid="gantt-row-handle"
          onPointerDown={(e) => p.ctx.startRowDrag(e, row())}
        >
          {row().code}
        </span>
        <span class={styles.swatch} style={{ background: row().step.color ?? 'var(--border-strong)' }} />
        <input
          class={styles.cellInput}
          value={name()}
          aria-label={t('schedule4d.stepNameLabel')}
          title={name()}
          onChange={(e) => commitName(e.currentTarget)}
          onKeyDown={(e) => cellKeys(p.ctx, () => name())(e)}
        />
        <Show when={dateLimitsText(row().step)}>
          {(text) => (
            <span
              class={styles.constraintBadge}
              role="img"
              title={text()}
              aria-label={text()}
              data-testid="gantt-constraint-badge"
            >
              <Pin size={11} />
            </span>
          )}
        </Show>
        <Show when={p.ctx.props.issueCounts?.[row().step.id]}>
          {(counts) => {
            const text = () => t('constructability.stepIssuesBadge', counts());
            return (
              <span
                class={classes(styles.issueBadge, counts().errors > 0 && styles.issueBadgeError)}
                role="img"
                title={text()}
                aria-label={text()}
                data-testid="gantt-issue-badge"
              >
                <AlertTriangle size={11} />
                {counts().errors + counts().warnings}
              </span>
            );
          }}
        </Show>
        <button
          type="button"
          class={classes(styles.iconBtn, styles.rowAction)}
          title={t('gantt.editStepTitle')}
          aria-label={`${t('gantt.editStepTitle')}: ${name()}`}
          onClick={() => p.ctx.props.onEditStep(row().step.id)}
        >
          <Pencil size={12} />
        </button>
      </div>
      <Cells ctx={p.ctx} render={cell} />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Timeline side
// ---------------------------------------------------------------------------

const PhaseBar: Component<{ ctx: GanttContext; rowKey: string }> = (p) => {
  const row = useRow<GanttPhaseRow>(p.ctx, p.rowKey);
  const box = createMemo(() => barBox(p.ctx.scale(), row()));
  const title = () =>
    `${phaseLabel(row())}: ${row().collapsed ? t('gantt.expandPhaseTitle') : t('gantt.collapsePhaseTitle')}`;
  return (
    <button
      type="button"
      class={styles.phaseBar}
      style={{
        left: `${box().x}px`,
        width: `${box().width}px`,
        top: `${row().index * ROW_HEIGHT + 10}px`
      }}
      aria-expanded={!row().collapsed}
      aria-label={title()}
      title={title()}
      onClick={() => p.ctx.togglePhase(row().phase)}
    />
  );
};

function progressLabel(state: ProgressState): string {
  switch (state) {
    case 'active':
      return t('schedule4d.stateActive');
    case 'done':
      return t('gantt.barDone');
    case 'overdue':
      return t('gantt.barOverdue');
    default:
      return t('gantt.barPending');
  }
}

/** What the colours of the bars mean at this moment. */
const BarLegend: Component<{ timeline: GanttTimelineProps }> = (p) => {
  const item = (look: string | undefined, text: string) => (
    <span class={styles.legendItem}>
      <span class={classes(styles.legendSwatch, look)}>
        <span class={styles.barFill} />
      </span>
      {text}
    </span>
  );
  const { timeline } = p;
  const ownColors = () => timeline.useTaskColors && timeline.schedule.steps.some((s) => s.color);
  const removable = () => timeline.schedule.steps.some((s) => s.kind !== 'construct');
  return (
    <div class={styles.legend} role="note" aria-label={t('gantt.legendLabel')} data-testid="gantt-legend">
      <Show when={!ownColors()} fallback={<span>{t('gantt.legendOwnColors')}</span>}>
        <Show
          when={timeline.playing}
          fallback={
            <>
              {item(styles.progress_pending, t('gantt.barPending'))}
              {item(styles.progress_active, t('schedule4d.stateActive'))}
              {item(styles.progress_done, t('gantt.barDone'))}
              <Show when={timeline.schedule.status_date}>{item(styles.progress_overdue, t('gantt.barOverdue'))}</Show>
            </>
          }
        >
          <span>{t('gantt.legendSimulation')}</span>
          {item(styles.state_pending, t('schedule4d.statePending'))}
          {item(styles.state_active, t('schedule4d.stateActive'))}
          {item(styles.state_completed, t('schedule4d.stateCompleted'))}
          <Show when={removable()}>{item(styles.state_removed, t('schedule4d.stateRemoved'))}</Show>
        </Show>
      </Show>
      <Show when={timeline.showCriticalPath}>
        {item(classes(styles.progress_pending, styles.critical), t('gantt.criticalBadge'))}
      </Show>
      <Show when={timeline.schedule.baseline}>
        <span class={styles.legendItem}>
          <span class={styles.legendSwatch}>
            <span class={styles.baselineBar} style={{ left: '0', right: '0', top: '3px' }} />
          </span>
          {t('gantt.baselineLabel')}
        </span>
      </Show>
    </div>
  );
};

const TaskBar: Component<{ ctx: GanttContext; rowKey: string }> = (p) => {
  const row = useRow<GanttTaskRow>(p.ctx, p.rowKey);
  const preview = () => p.ctx.barPreview().get(row().step.id) ?? null;
  const step = () => preview() ?? row().step;
  const box = createMemo(() => barBox(p.ctx.scale(), step()));
  const state = () => (p.ctx.props.playing ? evaluateStepState(step(), p.ctx.props.activeDate) : null);
  const progress = () => progressState(step(), p.ctx.props.schedule.status_date);
  const critical = () =>
    p.ctx.props.showCriticalPath && Boolean(p.ctx.props.cpmByStepId?.[row().step.id]?.isCritical);
  const dates = () =>
    t('gantt.dragPreview', {
      start: formatDay(step().start_date),
      end: formatDay(lastDayOf(step())),
      days: step().duration_days
    });
  const label = () =>
    `${step().name}: ${dates()} · ${progressLabel(progress())}${box().milestone ? ` · ${t('gantt.milestoneLabel')}` : ''}${
      critical() ? ` · ${t('gantt.criticalBadge')}` : ''
    }${dateLimitsText(step()) ? ` · ${dateLimitsText(step())}` : ''}`;
  const drop = () => {
    const draft = p.ctx.linkDraft();
    return draft?.drop?.stepId === row().step.id ? draft : null;
  };
  /** Part of the bar already done: up to the status date in a task under way. */
  const doneWidth = () => {
    const { percent_complete: pct = 0, actual_start, actual_finish } = step();
    if (!actual_start || box().milestone) return 0;
    return actual_finish ? 100 : pct;
  };
  const handleWidth = () => Math.min(7, box().width / 3);

  return (
    <div
      class={classes(
        styles.bar,
        box().milestone && styles.milestone,
        state() ? styles[`state_${state()}`] : styles[`progress_${progress()}`],
        critical() && styles.critical,
        p.ctx.props.selection.has(row().step.id) && styles.barSelected,
        p.ctx.props.highlight !== null && (p.ctx.props.highlight.has(row().step.id) ? styles.onPath : styles.offPath),
        preview() !== null && styles.barDragging,
        drop() !== null && (drop()!.invalid ? styles.dropInvalid : styles.dropValid)
      )}
      data-testid="gantt-bar"
      data-step-id={row().step.id}
      data-state={state() ?? progress()}
      style={{
        left: `${box().x}px`,
        width: `${box().width}px`,
        top: `${row().index * ROW_HEIGHT + (ROW_HEIGHT - BAR_HEIGHT) / 2}px`,
        height: `${BAR_HEIGHT}px`
      }}
    >
      <div
        class={styles.barFill}
        style={{ background: p.ctx.props.useTaskColors ? step().color : undefined }}
        role="button"
        tabIndex={0}
        aria-label={label()}
        title={label()}
        onPointerDown={(e) => p.ctx.startBarDrag(e, row().step, 'move')}
        onDblClick={() => p.ctx.props.onEditStep(row().step.id)}
        onKeyDown={(e) =>
          activateOnKey(e, () =>
            e.key === ' ' && isExtending(e)
              ? p.ctx.pickStep(e, row().step.id)
              : p.ctx.props.onEditStep(row().step.id)
          )
        }
      />
      <Show when={doneWidth() > 0}>
        <span class={styles.barDone} style={{ width: `${doneWidth()}%` }} data-testid="gantt-bar-done" />
      </Show>
      <Show when={!box().milestone}>
        <span
          class={styles.resizeHandle}
          style={{ left: '0', width: `${handleWidth()}px` }}
          data-testid="gantt-resize-start"
          onPointerDown={(e) => p.ctx.startBarDrag(e, row().step, 'resize-start')}
        />
        <span
          class={styles.resizeHandle}
          style={{ right: '0', width: `${handleWidth()}px` }}
          data-testid="gantt-resize-end"
          onPointerDown={(e) => p.ctx.startBarDrag(e, row().step, 'resize-end')}
        />
      </Show>
      <span
        class={classes(styles.port, styles.portStart)}
        title={t('gantt.addLinkBtn')}
        data-testid="gantt-port-start"
        onPointerDown={(e) => p.ctx.startLinkDrag(e, row().step, 'start')}
      />
      <span
        class={classes(styles.port, styles.portEnd)}
        title={t('gantt.addLinkBtn')}
        data-testid="gantt-port-end"
        onPointerDown={(e) => p.ctx.startLinkDrag(e, row().step, 'end')}
      />
      <span class={styles.barLabel}>{preview() ? dates() : step().name}</span>
    </div>
  );
};

/** The dates a task has in the baseline, as a thin bar under it. */
const BaselineBar: Component<{ ctx: GanttContext; rowKey: string }> = (p) => {
  const row = useRow<GanttTaskRow>(p.ctx, p.rowKey);
  const planned = () => p.ctx.props.schedule.baseline?.steps[row().step.id];
  return (
    <Show when={planned()}>
      {(dates) => {
        const box = createMemo(() => barBox(p.ctx.scale(), dates()));
        return (
          <div
            class={styles.baselineBar}
            data-testid="gantt-baseline-bar"
            style={{
              left: `${box().x}px`,
              width: `${box().width}px`,
              top: `${(row().index + 1) * ROW_HEIGHT - 6}px`
            }}
          />
        );
      }}
    </Show>
  );
};

const LinkPath: Component<{
  link: GanttLinkShape;
  critical: boolean;
  faded: boolean;
  label: string;
  onOpen: (event: MouseEvent | KeyboardEvent) => void;
}> = (p) => (
  <g
    class={classes(styles.link, p.critical && styles.linkCritical, p.faded && styles.offPath)}
    role="button"
    tabIndex={0}
    aria-label={p.label}
    data-testid="gantt-link"
    onClick={(e) => p.onOpen(e)}
    onKeyDown={(e) => activateOnKey(e, () => p.onOpen(e))}
  >
    <title>{p.label}</title>
    <path class={styles.linkHit} d={p.link.d} />
    <path class={styles.linkLine} d={p.link.d} />
    <path class={styles.linkArrow} d={p.link.arrow} />
  </g>
);

// ---------------------------------------------------------------------------
// Chart
// ---------------------------------------------------------------------------

export const GanttTimeline: Component<GanttTimelineProps> = (props) => {
  let rootRef!: HTMLDivElement;
  let scrollRef!: HTMLDivElement;
  let chartRef!: HTMLDivElement;
  let popoverRef: HTMLDivElement | undefined;

  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set<string>());
  /** Groups closed while a filter is on: apart, so that leaving the filter brings the others back. */
  const [filterCollapsed, setFilterCollapsed] = createSignal<ReadonlySet<string>>(new Set<string>());
  createEffect(
    on(() => props.filterKey, () => setFilterCollapsed(new Set<string>()), { defer: true })
  );
  const columnsWidth = createMemo(() => props.columns.reduce((sum, id) => sum + columnWidth(id), 0));
  /** The width that the user wants. A small window draws less, and does not forget it. */
  const [wantedWidth, setWantedWidth] = createSignal(untrack(columnsWidth) + NAME_COLUMN_WIDTH);
  // A new column widens the table instead of squeezing the names.
  createEffect(
    on(columnsWidth, (next, previous) => {
      if (previous !== undefined) setWantedWidth((width) => width + next - previous);
      return next;
    })
  );
  const [viewport, setViewport] = createSignal({ width: 1200, height: 600 });
  const clampTableWidth = (width: number) => {
    const max = Math.max(TABLE_MIN_WIDTH, Math.min(TABLE_MAX_WIDTH, viewport().width - 160));
    return Math.min(max, Math.max(TABLE_MIN_WIDTH, width));
  };
  const tableWidth = createMemo(() => clampTableWidth(wantedWidth()));
  const [scroll, setScroll] = createSignal({ left: 0, top: 0 });
  const [barPreview, setBarPreview] = createSignal<ReadonlyMap<string, ScheduleStep>>(new Map());
  const [rowDrop, setRowDrop] = createSignal<RowDrop | null>(null);
  const [linkDraft, setLinkDraft] = createSignal<LinkDraft | null>(null);
  const [scrubDate, setScrubDate] = createSignal<string | null>(null);
  const [linkEditor, setLinkEditor] = createSignal<LinkEditorState | null>(null);
  /** The scale does not change under the pointer while something is dragged. */
  const [heldScale, setHeldScale] = createSignal<GanttScale | null>(null);

  const chartViewport = () => Math.max(120, viewport().width - tableWidth());
  const scale = createMemo(
    () =>
      heldScale() ??
      createGanttScale({
        zoom: props.zoom,
        minDate: props.minDate,
        maxDate: props.maxDate,
        include: [
          props.activeDate,
          ...(props.schedule.status_date ? [props.schedule.status_date] : []),
          ...Object.values(props.schedule.baseline?.steps ?? {}).flatMap((b) => [b.start_date, b.end_date])
        ],
        viewportWidth: chartViewport()
      }),
    undefined,
    { equals: sameScale }
  );
  const rows = createMemo(() => flattenRows(props.schedule.steps, props.filterKey ? filterCollapsed() : collapsed(), props.view));
  const rowByKey = createMemo(() => new Map(rows().map((row) => [row.key, row])));
  const stepById = createMemo(() => new Map(props.schedule.steps.map((s) => [s.id, s])));
  const bodyHeight = () =>
    Math.max((rows().length + (props.canReorder ? 1 : 0)) * ROW_HEIGHT, viewport().height - HEADER_HEIGHT);

  // Only the rows, ticks and links around the viewport are drawn. The window moves in steps, so
  // scrolling does not rebuild it on every pixel.
  const windowX = createMemo(
    () => {
      const left = Math.floor(scroll().left / WINDOW_STEP_PX) * WINDOW_STEP_PX;
      const to = Math.min(scale().width, left + chartViewport() + WINDOW_STEP_PX + OVERSCAN_PX);
      // A shorter plan ends before the old scroll position until the browser corrects it.
      return { from: Math.max(0, Math.min(to, left - OVERSCAN_PX)), to };
    },
    undefined,
    { equals: (a, b) => a.from === b.from && a.to === b.to }
  );
  const windowRows = createMemo(
    () => {
      const first = Math.floor(scroll().top / WINDOW_STEP_PX) * WINDOW_STEP_PX;
      return {
        from: Math.max(0, Math.floor((first - OVERSCAN_PX) / ROW_HEIGHT)),
        to: Math.ceil((first + viewport().height + WINDOW_STEP_PX + OVERSCAN_PX) / ROW_HEIGHT)
      };
    },
    undefined,
    { equals: (a, b) => a.from === b.from && a.to === b.to }
  );
  // Keys, not row objects: a detached window receives new objects with every snapshot, and the
  // rows on screen (with their focused inputs) must survive that.
  const visibleKeys = createMemo(() => rows().slice(windowRows().from, windowRows().to).map((r) => r.key));
  const visiblePhases = createMemo(() => visibleKeys().filter((k) => rowByKey().get(k)?.kind === 'phase'));
  const visibleTasks = createMemo(() => visibleKeys().filter((k) => rowByKey().get(k)?.kind === 'task'));

  const ticks = createMemo(() => buildTicks(scale(), getIntlLocale(), windowX().from, windowX().to));
  const shading = createMemo(() =>
    buildShading(scale(), props.schedule.calendar, windowX().from, windowX().to)
  );
  /** Tasks on screen that do not work the days of the project. */
  const rowShading = createMemo(() =>
    visibleTasks().flatMap((key) => {
      const row = rowByKey().get(key);
      if (row?.kind !== 'task' || !row.step.calendar_id) return [];
      const ranges = buildRowShading(scale(), props.schedule, row.step, windowX().from, windowX().to);
      return ranges ? [{ index: row.index, ranges }] : [];
    })
  );
  /** Rows with the dragged bar in its new place, so its links follow it. */
  const previewRows = createMemo(() => {
    const moved = barPreview();
    if (moved.size === 0) return rows();
    return rows().map((r) => {
      const step = r.kind === 'task' ? moved.get(r.step.id) : undefined;
      return r.kind === 'task' && step ? { ...r, step } : r;
    });
  });
  const links = createMemo(() => buildLinkShapes(scale(), previewRows()));
  const visibleLinks = createMemo(() =>
    links().filter((l) => l.bottomIndex >= windowRows().from && l.topIndex <= windowRows().to)
  );

  const shownDate = () => scrubDate() ?? props.activeDate;
  const today = todayIsoUtc();
  const isInRange = (iso: string) => {
    const day = dayNumber(iso) - scale().originDay;
    return day >= 0 && day < scale().days;
  };

  /** The status date closes at the end of its day. */
  const statusLine = () => {
    const status = props.schedule.status_date;
    const day = status ? isoFromDayNumber(dayNumber(status) + 1) : undefined;
    return day && isInRange(day) ? day : undefined;
  };

  const togglePhase = (phase: string) => {
    (props.filterKey ? setFilterCollapsed : setCollapsed)((previous) => {
      const next = new Set(previous);
      if (!next.delete(phase)) next.add(phase);
      return next;
    });
  };

  // --- Selection ----------------------------------------------------------

  /** Where a range picked with Shift starts. */
  let anchorId: string | null = null;
  const pickStep = (event: PickKeys, stepId: string) => {
    const drawn = rows().flatMap((r) => (r.kind === 'task' ? [r.step.id] : []));
    const from = drawn.indexOf(anchorId ?? props.selectedStepId ?? '');
    const to = drawn.indexOf(stepId);
    if (event.shiftKey && from >= 0 && to >= 0) {
      const range = drawn.slice(Math.min(from, to), Math.max(from, to) + 1);
      const keep = event.ctrlKey || event.metaKey ? props.selection : [];
      props.onSelect(new Set([...keep, ...range]), stepId, true);
      return;
    }
    anchorId = stepId;
    if (!event.ctrlKey && !event.metaKey) {
      props.onSelect(new Set([stepId]), stepId, false);
      return;
    }
    const next = new Set(props.selection);
    if (!next.delete(stepId)) next.add(stepId);
    const primary = props.selectedStepId;
    const kept = primary && next.has(primary) ? primary : ([...next].at(-1) ?? null);
    props.onSelect(next, next.has(stepId) ? stepId : kept, true);
  };
  const pickGroup = (event: PickKeys, path: string, stepIds: readonly string[]) => {
    const { visible } = props.view;
    const ids = stepIds.filter((id) => !visible || visible.has(id));
    if (ids.length === 0) return;
    anchorId = ids[0];
    if (isExtending(event)) props.onSelect(new Set([...props.selection, ...ids]), ids[0], true);
    else props.onSelectGroup(path, new Set(ids), ids[0]);
  };

  // --- Dragging -----------------------------------------------------------

  let cancelDrag: (() => void) | null = null;
  const beginDrag = (
    event: PointerEvent,
    onMove: (event: PointerEvent) => void,
    onEnd: (commit: boolean) => void
  ) => {
    cancelDrag?.();
    setHeldScale(untrack(scale));
    cancelDrag = trackPointer(event, onMove, (commit) => {
      cancelDrag = null;
      onEnd(commit);
      setHeldScale(null);
    });
  };
  onCleanup(() => cancelDrag?.());

  const chartPoint = (event: PointerEvent) => {
    const rect = chartRef.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const startBarDrag = (event: PointerEvent, step: ScheduleStep, mode: BarDragMode) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (isExtending(event)) {
      pickStep(event, step.id);
      return;
    }
    const originX = chartPoint(event).x;
    let moved = false;
    if (mode === 'move' && props.selection.size > 1 && props.selection.has(step.id)) {
      const { schedule } = props;
      const calendar = calendarOf(schedule, step);
      const ids = props.selection;
      let days = 0;
      beginDrag(
        event,
        (e) => {
          const dx = chartPoint(e).x - originX;
          if (!moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
          moved = true;
          const target = snapToWorkingDay(addDaysIso(step.start_date, pxToDeltaDays(scale(), dx)), calendar);
          const next = countScheduleDays(step.start_date, target, calendar);
          if (next === days) return;
          days = next;
          setBarPreview(previewShift(schedule.steps, ids, days, schedule));
        },
        (commit) => {
          setBarPreview(new Map());
          if (commit && days !== 0) props.onMoveSelection(days);
          // A plain click on one of several leaves only that one.
          else if (commit && !moved) pickStep(event, step.id);
        }
      );
      return;
    }
    const linkStart = linkedStart(props.schedule, step.id);
    let dragged = step;
    pickStep(event, step.id);
    beginDrag(
      event,
      (e) => {
        const dx = chartPoint(e).x - originX;
        if (!moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
        moved = true;
        const next = previewBarDrag(step, mode, pxToDeltaDays(scale(), dx), calendarOf(props.schedule, step), linkStart);
        // Resolving the whole plan on every pointer event would be slow: only when the days change.
        if (next.start_date === dragged.start_date && next.duration_days === dragged.duration_days) return;
        dragged = next;
        setBarPreview(new Map([[step.id, next === step ? step : savedStepDates(props.schedule, next)]]));
      },
      (commit) => {
        // A new version of the step may have arrived meanwhile: apply the drag's dates to it.
        const current = stepById().get(step.id);
        if (commit && dragged !== step && current) {
          const result = applyBarDrag(
            current,
            mode,
            dragged.start_date,
            dragged.duration_days,
            calendarOf(props.schedule, current),
            linkedStart(props.schedule, step.id)
          );
          if (result !== current) props.onCommand({ kind: 'upsert-step', step: result });
        }
        setBarPreview(new Map());
      }
    );
  };

  /** Drags a row by its number: a group whole, a selected task with the rest of the selection. */
  const startRowDrag = (event: PointerEvent, row: GanttRow) => {
    if (event.button !== 0 || !props.canReorder || isExtending(event)) return;
    event.stopPropagation();
    event.preventDefault();
    const many = row.kind === 'task' && props.selection.size > 1 && props.selection.has(row.step.id);
    const source: WbsSource =
      row.kind === 'phase'
        ? { kind: 'group', path: row.phase }
        : { kind: 'steps', ids: many ? props.selection : new Set([row.step.id]) };
    const originY = event.clientY;
    let moved = false;
    beginDrag(
      event,
      (e) => {
        if (!moved && Math.abs(e.clientY - originY) < DRAG_THRESHOLD_PX) return;
        moved = true;
        const view = scrollRef.getBoundingClientRect();
        if (e.clientY > view.bottom - ROW_HEIGHT) scrollRef.scrollTop += ROW_HEIGHT / 2;
        else if (e.clientY < view.top + HEADER_HEIGHT + ROW_HEIGHT / 2) scrollRef.scrollTop -= ROW_HEIGHT / 2;
        const drop = rowDropAt(rows(), chartPoint(e).y / ROW_HEIGHT);
        const previous = rowDrop();
        if (drop && previous && JSON.stringify(previous.place) === JSON.stringify(drop.place)) return;
        // A place that changes nothing, or a group inside itself, shows no line.
        setRowDrop(drop && placeInWbs(props.schedule.steps, source, drop.place) ? drop : null);
      },
      (commit) => {
        const drop = rowDrop();
        setRowDrop(null);
        if (commit && drop) props.onPlace(source, drop.place);
        else if (commit && !moved && row.kind === 'task') pickStep(event, row.step.id);
      }
    );
  };

  const startLinkDrag = (event: PointerEvent, step: ScheduleStep, side: LinkSide) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const row = rows().find((r) => r.kind === 'task' && r.step.id === step.id);
    if (!row) return;
    const box = barBox(scale(), step);
    const x1 = side === 'end' ? box.x + box.width : box.x;
    const y1 = (row.index + 0.5) * ROW_HEIGHT;
    // Dropping on a step this one already depends on would close a cycle, as would itself.
    const createsCycle = (targetId: string) => dependentStepIds(props.schedule.steps, targetId).has(step.id);
    beginDrag(
      event,
      (e) => {
        const { x, y } = chartPoint(e);
        const drop = linkDropTargetAt(scale(), rows(), x, y);
        const previous = linkDraft();
        const invalid =
          drop !== null &&
          (previous?.drop?.stepId === drop.stepId ? previous.invalid : createsCycle(drop.stepId));
        setLinkDraft({ fromId: step.id, fromSide: side, x1, y1, x2: x, y2: y, drop, invalid });
      },
      (commit) => {
        const draft = linkDraft();
        setLinkDraft(null);
        const target = draft?.drop && !draft.invalid ? stepById().get(draft.drop.stepId) : undefined;
        if (!commit || !draft?.drop || !target) return;
        const type = linkTypeFromSides(side, draft.drop.side);
        const exists = normalizeStepLinks(target).some((l) => l.pred_id === step.id && l.type === type);
        if (!exists) props.onCommand(addLinkCommand(target, { pred_id: step.id, type, lag_days: 0 }));
      }
    );
  };

  const startScrub = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const before = props.activeDate;
    const apply = (e: PointerEvent) => {
      const date = pxToDate(scale(), chartPoint(e).x);
      if (date === shownDate()) return;
      setScrubDate(date);
      props.onActiveDate(date);
    };
    beginDrag(event, apply, (commit) => {
      if (!commit && scrubDate() !== null) props.onActiveDate(before);
      setScrubDate(null);
    });
    apply(event);
  };

  const onPlayheadKey = (event: KeyboardEvent) => {
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowDown: -1,
      ArrowRight: 1,
      ArrowUp: 1,
      PageDown: -7,
      PageUp: 7
    };
    const delta = steps[event.key];
    const date =
      delta !== undefined
        ? isoFromDayNumber(dayNumber(props.activeDate) + delta)
        : event.key === 'Home'
          ? props.minDate
          : event.key === 'End'
            ? props.maxDate
            : null;
    if (!date) return;
    event.preventDefault();
    props.onActiveDate(date);
  };

  const startSplitterDrag = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startWidth = tableWidth();
    const wantedBefore = wantedWidth();
    cancelDrag?.();
    cancelDrag = trackPointer(
      event,
      (e) => setWantedWidth(clampTableWidth(startWidth + e.clientX - event.clientX)),
      (commit) => {
        cancelDrag = null;
        if (!commit) setWantedWidth(wantedBefore);
      }
    );
  };

  // --- Scrolling ----------------------------------------------------------

  onMount(() => {
    const observer = new ResizeObserver(() => {
      setViewport({ width: scrollRef.clientWidth, height: scrollRef.clientHeight });
    });
    observer.observe(scrollRef);
    onCleanup(() => observer.disconnect());
  });

  // Zooming, or a schedule that now starts earlier, keeps the same date in the middle.
  createEffect(
    on(scale, (next, previous) => {
      if (previous && (previous.originDay !== next.originDay || previous.pxPerDay !== next.pxPerDay)) {
        const half = untrack(chartViewport) / 2;
        const middle = previous.originDay + (untrack(scroll).left + half) / previous.pxPerDay;
        scrollRef.scrollLeft = (middle - next.originDay) * next.pxPerDay - half;
      }
      return next;
    })
  );

  // The playhead stays in view when the date changes from the toolbar, playback or the 3D window.
  // Memos: a command that keeps both must not move the chart, least of all under a drag.
  const activeDate = createMemo(() => props.activeDate);
  const zoom = createMemo(() => props.zoom);
  createEffect(
    on([activeDate, zoom], () => {
      if (untrack(heldScale)) return;
      const x = dateCenterPx(untrack(scale), props.activeDate);
      const width = untrack(chartViewport);
      if (x < scrollRef.scrollLeft || x > scrollRef.scrollLeft + width - 8) {
        scrollRef.scrollLeft = x - width * 0.2;
      }
    })
  );

  const scrollToStep = (id: string | null) => {
    const row = id ? untrack(rowByKey).get(`t:${id}`) : undefined;
    if (!row) return;
    const top = row.index * ROW_HEIGHT;
    const visible = scrollRef.clientHeight - HEADER_HEIGHT;
    if (top < scrollRef.scrollTop) scrollRef.scrollTop = top;
    else if (top + ROW_HEIGHT > scrollRef.scrollTop + visible) {
      scrollRef.scrollTop = top + ROW_HEIGHT - visible;
    }
  };
  /** Brings the bar into view when none of it can be seen. */
  const scrollToBar = (step: ScheduleStep) => {
    const box = barBox(untrack(scale), step);
    const width = untrack(chartViewport);
    const seen = Math.min(box.x + box.width, scrollRef.scrollLeft + width) - Math.max(box.x, scrollRef.scrollLeft);
    if (seen < Math.min(box.width, 24)) scrollRef.scrollLeft = box.x - width * 0.15;
  };
  /** The row for a new task, under the last one. */
  let newRowRef: HTMLInputElement | undefined;
  const addStep = (input: HTMLInputElement) => {
    const name = input.value.trim();
    input.value = '';
    if (name) props.onAddStep(name);
  };
  // Names typed one after another: the row moves down with each, and stays in view.
  createEffect(
    on(() => rows().length, () => {
      queueMicrotask(() => {
        if (newRowRef && document.activeElement === newRowRef) newRowRef.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
    })
  );
  const moveCell = (input: HTMLInputElement, step: 1 | -1): boolean => {
    const column = input.closest<HTMLElement>('[data-column]')?.dataset.column;
    const id = input.closest<HTMLElement>('[data-step-id]')?.dataset.stepId;
    if (!column) return false;
    const list = rows();
    // Without a task it is the row for a new one, under them all.
    for (let i = ((id ? rowByKey().get(`t:${id}`)?.index : undefined) ?? list.length) + step; list[i]; i += step) {
      const row = list[i];
      if (row.kind !== 'task') continue;
      const next = rootRef.querySelector<HTMLInputElement>(
        `[role="row"][data-step-id="${CSS.escape(row.step.id)}"] [data-column="${column}"] input`
      );
      if (!next) return false;
      if (next.disabled) continue;
      next.focus({ preventScroll: true });
      next.select();
      scrollToStep(row.step.id);
      return true;
    }
    if (step < 0 || column !== 'name' || !newRowRef) return false;
    newRowRef.focus();
    return true;
  };
  createEffect(on(() => props.selectedStepId, scrollToStep));
  createEffect(
    on(
      () => props.reveal,
      (target) => {
        const step = target && untrack(stepById).get(target.stepId);
        if (!step) return;
        const parts = wbsParts(step.phase);
        const open = new Set(parts.map((_, i) => parts.slice(0, i + 1).join(WBS_SEPARATOR)));
        (untrack(() => props.filterKey) ? setFilterCollapsed : setCollapsed)(
          (previous) => new Set([...previous].filter((path) => !open.has(path)))
        );
        // After the rows, and their height, follow.
        queueMicrotask(() => {
          scrollToStep(step.id);
          scrollToBar(step);
        });
      }
    )
  );

  // --- Link editor --------------------------------------------------------

  const linkName = (link: { predId: string; targetId: string }) =>
    `${stepById().get(link.predId)?.name ?? link.predId} → ${stepById().get(link.targetId)?.name ?? link.targetId}`;

  const openLinkEditor = (link: GanttLinkShape, event: MouseEvent | KeyboardEvent) => {
    const root = rootRef.getBoundingClientRect();
    const at =
      event instanceof MouseEvent
        ? { x: event.clientX, y: event.clientY }
        : (event.currentTarget as Element).getBoundingClientRect();
    setLinkEditor({
      targetId: link.targetId,
      predId: link.predId,
      type: link.type,
      x: Math.max(8, Math.min(at.x - root.left, root.width - 268)),
      y: Math.max(8, Math.min(at.y - root.top + 8, root.height - 190))
    });
  };
  /** The edited link as it is now; undefined once it is deleted, here or in the other window. */
  const editedLink = createMemo(() => {
    const state = linkEditor();
    const target = state ? stepById().get(state.targetId) : undefined;
    const link = target
      ? normalizeStepLinks(target).find((l) => l.pred_id === state!.predId && l.type === state!.type)
      : undefined;
    return state && target && link ? { state, target, link } : undefined;
  });
  const editedLag = createMemo(() => editedLink()?.link.lag_days ?? 0);
  const changeLink = (type: LinkType, lag: number) => {
    const current = editedLink();
    if (!current) return;
    // The editor follows the new type first; a synchronous host answers inside onCommand.
    const msg = replaceLinkCommand(current.target, current.link, {
      pred_id: current.link.pred_id,
      type,
      lag_days: Math.round(lag)
    });
    setLinkEditor({ ...current.state, type });
    props.onCommand(msg);
  };
  const deleteLink = () => {
    const current = editedLink();
    setLinkEditor(null);
    if (current) props.onCommand(removeLinkCommand(current.target, current.link));
  };
  dismissable(
    () => linkEditor() !== null,
    () => setLinkEditor(null),
    () => popoverRef
  );

  const isCriticalLink = (link: GanttLinkShape) =>
    props.showCriticalPath &&
    Boolean(props.cpmByStepId?.[link.predId]?.isCritical && props.cpmByStepId?.[link.targetId]?.isCritical);

  const codes = createMemo(() => stepCodes(props.schedule.steps));
  const ctx: GanttContext = {
    props,
    codes,
    scale,
    rowByKey,
    barPreview,
    pickStep,
    pickGroup,
    startRowDrag,
    linkDraft,
    togglePhase,
    moveCell,
    startBarDrag,
    startLinkDrag
  };

  return (
    <div class={styles.chartColumn}>
      <div class={styles.chart} ref={rootRef} data-testid="gantt-timeline">
        <div
          class={styles.scroller}
          ref={scrollRef}
          onScroll={(e) => {
            setScroll({ left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop });
            setLinkEditor(null);
          }}
        >
          <div class={styles.canvas} style={{ width: `${tableWidth() + scale().width}px` }}>
            <div class={styles.header} style={{ height: `${HEADER_HEIGHT}px` }}>
              <div class={styles.tableHeader} style={{ width: `${tableWidth()}px` }}>
                <SortHeader class={styles.cellName} sortKey="name" title={t('gantt.colTask')} sort={props.sort} onSort={props.onSort}>
                  {t('gantt.colTask')}
                </SortHeader>
                <For each={props.columns}>
                  {(id) => (
                    <SortHeader
                      class={classes(styles.cell, NUMERIC_COLUMNS.has(id) && styles.cellNumber)}
                      width={columnWidth(id)}
                      sortKey={id === 'predecessors' ? undefined : id}
                      title={columnTitle(id)}
                      sort={props.sort}
                      onSort={props.onSort}
                    >
                      {columnLabel(id)}
                    </SortHeader>
                  )}
                </For>
              </div>
              <div
                class={styles.timeHeader}
                style={{ width: `${scale().width}px` }}
                data-testid="gantt-time-header"
                onPointerDown={startScrub}
              >
                <For each={ticks().major}>
                  {(tick) => (
                    <div class={styles.majorTick} style={{ left: `${tick.x}px`, width: `${tick.width}px` }}>
                      <span class={styles.majorLabel} style={{ left: `${tableWidth() + 6}px` }}>
                        {tick.label}
                      </span>
                    </div>
                  )}
                </For>
                <For each={ticks().minor}>
                  {(tick) => (
                    <div class={styles.minorTick} style={{ left: `${tick.x}px`, width: `${tick.width}px` }}>
                      {tick.label}
                    </div>
                  )}
                </For>
                <Show when={isInRange(today)}>
                  <span class={styles.todayFlag} style={{ left: `${dateCenterPx(scale(), today)}px` }}>
                    {t('gantt.todayLabel')}
                  </span>
                </Show>
                <div
                  class={styles.playheadHandle}
                  style={{ left: `${dateCenterPx(scale(), shownDate())}px` }}
                  role="slider"
                  tabIndex={0}
                  aria-label={t('gantt.datePickerLabel')}
                  aria-valuemin={0}
                  aria-valuemax={dayNumber(props.maxDate) - dayNumber(props.minDate)}
                  aria-valuenow={dayNumber(shownDate()) - dayNumber(props.minDate)}
                  aria-valuetext={formatDay(shownDate())}
                  title={`${t('gantt.datePickerLabel')}: ${formatDay(shownDate())}`}
                  data-testid="gantt-playhead"
                  onKeyDown={onPlayheadKey}
                />
              </div>
            </div>

            <Show when={rows().length === 0}>
              <div class={styles.noMatches} data-testid="gantt-no-matches">
                <span>{t('gantt.filterNoMatches')}</span>
                <button type="button" class="btn btn-secondary btn-xs" onClick={() => props.onClearFilter()}>
                  {t('gantt.filterClear')}
                </button>
              </div>
            </Show>
            <div class={styles.body} style={{ height: `${bodyHeight()}px` }}>
              <div
                class={styles.table}
                style={{ width: `${tableWidth()}px` }}
                role="table"
                aria-label={t('gantt.colTask')}
                aria-rowcount={rows().length}
              >
                <For each={visibleKeys()}>
                  {(key) => (
                    <Show
                      when={rowByKey().get(key)?.kind !== 'phase'}
                      fallback={<PhaseTableRow ctx={ctx} rowKey={key} />}
                    >
                      <TaskTableRow ctx={ctx} rowKey={key} />
                    </Show>
                  )}
                </For>
                <Show when={props.canReorder}>
                  <div class={classes(styles.tableRow, styles.newRow)} role="row" style={{ top: `${rows().length * ROW_HEIGHT}px` }}>
                    <div class={styles.cellName} role="cell" data-column="name">
                      <Plus size={12} />
                      <input
                        ref={newRowRef}
                        class={styles.cellInput}
                        placeholder={t('gantt.newRowPlaceholder')}
                        aria-label={t('gantt.newRowPlaceholder')}
                        title={t('gantt.newRowTitle')}
                        data-testid="gantt-new-row"
                        onBlur={(e) => addStep(e.currentTarget)}
                        onKeyDown={(e) => {
                          if (e.isComposing) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addStep(e.currentTarget);
                          } else if (e.key === 'Escape' && e.currentTarget.value) {
                            e.stopPropagation();
                            e.currentTarget.value = '';
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            moveCell(e.currentTarget, -1);
                          }
                        }}
                      />
                    </div>
                  </div>
                </Show>
                <Show when={rowDrop()}>
                  {(drop) => (
                    <div
                      class={styles.rowDrop}
                      data-testid="gantt-row-drop"
                      style={{ top: `${drop().line * ROW_HEIGHT - 1}px`, left: `${(drop().level - 1) * INDENT_PX + 8}px` }}
                    />
                  )}
                </Show>
              </div>

              <div class={styles.timeline} ref={chartRef} style={{ width: `${scale().width}px` }}>
                <For each={shading()}>
                  {(range) => (
                    <div
                      class={range.kind === 'holiday' ? styles.holiday : styles.weekend}
                      style={{ left: `${range.x}px`, width: `${range.width}px` }}
                    />
                  )}
                </For>
                <For each={rowShading()}>
                  {(row) => (
                    <div class={styles.rowShading} data-testid="gantt-row-shading" style={{ top: `${row.index * ROW_HEIGHT}px` }}>
                      <For each={row.ranges}>
                        {(range) => (
                          <div
                            class={range.kind === 'holiday' ? styles.holiday : styles.weekend}
                            style={{ left: `${range.x}px`, width: `${range.width}px` }}
                          />
                        )}
                      </For>
                    </div>
                  )}
                </For>
                <For each={ticks().minor}>
                  {(tick) => <div class={styles.gridLine} style={{ left: `${tick.x}px` }} />}
                </For>
                <For each={visibleTasks().filter((key) => props.selection.has(key.slice(2)))}>
                  {(key) => (
                    <div class={styles.selectedBand} style={{ top: `${(rowByKey().get(key)?.index ?? 0) * ROW_HEIGHT}px` }} />
                  )}
                </For>

                <svg
                  class={styles.links}
                  style={{ left: `${windowX().from}px`, height: `${bodyHeight()}px` }}
                  width={windowX().to - windowX().from}
                  height={bodyHeight()}
                  viewBox={`${windowX().from} 0 ${windowX().to - windowX().from} ${bodyHeight()}`}
                >
                  <For each={visibleLinks()}>
                    {(link) => (
                      <LinkPath
                        link={link}
                        critical={isCriticalLink(link)}
                        faded={Boolean(props.highlight && !(props.highlight.has(link.predId) && props.highlight.has(link.targetId)))}
                        label={`${linkName(link)} · ${linkTypeLabel(link.type)}`}
                        onOpen={(event) => openLinkEditor(link, event)}
                      />
                    )}
                  </For>
                </svg>

                <For each={visiblePhases()}>{(key) => <PhaseBar ctx={ctx} rowKey={key} />}</For>
                <Show when={props.schedule.baseline}>
                  <For each={visibleTasks()}>{(key) => <BaselineBar ctx={ctx} rowKey={key} />}</For>
                </Show>
                <For each={visibleTasks()}>{(key) => <TaskBar ctx={ctx} rowKey={key} />}</For>

                <Show when={statusLine()}>
                  {(day) => (
                    <div
                      class={styles.statusLine}
                      data-testid="gantt-status-line"
                      style={{ left: `${dateToPx(scale(), day())}px` }}
                    />
                  )}
                </Show>
                <Show when={isInRange(today)}>
                  <div class={styles.todayLine} style={{ left: `${dateCenterPx(scale(), today)}px` }} />
                </Show>
                <div
                  class={styles.playhead}
                  style={{ left: `${dateCenterPx(scale(), shownDate())}px` }}
                  onPointerDown={startScrub}
                />

                <Show when={linkDraft()}>
                  {(draft) => (
                    <svg
                      class={styles.linkDraft}
                      style={{ left: `${windowX().from}px`, height: `${bodyHeight()}px` }}
                      width={windowX().to - windowX().from}
                      height={bodyHeight()}
                      viewBox={`${windowX().from} 0 ${windowX().to - windowX().from} ${bodyHeight()}`}
                    >
                      <line
                        class={draft().invalid ? styles.draftInvalid : styles.draftLine}
                        x1={draft().x1}
                        y1={draft().y1}
                        x2={draft().x2}
                        y2={draft().y2}
                      />
                    </svg>
                  )}
                </Show>
              </div>
            </div>
          </div>
        </div>

        <div
          class={styles.splitter}
          style={{ left: `${tableWidth() - 3}px` }}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t('gantt.colTask')}
          aria-valuemin={TABLE_MIN_WIDTH}
          aria-valuemax={TABLE_MAX_WIDTH}
          aria-valuenow={Math.round(tableWidth())}
          onPointerDown={startSplitterDrag}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            setWantedWidth(clampTableWidth(tableWidth() + (e.key === 'ArrowLeft' ? -20 : 20)));
          }}
        />

        <Show when={editedLink()}>
          {(edited) => (
            <div
              class={styles.linkPopover}
              ref={popoverRef}
              role="dialog"
              aria-label={t('gantt.linkEditorTitle')}
              data-testid="gantt-link-editor"
              style={{ left: `${edited().state.x}px`, top: `${edited().state.y}px` }}
            >
              <div class={styles.popoverHeader}>
                <span>{t('gantt.linkEditorTitle')}</span>
                <button
                  type="button"
                  class={styles.iconBtn}
                  title={t('common.close')}
                  aria-label={t('common.close')}
                  onClick={() => setLinkEditor(null)}
                >
                  <X size={12} />
                </button>
              </div>
              <div class={styles.linkNames}>{linkName(edited().state)}</div>
              <div class={styles.fieldRow}>
                <select
                  class="select"
                  aria-label={t('gantt.linkEditorTitle')}
                  value={edited().link.type}
                  onChange={(e) => changeLink(e.currentTarget.value as LinkType, edited().link.lag_days)}
                >
                  <For each={LINK_TYPES}>{(type) => <option value={type}>{linkTypeLabel(type)}</option>}</For>
                </select>
              </div>
              <label class={styles.field}>
                <span>{t('schedule4d.stepLagLabel')}</span>
                <input
                  type="number"
                  step={1}
                  class="input"
                  value={editedLag()}
                  onChange={(e) => {
                    const lag = Number(e.currentTarget.value);
                    if (e.currentTarget.value.trim() && Number.isFinite(lag)) changeLink(edited().link.type, lag);
                    else e.currentTarget.value = String(editedLag());
                  }}
                />
              </label>
              <button type="button" class="btn btn-secondary btn-xs" data-testid="gantt-link-delete" onClick={deleteLink}>
                <Trash2 size={12} />
                <span>{t('gantt.deleteLinkBtn')}</span>
              </button>
            </div>
          )}
        </Show>
      </div>
      <BarLegend timeline={props} />
      {props.footer?.({ scale, scrollLeft: () => scroll().left, tableWidth })}
    </div>
  );
};
