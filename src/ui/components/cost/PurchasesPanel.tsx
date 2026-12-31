import { createSignal, For, Match, Switch, type Component } from 'solid-js';
import type { ExtraRow } from '../../../domain/cost/budgetExtras';
import type { BudgetChange } from '../../../domain/cost/editBudget';
import type { PurchaseTable } from '../../../domain/cost/purchases';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { t } from '../../i18n';
import edit from './BudgetEdit.module.css';
import type { BudgetPanelStore } from './budgetBridge';
import type { BudgetTools } from './budgetTools';
import orders from './ChangeOrdersPanel.module.css';
import { ContractsView } from './ContractsView';
import { DeliveriesView } from './DeliveriesView';
import { InvoicesView } from './InvoicesView';
import type { Purchases } from './purchaseParts';
import { RequestsView } from './RequestsView';
import { SuppliersView } from './SuppliersView';

const TABS = ['suppliers', 'requests', 'contracts', 'deliveries', 'invoices'] as const satisfies readonly PurchaseTable[];

/** What is bought for the work, one view for each kind of paper. */
export const PurchasesPanel: Component<{ store: BudgetPanelStore; tools: BudgetTools; read: ReadBudget; selectedId: string | null; canUndo: boolean; budgetName: string }> = (props) => {
  const [tab, setTab] = createSignal<PurchaseTable>('suppliers');
  const [chosen, setChosen] = createSignal<Partial<Record<PurchaseTable, string | null>>>({});
  const [problem, setProblem] = createSignal<string | null>(null);
  const run = (change: BudgetChange): boolean => {
    const refused = props.store.edit(change);
    setProblem(refused && t(`cost.edit.no.${refused}`));
    return refused === null;
  };
  const on: Purchases = {
    read: () => props.read,
    tools: props.tools,
    budgetName: () => props.budgetName,
    selectedId: () => props.selectedId,
    run,
    put: (table, key, paper) => run({ do: 'extras', rows: [[table, key, paper] as unknown as ExtraRow] }),
    say: setProblem,
    chosen: (table) => chosen()[table] ?? null,
    open: (table, key) => {
      if (key !== null) setChosen((now) => ({ ...now, [table]: key }));
      setTab(table);
    }
  };
  return (
    <div class={orders.wrap} data-testid="purchases">
      <div class={orders.bar}>
        <div class={orders.bar} role="group" aria-label={t('cost.purchases.title')}>
          <For each={TABS}>
            {(id) => (
              <button type="button" class={`btn btn-secondary btn-xs ${edit.toggle}`} aria-pressed={tab() === id} data-testid={`purchases-${id}`} onClick={() => (setProblem(null), setTab(id))}>
                {t(`cost.${id}.title`)}
              </button>
            )}
          </For>
        </div>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="purchases-undo" disabled={!props.canUndo} onClick={() => (setProblem(null), props.store.undoEdit())}>
          {t('cost.edit.undo')}
        </button>
      </div>
      <p role="alert" class={edit.problem} data-testid="purchases-problem">
        {problem()}
      </p>
      <Switch>
        <Match when={tab() === 'suppliers'}>
          <SuppliersView on={on} />
        </Match>
        <Match when={tab() === 'requests'}>
          <RequestsView on={on} />
        </Match>
        <Match when={tab() === 'contracts'}>
          <ContractsView on={on} />
        </Match>
        <Match when={tab() === 'deliveries'}>
          <DeliveriesView on={on} />
        </Match>
        <Match when={tab() === 'invoices'}>
          <InvoicesView on={on} />
        </Match>
      </Switch>
    </div>
  );
};
