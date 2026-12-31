import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import type { Budget, BudgetItem } from '../../../domain/cost/types';
import { t } from '../../i18n';
import { Plus, Trash2 } from '../icons';
import styles from './BudgetPanel.module.css';
import type { BudgetPlan } from './BudgetPlanBar';
import { formatMoney, formatPlain } from './costFormat';

/** Two decimals of a percentage are enough to read; the plan keeps them all. */
const percent = (share: number): string => formatPlain(Math.round(share * 10000) / 100);
const typed = (text: string): number => Number(text.trim().replace(',', '.')) / 100;

/** The tasks that an item is spread over, with their part of it. */
export const ItemTasks: Component<{ plan: BudgetPlan; item: BudgetItem; budget: Budget; amount: number }> = (props) => {
  const [chosen, setChosen] = createSignal('');
  const costs = () => props.plan.allocation.byItem.get(props.item.id) ?? [];
  const names = createMemo(() => new Map(props.plan.steps.map((s) => [s.id, s.name])));
  const left = () => Math.max(0, 1 - costs().reduce((sum, c) => sum + c.share, 0));
  const free = createMemo(() => {
    const used = new Set(costs().map((c) => c.stepId));
    return props.plan.steps.filter((s) => !used.has(s.id));
  });
  const hasLeft = () => left() > 1e-9;
  return (
    <div data-testid="budget-tasks">
      <div class={`${styles.task} ${styles.head}`} aria-hidden="true">
        <span>{t('cost.colTask')}</span>
        <span class={styles.num}>%</span>
        <span class={styles.num}>{t('cost.colAmount')}</span>
        <span />
      </div>
      <For each={costs().map((c) => c.stepId)}>
        {(stepId) => {
          const cost = () => costs().find((c) => c.stepId === stepId);
          const name = () => names().get(stepId) ?? stepId;
          return (
            <div class={styles.task} data-testid="budget-task" data-step-id={stepId}>
              <span title={name()}>{name()}</span>
              <input
                type="text"
                inputmode="decimal"
                class="input"
                aria-label={t('cost.shareOf', { name: name() })}
                value={percent(cost()?.share ?? 0)}
                onChange={(event) => {
                  const share = typed(event.currentTarget.value);
                  if (share > 0) props.plan.onSetShare(props.item.id, stepId, share);
                  // What was typed may be no number, or more than what is left.
                  event.currentTarget.value = percent(cost()?.share ?? 0);
                }}
              />
              <span class={styles.num}>{formatMoney(cost()?.amount ?? 0, props.budget)}</span>
              <button
                type="button"
                class={styles.iconBtn}
                title={t('cost.removeTask', { name: name() })}
                aria-label={t('cost.removeTask', { name: name() })}
                onClick={() => props.plan.onSetShare(props.item.id, stepId, 0)}
              >
                <Trash2 size={12} />
              </button>
            </div>
          );
        }}
      </For>
      <p class={styles.foot}>
        <span>{t('cost.unscheduled')}</span>
        <span class={`${styles.num} ${hasLeft() ? styles.serious : ''}`}>
          {percent(left())} % · {formatMoney(left() * props.amount, props.budget)}
        </span>
      </p>
      <Show when={hasLeft() && free().length > 0}>
        <div class={styles.addTask}>
          <select
            class="select"
            aria-label={t('cost.chooseTask')}
            value={chosen()}
            data-testid="budget-task-choice"
            onChange={(event) => setChosen(event.currentTarget.value)}
          >
            <option value="">{t('cost.chooseTask')}</option>
            <For each={free()}>{(s) => <option value={s.id} selected={s.id === chosen()}>{s.name}</option>}</For>
          </select>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            disabled={chosen() === ''}
            data-testid="budget-task-add"
            onClick={() => {
              const id = chosen();
              setChosen('');
              props.plan.onSetShare(props.item.id, id, left());
            }}
          >
            <Plus size={12} />
            <span>{t('cost.addTask')}</span>
          </button>
        </div>
      </Show>
    </div>
  );
};
