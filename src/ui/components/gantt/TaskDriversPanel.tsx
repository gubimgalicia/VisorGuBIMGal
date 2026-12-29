import { For, Show, type Component } from 'solid-js';
import type { StartDriver, StartExplanation } from '../../../domain/schedule4d/scheduleDrivers';
import type { StepDependency } from '../../../domain/schedule4d/types';
import { formatDay, t } from '../../i18n';
import { LazyRows } from '../LazyRows';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Compass,
  Link2,
  Pin,
  Users,
  X
} from '../icons';
import { constraintLabel, linkTypeLabel } from './GanttTimeline';
import styles from './TaskDriversPanel.module.css';

export interface TaskDriversPanelProps {
  explanation: StartExplanation | null;
  stepNames: Record<string, string>;
  onSelectStep: (stepId: string) => void;
  onClose: () => void;
}

function formatLinkSpec(link: StepDependency): string {
  const type = linkTypeLabel(link.type);
  if (link.lag_days > 0) {
    return t('planning.drivers.linkSpecPosLag', { type, days: link.lag_days });
  }
  if (link.lag_days < 0) {
    return t('planning.drivers.linkSpecNegLag', { type, days: Math.abs(link.lag_days) });
  }
  return t('planning.drivers.linkSpecNoLag', { type });
}

function formatSlackLabel(slackDays: number): string {
  if (slackDays < 0) {
    return t('planning.drivers.linkViolated', { days: Math.abs(slackDays) });
  }
  if (slackDays === 0) return t('planning.drivers.slackZero');
  return t('planning.drivers.slackDays', { days: slackDays });
}

/** Side panel explaining which links, constraints, calendar shifts, or actual dates pin a task's start. */
export const TaskDriversPanel: Component<TaskDriversPanelProps> = (props) => {
  const nameOf = (id: string) => props.stepNames[id] ?? id;

  const renderDriver = (driver: StartDriver) => {
    switch (driver.kind) {
      case 'actual':
        return (
          <div class={`${styles.card} ${styles.driverActual}`}>
            <div class={styles.cardTop}>
              <span class={`${styles.badge} ${styles.badgeActual}`}>
                <CheckCircle2 size={11} aria-hidden="true" />
                <span>{t('planning.drivers.kindActual')}</span>
              </span>
              <span class={styles.dateMono}>{formatDay(driver.date)}</span>
            </div>
            <p class={styles.detail}>{t('planning.drivers.driverActual', { date: formatDay(driver.date) })}</p>
          </div>
        );

      case 'constraint':
        return (
          <div class={styles.card}>
            <div class={styles.cardTop}>
              <span class={`${styles.badge} ${styles.badgeConstraint}`}>
                <Pin size={11} aria-hidden="true" />
                <span>{t('planning.drivers.kindConstraint')}</span>
              </span>
              <span class={styles.dateMono}>{formatDay(driver.constraint.date)}</span>
            </div>
            <p class={styles.detail}>
              {t('planning.drivers.driverConstraint', {
                type: constraintLabel(driver.constraint.type),
                date: formatDay(driver.constraint.date)
              })}
            </p>
          </div>
        );

      case 'link': {
        const predName = () => nameOf(driver.link.pred_id);
        return (
          <button
            type="button"
            class={styles.linkBtn}
            onClick={() => props.onSelectStep(driver.link.pred_id)}
            title={t('planning.drivers.selectPredecessorTitle', { name: predName() })}
          >
            <div class={styles.cardTop}>
              <span class={`${styles.badge} ${styles.badgeLink}`}>
                <Link2 size={11} aria-hidden="true" />
                <span>{formatLinkSpec(driver.link)}</span>
              </span>
              <span class={styles.dateMono}>{formatDay(driver.candidateStart)}</span>
            </div>
            <div class={styles.predRow}>
              <span class={styles.predName}>{predName()}</span>
              <Show when={predName() !== driver.link.pred_id}>
                <span class={styles.stepId}>{driver.link.pred_id}</span>
              </Show>
            </div>
          </button>
        );
      }

      case 'leveling':
        return (
          <div class={styles.card}>
            <div class={styles.cardTop}>
              <span class={`${styles.badge} ${styles.badgeCalendar}`}>
                <Users size={11} aria-hidden="true" />
                <span>{t('planning.drivers.kindLeveling')}</span>
              </span>
              <span class={styles.dateMono}>{formatDay(driver.date)}</span>
            </div>
            <p class={styles.detail}>{t('planning.drivers.driverLeveling', { date: formatDay(driver.date) })}</p>
          </div>
        );

      case 'calendar':
        return (
          <div class={styles.card}>
            <div class={styles.cardTop}>
              <span class={`${styles.badge} ${styles.badgeCalendar}`}>
                <Calendar size={11} aria-hidden="true" />
                <span>{t('planning.drivers.kindCalendar')}</span>
              </span>
            </div>
            <p class={styles.detail}>
              {t('planning.drivers.driverCalendar', { from: formatDay(driver.from), to: formatDay(driver.to) })}
            </p>
          </div>
        );

      case 'own-date':
        return (
          <div class={styles.card}>
            <div class={styles.cardTop}>
              <span class={`${styles.badge} ${styles.badgeOwn}`}>
                <Calendar size={11} aria-hidden="true" />
                <span>{t('planning.drivers.kindOwnDate')}</span>
              </span>
            </div>
            <p class={styles.detail}>{t('planning.drivers.driverOwnDate')}</p>
          </div>
        );
    }
  };

  return (
    <aside
      class={styles.panel}
      data-testid="gantt-drivers-panel"
      aria-label={t('planning.drivers.title')}
    >
      <header class={styles.header}>
        <div class={styles.titleGroup}>
          <Compass size={16} aria-hidden="true" />
          <span>{t('planning.drivers.title')}</span>
        </div>
        <button
          type="button"
          class={styles.closeBtn}
          onClick={() => props.onClose()}
          aria-label={t('planning.drivers.close')}
          title={t('planning.drivers.close')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      <Show
        when={props.explanation}
        fallback={
          <div class={styles.emptyState}>
            <p>{t('planning.drivers.empty')}</p>
          </div>
        }
      >
        {(exp) => (
          <>
            <div class={styles.taskHeader}>
              <div class={styles.taskTitleRow}>
                <span class={styles.taskName}>{nameOf(exp().stepId)}</span>
                <Show when={nameOf(exp().stepId) !== exp().stepId}>
                  <span class={styles.stepId}>{exp().stepId}</span>
                </Show>
              </div>
              <div class={styles.startMeta}>
                {t('planning.drivers.startDateLabel', { date: formatDay(exp().start) })}
              </div>
            </div>

            {/* `panel-body` lets LazyRows attach its IntersectionObserver to this scroll container. */}
            <div class={`${styles.body} panel-body`}>
              <section class={styles.section}>
                <h3 class={styles.sectionHeading}>
                  {t('planning.drivers.driversHeading', { count: exp().drivers.length })}
                </h3>
                <div class={styles.list}>
                  <For each={exp().drivers}>{(driver) => renderDriver(driver)}</For>
                </div>
              </section>

              <Show when={exp().slackLinks.length > 0}>
                <section class={styles.section}>
                  <h3 class={styles.sectionHeading}>
                    {t('planning.drivers.slackHeading', { count: exp().slackLinks.length })}
                  </h3>
                  <LazyRows items={exp().slackLinks} rowPx={56}>
                    {(item) => {
                      const predName = () => nameOf(item.link.pred_id);
                      const violated = () => item.slackDays < 0;
                      return (
                        <div role="listitem" class={styles.slackWrap}>
                          <button
                            type="button"
                            class={`${styles.linkBtn} ${violated() ? styles.linkBtnViolated : ''}`}
                            onClick={() => props.onSelectStep(item.link.pred_id)}
                            title={t('planning.drivers.selectPredecessorTitle', { name: predName() })}
                          >
                            <div class={styles.cardTop}>
                              <span class={`${styles.badge} ${styles.badgeNeutral}`}>
                                <Link2 size={11} aria-hidden="true" />
                                <span>{formatLinkSpec(item.link)}</span>
                              </span>
                              <span
                                class={`${styles.slackPill} ${violated() ? styles.slackViolated : styles.slackOk}`}
                              >
                                <Show when={violated()}>
                                  <AlertTriangle size={11} aria-hidden="true" />
                                </Show>
                                <span>{formatSlackLabel(item.slackDays)}</span>
                              </span>
                            </div>
                            <div class={styles.predRow}>
                              <span class={styles.predName}>{predName()}</span>
                              <Show when={predName() !== item.link.pred_id}>
                                <span class={styles.stepId}>{item.link.pred_id}</span>
                              </Show>
                            </div>
                            <Show when={violated()}>
                              <p class={styles.violatedNote}>
                                {t('planning.drivers.linkViolatedHint')}
                              </p>
                            </Show>
                          </button>
                        </div>
                      );
                    }}
                  </LazyRows>
                </section>
              </Show>
            </div>
          </>
        )}
      </Show>
    </aside>
  );
};
