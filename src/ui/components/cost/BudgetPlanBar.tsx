import { Show, type Component } from 'solid-js';
import type { CostAllocation } from '../../../domain/cost/costTasks';
import type { Budget } from '../../../domain/cost/types';
import type { ScheduleStep } from '../../../domain/schedule4d/types';
import { t } from '../../i18n';
import { X } from '../icons';
import styles from './BudgetPanel.module.css';
import { formatMoney } from './costFormat';

/** What the budget needs to know of a task. */
export type BudgetStep = Pick<ScheduleStep, 'id' | 'name' | 'kind' | 'cost_links'>;

/** What the budget and the plan have in common, and how to change it. */
export interface BudgetPlan {
  steps: readonly BudgetStep[];
  allocation: CostAllocation;
  /** The elements of the tasks are still being looked for. */
  busy: boolean;
  report: LinkReport | null;
  onAutoLink: () => void;
  onRemoveStale: () => void;
  onSetShare: (itemId: string, stepId: string, share: number) => void;
  /** Null once the plan has changed again. */
  onUndo: (() => void) | null;
  onDismiss: () => void;
}

export interface LinkReport {
  linked: number;
  /** Codes of the items whose elements are in several tasks. */
  doubtful: readonly string[];
}

/** Money with and without a task. The part without one is always in sight. */
export const BudgetPlanBar: Component<{
  plan: BudgetPlan;
  budget: Budget;
  onlyPending: boolean;
  onOnlyPending: (on: boolean) => void;
}> = (props) => {
  const money = (value: number) => formatMoney(value, props.budget);
  const allocation = () => props.plan.allocation;
  return (
    <div class={styles.plan} data-testid="budget-plan">
      <span>
        {t('cost.scheduled')} <strong data-testid="budget-linked">{money(allocation().linked)}</strong>
      </span>
      <span>
        {t('cost.unscheduled')}{' '}
        <strong class={allocation().pending.size > 0 ? styles.serious : ''} data-testid="budget-unlinked">
          {money(allocation().unlinked)}
        </strong>
      </span>
      <Show when={allocation().pending.size > 0 || props.onlyPending}>
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          aria-pressed={props.onlyPending}
          data-testid="budget-pending"
          onClick={() => props.onOnlyPending(!props.onlyPending)}
        >
          {props.onlyPending ? t('cost.showAllItems') : t('cost.showPending', { count: allocation().pending.size })}
        </button>
      </Show>
      <Show when={allocation().pending.size > 0}>
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          title={t('cost.autoLinkTitle')}
          disabled={props.plan.busy}
          data-testid="budget-autolink"
          onClick={() => props.plan.onAutoLink()}
        >
          {t('cost.autoLink')}
        </button>
      </Show>
      <Show when={allocation().stale > 0}>
        <span class={styles.serious} data-testid="budget-stale">
          {t('cost.staleLinks', { count: allocation().stale })}{' '}
          <button type="button" class="btn btn-ghost btn-xs" onClick={() => props.plan.onRemoveStale()}>
            {t('cost.removeStale')}
          </button>
        </span>
      </Show>
      <span role="status" class={styles.report}>
        <Show when={props.plan.report}>
          {(report) => (
            <>
              <span data-testid="budget-link-report">
                {t('cost.linkedItems', { count: report().linked })}
                <Show when={report().doubtful.length > 0}>
                  {' '}
                  <strong class={styles.serious}>
                    {t('cost.doubtfulItems', { count: report().doubtful.length })}{' '}
                    {report().doubtful.slice(0, 5).join(', ')}
                    {report().doubtful.length > 5 ? '…' : ''}
                  </strong>
                </Show>
              </span>
              <Show when={report().linked > 0 && props.plan.onUndo}>
                {(undo) => (
                  <button type="button" class="btn btn-ghost btn-xs" data-testid="budget-link-undo" onClick={() => undo()()}>
                    {t('cost.undoLink')}
                  </button>
                )}
              </Show>
              <button
                type="button"
                class={styles.iconBtn}
                title={t('common.close')}
                aria-label={t('common.close')}
                onClick={() => props.plan.onDismiss()}
              >
                <X size={12} />
              </button>
            </>
          )}
        </Show>
      </span>
    </div>
  );
};
