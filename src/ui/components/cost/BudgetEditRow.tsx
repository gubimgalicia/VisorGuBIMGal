import { Show, type Component } from 'solid-js';
import { titleOf, type BudgetRow } from '../../../domain/cost/budgetRows';
import type { BudgetMargins } from '../../../domain/cost/itemCosts';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { conceptOf } from '../../../domain/cost/types';
import { t } from '../../i18n';
import { ChevronDown, ChevronRight } from '../icons';
import edit from './BudgetEdit.module.css';
import styles from './BudgetPanel.module.css';
import { formatMoney, formatQuantity, formatShare } from './costFormat';
import { GridCell, type EditGrid } from './editGrid';
import { CostCell, KCell, MarginCells } from './MarginCells';
import type { TableEditing } from './tableEditing';

/** A row of the table while the budget is being edited. */
export const BudgetEditRow: Component<{
  row: BudgetRow;
  read: ReadBudget;
  table: TableEditing;
  marked: boolean;
  searching: boolean;
  /** Null without a plan. */
  scheduled: string | null;
  /** Undefined when the columns of the cost are not on screen; null, when nothing has a cost. */
  margins: BudgetMargins | null | undefined;
  onToggle: () => void;
  onGo: (column: string, extend: boolean) => void;
}> = (props) => {
  const item = () => props.row.item;
  const budget = () => props.read.budget;
  const amount = () => props.read.amounts.items.get(item().id);
  const isBank = () => budget().kind === 'priceBank';
  const title = () => titleOf(budget(), item().concept) || t('cost.untitled');
  const chosen = () => props.table.chosen().has(item().id);
  const cell = () => ({
    grid: props.table.grid as unknown as EditGrid<string>,
    here: props.table.cursor() === item().id,
    onGo: props.onGo
  });
  return (
    <div
      role="listitem"
      class={`${styles.row} ${item().chapter ? styles.chapter : ''} ${chosen() ? styles.selected : ''} ${props.marked ? styles.marked : ''} ${
        props.table.cut().has(item().id) ? edit.cut : ''
      }`}
      data-testid="budget-row"
      data-item-id={item().id}
      data-chosen={chosen() || undefined}
      on:mousedown={{
        capture: true,
        handleEvent: (event: MouseEvent) => {
          if (event.button !== 0 || !props.table.choose(item().id, event)) return;
          event.preventDefault();
          event.stopPropagation();
          props.table.grid.focus();
        }
      }}
    >
      <GridCell {...cell()} column="code" label={t('cost.colCode')} class={styles.code} style={{ 'padding-left': `${props.row.depth * 14}px` }}>
        <Show when={item().children.length > 0} fallback={<span class={styles.leaf} />}>
          <button
            type="button"
            tabIndex={-1}
            class={styles.iconBtn}
            aria-expanded={props.row.expanded}
            aria-label={t(props.row.expanded ? 'cost.collapse' : 'cost.expand', { name: title() })}
            disabled={props.searching}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => props.onToggle()}
          >
            <Show when={props.row.expanded} fallback={<ChevronRight size={13} />}>
              <ChevronDown size={13} />
            </Show>
          </button>
        </Show>
        <span title={item().code}>{item().code}</span>
      </GridCell>
      <GridCell {...cell()} column="unit" label={t('cost.colUnit')}>
        {conceptOf(budget(), item().concept)?.unit}
      </GridCell>
      <GridCell {...cell()} column="summary" label={t('cost.colSummary')} title={title()}>
        {title()}
      </GridCell>
      <GridCell {...cell()} column="quantity" label={t('cost.colQuantity')} class={styles.num} numeric>
        {item().chapter || isBank() ? '' : formatQuantity(item().quantity, budget())}
      </GridCell>
      <GridCell {...cell()} column="price" label={t('cost.colPrice')} class={styles.num} numeric>
        {item().chapter ? '' : formatMoney(amount()?.price ?? 0, budget())}
      </GridCell>
      <span class={styles.num}>{isBank() ? '' : formatMoney(amount()?.amount ?? 0, budget())}</span>
      <Show when={props.margins !== undefined}>
        <GridCell {...cell()} column="cost" label={t('cost.margins.colCost')} class={styles.num} numeric>
          <CostCell read={props.read} item={item()} />
        </GridCell>
        <GridCell {...cell()} column="k" label={t('cost.margins.colK')} class={styles.num} numeric>
          <KCell item={item()} margins={props.margins ?? null} />
        </GridCell>
        <MarginCells read={props.read} item={item()} margins={props.margins ?? null} />
      </Show>
      <Show when={props.margins === undefined}>
        <span class={`${styles.num} ${styles.share}`}>{isBank() ? '' : formatShare(amount()?.amount ?? 0, props.read.amounts.pem)}</span>
      </Show>
      <Show when={props.scheduled !== null && props.margins === undefined}>
        <span class={`${styles.num} ${styles.share}`} data-testid="budget-row-scheduled">
          {props.scheduled}
        </span>
      </Show>
    </div>
  );
};
