import { createSignal, createUniqueId, For, Show, type Component } from 'solid-js';
import type { GanttHostSnapshot, GanttPlannerToHostMsg } from '../../../domain/schedule4d/ganttBridge';
import { addDaysIso, todayIsoUtc } from '../../../domain/schedule4d/schedule';
import type { Visual4dPreset, WorkCalendar } from '../../../domain/schedule4d/types';
import { t } from '../../i18n';
import { dismissable } from '../dismissable';
import {
  Activity,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  Focus,
  GitBranch,
  Link2,
  Pause,
  Play,
  Plus,
  Redo2,
  Undo2,
  Unlink2,
  X
} from '../icons';
import styles from './GanttChart.module.css';
import { GANTT_ZOOMS, isPlausibleDate, type GanttZoom } from './ganttLayout';

export const PLAY_SPEEDS: readonly number[] = [1, 5, 15, 30];
const PRESETS: readonly Visual4dPreset[] = ['status', 'as-built', 'task-colors'];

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
  if (preset === 'as-built') return t('gantt.presetAsBuilt');
  if (preset === 'task-colors') return t('gantt.presetTaskColors');
  return t('gantt.presetStatus');
}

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
  onCommand: (msg: GanttPlannerToHostMsg) => void;
}

const CalendarControl: Component<{
  calendar: WorkCalendar | undefined;
  disabled: boolean;
  onChange: (calendar: WorkCalendar) => void;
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
            <span>{t('gantt.calendarModeWorkdays')}</span>
          </label>
          <div class={styles.popoverHeader}>{t('gantt.holidaysLabel')}</div>
          <ul class={styles.holidayList}>
            <For each={holidays()}>
              {(date) => (
                <li>
                  <span>{date}</span>
                  <button
                    type="button"
                    class={styles.iconBtn}
                    title={t('gantt.removeHolidayTitle')}
                    aria-label={`${t('gantt.removeHolidayTitle')}: ${date}`}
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
        </div>
      </Show>
    </div>
  );
};

export const GanttToolbar: Component<GanttToolbarProps> = (props) => {
  const snap = () => props.snapshot;
  const hasSchedule = () => (snap().schedule?.steps.length ?? 0) > 0;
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
          />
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
