import { createMemo, For, Show, type Component } from 'solid-js';
import { EXPENSE_KINDS, type Expense, type ExpenseKind } from '../../../domain/cost/purchaseData';
import { lineAmount, nextKey, papersOf, sumOf } from '../../../domain/cost/purchases';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { t } from '../../i18n';
import { Plus, Trash2 } from '../icons';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney } from './costFormat';
import { PayerField } from './PayerField';
import { createPapers, Figure, NumberField, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const GRID = { 'grid-template-columns': '130px 120px minmax(150px, 1fr) 80px 90px 100px 250px 30px', 'min-width': '1010px' };
const NONE: Expense = { date: '', kind: 'labour', summary: '', quantity: 0, price: 0, to: null };

/** What the work costs and nobody invoices. */
export const ExpensesView: Component<{ on: Purchases }> = (props) => {
  const { papers, keys } = createPapers(props.on, 'expenses');
  const budget = () => props.on.read().budget;
  const total = createMemo(() => sumOf(budget(), [...papers().values()].map((e) => lineAmount(budget(), e.quantity, e.price))));
  const create = () => {
    const key = nextKey(budget(), 'expenses');
    // The next one is usually of the same day and for the same thing.
    const before = papersOf(budget(), 'expenses').at(-1)?.[1];
    if (!props.on.put('expenses', key, { date: before?.date || todayIsoUtc(), kind: before?.kind ?? 'labour', summary: '', quantity: 1, price: 0, to: before?.to ?? null })) return;
    queueMicrotask(() => {
      const row = document.querySelector<HTMLElement>(`[data-testid="expense-row"][data-key="${key}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      row?.querySelector<HTMLElement>('[data-field="summary"]')?.focus();
    });
  };
  return (
    <>
      <p class={edit.hint}>{t('cost.expenses.hint')}</p>
      <div class={orders.bar}>
        <button type="button" class="btn btn-primary btn-xs" data-testid="expense-new" onClick={create}>
          <Plus size={12} />
          <span>{t('cost.expenses.create')}</span>
        </button>
        <dl class={orders.totals}>
          <Figure label={t('cost.contracts.total')} value={formatMoney(total(), budget())} testid="expenses-total" />
        </dl>
      </div>
      <div class={styles.results} data-lazy-scroll role="group" aria-label={t('cost.results.tabs.expenses')} data-testid="expenses-table">
        <div class={`${styles.grid} ${styles.head} ${styles.sticky}`} style={GRID} aria-hidden="true">
          <span>{t('cost.purchases.date')}</span>
          <span>{t('cost.expenses.type')}</span>
          <span>{t('cost.results.what')}</span>
          <span class={orders.num}>{t('cost.colQuantity')}</span>
          <span class={orders.num}>{t('cost.colPrice')}</span>
          <span class={orders.num}>{t('cost.colAmount')}</span>
          <span>{t('cost.results.payer.label')}</span>
          <span />
        </div>
        <Show when={keys().length > 0} fallback={<p class={edit.hint}>{t('cost.expenses.none')}</p>}>
          <LazyRows items={keys()} rowPx={30}>
            {(key) => <ExpenseRow on={props.on} at={key} expense={papers().get(key) ?? NONE} />}
          </LazyRows>
        </Show>
      </div>
    </>
  );
};

const ExpenseRow: Component<{ on: Purchases; at: string; expense: Expense }> = (props) => {
  const budget = () => props.on.read().budget;
  const amount = () => formatMoney(lineAmount(budget(), props.expense.quantity, props.expense.price), budget());
  const change = (fields: Partial<Expense>) => props.on.put('expenses', props.at, { ...props.expense, ...fields });
  return (
    <div role="listitem" class={styles.grid} style={GRID} data-testid="expense-row" data-key={props.at}>
      <input type="date" class="input" aria-label={t('cost.purchases.date')} data-field="date" value={props.expense.date} onChange={(event) => change({ date: event.currentTarget.value })} />
      <select class="select" aria-label={t('cost.expenses.type')} data-field="kind" value={props.expense.kind} onChange={(event) => change({ kind: event.currentTarget.value as ExpenseKind })}>
        <For each={EXPENSE_KINDS}>{(kind) => <option value={kind} selected={kind === props.expense.kind}>{t(`cost.expenses.kind.${kind}`)}</option>}</For>
      </select>
      <input type="text" class="input" aria-label={t('cost.results.what')} data-field="summary" value={props.expense.summary} onChange={(event) => change({ summary: event.currentTarget.value.trim() })} />
      <NumberField on={props.on} field="quantity" label={t('cost.purchases.quantityOf', { code: props.expense.summary })} value={props.expense.quantity} empty={0} onWrite={(quantity) => change({ quantity: quantity! })} />
      <NumberField on={props.on} field="price" label={t('cost.contracts.priceOf', { code: props.expense.summary })} value={props.expense.price} empty={0} onWrite={(price) => change({ price: price! })} />
      <span class={orders.num}>{amount()}</span>
      <PayerField on={props.on} testid="expense-to" label={t('cost.results.payer.of', { what: props.expense.summary })} placeholder={t('cost.results.payer.nobody')} value={props.expense.to} onWrite={(to) => change({ to })} />
      <button type="button" class="btn btn-ghost btn-xs" title={t('cost.expenses.remove')} aria-label={t('cost.expenses.remove')} data-testid="expense-remove" onClick={() => props.on.put('expenses', props.at, null)}>
        <Trash2 size={12} />
      </button>
    </div>
  );
};
