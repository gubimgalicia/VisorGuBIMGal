import { createMemo, Show, type Component, type JSX } from 'solid-js';
import type { ResourceLoad } from '../../../domain/schedule4d/resourceLoad';
import { costMeter, earnedValue, type PlanCosts } from '../../../domain/schedule4d/earnedValue';
import { activeBaseline, lateStarts, trackingSummary } from '../../../domain/schedule4d/tracking';
import type { ConstructionSchedule } from '../../../domain/schedule4d/types';
import { formatDay, t } from '../../i18n';
import type { DetachedSelectionSummary } from '../../../domain/schedule4d/ganttBridge';
import { formatIndex, formatMoney } from '../cost/costFormat';
import { AlertTriangle, Link2 } from '../icons';
import styles from './GanttChart.module.css';

const StatusItem: Component<{
  testid: string;
  title: string;
  /** Something to look at: marked with an icon, not by colour alone. */
  alert?: boolean;
  onClick: () => void;
  children: JSX.Element;
}> = (props) => (
  <button
    type="button"
    class={`${styles.statusItem} ${props.alert ? styles.statusAlert : ''}`}
    title={props.title}
    data-testid={props.testid}
    onClick={() => props.onClick()}
  >
    <Show when={props.alert}>
      <AlertTriangle size={12} />
    </Show>
    <span>{props.children}</span>
  </button>
);

/** The element selected in the 3D view, to link it to the selected task. */
const ModelSelection: Component<{
  element: DetachedSelectionSummary;
  taskName: string | undefined;
  onLink: () => void;
}> = (props) => (
  <div class={styles.modelSelection}>
    <span class={styles.selectionBadge} data-testid="gantt-3d-selection">
      {t('gantt.selectedElementBadge', {
        name: props.element.name || props.element.type || `#${props.element.expressId}`
      })}
    </span>
    <button
      type="button"
      class="btn btn-secondary btn-xs"
      disabled={props.taskName === undefined}
      title={props.taskName === undefined ? t('gantt.selectTaskFirst') : t('gantt.linkSelectedTitle')}
      data-testid="gantt-link-selected"
      onClick={() => props.onLink()}
    >
      <Link2 size={12} />
      <span>{props.taskName === undefined ? t('gantt.linkSelectedBtn') : t('gantt.linkToTask', { name: props.taskName })}</span>
    </button>
  </div>
);

/** How the plan stands, always in view. Each item leads to where its cause can be seen or changed. */
export const StatusLine: Component<{
  schedule: ConstructionSchedule;
  loads: readonly ResourceLoad[];
  costs: PlanCosts | null;
  /** The day on screen: the cost up to it goes along while the plan plays. */
  activeDate: string;
  onFinish: () => void;
  onVariance: () => void;
  onTracking: () => void;
  onOverload: (resourceId: string) => void;
  onLate: (stepIds: string[]) => void;
  element: DetachedSelectionSummary | null | undefined;
  selectedStepId: string | null;
  onLink: (stepId: string) => void;
}> = (props) => {
  const summary = createMemo(() => trackingSummary(props.schedule));
  const value = createMemo(() => earnedValue(props.schedule, props.costs));
  const costOn = createMemo(() => props.costs && costMeter(props.schedule, props.costs));
  const costNow = createMemo(() => costOn()?.(props.activeDate) ?? null);
  const indexes = () => {
    const { spi, actual } = value() ?? {};
    return [spi !== undefined && `${t('cost.spi')} ${formatIndex(spi)}`, actual?.cpi !== undefined && `${t('cost.cpi')} ${formatIndex(actual.cpi)}`]
      .filter(Boolean)
      .join(' · ');
  };
  const late = createMemo(() => lateStarts(props.schedule));
  /** Most overloaded first, as the histogram chooses. */
  const overloads = createMemo(() =>
    props.loads.filter((l) => l.overloadedDays > 0).sort((a, b) => b.overloadedDays - a.overloadedDays)
  );
  const overloadText = () => {
    const [worst, ...others] = overloads();
    const name = props.schedule.resources?.find((r) => r.id === worst.resourceId)?.name ?? '';
    const text = t('gantt.statusOverload', { name, count: worst.overloadedDays });
    return others.length > 0 ? `${text} ${t('gantt.statusMore', { count: others.length })}` : text;
  };
  const varianceText = (days: number) => {
    if (days > 0) return t('gantt.statusLate', { count: days });
    return days < 0 ? t('gantt.statusEarly', { count: -days }) : t('gantt.statusOnTime');
  };
  const selectedStep = createMemo(() => props.schedule.steps.find((step) => step.id === props.selectedStepId));
  const progressText = (actual: number, planned: number | undefined) => {
    const date = props.schedule.status_date;
    const label = date ? t('gantt.statusProgressAt', { date: formatDay(date), percent: actual }) : t('gantt.statusProgress', { percent: actual });
    return planned === undefined ? label : `${label} ${t('gantt.statusPlanned', { percent: planned })}`;
  };

  return (
    <Show when={summary()}>
      {(s) => (
        <div class={styles.planStatus} role="group" aria-label={t('gantt.statusLabel')} data-testid="gantt-status-line">
          <StatusItem testid="gantt-status-finish" title={t('gantt.statusFinishTitle')} onClick={props.onFinish}>
            {t('gantt.statusFinish', { date: formatDay(s().finish) })}
          </StatusItem>
          <Show
            when={s().varianceDays !== undefined}
            fallback={
              <StatusItem testid="gantt-status-variance" title={t('gantt.baselineNone')} onClick={props.onTracking}>
                {t('gantt.statusNoBaseline')}
              </StatusItem>
            }
          >
            <StatusItem
              testid="gantt-status-variance"
              title={t('gantt.statusVarianceTitle', {
                name: activeBaseline(props.schedule)?.name ?? '',
                date: formatDay(s().baselineFinish!)
              })}
              alert={s().varianceDays! > 0}
              onClick={props.onVariance}
            >
              {varianceText(s().varianceDays!)}
            </StatusItem>
          </Show>
          <StatusItem
            testid="gantt-status-progress"
            title={props.schedule.status_date ? t('gantt.statusProgressTitle') : t('gantt.statusDateMissing')}
            onClick={props.onTracking}
          >
            {progressText(s().actualPercent, s().plannedPercent)}
          </StatusItem>
          <Show when={costNow() !== null}>
            <StatusItem testid="gantt-status-cost" title={t('cost.costUntilTitle')} onClick={props.onTracking}>
              {t('cost.costUntil', {
                date: formatDay(props.activeDate),
                amount: formatMoney(costNow() ?? 0, {
                  currency: props.costs?.currency ?? '',
                  decimals: { amount: props.costs?.decimals ?? 2 }
                })
              })}
            </StatusItem>
          </Show>
          <Show when={indexes() !== ''}>
            <StatusItem
              testid="gantt-status-indexes"
              title={`${t('cost.spiTitle')} ${t('cost.cpiTitle')}`}
              alert={(value()?.spi ?? 1) < 1 || (value()?.actual?.cpi ?? 1) < 1}
              onClick={props.onTracking}
            >
              {indexes()}
            </StatusItem>
          </Show>
          <Show when={late().length > 0}>
            <StatusItem
              testid="gantt-status-late"
              title={t('gantt.statusNotStartedTitle')}
              alert
              onClick={() => props.onLate(late().map((step) => step.id))}
            >
              {t('gantt.statusNotStarted', { count: late().length })}
            </StatusItem>
          </Show>
          <Show when={overloads().length > 0}>
            <StatusItem
              testid="gantt-status-overload"
              title={t('gantt.statusOverloadTitle')}
              alert
              onClick={() => props.onOverload(overloads()[0].resourceId)}
            >
              {overloadText()}
            </StatusItem>
          </Show>
          <Show when={props.element}>
            {(element) => (
              <ModelSelection
                element={element()}
                taskName={selectedStep()?.name}
                onLink={() => {
                  const step = selectedStep();
                  if (step) props.onLink(step.id);
                }}
              />
            )}
          </Show>
        </div>
      )}
    </Show>
  );
};
