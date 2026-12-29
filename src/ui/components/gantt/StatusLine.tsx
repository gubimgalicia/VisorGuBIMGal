import { createMemo, Show, type Component, type JSX } from 'solid-js';
import type { ResourceLoad } from '../../../domain/schedule4d/resourceLoad';
import { activeBaseline, lateStarts, trackingSummary } from '../../../domain/schedule4d/tracking';
import type { ConstructionSchedule } from '../../../domain/schedule4d/types';
import { formatDay, t } from '../../i18n';
import { AlertTriangle } from '../icons';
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

/** How the plan stands, always in view. Each item leads to where its cause can be seen or changed. */
export const StatusLine: Component<{
  schedule: ConstructionSchedule;
  loads: readonly ResourceLoad[];
  onFinish: () => void;
  onVariance: () => void;
  onTracking: () => void;
  onOverload: (resourceId: string) => void;
  onLate: (stepIds: string[]) => void;
}> = (props) => {
  const summary = createMemo(() => trackingSummary(props.schedule));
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
        </div>
      )}
    </Show>
  );
};
