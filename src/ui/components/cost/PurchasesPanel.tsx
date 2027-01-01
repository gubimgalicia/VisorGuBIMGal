import { createSignal, For, Match, Switch, type Component } from 'solid-js';
import type { PurchaseTable } from '../../../domain/cost/purchases';
import { t } from '../../i18n';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { ContractsView } from './ContractsView';
import { DeliveriesView } from './DeliveriesView';
import { InvoicesView } from './InvoicesView';
import { createPurchases, type PurchasesProps } from './purchaseParts';
import { RequestsView } from './RequestsView';
import { SuppliersView } from './SuppliersView';

const TABS = ['suppliers', 'requests', 'contracts', 'deliveries', 'invoices'] as const satisfies readonly PurchaseTable[];

/** What is bought for the work, one view for each kind of paper. */
export const PurchasesPanel: Component<PurchasesProps> = (props) => {
  const [tab, setTab] = createSignal<PurchaseTable>('suppliers');
  const { on, problem, say } = createPurchases(props, setTab);
  return (
    <div class={orders.wrap} data-testid="purchases">
      <div class={orders.bar}>
        <div class={orders.bar} role="group" aria-label={t('cost.purchases.title')}>
          <For each={TABS}>
            {(id) => (
              <button type="button" class={`btn btn-secondary btn-xs ${edit.toggle}`} aria-pressed={tab() === id} data-testid={`purchases-${id}`} onClick={() => (say(null), setTab(id))}>
                {t(`cost.${id}.title`)}
              </button>
            )}
          </For>
        </div>
        <button type="button" class={`btn btn-secondary btn-xs ${orders.undo}`} data-testid="purchases-undo" disabled={!props.canUndo} onClick={() => (say(null), props.store.undoEdit())}>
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
