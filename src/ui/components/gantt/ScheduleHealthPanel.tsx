import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import {
  checkScheduleHealth,
  DEFAULT_HIGH_FLOAT_DAYS,
  DEFAULT_LONG_DURATION_DAYS,
  DEFAULT_LONG_LAG_DAYS,
  type HealthCheckId,
  type HealthFinding
} from '../../../domain/schedule4d/scheduleHealth';
import type { ConstructionSchedule } from '../../../domain/schedule4d/types';
import { t } from '../../i18n';
import { LazyRows } from '../LazyRows';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  ShieldCheck,
  X
} from '../icons';
import styles from './ScheduleHealthPanel.module.css';

export interface ScheduleHealthPanelProps {
  schedule: ConstructionSchedule;
  stepMatchCounts?: Record<string, number>;
  onSelectStep: (stepId: string) => void;
  onClose: () => void;
}

function checkTitle(check: HealthCheckId): string {
  switch (check) {
    case 'open-start':
      return t('planning.health.checks.openStartTitle');
    case 'open-finish':
      return t('planning.health.checks.openFinishTitle');
    case 'cycle':
      return t('planning.health.checks.cycleTitle');
    case 'missing-predecessor':
      return t('planning.health.checks.missingPredecessorTitle');
    case 'lead':
      return t('planning.health.checks.leadTitle');
    case 'long-lag':
      return t('planning.health.checks.longLagTitle');
    case 'non-fs-links':
      return t('planning.health.checks.nonFsLinksTitle');
    case 'mandatory-date':
      return t('planning.health.checks.mandatoryDateTitle');
    case 'negative-float':
      return t('planning.health.checks.negativeFloatTitle');
    case 'high-float':
      return t('planning.health.checks.highFloatTitle');
    case 'long-duration':
      return t('planning.health.checks.longDurationTitle');
    case 'invalid-actual':
      return t('planning.health.checks.invalidActualTitle');
    case 'missed-start':
      return t('planning.health.checks.missedStartTitle');
    case 'no-elements':
      return t('planning.health.checks.noElementsTitle');
  }
}

function checkHint(check: HealthCheckId): string {
  switch (check) {
    case 'open-start':
      return t('planning.health.checks.openStartHint');
    case 'open-finish':
      return t('planning.health.checks.openFinishHint');
    case 'cycle':
      return t('planning.health.checks.cycleHint');
    case 'missing-predecessor':
      return t('planning.health.checks.missingPredecessorHint');
    case 'lead':
      return t('planning.health.checks.leadHint');
    case 'long-lag':
      return t('planning.health.checks.longLagHint', { days: DEFAULT_LONG_LAG_DAYS });
    case 'non-fs-links':
      return t('planning.health.checks.nonFsLinksHint');
    case 'mandatory-date':
      return t('planning.health.checks.mandatoryDateHint');
    case 'negative-float':
      return t('planning.health.checks.negativeFloatHint');
    case 'high-float':
      return t('planning.health.checks.highFloatHint', { days: DEFAULT_HIGH_FLOAT_DAYS });
    case 'long-duration':
      return t('planning.health.checks.longDurationHint', { days: DEFAULT_LONG_DURATION_DAYS });
    case 'invalid-actual':
      return t('planning.health.checks.invalidActualHint');
    case 'missed-start':
      return t('planning.health.checks.missedStartHint');
    case 'no-elements':
      return t('planning.health.checks.noElementsHint');
  }
}

function severityLabel(severity: HealthFinding['severity']): string {
  switch (severity) {
    case 'error':
      return t('planning.health.severityError');
    case 'warning':
      return t('planning.health.severityWarning');
    case 'info':
      return t('planning.health.severityInfo');
  }
}

function severityClass(severity: HealthFinding['severity']): string {
  switch (severity) {
    case 'error':
      return styles.severityError;
    case 'warning':
      return styles.severityWarning;
    case 'info':
      return styles.severityInfo;
  }
}

/** Side panel displaying schedule quality findings and letting the user jump to flagged tasks. */
export const ScheduleHealthPanel: Component<ScheduleHealthPanelProps> = (props) => {
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<HealthCheckId>>(
    // Long and rarely urgent: closed at first.
    new Set<HealthCheckId>(['no-elements', 'non-fs-links', 'high-float', 'long-duration'])
  );

  const findings = createMemo(() => checkScheduleHealth(props.schedule, props.stepMatchCounts), undefined, {
    // The same findings keep their cards, and the focus of the button just pressed.
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b)
  });

  const stepNameById = createMemo(() => {
    const map = new Map<string, string>();
    for (const step of props.schedule.steps) {
      if (!map.has(step.id)) map.set(step.id, step.name);
    }
    return map;
  });

  const counts = createMemo(() => {
    let errors = 0;
    let warnings = 0;
    let infos = 0;
    for (const f of findings()) {
      if (f.severity === 'error') errors++;
      else if (f.severity === 'warning') warnings++;
      else infos++;
    }
    return { errors, warnings, infos };
  });

  const isExpanded = (check: HealthCheckId) => !collapsed().has(check);

  const toggle = (check: HealthCheckId) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(check)) next.delete(check);
      else next.add(check);
      return next;
    });
  };

  return (
    <aside class={styles.panel} data-testid="gantt-quality-panel" aria-label={t('planning.health.title')}>
      <header class={styles.header}>
        <div class={styles.titleGroup}>
          <ShieldCheck size={16} aria-hidden="true" />
          <span>{t('planning.health.title')}</span>
        </div>
        <button
          type="button"
          class={styles.closeBtn}
          onClick={() => props.onClose()}
          aria-label={t('planning.health.close')}
          title={t('planning.health.close')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      <Show when={props.schedule.steps.length > 0}>
        <div class={styles.summary}>
          <span class={`${styles.summaryPill} ${styles.severityError}`}>
            <AlertCircle size={12} aria-hidden="true" />
            <span>{t('planning.health.summaryErrors', { count: counts().errors })}</span>
          </span>
          <span class={`${styles.summaryPill} ${styles.severityWarning}`}>
            <AlertTriangle size={12} aria-hidden="true" />
            <span>{t('planning.health.summaryWarnings', { count: counts().warnings })}</span>
          </span>
          <span class={`${styles.summaryPill} ${styles.severityInfo}`}>
            <Info size={12} aria-hidden="true" />
            <span>{t('planning.health.summaryInfo', { count: counts().infos })}</span>
          </span>
        </div>
      </Show>

      {/* `panel-body` lets LazyRows attach its IntersectionObserver to this scroll container. */}
      <div class={`${styles.body} panel-body`}>
        <Show
          when={props.schedule.steps.length > 0}
          fallback={
            <div class={styles.emptyState}>
              <p>{t('planning.health.emptySchedule')}</p>
            </div>
          }
        >
          <Show
            when={findings().length > 0}
            fallback={
              <div class={styles.emptyState}>
                <CheckCircle2 size={24} class={styles.okIcon} aria-hidden="true" />
                <p>{t('planning.health.allClear')}</p>
              </div>
            }
          >
            <For each={findings()}>
              {(finding) => (
                <section class={styles.card}>
                  <button
                    type="button"
                    class={styles.cardHeader}
                    aria-expanded={isExpanded(finding.check)}
                    onClick={() => toggle(finding.check)}
                  >
                    <span class={styles.chevron} aria-hidden="true">
                      <Show when={isExpanded(finding.check)} fallback={<ChevronRight size={14} />}>
                        <ChevronDown size={14} />
                      </Show>
                    </span>
                    <span class={`${styles.badge} ${severityClass(finding.severity)}`}>
                      <Show when={finding.severity === 'error'}>
                        <AlertCircle size={12} aria-hidden="true" />
                      </Show>
                      <Show when={finding.severity === 'warning'}>
                        <AlertTriangle size={12} aria-hidden="true" />
                      </Show>
                      <Show when={finding.severity === 'info'}>
                        <Info size={12} aria-hidden="true" />
                      </Show>
                      <span>{severityLabel(finding.severity)}</span>
                    </span>
                    <span class={styles.checkTitle}>{checkTitle(finding.check)}</span>
                    <span class={styles.countRatio}>
                      {t('planning.health.countOf', {
                        count: finding.stepIds.length,
                        total: finding.checked
                      })}
                    </span>
                  </button>

                  <Show when={isExpanded(finding.check)}>
                    <div class={styles.cardBody}>
                      <p class={styles.hint}>{checkHint(finding.check)}</p>
                      <LazyRows items={finding.stepIds} rowPx={30}>
                        {(stepId) => {
                          const label = () => stepNameById().get(stepId) ?? stepId;
                          return (
                            <div role="listitem" class={styles.stepWrap}>
                              <button
                                type="button"
                                class={styles.stepBtn}
                                onClick={() => props.onSelectStep(stepId)}
                                title={t('planning.health.selectTaskTitle', { name: label() })}
                              >
                                <span class={styles.stepName}>{label()}</span>
                                <Show when={label() !== stepId}>
                                  <span class={styles.stepId}>{stepId}</span>
                                </Show>
                              </button>
                            </div>
                          );
                        }}
                      </LazyRows>
                    </div>
                  </Show>
                </section>
              )}
            </For>
          </Show>
        </Show>
      </div>
    </aside>
  );
};
