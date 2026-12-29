import { createSignal, createUniqueId, For, Show, type Component } from 'solid-js';
import type { GanttHostSnapshot, GanttPlannerToHostMsg } from '../../../domain/schedule4d/ganttBridge';
import { addDaysIso, todayIsoUtc } from '../../../domain/schedule4d/schedule';
import {
  activeBaseline,
  addBaseline,
  baselinesOf,
  changeActiveBaseline,
  lateStarts,
  removeActiveBaseline,
  rescheduleLateStarts,
  selectBaseline,
  trackingSummary,
  type BaselinePatch
} from '../../../domain/schedule4d/tracking';
import {
  MAX_BASELINES,
  type ConstructionSchedule,
  type Visual4dPreset,
  type WorkCalendar
} from '../../../domain/schedule4d/types';
import { formatDay, t } from '../../i18n';
import { dismissable } from '../dismissable';
import {
  Activity,
  Calendar,
  ChartColumn,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eye,
  Flag,
  Focus,
  GitBranch,
  GitCompareArrows,
  Link2,
  Pause,
  Play,
  Plus,
  Redo2,
  Route,
  Ruler,
  ShieldCheck,
  Sliders,
  Users,
  Undo2,
  Unlink2,
  X
} from '../icons';
import styles from './GanttChart.module.css';
import { workdaysLabel } from './CalendarsPanel';
import { PrintControl } from './PrintControl';
import { GANTT_ZOOMS, isPlausibleDate, type GanttZoom } from './ganttLayout';

export const PLAY_SPEEDS: readonly number[] = [1, 5, 15, 30];
const PRESETS: readonly Visual4dPreset[] = ['status', 'variance', 'as-built', 'task-colors'];

function zoomLabel(zoom: GanttZoom): string {
  switch (zoom) {
    case 'day':
      return t('gantt.zoomDay');
    case 'week':
      return t('gantt.zoomWeek');
    case 'month':
      return t('gantt.zoomMonth');
    case 'quarter':
      return t('gantt.zoomQuarter');
    default:
      return t('gantt.zoomFit');
  }
}

function presetLabel(preset: Visual4dPreset): string {
  if (preset === 'variance') return t('gantt.presetVariance');
  if (preset === 'as-built') return t('gantt.presetAsBuilt');
  if (preset === 'task-colors') return t('gantt.presetTaskColors');
  return t('gantt.presetStatus');
}

/** Lists beside the chart. Only one is open at a time. */
export type SidePanel = 'calendars' | 'resources' | 'leveling' | 'quality' | 'compare' | 'drivers' | 'paths';

export interface GanttToolbarProps {
  snapshot: GanttHostSnapshot;
  zoom: GanttZoom;
  onZoom: (zoom: GanttZoom) => void;
  playing: boolean;
  speed: number;
  onTogglePlay: () => void;
  onSpeed: (daysPerSecond: number) => void;
  onActiveDate: (date: string) => void;
  onNewStep: () => void;
  side: SidePanel | null;
  onToggleSide: (panel: SidePanel) => void;
  /** Resource histogram under the chart. */
  loadOpen: boolean;
  onToggleLoad: () => void;
  durationsOpen: boolean;
  onToggleDurations: () => void;
  timeLocationOpen: boolean;
  onToggleTimeLocation: () => void;
  onCommand: (msg: GanttPlannerToHostMsg) => void;
}

const CalendarControl: Component<{
  calendar: WorkCalendar | undefined;
  disabled: boolean;
  onChange: (calendar: WorkCalendar) => void;
  /** Opens the list with the calendars of the tasks. */
  onMore: () => void;
  moreDisabled: boolean;
}> = (props) => {
  let rootRef: HTMLDivElement | undefined;
  let buttonRef: HTMLButtonElement | undefined;
  const popoverId = createUniqueId();
  const radioName = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  dismissable(open, () => setOpen(false), () => rootRef, () => buttonRef);

  const calendar = (): WorkCalendar => props.calendar ?? { mode: 'calendar' };
  const holidays = () => [...(calendar().holidays ?? [])].sort();
  const addHoliday = (event: SubmitEvent) => {
    event.preventDefault();
    const date = draft();
    if (!isPlausibleDate(date)) return;
    setDraft('');
    if (holidays().includes(date)) return;
    props.onChange({ ...calendar(), holidays: [...holidays(), date].sort() });
  };

  return (
    <div class={styles.popoverAnchor} ref={rootRef}>
      <button
        type="button"
        ref={buttonRef}
        class="btn btn-secondary btn-xs"
        disabled={props.disabled}
        aria-expanded={open()}
        aria-controls={popoverId}
        data-testid="gantt-calendar-btn"
        onClick={() => setOpen(!open())}
      >
        <Calendar size={12} />
        <span>{t('gantt.calendarLabel')}</span>
        <ChevronDown size={12} />
      </button>
      <Show when={open() && !props.disabled}>
        <div
          id={popoverId}
          class={styles.popover}
          role="dialog"
          aria-label={t('gantt.calendarLabel')}
          data-testid="gantt-calendar-popover"
        >
          <label class={styles.option}>
            <input
              type="radio"
              name={radioName}
              checked={calendar().mode === 'calendar'}
              onChange={() => props.onChange({ ...calendar(), mode: 'calendar' })}
            />
            <span>{t('gantt.calendarModeCalendar')}</span>
          </label>
          <label class={styles.option}>
            <input
              type="radio"
              name={radioName}
              checked={calendar().mode === 'workdays'}
              onChange={() => props.onChange({ ...calendar(), mode: 'workdays' })}
            />
            <span>{workdaysLabel(calendar())}</span>
          </label>
          <div class={styles.popoverHeader}>{t('gantt.holidaysLabel')}</div>
          <ul class={styles.holidayList}>
            <For each={holidays()}>
              {(date) => (
                <li>
                  <span>{formatDay(date)}</span>
                  <button
                    type="button"
                    class={styles.iconBtn}
                    title={t('gantt.removeHolidayTitle')}
                    aria-label={`${t('gantt.removeHolidayTitle')}: ${formatDay(date)}`}
                    onClick={() =>
                      props.onChange({ ...calendar(), holidays: holidays().filter((h) => h !== date) })
                    }
                  >
                    <X size={12} />
                  </button>
                </li>
              )}
            </For>
          </ul>
          <form class={styles.fieldRow} onSubmit={addHoliday}>
            <input
              type="date"
              class="input"
              min="1900-01-01"
              max="2200-12-31"
              value={draft()}
              placeholder={t('gantt.holidaysPlaceholder')}
              aria-label={t('gantt.holidaysLabel')}
              onInput={(e) => setDraft(e.currentTarget.value)}
            />
            <button type="submit" class="btn btn-secondary btn-xs" disabled={!isPlausibleDate(draft())}>
              {t('gantt.addHolidayBtn')}
            </button>
          </form>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            disabled={props.moreDisabled}
            data-testid="gantt-calendars-open"
            onClick={() => {
              setOpen(false);
              props.onMore();
            }}
          >
            {t('planning.calendars.btn')}
          </button>
        </div>
      </Show>
    </div>
  );
};

/** Baseline, status date and how the work stands against the plan. */
const TrackingControl: Component<{
  schedule: ConstructionSchedule | null;
  onCommand: (msg: GanttPlannerToHostMsg) => void;
}> = (props) => {
  let rootRef: HTMLDivElement | undefined;
  let buttonRef: HTMLButtonElement | undefined;
  const popoverId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  dismissable(open, () => setOpen(false), () => rootRef, () => buttonRef);
  const track = (patch: BaselinePatch | null) => {
    if (patch) props.onCommand({ kind: 'set-tracking', patch });
  };

  return (
    <div class={styles.popoverAnchor} ref={rootRef}>
      <button
        type="button"
        ref={buttonRef}
        class="btn btn-secondary btn-xs"
        disabled={!props.schedule?.steps.length}
        aria-expanded={open()}
        aria-controls={popoverId}
        data-testid="gantt-tracking-btn"
        onClick={() => setOpen(!open())}
      >
        <Flag size={12} />
        <span>{t('gantt.trackingLabel')}</span>
        <ChevronDown size={12} />
      </button>
      <Show when={open() && props.schedule}>
        {(schedule) => {
          const summary = () => trackingSummary(schedule());
          const late = () => lateStarts(schedule()).length;
          const saved = () => baselinesOf(schedule());
          const active = () => activeBaseline(schedule());
          return (
            <div
              id={popoverId}
              class={styles.popover}
              role="dialog"
              aria-label={t('gantt.trackingLabel')}
              data-testid="gantt-tracking-popover"
            >
              <label class={styles.field}>
                <span>{t('gantt.statusDateLabel')}</span>
                <input
                  type="date"
                  class="input"
                  min="1900-01-01"
                  max="2200-12-31"
                  value={schedule().status_date ?? ''}
                  data-testid="gantt-status-date"
                  onChange={(e) => {
                    const date = e.currentTarget.value;
                    if (date && !isPlausibleDate(date)) return;
                    props.onCommand({ kind: 'set-tracking', patch: { status_date: date || null } });
                  }}
                />
              </label>
              <Show when={schedule().status_date} fallback={<div class={styles.hint}>{t('gantt.statusDateHint')}</div>}>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  disabled={late() === 0}
                  title={t('gantt.rescheduleLateTitle')}
                  data-testid="gantt-reschedule-late"
                  onClick={() =>
                    props.onCommand({ kind: 'batch-update-steps', steps: rescheduleLateStarts(schedule()).steps })
                  }
                >
                  {t('gantt.rescheduleLateBtn', { count: late() })}
                </button>
              </Show>
              <div class={styles.popoverHeader}>{t('gantt.baselineLabel')}</div>
              <Show when={active()} fallback={<div class={styles.hint}>{t('gantt.baselineNone')}</div>}>
                {(current) => (
                  <>
                    <Show when={saved().length > 1}>
                      <select
                        class="select"
                        aria-label={t('gantt.baselineActive')}
                        title={t('gantt.baselineActive')}
                        value={current().id}
                        data-testid="gantt-baseline-active"
                        onChange={(e) => track(selectBaseline(schedule(), e.currentTarget.value))}
                      >
                        <For each={saved()}>
                          {(b) => (
                            <option value={b.id} selected={b.id === current().id}>
                              {b.saved_on ? `${b.name} (${b.saved_on})` : b.name}
                            </option>
                          )}
                        </For>
                      </select>
                    </Show>
                    <label class={styles.field}>
                      <span>{t('gantt.baselineNameLabel')}</span>
                      <input
                        class="input"
                        value={current().name}
                        data-testid="gantt-baseline-name"
                        onChange={(e) => {
                          const name = e.currentTarget.value.trim();
                          if (name && name !== current().name) track(changeActiveBaseline(schedule(), { name }));
                          else e.currentTarget.value = current().name;
                        }}
                      />
                    </label>
                    <div class={styles.hint}>
                      {current().saved_on
                        ? t('gantt.baselineSavedOn', { date: formatDay(current().saved_on!) })
                        : t('gantt.baselineImported')}
                    </div>
                    <div class={styles.fieldRow}>
                      <button
                        type="button"
                        class="btn btn-secondary btn-xs"
                        data-testid="gantt-baseline-replace"
                        onClick={() => track(changeActiveBaseline(schedule(), { savedOn: todayIsoUtc() }))}
                      >
                        {t('gantt.baselineReplaceBtn')}
                      </button>
                      <button
                        type="button"
                        class="btn btn-secondary btn-xs"
                        data-testid="gantt-baseline-clear"
                        onClick={() => track(removeActiveBaseline(schedule()))}
                      >
                        {t('gantt.baselineClearBtn')}
                      </button>
                    </div>
                  </>
                )}
              </Show>
              <button
                type="button"
                class="btn btn-primary btn-xs"
                disabled={saved().length >= MAX_BASELINES}
                data-testid="gantt-baseline-save"
                onClick={() => track(addBaseline(schedule(), todayIsoUtc()))}
              >
                {saved().length > 0 ? t('gantt.baselineAddBtn') : t('gantt.baselineSaveBtn')}
              </button>
              <Show when={saved().length >= MAX_BASELINES}>
                <div class={styles.hint}>{t('gantt.baselineFull', { max: MAX_BASELINES })}</div>
              </Show>
              <Show when={summary()}>
                {(s) => (
                  <dl class={styles.summary} data-testid="gantt-tracking-summary">
                    <dt>{t('gantt.summaryFinish')}</dt>
                    <dd>{formatDay(s().finish)}</dd>
                    <Show when={s().baselineFinish}>
                      <dt>{t('gantt.summaryBaselineFinish')}</dt>
                      <dd>{formatDay(s().baselineFinish!)}</dd>
                      <dt>{t('gantt.colVarianceTitle')}</dt>
                      <dd class={(s().varianceDays ?? 0) > 0 ? styles.criticalText : undefined}>
                        {(s().varianceDays ?? 0) > 0
                          ? t('gantt.varianceLate', { days: s().varianceDays! })
                          : (s().varianceDays ?? 0) < 0
                            ? t('gantt.varianceEarly', { days: -s().varianceDays! })
                            : t('gantt.varianceNone')}
                      </dd>
                    </Show>
                    <dt>{t('gantt.summaryActual')}</dt>
                    <dd>{s().actualPercent} %</dd>
                    <Show when={s().plannedPercent !== undefined}>
                      <dt>{t('gantt.summaryPlanned')}</dt>
                      <dd>{s().plannedPercent} %</dd>
                    </Show>
                  </dl>
                )}
              </Show>
            </div>
          );
        }}
      </Show>
    </div>
  );
};

export const GanttToolbar: Component<GanttToolbarProps> = (props) => {
  const snap = () => props.snapshot;
  const hasSchedule = () => (snap().schedule?.steps.length ?? 0) > 0;
  const hasResources = () => hasSchedule() && (snap().schedule?.resources?.length ?? 0) > 0;
  const shiftDate = (days: number) => props.onActiveDate(addDaysIso(snap().activeDate, days));
  const selectedStep = () => snap().schedule?.steps.find((s) => s.id === snap().selectedStepId);
  const element = () => snap().selectedElement;
  const elementName = () => {
    const el = element();
    return el ? el.name || el.type || `#${el.expressId}` : '';
  };
  const onSelectedStep = (make: (stepId: string) => GanttPlannerToHostMsg) => {
    const step = selectedStep();
    if (step) props.onCommand(make(step.id));
  };

  return (
    <div class={styles.toolbar}>
      <div class={styles.toolRow}>
        <div class={styles.group}>
          <button type="button" class="btn btn-primary btn-xs" data-testid="gantt-new-step" onClick={() => props.onNewStep()}>
            <Plus size={12} />
            <span>{t('schedule4d.newStepBtn')}</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-icon"
            disabled={!snap().canUndo}
            title={t('gantt.undoTitle')}
            aria-label={t('gantt.undoTitle')}
            data-testid="gantt-undo"
            onClick={() => props.onCommand({ kind: 'undo' })}
          >
            <Undo2 size={12} />
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-icon"
            disabled={!snap().canRedo}
            title={t('gantt.redoTitle')}
            aria-label={t('gantt.redoTitle')}
            data-testid="gantt-redo"
            onClick={() => props.onCommand({ kind: 'redo' })}
          >
            <Redo2 size={12} />
          </button>
        </div>

        <div class={styles.group}>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            title={t('gantt.prevWeekTitle')}
            aria-label={t('gantt.prevWeekTitle')}
            onClick={() => shiftDate(-7)}
          >
            −7
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-icon"
            title={t('schedule4d.prevDayTitle')}
            aria-label={t('schedule4d.prevDayTitle')}
            onClick={() => shiftDate(-1)}
          >
            <ChevronLeft size={12} />
          </button>
          <input
            type="date"
            class="input"
            min="1900-01-01"
            max="2200-12-31"
            value={snap().activeDate}
            aria-label={t('gantt.datePickerLabel')}
            title={t('gantt.datePickerLabel')}
            data-testid="gantt-date"
            onChange={(e) => {
              if (isPlausibleDate(e.currentTarget.value)) props.onActiveDate(e.currentTarget.value);
            }}
            onBlur={(e) => {
              e.currentTarget.value = snap().activeDate;
            }}
          />
          <button
            type="button"
            class="btn btn-secondary btn-icon"
            title={t('schedule4d.nextDayTitle')}
            aria-label={t('schedule4d.nextDayTitle')}
            onClick={() => shiftDate(1)}
          >
            <ChevronRight size={12} />
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            title={t('gantt.nextWeekTitle')}
            aria-label={t('gantt.nextWeekTitle')}
            onClick={() => shiftDate(7)}
          >
            +7
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            title={t('gantt.jumpTodayTitle')}
            onClick={() => props.onActiveDate(todayIsoUtc())}
          >
            {t('gantt.todayLabel')}
          </button>
        </div>

        <div class={styles.group}>
          <button
            type="button"
            class={`btn btn-icon ${props.playing ? 'btn-primary' : 'btn-secondary'}`}
            disabled={!hasSchedule()}
            title={props.playing ? t('schedule4d.pauseTitle') : t('schedule4d.playTitle')}
            aria-label={props.playing ? t('schedule4d.pauseTitle') : t('schedule4d.playTitle')}
            data-testid="gantt-play"
            onClick={() => props.onTogglePlay()}
          >
            <Show when={props.playing} fallback={<Play size={12} />}>
              <Pause size={12} />
            </Show>
          </button>
          <select
            class="select"
            value={props.speed}
            aria-label={t('schedule4d.playTitle')}
            onChange={(e) => props.onSpeed(Number(e.currentTarget.value))}
          >
            <For each={PLAY_SPEEDS}>
              {(days) => <option value={days}>{t('schedule4d.speedOption', { days })}</option>}
            </For>
          </select>
        </div>

        <div class={styles.segmented} role="group">
          <For each={GANTT_ZOOMS}>
            {(zoom) => (
              <button
                type="button"
                class={props.zoom === zoom ? styles.segmentActive : styles.segment}
                aria-pressed={props.zoom === zoom}
                data-testid={`gantt-zoom-${zoom}`}
                onClick={() => props.onZoom(zoom)}
              >
                {zoomLabel(zoom)}
              </button>
            )}
          </For>
        </div>

        <div class={styles.group}>
          <button
            type="button"
            class={`btn btn-xs ${snap().showCriticalPath ? 'btn-primary' : 'btn-secondary'}`}
            aria-pressed={snap().showCriticalPath}
            title={t('gantt.criticalPathTitle')}
            data-testid="gantt-critical"
            onClick={() =>
              props.onCommand({
                kind: 'set-visual-opts',
                patch: { showCriticalPath: !snap().showCriticalPath }
              })
            }
          >
            <GitBranch size={12} />
            <span>{t('gantt.criticalPathLabel')}</span>
          </button>
          <CalendarControl
            calendar={snap().schedule?.calendar}
            disabled={!snap().schedule}
            onChange={(calendar) => props.onCommand({ kind: 'set-calendar', calendar })}
            moreDisabled={!hasSchedule()}
            onMore={() => {
              if (props.side !== 'calendars') props.onToggleSide('calendars');
            }}
          />
          <TrackingControl schedule={snap().schedule} onCommand={(msg) => props.onCommand(msg)} />
        </div>
      </div>

      <div class={styles.toolRow}>
        <div class={styles.group}>
          <button
            type="button"
            class={`btn btn-xs ${snap().enabled ? 'btn-primary' : 'btn-secondary'}`}
            disabled={!hasSchedule() && !snap().enabled}
            aria-pressed={snap().enabled}
            data-testid="gantt-enable-3d"
            onClick={() => props.onCommand({ kind: 'set-enabled', enabled: !snap().enabled })}
          >
            <Activity size={12} />
            <span>{snap().enabled ? t('schedule4d.disable3dBtn') : t('schedule4d.enable3dBtn')}</span>
          </button>
          <label class={styles.inlineField}>
            <span>{t('gantt.presetLabel')}</span>
            <select
              class="select"
              value={snap().visualPreset}
              data-testid="gantt-preset"
              onChange={(e) =>
                props.onCommand({
                  kind: 'set-visual-preset',
                  preset: e.currentTarget.value as Visual4dPreset
                })
              }
            >
              <For each={PRESETS}>{(preset) => <option value={preset}>{presetLabel(preset)}</option>}</For>
            </select>
          </label>
        </div>

        <div class={styles.group}>
          <button
            type="button"
            class={`btn btn-xs ${props.side === 'resources' ? 'btn-primary' : 'btn-secondary'}`}
            disabled={!hasSchedule()}
            aria-pressed={props.side === 'resources'}
            title={t('planning.resources.btnTitle')}
            data-testid="gantt-resources"
            onClick={() => props.onToggleSide('resources')}
          >
            <Users size={12} />
            <span>{t('planning.resources.title')}</span>
          </button>
          <button
            type="button"
            class={`btn btn-xs ${props.loadOpen ? 'btn-primary' : 'btn-secondary'}`}
            disabled={!props.loadOpen && !hasResources()}
            aria-pressed={props.loadOpen}
            title={hasResources() ? t('planning.load.title') : t('planning.resources.needed')}
            data-testid="gantt-load"
            onClick={() => props.onToggleLoad()}
          >
            <ChartColumn size={12} />
            <span>{t('planning.load.btn')}</span>
          </button>
          <button
            type="button"
            class={`btn btn-xs ${props.side === 'leveling' ? 'btn-primary' : 'btn-secondary'}`}
            disabled={props.side !== 'leveling' && !hasResources()}
            aria-pressed={props.side === 'leveling'}
            title={hasResources() ? t('planning.leveling.title') : t('planning.resources.needed')}
            data-testid="gantt-leveling"
            onClick={() => props.onToggleSide('leveling')}
          >
            <Sliders size={12} />
            <span>{t('planning.leveling.btn')}</span>
          </button>
          <button
            type="button"
            class={`btn btn-xs ${props.side === 'quality' ? 'btn-primary' : 'btn-secondary'}`}
            disabled={!hasSchedule()}
            aria-pressed={props.side === 'quality'}
            title={t('gantt.qualityTitle')}
            data-testid="gantt-quality"
            onClick={() => props.onToggleSide('quality')}
          >
            <ShieldCheck size={12} />
            <span>{t('gantt.qualityBtn')}</span>
          </button>
          <button
            type="button"
            class={`btn btn-xs ${props.durationsOpen ? 'btn-primary' : 'btn-secondary'}`}
            disabled={!snap().schedule?.steps.some((s) => s.production)}
            aria-pressed={props.durationsOpen}
            title={t('gantt.production.reviewTitle')}
            data-testid="gantt-durations"
            onClick={() => props.onToggleDurations()}
          >
            <Ruler size={12} />
            <span>{t('gantt.production.reviewBtn')}</span>
          </button>
          <button
            type="button"
            class={`btn btn-xs ${props.side === 'compare' ? 'btn-primary' : 'btn-secondary'}`}
            disabled={!hasSchedule()}
            aria-pressed={props.side === 'compare'}
            title={t('planning.compare.title')}
            data-testid="gantt-compare"
            onClick={() => props.onToggleSide('compare')}
          >
            <GitCompareArrows size={12} />
            <span>{t('planning.compare.btn')}</span>
          </button>
          <button
            type="button"
            class={`btn btn-xs ${props.side === 'paths' ? 'btn-primary' : 'btn-secondary'}`}
            disabled={!hasSchedule()}
            aria-pressed={props.side === 'paths'}
            title={t('planning.paths.title')}
            data-testid="gantt-paths"
            onClick={() => props.onToggleSide('paths')}
          >
            <GitBranch size={12} />
            <span>{t('planning.paths.btn')}</span>
          </button>
          <button
            type="button"
            class={`btn btn-xs ${props.side === 'drivers' ? 'btn-primary' : 'btn-secondary'}`}
            disabled={props.side !== 'drivers' && !selectedStep()}
            aria-pressed={props.side === 'drivers'}
            title={t('planning.drivers.title')}
            data-testid="gantt-drivers"
            onClick={() => props.onToggleSide('drivers')}
          >
            <Compass size={12} />
            <span>{t('planning.drivers.btn')}</span>
          </button>
          <button
            type="button"
            class={`btn btn-xs ${props.timeLocationOpen ? 'btn-primary' : 'btn-secondary'}`}
            disabled={!hasSchedule()}
            aria-pressed={props.timeLocationOpen}
            title={t('gantt.timeLocationTitle')}
            data-testid="gantt-time-location"
            onClick={() => props.onToggleTimeLocation()}
          >
            <Route size={12} />
            <span>{t('gantt.timeLocationBtn')}</span>
          </button>
          <PrintControl
            disabled={!hasSchedule()}
            hasBaseline={Boolean(snap().schedule?.baseline)}
            onPrint={(request) => props.onCommand({ kind: 'print-gantt', request })}
          />
        </div>

        <div class={styles.group}>
          <span class={styles.selectionBadge} data-testid="gantt-3d-selection">
            <Show when={element()} fallback={t('gantt.noSelectionHint')}>
              {t('gantt.selectedElementBadge', { name: elementName() })}
            </Show>
          </span>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            disabled={!element() || !selectedStep()}
            title={t('gantt.linkSelectedTitle')}
            data-testid="gantt-link-selected"
            onClick={() => onSelectedStep((stepId) => ({ kind: 'link-selected-3d', stepId }))}
          >
            <Link2 size={12} />
            <span>{t('gantt.linkSelectedBtn')}</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            disabled={!selectedStep()}
            title={t('gantt.focusStepTitle')}
            data-testid="gantt-focus-3d"
            onClick={() => onSelectedStep((stepId) => ({ kind: 'focus-step-3d', stepId, isolate: false }))}
          >
            <Focus size={12} />
            <span>{t('gantt.focusStepBtn')}</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-icon"
            disabled={!selectedStep()}
            title={t('gantt.isolateStepTitle')}
            aria-label={t('gantt.isolateStepTitle')}
            onClick={() => onSelectedStep((stepId) => ({ kind: 'focus-step-3d', stepId, isolate: true }))}
          >
            <Eye size={12} />
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            disabled={snap().modelSummary.unlinkedCount === 0}
            title={t('gantt.unlinkedTitle')}
            data-testid="gantt-unlinked"
            onClick={() => props.onCommand({ kind: 'highlight-unlinked-3d' })}
          >
            <Unlink2 size={12} />
            <span>
              {snap().modelSummary.unlinkedCount > 0
                ? t('gantt.unlinkedCountBadge', { count: snap().modelSummary.unlinkedCount })
                : t('gantt.unlinkedBtn')}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
