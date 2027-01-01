import { createMemo, createSignal, For, Match, Switch, type Component } from 'solid-js';
import { workResults } from '../../../domain/cost/workResults';
import { t } from '../../i18n';
import { AccountingView } from './AccountingView';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { CashFlowView } from './CashFlowView';
import { ExpensesView } from './ExpensesView';
import { LooseCostsView } from './LooseCostsView';
import { createPurchases, type PurchasesProps } from './purchaseParts';
import { RevisionView } from './RevisionView';
import { WorkResultsView } from './WorkResultsView';

const TABS = ['items', 'loose', 'expenses', 'cash', 'revision', 'accounting'] as const;

/** How the work is going in money: what it costs, against what it was going to cost and what it is sold for. */
export const ResultsPanel: Component<PurchasesProps> = (props) => {
  const [tab, setTab] = createSignal<(typeof TABS)[number]>('items');
  const { on, problem, say } = createPurchases(props, () => setTab('expenses'));
  const results = createMemo(() => workResults(props.read, props.tools.certifications()));
  const label = (id: (typeof TABS)[number]) => {
    const count = id === 'loose' ? results().loose.filter((l) => l.to === null && l.among === 0).length : 0;
    return `${t(`cost.results.tabs.${id}`)}${count > 0 ? ` (${count})` : ''}`;
  };
  return (
    <div class={orders.wrap} data-testid="results">
      <div class={orders.bar}>
        <div class={orders.bar} role="group" aria-label={t('cost.results.title')}>
          <For each={TABS}>
            {(id) => (
              <button type="button" class={`btn btn-secondary btn-xs ${edit.toggle}`} aria-pressed={tab() === id} data-testid={`results-${id}`} onClick={() => (say(null), setTab(id))}>
                {label(id)}
              </button>
            )}
          </For>
        </div>
        <button type="button" class={`btn btn-secondary btn-xs ${orders.undo}`} data-testid="results-undo" disabled={!props.canUndo} onClick={() => (say(null), props.store.undoEdit())}>
          {t('cost.edit.undo')}
        </button>
      </div>
      <p role="alert" class={edit.problem} data-testid="results-problem">
        {problem()}
      </p>
      <Switch>
        <Match when={tab() === 'items'}>
          <WorkResultsView on={on} results={results()} onSelect={(id) => props.store.select(id)} onLoose={() => setTab('loose')} />
        </Match>
        <Match when={tab() === 'loose'}>
          <LooseCostsView on={on} results={results()} />
        </Match>
        <Match when={tab() === 'expenses'}>
          <ExpensesView on={on} />
        </Match>
        <Match when={tab() === 'cash'}>
          <CashFlowView on={on} results={results()} />
        </Match>
        <Match when={tab() === 'revision'}>
          <RevisionView on={on} />
        </Match>
        <Match when={tab() === 'accounting'}>
          <AccountingView on={on} />
        </Match>
      </Switch>
    </div>
  );
};
