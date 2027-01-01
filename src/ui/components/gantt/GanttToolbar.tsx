import { createSignal, createUniqueId, For, Show, type Component, type JSX } from 'solid-js';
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
  type Visual4dPreset
} from '../../../domain/schedule4d/types';
import { formatDay, t } from '../../i18n';
import { dismissable } from '../dismissable';
import {
  Activity,
  Box,
  Calendar,
  ChartColumn,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  Eye,
  FileText,
  FileUp,
  Flag,
  Focus,
  GitBranch,
  GitCompareArrows,
  Link2,
  Pause,
  Play,
  Plus,
  Printer,
  Redo2,
  Route,
  Ruler,
  ShieldCheck,
  Sliders,
  Trash2,
  Users,
  Undo2,
  Unlink2,
  TrendingUp
} from '../icons';
import { earnedValue, linkedCosts, type PlanCosts } from '../../../domain/schedule4d/earnedValue';
import { formatIndex, formatMoney } from '../cost/costFormat';
import styles from './GanttChart.module.css';
import { PrintForm } from './PrintControl';
import { MenuItem, ToolMenu } from './ToolMenu';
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
  /** Where the planner is shown, at the end of the row. */
  windowControls: JSX.Element;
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
  /** Cost curve under the chart. */
  curveOpen: boolean;
  onToggleCurve: () => void;
  durationsOpen: boolean;
  onToggleDurations: () => void;
  trackingOpen: boolean;
  onTrackingOpen: (open: boolean) => void;
  timeLocationOpen: boolean;
  onToggleTimeLocation: () => void;
  onImport: () => void;
  onCommand: (msg: GanttPlannerToHostMsg) => void;
}

/** Earned value: what was planned, done and spent, always with what each figure covers. */
const EarnedSummary: Component<{ schedule: ConstructionSchedule; costs: PlanCosts | null }> = (props) => {
  const value = () => earnedValue(props.schedule, props.costs);
  const money = (amount: number) =>
    formatMoney(amount, {
      currency: props.schedule.baseline?.currency ?? '',
      decimals: { amount: props.costs?.decimals ?? 2 }
    });
  const index = (n: number | undefined) => (n === undefined ? '—' : formatIndex(n));
  return (
    <Show
      when={value()}
      fallback={
        <Show when={linkedCosts(props.costs) && props.schedule.baseline}>
          <div class={styles.hint} data-testid="gantt-no-frozen-costs">{t('cost.noFrozenCosts')}</div>
        </Show>
      }
    >
      {(v) => (
        <>
          <div class={styles.popoverHeader}>{t('cost.earnedTitle')}</div>
          <dl class={styles.summary} data-testid="gantt-earned-value">
            <dt>{t('cost.evBudget')}</dt>
            <dd>{money(v().budget)}</dd>
            <Show when={v().planned !== undefined}>
              <dt>{t('cost.evPlanned')}</dt>
              <dd>{money(v().planned!)}</dd>
            </Show>
            <dt>{t('cost.evEarned')}</dt>
            <dd>{money(v().earned)}</dd>
            <Show when={v().planned !== undefined}>
              <dt title={t('cost.spiTitle')}>{t('cost.spi')}</dt>
              <dd class={(v().spi ?? 1) < 1 ? styles.criticalText : undefined}>{index(v().spi)}</dd>
            </Show>
            <Show when={v().actual}>
              {(actual) => (
                <>
                  <dt>{t('cost.evActual')}</dt>
                  <dd>{money(actual().cost)}</dd>
                  <dt title={t('cost.cpiTitle')}>{t('cost.cpi')}</dt>
                  <dd class={(actual().cpi ?? 1) < 1 ? styles.criticalText : undefined}>{index(actual().cpi)}</dd>
                </>
              )}
            </Show>
          </dl>
          <Show when={v().planned === undefined}>
            <div class={styles.hint}>{t('cost.needsStatusDate')}</div>
          </Show>
          <div class={styles.hint}>
            <Show when={v().actual} fallback={t('cost.noActualCosts')}>
              {(actual) => t('cost.actualCover', { count: actual().tasks, of: actual().of })}
            </Show>
          </div>
          <Show when={v().outside > 0}>
            <div class={styles.hint}>{t('cost.outsideBaseline', { count: v().outside })}</div>
          </Show>
        </>
      )}
    </Show>
  );
};

/** Baseline, status date and how the work stands against the plan. */
const TrackingControl: Component<{
  schedule: ConstructionSchedule | null;
  /** What a new baseline freezes. */
  costs: PlanCosts | null;
  open: boolean;
  onOpen: (open: boolean) => void;
  onCommand: (msg: GanttPlannerToHostMsg) => void;
}> = (props) => {
  let rootRef: HTMLDivElement | undefined;
  let buttonRef: HTMLButtonElement | undefined;
  const popoverId = createUniqueId();
  const open = () => props.open;
  dismissable(open, () => props.onOpen(false), () => rootRef, () => buttonRef);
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
        onClick={() => props.onOpen(!open())}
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
                        onClick={() => track(changeActiveBaseline(schedule(), { savedOn: todayIsoUtc(), costs: props.costs }))}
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
                onClick={() => track(addBaseline(schedule(), todayIsoUtc(), props.costs))}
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
              <EarnedSummary schedule={schedule()} costs={props.costs} />
            </div>
          );
        }}
      </Show>
    </div>
  );
};

const ANALYSIS_PANELS: readonly (SidePanel | null)[] = ['quality', 'compare', 'paths', 'drivers'];

export const GanttToolbar: Component<GanttToolbarProps> = (props) => {
  const snap = () => props.snapshot;
  const hasSchedule = () => (snap().schedule?.steps.length ?? 0) > 0;
  const hasResources = () => hasSchedule() && (snap().schedule?.resources?.length ?? 0) > 0;
  const shiftDate = (event: MouseEvent, direction: 1 | -1) =>
    props.onActiveDate(addDaysIso(snap().activeDate, direction * (event.shiftKey ? 7 : 1)));
  const selectedStep = () => snap().schedule?.steps.find((s) => s.id === snap().selectedStepId);
  const element = () => snap().selectedElement;
  const onSelectedStep = (make: (stepId: string) => GanttPlannerToHostMsg) => {
    const step = selectedStep();
    if (step) props.onCommand(make(step.id));
  };
  const linkSelected = () => onSelectedStep((stepId) => ({ kind: 'link-selected-3d', stepId }));
  const needsTask = () => (selectedStep() ? undefined : t('gantt.selectTaskFirst'));

  let planRef: HTMLDivElement | undefined;
  const [printing, setPrinting] = createSignal(false);
  dismissable(printing, () => setPrinting(false), () => planRef, () => planRef?.querySelector('button'));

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
          <div class={styles.popoverAnchor} ref={planRef}>
            <ToolMenu
              label={t('gantt.menuPlan')}
              icon={<FileText size={12} />}
              testid="gantt-menu-plan"
              active={props.side === 'calendars'}
              onOpen={() => setPrinting(false)}
            >
              <MenuItem
                label={t('gantt.importPlan')}
                icon={<FileUp size={12} />}
                title={t('schedule4d.importTitle')}
                testid="gantt-import"
                onSelect={() => props.onImport()}
              />
              <div class={styles.menuSeparator} role="separator" />
              <MenuItem
                label={t('gantt.exportXml')}
                icon={<Download size={12} />}
                disabled={!hasSchedule()}
                testid="gantt-export-xml"
                onSelect={() => props.onCommand({ kind: 'export-schedule', format: 'xml' })}
              />
              <MenuItem
                label={t('gantt.exportCsv')}
                icon={<Download size={12} />}
                disabled={!hasSchedule()}
                testid="gantt-export-csv"
                onSelect={() => props.onCommand({ kind: 'export-schedule', format: 'csv' })}
              />
              <MenuItem
                label={t('gantt.exportJson')}
                icon={<Download size={12} />}
                disabled={!hasSchedule()}
                testid="gantt-export-json"
                onSelect={() => props.onCommand({ kind: 'export-schedule', format: 'json' })}
              />
              <MenuItem
                label={t('gantt.printMenu')}
                icon={<Printer size={12} />}
                disabled={!hasSchedule()}
                testid="gantt-print-btn"
                onSelect={() => setPrinting(true)}
              />
              <div class={styles.menuSeparator} role="separator" />
              <MenuItem
                label={t('planning.calendars.btn')}
                icon={<Calendar size={12} />}
                disabled={!snap().schedule}
                testid="gantt-calendars-open"
                onSelect={() => {
                  if (props.side !== 'calendars') props.onToggleSide('calendars');
                }}
              />
              <div class={styles.menuSeparator} role="separator" />
              <MenuItem
                label={t('gantt.clearPlan')}
                icon={<Trash2 size={12} />}
                title={t('schedule4d.clearTitle')}
                disabled={!snap().schedule}
                testid="gantt-clear"
                onSelect={() => props.onCommand({ kind: 'set-schedule', schedule: null })}
              />
            </ToolMenu>
            <Show when={printing() && hasSchedule()}>
              <PrintForm
                hasBaseline={Boolean(snap().schedule?.baseline)}
                onPrint={(request) => props.onCommand({ kind: 'print-gantt', request })}
                onClose={() => setPrinting(false)}
              />
            </Show>
          </div>

          <ToolMenu
            label={t('gantt.menuAnalyse')}
            icon={<Compass size={12} />}
            testid="gantt-menu-analyse"
            active={ANALYSIS_PANELS.includes(props.side) || props.durationsOpen || props.timeLocationOpen || props.curveOpen}
          >
            <MenuItem
              label={t('gantt.highlightCritical')}
              icon={<GitBranch size={12} />}
              title={t('gantt.criticalPathTitle')}
              checked={snap().showCriticalPath}
              testid="gantt-critical"
              onSelect={() =>
                props.onCommand({ kind: 'set-visual-opts', patch: { showCriticalPath: !snap().showCriticalPath } })
              }
            />
            <div class={styles.menuSeparator} role="separator" />
            <MenuItem
              label={t('planning.drivers.title')}
              icon={<Compass size={12} />}
              title={needsTask()}
              disabled={props.side !== 'drivers' && !selectedStep()}
              checked={props.side === 'drivers'}
              testid="gantt-drivers"
              onSelect={() => props.onToggleSide('drivers')}
            />
            <MenuItem
              label={t('planning.paths.title')}
              icon={<GitBranch size={12} />}
              disabled={!hasSchedule()}
              checked={props.side === 'paths'}
              testid="gantt-paths"
              onSelect={() => props.onToggleSide('paths')}
            />
            <MenuItem
              label={t('planning.compare.title')}
              icon={<GitCompareArrows size={12} />}
              disabled={!hasSchedule()}
              checked={props.side === 'compare'}
              testid="gantt-compare"
              onSelect={() => props.onToggleSide('compare')}
            />
            <MenuItem
              label={t('planning.health.title')}
              icon={<ShieldCheck size={12} />}
              title={t('gantt.qualityTitle')}
              disabled={!hasSchedule()}
              checked={props.side === 'quality'}
              testid="gantt-quality"
              onSelect={() => props.onToggleSide('quality')}
            />
            <div class={styles.menuSeparator} role="separator" />
            <MenuItem
              label={t('gantt.production.reviewBtn')}
              icon={<Ruler size={12} />}
              title={t('gantt.production.reviewTitle')}
              disabled={!snap().schedule?.steps.some((s) => s.production)}
              checked={props.durationsOpen}
              testid="gantt-durations"
              onSelect={() => props.onToggleDurations()}
            />
            <MenuItem
              label={t('gantt.timeLocationBtn')}
              icon={<Route size={12} />}
              title={snap().alignments?.length ? t('gantt.timeLocationTitle') : t('gantt.alignmentNone')}
              disabled={!props.timeLocationOpen && (!hasSchedule() || !snap().alignments?.length)}
              checked={props.timeLocationOpen}
              testid="gantt-time-location"
              onSelect={() => props.onToggleTimeLocation()}
            />
            <MenuItem
              label={t('costTools.curve.title')}
              icon={<TrendingUp size={12} />}
              title={linkedCosts(snap().costs) ? undefined : t('cost.noCosts')}
              disabled={!linkedCosts(snap().costs)}
              checked={props.curveOpen}
              testid="gantt-cost-curve"
              onSelect={() => props.onToggleCurve()}
            />
          </ToolMenu>

          <ToolMenu
            label={t('planning.resources.title')}
            icon={<Users size={12} />}
            testid="gantt-menu-resources"
            active={props.side === 'resources' || props.side === 'leveling' || props.loadOpen}
          >
            <MenuItem
              label={t('planning.resources.btnTitle')}
              icon={<Users size={12} />}
              disabled={!hasSchedule()}
              checked={props.side === 'resources'}
              testid="gantt-resources"
              onSelect={() => props.onToggleSide('resources')}
            />
            <MenuItem
              label={t('planning.load.title')}
              icon={<ChartColumn size={12} />}
              title={hasResources() ? undefined : t('planning.resources.needed')}
              disabled={!props.loadOpen && !hasResources()}
              checked={props.loadOpen}
              testid="gantt-load"
              onSelect={() => props.onToggleLoad()}
            />
            <MenuItem
              label={t('planning.leveling.title')}
              icon={<Sliders size={12} />}
              title={hasResources() ? undefined : t('planning.resources.needed')}
              disabled={props.side !== 'leveling' && !hasResources()}
              checked={props.side === 'leveling'}
              testid="gantt-leveling"
              onSelect={() => props.onToggleSide('leveling')}
            />
          </ToolMenu>

          <ToolMenu
            label={t('gantt.menu3d')}
            icon={<Box size={12} />}
            testid="gantt-menu-3d"
            active={snap().enabled}
            fields={
              <>
                <label>
                  <span>{t('gantt.presetLabel')}</span>
                  <select
                    class="select"
                    value={snap().visualPreset}
                    data-testid="gantt-preset"
                    onChange={(e) =>
                      props.onCommand({ kind: 'set-visual-preset', preset: e.currentTarget.value as Visual4dPreset })
                    }
                  >
                    <For each={PRESETS}>{(preset) => <option value={preset}>{presetLabel(preset)}</option>}</For>
                  </select>
                </label>
                <label>
                  <span>{t('gantt.speedLabel')}</span>
                  <select class="select" value={props.speed} onChange={(e) => props.onSpeed(Number(e.currentTarget.value))}>
                    <For each={PLAY_SPEEDS}>
                      {(days) => <option value={days}>{t('schedule4d.speedOption', { days })}</option>}
                    </For>
                  </select>
                </label>
              </>
            }
          >
            <MenuItem
              label={t('gantt.view4d')}
              icon={<Activity size={12} />}
              disabled={!hasSchedule() && !snap().enabled}
              checked={snap().enabled}
              testid="gantt-enable-3d"
              onSelect={() => props.onCommand({ kind: 'set-enabled', enabled: !snap().enabled })}
            />
            <div class={styles.menuSeparator} role="separator" />
            <MenuItem
              label={t('gantt.linkSelectedBtn')}
              icon={<Link2 size={12} />}
              title={element() ? (needsTask() ?? t('gantt.linkSelectedTitle')) : t('gantt.noSelectionHint')}
              disabled={!element() || !selectedStep()}
              testid="gantt-menu-link-selected"
              onSelect={linkSelected}
            />
            <MenuItem
              label={t('gantt.focusStepBtn')}
              icon={<Focus size={12} />}
              title={needsTask() ?? t('gantt.focusStepTitle')}
              disabled={!selectedStep()}
              testid="gantt-focus-3d"
              onSelect={() => onSelectedStep((stepId) => ({ kind: 'focus-step-3d', stepId, isolate: false }))}
            />
            <MenuItem
              label={t('gantt.isolateStepBtn')}
              icon={<Eye size={12} />}
              title={needsTask() ?? t('gantt.isolateStepTitle')}
              disabled={!selectedStep()}
              testid="gantt-isolate-3d"
              onSelect={() => onSelectedStep((stepId) => ({ kind: 'focus-step-3d', stepId, isolate: true }))}
            />
            <MenuItem
              label={
                snap().modelSummary.unlinkedCount > 0
                  ? t('gantt.showUnlinkedCount', { count: snap().modelSummary.unlinkedCount })
                  : t('gantt.showUnlinked')
              }
              icon={<Unlink2 size={12} />}
              title={t('gantt.unlinkedTitle')}
              disabled={snap().modelSummary.unlinkedCount === 0}
              testid="gantt-unlinked"
              onSelect={() => props.onCommand({ kind: 'highlight-unlinked-3d' })}
            />
          </ToolMenu>
          <TrackingControl
            schedule={snap().schedule}
            costs={snap().costs ?? null}
            open={props.trackingOpen}
            onOpen={(open) => props.onTrackingOpen(open)}
            onCommand={(msg) => props.onCommand(msg)}
          />
        </div>

        <div class={styles.group} role="group" aria-label={t('gantt.datePickerLabel')}>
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
          <button
            type="button"
            class="btn btn-secondary btn-icon"
            title={`${t('schedule4d.prevDayTitle')} ${t('gantt.shiftForWeek')}`}
            aria-label={t('schedule4d.prevDayTitle')}
            data-testid="gantt-prev-day"
            onClick={(e) => shiftDate(e, -1)}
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
            title={`${t('schedule4d.nextDayTitle')} ${t('gantt.shiftForWeek')}`}
            aria-label={t('schedule4d.nextDayTitle')}
            data-testid="gantt-next-day"
            onClick={(e) => shiftDate(e, 1)}
          >
            <ChevronRight size={12} />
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

        <div class={styles.segmented} role="group" aria-label={t('gantt.zoomLabel')}>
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
        {props.windowControls}
      </div>
    </div>
  );
};
